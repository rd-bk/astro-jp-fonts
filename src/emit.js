/**
 * emit.js — @font-face の CSS と manifest.json を書き出す。
 *
 * CSS は**生成物**なので手で編集しない前提。先頭にその旨を書いておく。
 * manifest.json は カバレッジ検査（check.js）が読む。face と原本の対応表なので、
 * ここが実体とズレると検査が素通りする。
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, relative } from 'node:path';

export const MANIFEST_NAME = 'manifest.json';

function faceBlock(face, publicPath) {
  const lines = [
    '@font-face {',
    `  font-family: '${face.family}';`,
    `  font-style: ${face.style};`,
    `  font-weight: ${face.weight};`,
    `  font-display: ${face.display};`,
  ];
  if (face.sizeAdjust) lines.push(`  size-adjust: ${face.sizeAdjust};`);
  if (face.ascentOverride) lines.push(`  ascent-override: ${face.ascentOverride};`);
  if (face.descentOverride) lines.push(`  descent-override: ${face.descentOverride};`);
  if (face.lineGapOverride) lines.push(`  line-gap-override: ${face.lineGapOverride};`);
  if (face.unicodeRange) lines.push(`  unicode-range: ${face.unicodeRange};`);
  lines.push(`  src: url('${publicPath}/${face.file}') format('woff2');`, '}');
  return lines.join('\n');
}

export async function writeCss(cssPath, faces, { publicPath, charsetSize }) {
  const css =
    '/* astro-jp-fonts が生成。手で編集しない（次のビルドで消える） */\n' +
    `/* 文字集合 ${charsetSize} 字 / ${faces.length} face */\n\n` +
    faces.map((f) => faceBlock(f, publicPath)).join('\n\n') +
    '\n';
  await mkdir(dirname(cssPath), { recursive: true });
  await writeFile(cssPath, css, 'utf-8');
  return css;
}

export async function writeManifest(outDir, faces, { root, publicPath, charsetSize }) {
  const manifest = {
    generator: 'astro-jp-fonts',
    publicPath,
    charsetSize,
    /* preload link を書くための引き当て表。
       `<key>-<weight|var>` → 実ファイル名。出力名の頭と同じ形にしてある。
       これが無いと利用側が faces を毎回 map に畳む羽目になる */
    files: Object.fromEntries(faces.map((f) => [f.id, f.file])),
    faces: faces.map((f) => ({
      id: f.id,
      key: f.key,
      family: f.family,
      file: f.file,
      weight: String(f.weight),
      style: f.style,
      variable: f.variable,
      bytes: f.bytes,
      /* 検査で「元フォントには字形があるのに入っていない = 収集漏れ」を
         判定するために原本のパスを残す。相対で持つと CI でも解決できる */
      original: relative(root, f.originalPath).replace(/\\/g, '/'),
      /* 収集範囲を絞った face だけ、その範囲の文字集合を残す。
         検査はこれを見て「載せないと決めた文字」を収集漏れから除く */
      ...(f.scopedChars ? { scopedChars: f.scopedChars } : {}),
    })),
  };
  await mkdir(outDir, { recursive: true });
  await writeFile(`${outDir}/${MANIFEST_NAME}`, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
  return manifest;
}
