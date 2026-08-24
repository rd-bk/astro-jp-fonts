/**
 * build.js — 収集 → サブセット化 → CSS/manifest 出力までを回す本体。
 *
 * ■ キャッシュ
 *   出力名のハッシュは**入力**（原本のバイト列 + 文字集合 + ウェイト + エンジン設定）から取る。
 *   出力そのものを hash すると、woff2 の圧縮が非決定的なぶん毎回変わり、
 *   中身が同じでも URL が変わって再ダウンロードが起きる。
 *
 * ■ 残骸の掃除
 *   自分が作った名前（`<key>-<weight|var>-<hash8>.woff2`）と、前回の manifest に
 *   載っていたファイルだけを消す。**出力先の woff2 を全部消さない**こと。
 *   他の仕組みが置いたフォントを巻き添えにする。
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';

import { resolveBaseline, expandRanges } from './baseline.js';
import { collectChars, globToRegExp, toCharset } from './collect.js';
import { normalizeConfig } from './config.js';
import { MANIFEST_NAME, writeCss, writeManifest } from './emit.js';
import { subsetWithHarfbuzz } from './engines/harfbuzz.js';
import { subsetWithFontTools } from './engines/fonttools.js';
import { readFontInfo } from './sfnt.js';
import { resolveInput } from './sources.js';

/** エンジンの設定を変えたら上げる。上げるとキャッシュが総入れ替えになる */
const FORMAT_VERSION = '1';

const noopLogger = { info() {}, warn() {}, error() {} };

function consoleLogger() {
  return {
    info: (m) => console.log(m),
    warn: (m) => console.warn(m),
    error: (m) => console.error(m),
  };
}

/** 出力ファイル名。ハッシュは入力から取る */
function outputName(key, weight, hash) {
  return `${key}-${weight ?? 'var'}-${hash}.woff2`;
}

async function subsetOnce({ engine, inputPath, inputBytes, charset, charsetPath, pinAxes, hinting }) {
  if (engine === 'fonttools') {
    return subsetWithFontTools({ inputPath, charsetPath, pinAxes, hinting });
  }
  return subsetWithHarfbuzz(inputBytes, charset, { pinAxes, hinting });
}

/**
 * @param {object} options            ユーザーが書いた設定
 * @param {object} [ctx]
 * @param {string} [ctx.root]         プロジェクトルート
 * @param {object} [ctx.logger]       { info, warn, error }
 */
