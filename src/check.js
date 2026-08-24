/**
 * check.js — 出来上がった dist の全文字が、配るフォントに実在するか検査する。
 *
 * **サブセット化の唯一の危険は「無い字が豆腐になる」こと**で、しかも目視では
 * 気づきにくい（1文字だけ□になっていても見落とす）。だから機械で突き合わせる。
 *
 * 判定は2種類に分ける:
 *   収集漏れ … 原本には字形があるのにサブセットに入っていない → **失敗**。直せる
 *   未カバー … どの原本にも字形が無い                        → 警告。書体を選び直すしかない
 *
 * 「未カバー」は face ごとではなく**全体で1回**判定する。欧文書体は和文を持たないのが
 * 当たり前なので、face ごとに出すと和文1000字ぶんの警告で埋まって使い物にならない。
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { glob } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

import { globToRegExp } from './collect.js';
import { MANIFEST_NAME } from './emit.js';
import { readFontInfo } from './sfnt.js';

const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  hellip: '…', mdash: '—', ndash: '–', copy: '©', reg: '®', trade: '™',
  laquo: '«', raquo: '»', middot: '·', times: '×', divide: '÷', deg: '°',
};

/** HTML から画面に出る文字だけを取り出す */
export function textFromHtml(html) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#[xX]([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&([a-zA-Z]+);/g, (m, name) => NAMED_ENTITIES[name] ?? m);
}

/**
 * @param {object} opts
 * @param {string}   opts.root
 * @param {string}   opts.outDir    manifest.json のあるディレクトリ
 * @param {string}   opts.distDir   ビルド成果物
 * @param {string[]} [opts.skip]    検査しないページ（dist 相対の glob）
 * @param {boolean}  [opts.strict]  未カバー文字も失敗にする
 * @param {object}   [opts.logger]
 */
export async function checkCoverage({ root = process.cwd(), outDir, distDir, skip = [], strict = false, logger }) {
  const log = logger ?? { info: (m) => console.log(m), warn: (m) => console.warn(m), error: (m) => console.error(m) };
  const dist = resolve(root, distDir);
  const fontsDir = resolve(root, outDir);

  if (!existsSync(dist)) {
    throw new Error(`dist が無い: ${dist}（先にビルドすること）`);
  }
  const manifestPath = join(fontsDir, MANIFEST_NAME);
  if (!existsSync(manifestPath)) {
    throw new Error(`${MANIFEST_NAME} が無い: ${manifestPath}（先にフォントを生成すること）`);
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf-8'));

  const skipRes = skip.map(globToRegExp);
  const chars = new Set();
  let pages = 0;
  for await (const abs of glob(join(dist, '**/*.html'))) {
    const rel = relative(dist, abs).replace(/\\/g, '/');
    if (skipRes.some((re) => re.test(rel))) continue;
    pages++;
    for (const ch of textFromHtml(await readFile(abs, 'utf-8'))) {
      const cp = ch.codePointAt(0);
      if (cp >= 0x20 && cp !== 0x7f) chars.add(ch);
    }
  }
  log.info(`${pages} ページ / ${chars.size} 字を検査`);

  const covered = new Set();
  /* 実際に配るサブセットが持つ codepoint の総和。
     originals の総和 (covered) だけ見ていると、「原本には在るがどの face の
     サブセットにも入れていない」文字を見逃す。収集範囲をファミリごとに絞ると
     これが現実に起きるので、配布側でも突き合わせる */
  const deliverable = new Set();
  const failures = [];
  const unknownOriginals = [];

  for (const face of manifest.faces ?? []) {
    const subsetPath = join(fontsDir, face.file);
    if (!existsSync(subsetPath)) {
      failures.push({ key: face.key, reason: 'ファイルが無い', chars: '', file: face.file });
      continue;
    }
    const subset = (await readFontInfo(await readFile(subsetPath))).codepoints;
    for (const cp of subset) deliverable.add(cp);

    const originalPath = face.original ? resolve(root, face.original) : null;
    if (!originalPath || !existsSync(originalPath)) {
      unknownOriginals.push(face.key);
      continue;
    }
    const original = (await readFontInfo(await readFile(originalPath))).codepoints;
    for (const cp of original) covered.add(cp);

    /* 収集範囲を絞った face は自分の範囲の文字だけ持てばよい。
       範囲外は「載せないと決めた文字」なので収集漏れではない */
    const scope = face.scopedChars ? new Set(face.scopedChars) : null;
    const lost = [...chars].filter((ch) => {
      if (scope && !scope.has(ch)) return false;
      const cp = ch.codePointAt(0);
      return original.has(cp) && !subset.has(cp);
    });
    if (lost.length) failures.push({ key: face.key, reason: '収集漏れ', chars: lost.join(''), file: face.file });
    else log.info(`  OK   ${face.key.padEnd(22)} ${subset.size} 字`);
  }

  const uncovered = [...chars].filter((ch) => !covered.has(ch.codePointAt(0)));
  /* 原本には在るのに、どの face のサブセットにも入っていない = 画面で豆腐になる。
     uncovered (そもそも字形が無い) とは原因が別なので分けて出す */
  const undelivered = [...chars].filter(
    (ch) => covered.has(ch.codePointAt(0)) && !deliverable.has(ch.codePointAt(0))
  );
  if (undelivered.length) {
    failures.push({
      key: '(配布全体)',
      reason: 'どの face にも入っていない',
      chars: undelivered.join(''),
    });
  }

  for (const key of unknownOriginals) {
    log.warn(`原本を確認できないので検査を飛ばした: ${key}`);
  }
  if (uncovered.length) {
    log.warn(
      `どの書体にも字形が無い ${uncovered.length} 字: ${uncovered.join('')}\n` +
        '  （書体を選び直すか、その文字を使わないようにする）'
    );
  }
  for (const f of failures) {
    log.error(`${f.key}: ${f.reason}${f.chars ? ` ${[...f.chars].length} 字 → ${f.chars}` : ''}`);
  }

  const ok = failures.length === 0 && (!strict || uncovered.length === 0);
  if (ok) log.info('収集漏れなし');
  else if (failures.length) log.error('収集対象（include / exclude / baseline）を見直すこと');

  return {
    ok,
    pages,
    chars: chars.size,
    failures,
    uncovered: uncovered.join(''),
    undelivered: undelivered.join(''),
    unknownOriginals,
  };
}
