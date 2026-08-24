/**
 * sources.js — サブセット化の**入力**を1つに解決する。
 *
 * 対応する書き方は4つ:
 *   'fonts-source/foo.ttf'                      … ローカルの原本（root 相対）
 *   { fontsource: '@fontsource/line-seed-jp' }  … node_modules の woff2 をそのまま入力にする
 *   { url, file }                               … 任意の URL から取得して originalsDir に置く
 *   { google: 'M PLUS Rounded 1c' }             … Google Fonts から素の TTF を取得する
 *
 * fontsource を入力にできると**原本 TTF を repo に持たなくて済む**（LFS 不要）。
 * ただし和文の**可変**フォントは fontsource 側が 100 個超の chunk に割っていて
 * 1ファイルに戻せない。その場合は google / url で原本を取ること（エラーで案内する）。
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * パスや URL の `{weight}` `{style}` を埋める。
 *
 * 静的フォントは**ウェイトごとに別ファイル**なのが普通なので、
 * `'fonts-source/foo-{weight}.ttf'` のように書けないと複数ウェイトを扱えない。
 * 関数 `(weight) => path` を渡してもよい。
 */
function applyTemplate(value, weight, style = 'normal') {
  if (typeof value === 'function') return value(weight);
  return String(value)
    .replaceAll('{weight}', String(weight ?? 'var'))
    .replaceAll('{style}', style);
}

/** consumer 側の node_modules を基準に解決する（pnpm でも壊れないように） */
function requireFrom(root) {
  return createRequire(pathToFileURL(join(root, 'package.json')));
}

async function readFontsourceMetadata(root, pkg) {
  try {
    const p = requireFrom(root).resolve(`${pkg}/metadata.json`);
    return JSON.parse(await readFile(p, 'utf-8'));
  } catch {
    return null;
  }
}

function fontsourceFilesDir(root, pkg) {
  const req = requireFrom(root);
  try {
    return dirname(req.resolve(`${pkg}/metadata.json`)) + '/files';
  } catch {
    /* metadata.json を持たない古い版のための保険 */
    return join(root, 'node_modules', ...pkg.split('/'), 'files');
  }
}

/**
 * fontsource のファイル名規則:
 *   静的  <id>-<subset>-<weight>-<style>.woff2
 *   可変  <id>-<subset>-<axes>-<style>.woff2   （axes は wght / wghtItal など）
 */
function fontsourceFileName({ id, subset, weight, style, variable, axes }) {
  const middle = variable ? (axes ?? 'wght') : String(weight);
  return `${id}-${subset}-${middle}-${style}.woff2`;
}

async function download(url, dest, logger) {
  logger?.info(`原本を取得 ${url}`);
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/4.0' } });
  if (!res.ok) throw new Error(`取得に失敗 ${url} (${res.status} ${res.statusText})`);
  const buf = Buffer.from(await res.arrayBuffer());
  await mkdir(dirname(dest), { recursive: true });
  await writeFile(dest, buf);
  logger?.info(`  ${(buf.length / 1024 / 1024).toFixed(2)} MB → ${dest}`);
  return dest;
}

/**
 * Google Fonts の CSS API に **Mozilla/4.0** を名乗って投げると、
 * unicode-range による分割をやめて 1 ウェイト = 1 ファイルの素の TTF を返してくる。
 * これを原本として掴む。
 */
async function fetchGoogleTtfUrls(family, weights) {
  const spec = weights?.length
    ? `${family.replace(/ /g, '+')}:wght@${[...weights].sort((a, b) => a - b).join(';')}`
    : family.replace(/ /g, '+');
  const url = `https://fonts.googleapis.com/css2?family=${spec}&display=swap`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/4.0' } });
  if (!res.ok) throw new Error(`Google Fonts の CSS を取得できない: ${url} (${res.status})`);
  const css = await res.text();
  const map = new Map();
  for (const block of css.split('@font-face')) {
    const w = /font-weight:\s*(\d+)/.exec(block);
    const u = /url\((https:\/\/[^)]+)\)/.exec(block);
    if (w && u) map.set(Number(w[1]), u[1]);
  }
  if (map.size === 0) throw new Error(`Google Fonts の CSS から TTF の URL を取れない: ${family}`);
  return map;
}