export async function buildFonts(options, { root = process.cwd(), logger } = {}) {
  const config = normalizeConfig(options, { root });
  const log = logger ?? (config.log ? consoleLogger() : noopLogger);

  /* 1. 文字を集める */
  const collected = await collectChars(config.collect);
  const baseChars =
    resolveBaseline(config.baseline) +
    (config.extraRanges?.length ? expandRanges(config.extraRanges) : '') +
    config.extraChars;
  const charset = toCharset(baseChars + collected.text);
  log.info(`走査 ${collected.files.length} ファイル / 文字集合 ${[...charset].length} 字`);

  await mkdir(config.originalsDir, { recursive: true });
  await mkdir(config.outDir, { recursive: true });
  await writeFile(config.charsetPath, charset, 'utf-8');

  /* ファミリごとに収集範囲を絞る場合の文字集合。
     多言語サイトで和文フォントにハングルを、ハングルフォントに漢字を
     載せないためのもの。baseline は常に全ファミリーに入れる */
  const scopedCharsets = new Map();
  for (const font of config.fonts) {
    if (!font.include && !font.exclude) continue;
    const includeRes = font.include?.map(globToRegExp) ?? null;
    const excludeRes = font.exclude?.map(globToRegExp) ?? null;
    let text = '';
    for (const [rel, chars] of collected.perFile) {
      if (includeRes && !includeRes.some((re) => re.test(rel))) continue;
      if (excludeRes && excludeRes.some((re) => re.test(rel))) continue;
      text += [...chars].join('');
    }
    const scoped = toCharset(baseChars + text);
    scopedCharsets.set(font.key, scoped);
    await writeFile(scopedCharsetPath(config, font.key), scoped, 'utf-8');
    log.info(`  ${font.key} は収集範囲を絞って ${[...scoped].length} 字`);
  }

  /* 2. 何を作るかを先に決める（ここに載らないファイルは残骸） */
  const jobs = [];
  for (const font of config.fonts) {
    const weights = font.variable ? [null] : font.weights;
    for (const weight of weights) {
      const input = await resolveInput(font, { ...config, logger: log }, weight);
      const inputBytes = await readFile(input.path);
      const pinAxes = font.variable
        ? null
        : (font.pinAxes ?? (weight === null ? null : { wght: weight }));
      const jobCharset = scopedCharsets.get(font.key) ?? charset;
      const hash = createHash('sha1')
        .update(inputBytes)
        .update('|')
        .update(jobCharset)
        .update('|')
        .update(String(weight ?? 'var'))
        .update('|')
        .update(`${config.engine}:${font.hinting ? 'hint' : 'nohint'}:${FORMAT_VERSION}`)
        .update('|')
        .update(JSON.stringify(pinAxes ?? {}))
        .digest('hex')
        .slice(0, 8);
      jobs.push({
        font,
        weight,
        pinAxes,
        inputPath: input.path,
        inputLabel: input.label,
        inputBytes,
        charset: jobCharset,
        charsetPath: scopedCharsets.has(font.key)
          ? scopedCharsetPath(config, font.key)
          : config.charsetPath,
        file: outputName(font.key, weight, hash),
      });
    }
  }

  /* 同じ原本を複数ウェイトに使っている job に印を付ける。
     可変フォントなら軸を固定すれば別ウェイトになるので正しいが、
     静的フォントだと**中身が同じ face が weight 違いで並ぶ**という
     気づけない事故になる。後段（runSubset）で握り潰さずに落とす */
  const byInput = new Map();
  for (const job of jobs) {
    const k = `${job.font.key}|${job.inputPath}`;
    byInput.set(k, (byInput.get(k) ?? 0) + 1);
  }
  for (const job of jobs) job.sharedInput = byInput.get(`${job.font.key}|${job.inputPath}`) > 1;

  /* 3. 残骸を消す（自分の名前規則に合うものと、前回の manifest に載っていたものだけ） */
  await removeStale(config, jobs.map((j) => j.file), log);

  /* 4. 足りないものだけ作る */
  const faces = [];
  let totalIn = 0;
  let totalOut = 0;
  let built = 0;
  for (const job of jobs) {
    const dest = join(config.outDir, job.file);
    totalIn += job.inputBytes.length;
    if (existsSync(dest)) {
      log.info(`  そのまま使う ${job.file}`);
    } else {
      const label = `${job.font.family}${job.weight ? ` ${job.weight}` : ' (可変)'}`;
      log.info(`  作る ${label} → ${job.file}`);
      const bytes = await runSubset(job, config, job.charset, log);
      await writeFile(dest, bytes);
      built++;
      log.info(`    ${(bytes.length / 1024).toFixed(1)} KB（元 ${(job.inputBytes.length / 1024).toFixed(1)} KB / ${job.inputLabel}）`);
    }
    const bytes = (await stat(dest)).size;
    totalOut += bytes;

    faces.push({
      /* 出力名の頭と同じ形。manifest の files マップの key になる */
      id: `${job.font.key}-${job.weight ?? 'var'}`,
      key: job.font.key,
      family: job.font.family,
      file: job.file,
      weight: job.weight ?? (job.font.weightRange ?? (await deriveWeightRange(dest, log))),
      style: job.font.style,
      display: job.font.display,
      sizeAdjust: job.font.sizeAdjust,
      ascentOverride: job.font.ascentOverride,
      descentOverride: job.font.descentOverride,
      lineGapOverride: job.font.lineGapOverride,
      unicodeRange: job.font.unicodeRange,
      variable: job.font.variable,
      bytes,
      originalPath: job.inputPath,
      /* 収集範囲を絞った face は「dist の全文字」ではなく「自分の範囲の文字」だけを
         持てばよい。検査がそれを知らないと、載せないと決めた文字を収集漏れとして
         誤検出する */
      scopedChars: scopedCharsets.get(job.font.key) ?? null,
    });
  }

  if (faces.length === 0) throw new Error('@font-face が1件も作れなかった');

  /* 5. 書き出す */
  const charsetSize = [...charset].length;
  await writeCss(config.cssOut, faces, { publicPath: config.publicPath, charsetSize });
  await writeManifest(config.outDir, faces, {
    root: config.root,
    publicPath: config.publicPath,
    charsetSize,
  });

  log.info(
    `${relative(config.root, config.cssOut)} に ${faces.length} face` +
      `（新規 ${built} / 再利用 ${faces.length - built}）\n` +
      `  合計 ${(totalIn / 1024 / 1024).toFixed(2)} MB → ${(totalOut / 1024).toFixed(1)} KB ` +
      `(${((totalOut / totalIn) * 100).toFixed(1)}%)`
  );

  return { config, charset, charsetSize, faces, files: collected.files, perFile: collected.perFile, built };
}