/**
 * @param {object} font        正規化済みのフォント定義
 * @param {object} ctx         { root, originalsDir, logger }
 * @param {number|null} weight この出力のウェイト（可変のときは null）
 * @returns {Promise<{ path: string, label: string }>}
 */
export async function resolveInput(font, ctx, weight) {
  const { root, originalsDir, logger } = ctx;
  const src = font.source;

  if (typeof src === 'string' || typeof src === 'function') {
    const resolved = applyTemplate(src, weight, font.style);
    const path = isAbsolute(resolved) ? resolved : join(root, resolved);
    if (!existsSync(path)) throw new Error(`${font.family}: 原本が無い ${resolved}`);
    return { path, label: relative(root, path) };
  }

  if (src.file && !src.url) {
    const resolved = applyTemplate(src.file, weight, font.style);
    const path = isAbsolute(resolved) ? resolved : join(root, resolved);
    if (!existsSync(path)) throw new Error(`${font.family}: 原本が無い ${resolved}`);
    return { path, label: relative(root, path) };
  }

  if (src.url) {
    const url = applyTemplate(src.url, weight, font.style);
    const name = src.file
      ? applyTemplate(src.file, weight, font.style)
      : url.split('/').pop().split('?')[0];
    const dest = isAbsolute(name) ? name : join(originalsDir, decodeURIComponent(name));
    if (!existsSync(dest)) await download(url, dest, logger);
    return { path: dest, label: relative(root, dest) };
  }

  if (src.google) {
    const family = src.google === true ? font.family : src.google;
    const w = weight ?? 400;
    const dest = join(originalsDir, `${font.key}-${w}.ttf`);
    if (!existsSync(dest)) {
      const urls = await fetchGoogleTtfUrls(family, font.weights ?? [w]);
      const url = urls.get(w);
      /* ここで「近いウェイト」に倒さない。別ウェイトの中身が
         <key>-<w>.ttf という名前で保存され、**気づけない**取り違えになる */
      if (!url) {
        throw new Error(
          `${font.family}: ウェイト ${w} が Google Fonts に無い` +
            `（取れたのは ${[...urls.keys()].sort((a, b) => a - b).join(', ')}）`
        );
      }
      await download(url, dest, logger);
    }
    return { path: dest, label: relative(root, dest) };
  }

  if (src.fontsource) {
    const pkg = src.fontsource;
    const meta = await readFontsourceMetadata(root, pkg);
    const id = src.id ?? meta?.id ?? pkg.split('/').pop();
    const subsets = meta?.subsets ?? [];
    const subset =
      src.subset ??
      (subsets.includes('japanese') ? 'japanese' : (meta?.defSubset ?? 'latin'));
    const dir = fontsourceFilesDir(root, pkg);
    const name = fontsourceFileName({
      id,
      subset,
      weight,
      style: font.style ?? 'normal',
      variable: font.variable,
      axes: src.axes,
    });
    const path = join(dir, name);
    if (existsSync(path)) return { path, label: `${pkg}/files/${name}` };

    /* 和文の可変フォントは fontsource が chunk に割っていて 1 ファイルに戻せない。
       ここで黙って失敗させず、取るべき道を出す */
    const isChunkedJa = font.variable && subset === 'japanese';
    throw new Error(
      `${font.family}: fontsource に該当ファイルが無い\n` +
        `  探した: ${path}\n` +
        (isChunkedJa
          ? '  和文の可変フォントは fontsource 側が unicode-range で 100 個超に分割していて、\n' +
            '  1 ファイルの原本が存在しない。source を { url, file } に変えて\n' +
            '  google/fonts から素の可変 TTF を取ること。例:\n' +
            "    source: { url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/mplusu/MPLUSU%5Bwght%5D.ttf', file: 'mplus-u-var.ttf' }\n"
          : `  その package が持つ subset: ${subsets.join(', ') || '不明'}\n` +
            `  weights: ${(meta?.weights ?? []).join(', ') || '不明'}\n` +
            '  subset / weights の指定を見直すこと\n')
    );
  }

  throw new Error(
    `${font.family}: source の書き方が不正。'path' / { file } / { fontsource } / { url, file } / { google } のどれかにすること`
  );
}