function scopedCharsetPath(config, key) {
  return join(config.originalsDir, `.subset-chars-${key}.txt`);
}

async function runSubset(job, config, charset, log) {
  try {
    return await subsetOnce({
      engine: config.engine,
      inputPath: job.inputPath,
      inputBytes: job.inputBytes,
      charset,
      charsetPath: job.charsetPath ?? config.charsetPath,
      pinAxes: job.pinAxes,
      hinting: job.font.hinting,
    });
  } catch (err) {
    /* 静的フォントに wght を固定しようとした場合。原本が可変かどうかは
       読んでみないと分からないので、失敗したら固定なしでやり直す。
       ユーザーが明示的に pinAxes を書いていたときだけ黙らずに投げる */
    if (err?.code === 'AXIS_NOT_FOUND' && job.sharedInput) {
      throw new Error(
        `${job.font.family}: 静的フォント1本を ${job.font.weights.join(' / ')} の` +
          '全ウェイトに使っている。このままだと**中身が同じ face が weight 違いで並ぶ**。\n' +
          `  原本: ${job.inputLabel}\n` +
          "  ウェイトごとに原本を指すこと。source に {weight} を埋め込める:\n" +
          "    source: 'fonts-source/foo-{weight}.ttf'\n" +
          '  1ファイルで全ウェイトを賄いたいなら、可変フォントを入力にして variable: true にする',
        { cause: err }
      );
    }
    if (err?.code === 'AXIS_NOT_FOUND' && !job.font.pinAxes) {
      log.info('    （可変軸を持たないので固定せずに切り出す）');
      return subsetOnce({
        engine: config.engine,
        inputPath: job.inputPath,
        inputBytes: job.inputBytes,
        charset,
        charsetPath: config.charsetPath,
        pinAxes: null,
        hinting: job.font.hinting,
      });
    }
    throw err;
  }
}

/** weightRange 未指定の可変フォントは、出来た woff2 の fvar から埋める */
async function deriveWeightRange(path, log) {
  try {
    const info = await readFontInfo(await readFile(path));
    const wght = info.axes.find((a) => a.tag === 'wght');
    if (wght) return `${Math.round(wght.min)} ${Math.round(wght.max)}`;
  } catch (err) {
    log.warn(`fvar を読めなかったので font-weight を 400 にする: ${err.message}`);
  }
  return '400';
}

async function removeStale(config, keepFiles, log) {
  const keep = new Set(keepFiles);
  const doomed = new Set();

  const manifestPath = join(config.outDir, MANIFEST_NAME);
  if (existsSync(manifestPath)) {
    try {
      const prev = JSON.parse(await readFile(manifestPath, 'utf-8'));
      for (const face of prev.faces ?? []) if (face.file && !keep.has(face.file)) doomed.add(face.file);
    } catch {
      /* 壊れた manifest は無視する（下のパターン照合で拾える） */
    }
  }

  const keys = config.fonts.map((f) => f.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const mine = new RegExp(`^(?:${keys.join('|')})-(?:var|\\d+)-[0-9a-f]{8}\\.woff2$`);
  for (const name of await readdir(config.outDir)) {
    if (!keep.has(name) && mine.test(name)) doomed.add(name);
  }

  for (const name of doomed) {
    await unlink(join(config.outDir, name)).catch(() => {});
    log.info(`  残骸を削除 ${name}`);
  }
}
