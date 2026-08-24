/**
 * 実フォントを通す結合テスト。
 * 検証用の書体は devDependencies の Fontsource（欧文の小さいもの）を使う。
 */
import assert from 'node:assert/strict';
import { readFile, mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { buildFonts } from '../src/build.js';
import { checkCoverage } from '../src/check.js';
import { readFontInfo } from '../src/sfnt.js';
import { resolvePythonRunner } from '../src/engines/fonttools.js';

const require = createRequire(import.meta.url);
const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_FONT = require.resolve(
  '@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2'
);
const VARIABLE_FONT = require.resolve(
  '@fontsource-variable/outfit/files/outfit-latin-wght-normal.woff2'
);

const quiet = { info() {}, warn() {}, error() {} };

async function makeProject(source = '<p>Hello 123</p>') {
  const root = await mkdtemp(join(tmpdir(), 'jp-fonts-build-'));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'index.astro'), source);
  return root;
}

function baseOptions(root, fonts) {
  return {
    fonts,
    include: ['src/**/*'],
    baseline: ['ascii'],
    outDir: 'public/fonts',
    cssOut: 'src/styles/fonts-generated.css',
    originalsDir: 'fonts-source',
    log: false,
  };
}

test('静的ウェイトを切り出し、CSS と manifest を書く', async () => {
  const root = await makeProject();
  const result = await buildFonts(
    baseOptions(root, [
      { family: 'Barlow Condensed', weights: [600], source: STATIC_FONT },
    ]),
    { root, logger: quiet }
  );

  assert.equal(result.faces.length, 1);
  const face = result.faces[0];
  assert.match(face.file, /^barlow-condensed-600-[0-9a-f]{8}\.woff2$/);
  assert.ok(face.bytes > 0 && face.bytes < 20 * 1024);

  const css = await readFile(join(root, 'src/styles/fonts-generated.css'), 'utf-8');
  assert.match(css, /font-family: 'Barlow Condensed';/);
  assert.match(css, /font-weight: 600;/);
  assert.match(css, /font-display: swap;/);
  assert.match(css, new RegExp(`url\\('/fonts/${face.file}'\\) format\\('woff2'\\)`));

  const manifest = JSON.parse(await readFile(join(root, 'public/fonts/manifest.json'), 'utf-8'));
  assert.equal(manifest.faces.length, 1);
  assert.equal(manifest.faces[0].file, face.file);
  assert.ok(manifest.charsetSize > 0);
  // preload を書くための引き当て表
  assert.equal(manifest.files['barlow-condensed-600'], face.file);
  assert.equal(manifest.faces[0].id, 'barlow-condensed-600');

  // 収集した文字が実際に入っている
  const info = await readFontInfo(await readFile(join(root, 'public/fonts', face.file)));
  for (const ch of 'Hello123') assert.ok(info.codepoints.has(ch.codePointAt(0)), `${ch} が無い`);
});

test('2回目はキャッシュが効いて作り直さない', async () => {
  const root = await makeProject();
  const options = baseOptions(root, [
    { family: 'Barlow Condensed', weights: [600], source: STATIC_FONT },
  ]);
  const first = await buildFonts(options, { root, logger: quiet });
  const second = await buildFonts(options, { root, logger: quiet });
  assert.equal(first.built, 1);
  assert.equal(second.built, 0);
  assert.equal(first.faces[0].file, second.faces[0].file);
});

test('文字が増えるとファイル名が変わり、古い方は消える', async () => {
  const root = await makeProject();
  const options = baseOptions(root, [
    { family: 'Barlow Condensed', weights: [600], source: STATIC_FONT },
  ]);
  const first = await buildFonts(options, { root, logger: quiet });
  // baseline に含まれない文字を足す（ASCII を足しても文字集合は変わらない）
  await writeFile(join(root, 'src', 'index.astro'), '<p>Hello 123 éüñ</p>');
  const second = await buildFonts(options, { root, logger: quiet });

  assert.notEqual(first.faces[0].file, second.faces[0].file);
  const files = await readdir(join(root, 'public/fonts'));
  assert.equal(files.includes(first.faces[0].file), false, '残骸が消えていない');
  assert.ok(files.includes(second.faces[0].file));
});

test('自分の生成物でない woff2 は巻き添えで消さない', async () => {
  const root = await makeProject();
  const options = baseOptions(root, [
    { family: 'Barlow Condensed', weights: [600], source: STATIC_FONT },
  ]);
  await buildFonts(options, { root, logger: quiet });
  await writeFile(join(root, 'public/fonts/other-vendor.woff2'), 'not a font');
  await writeFile(join(root, 'src', 'index.astro'), '<p>Hello 456</p>');
  await buildFonts(options, { root, logger: quiet });
  const files = await readdir(join(root, 'public/fonts'));
  assert.ok(files.includes('other-vendor.woff2'));
});

test('可変フォントは可変のまま保持し、weightRange を fvar から埋める', async () => {
  const root = await makeProject();
  const result = await buildFonts(
    baseOptions(root, [{ family: 'Outfit', variable: true, source: VARIABLE_FONT }]),
    { root, logger: quiet }
  );
  const face = result.faces[0];
  assert.match(face.file, /^outfit-var-[0-9a-f]{8}\.woff2$/);
  assert.equal(face.weight, '100 900');
  assert.equal(face.id, 'outfit-var');

  const info = await readFontInfo(await readFile(join(root, 'public/fonts', face.file)));
  assert.deepEqual(info.axes.map((a) => a.tag), ['wght']);

  const css = await readFile(join(root, 'src/styles/fonts-generated.css'), 'utf-8');
  assert.match(css, /font-weight: 100 900;/);
});

test('可変フォントから静的ウェイトを切り出すと fvar が消える', async () => {
  const root = await makeProject();
  const result = await buildFonts(
    baseOptions(root, [{ family: 'Outfit', weights: [700], source: VARIABLE_FONT }]),
    { root, logger: quiet }
  );
  const info = await readFontInfo(
    await readFile(join(root, 'public/fonts', result.faces[0].file))
  );
  assert.equal(info.axes.length, 0, '静的化できていない');
  assert.equal(result.faces[0].weight, 700);
});

test('静的フォントに weights を指定しても落ちない（軸が無ければ固定を諦める）', async () => {
  const root = await makeProject();
  const result = await buildFonts(
    baseOptions(root, [{ family: 'Barlow Condensed', weights: [600], source: STATIC_FONT }]),
    { root, logger: quiet }
  );
  assert.equal(result.faces[0].weight, 600);
});

test('source の {weight} がウェイトごとの原本を指す', async () => {
  const root = await makeProject();
  await mkdir(join(root, 'fonts-source'), { recursive: true });
  // 400 と 600 で別ファイルを置く（中身は同じでよい。解決されるパスを見る）
  for (const w of [400, 600]) {
    await writeFile(join(root, 'fonts-source', `bc-${w}.ttf`), await readFile(STATIC_FONT));
  }
  const result = await buildFonts(
    baseOptions(root, [
      {
        family: 'Barlow Condensed',
        weights: [400, 600],
        source: 'fonts-source/bc-{weight}.ttf',
      },
    ]),
    { root, logger: quiet }
  );
  assert.deepEqual(
    result.faces.map((f) => f.id),
    ['barlow-condensed-400', 'barlow-condensed-600']
  );
  assert.notEqual(result.faces[0].file, result.faces[1].file);
});

test('静的フォント1本を複数ウェイトに使ったら落とす', async () => {
  const root = await makeProject();
  await assert.rejects(
    () =>
      buildFonts(
        baseOptions(root, [
          { family: 'Barlow Condensed', weights: [400, 700], source: STATIC_FONT },
        ]),
        { root, logger: quiet }
      ),
    /中身が同じ face が weight 違いで並ぶ/
  );
});

test('CSS の任意プロパティ（size-adjust / unicode-range）が出る', async () => {
  const root = await makeProject();
  await buildFonts(
    baseOptions(root, [
      {
        family: 'Barlow Condensed',
        weights: [600],
        source: STATIC_FONT,
        sizeAdjust: '106.6%',
        unicodeRange: 'U+0000-00FF',
        display: 'block',
        style: 'italic',
      },
    ]),
    { root, logger: quiet }
  );
  const css = await readFile(join(root, 'src/styles/fonts-generated.css'), 'utf-8');
  assert.match(css, /size-adjust: 106\.6%;/);
  assert.match(css, /unicode-range: U\+0000-00FF;/);
  assert.match(css, /font-display: block;/);
  assert.match(css, /font-style: italic;/);
});

test('fontsource からの解決と、和文可変のときの案内', async () => {
  const root = await mkdtemp(join(tmpdir(), 'jp-fonts-src-'));
  await mkdir(join(root, 'src'), { recursive: true });
  await writeFile(join(root, 'src', 'index.astro'), '<p>Hi</p>');
  // package の node_modules を見に行かせるため root は package 自身にする
  const result = await buildFonts(
    {
      ...baseOptions(PKG_ROOT, [
        {
          family: 'Barlow Condensed',
          weights: [600],
          source: { fontsource: '@fontsource/barlow-condensed', subset: 'latin' },
        },
      ]),
      include: ['test/**/*.js'],
      outDir: join(root, 'public/fonts'),
      cssOut: join(root, 'src/styles/fonts-generated.css'),
      originalsDir: join(root, 'fonts-source'),
    },
    { root: PKG_ROOT, logger: quiet }
  );
  assert.equal(result.faces.length, 1);

  await assert.rejects(
    () =>
      buildFonts(
        {
          ...baseOptions(PKG_ROOT, [
            {
              family: 'Missing JP',
              variable: true,
              source: { fontsource: '@fontsource-variable/outfit', subset: 'japanese' },
            },
          ]),
          include: ['test/**/*.js'],
          outDir: join(root, 'public/fonts2'),
          cssOut: join(root, 'src/styles/fonts-generated2.css'),
          originalsDir: join(root, 'fonts-source'),
        },
        { root: PKG_ROOT, logger: quiet }
      ),
    /unicode-range で 100 個超に分割/
  );
});

test('カバレッジ検査: 収集漏れを失敗にし、原本にも無い字は警告に留める', async () => {
  const root = await makeProject('<p>Hello</p>');
  const options = baseOptions(root, [
    { family: 'Barlow Condensed', weights: [600], source: STATIC_FONT },
  ]);
  const built = await buildFonts(options, { root, logger: quiet });

  // 原本にはあるが収集されていない文字を1つ選ぶ
  const original = (await readFontInfo(await readFile(STATIC_FONT))).codepoints;
  const collected = new Set([...built.charset].map((c) => c.codePointAt(0)));
  const orphan = [...original].find((cp) => cp > 0xa0 && cp < 0x2000 && !collected.has(cp));
  assert.ok(orphan, '検証用の文字を選べなかった');

  await mkdir(join(root, 'dist'), { recursive: true });
  await writeFile(join(root, 'dist', 'index.html'), '<html><body><p>Hello</p></body></html>');
  const ok = await checkCoverage({ root, outDir: 'public/fonts', distDir: 'dist', logger: quiet });
  assert.equal(ok.ok, true);
  assert.equal(ok.failures.length, 0);

  await writeFile(
    join(root, 'dist', 'index.html'),
    `<html><body><p>Hello ${String.fromCodePoint(orphan)}</p></body></html>`
  );
  const ng = await checkCoverage({ root, outDir: 'public/fonts', distDir: 'dist', logger: quiet });
  assert.equal(ng.ok, false);
  assert.equal(ng.failures[0].reason, '収集漏れ');
  assert.equal(ng.failures[0].chars, String.fromCodePoint(orphan));

  // どの原本にも無い文字は警告どまり（strict で失敗にできる）
  await writeFile(join(root, 'dist', 'index.html'), '<html><body><p>Hello 日</p></body></html>');
  const warn = await checkCoverage({ root, outDir: 'public/fonts', distDir: 'dist', logger: quiet });
  assert.equal(warn.ok, true);
  assert.ok(warn.uncovered.includes('日'));
  const strict = await checkCoverage({
    root, outDir: 'public/fonts', distDir: 'dist', strict: true, logger: quiet,
  });
  assert.equal(strict.ok, false);
});

const hasPython = (() => {
  try {
    resolvePythonRunner();
    return true;
  } catch {
    return false;
  }
})();

test(
  'fonttools エンジンでも harfbuzz と同等の結果になる',
  { skip: hasPython ? false : 'fontTools が使える Python が無い' },
  async () => {
    const root = await makeProject('<p>Hello 123</p>');
    const fonts = [{ family: 'Barlow Condensed', weights: [600], source: STATIC_FONT }];
    const hb = await buildFonts(baseOptions(root, fonts), { root, logger: quiet });
    const ft = await buildFonts(
      { ...baseOptions(root, fonts), engine: 'fonttools', outDir: 'public/fonts-ft' },
      { root, logger: quiet }
    );

    const hbInfo = await readFontInfo(await readFile(join(root, 'public/fonts', hb.faces[0].file)));
    const ftInfo = await readFontInfo(
      await readFile(join(root, 'public/fonts-ft', ft.faces[0].file))
    );
    assert.deepEqual([...hbInfo.codepoints].sort(), [...ftInfo.codepoints].sort());
    const ratio = hb.faces[0].bytes / ft.faces[0].bytes;
    assert.ok(ratio > 0.9 && ratio < 1.1, `サイズ差が大きい: ${ratio}`);
  }
);

test('カバレッジ検査: skip したページは見ない', async () => {
  const root = await makeProject('<p>Hello</p>');
  await buildFonts(
    baseOptions(root, [{ family: 'Barlow Condensed', weights: [600], source: STATIC_FONT }]),
    { root, logger: quiet }
  );
  await mkdir(join(root, 'dist', 'design'), { recursive: true });
  await writeFile(join(root, 'dist', 'index.html'), '<p>Hello</p>');
  await writeFile(join(root, 'dist', 'design', 'index.html'), '<p>社内用の頁</p>');

  const all = await checkCoverage({ root, outDir: 'public/fonts', distDir: 'dist', logger: quiet });
  assert.ok(all.uncovered.includes('社'));
  const skipped = await checkCoverage({
    root, outDir: 'public/fonts', distDir: 'dist', skip: ['design/**'], logger: quiet,
  });
  assert.equal(skipped.uncovered.includes('社'), false);
});

test('ファミリごとに収集範囲を絞れる（多言語サイトで和文とハングルを分ける用）', async () => {
  const root = await makeProject('');
  await writeFile(join(root, 'src', 'a.astro'), '<p>Wolf</p>');
  await writeFile(join(root, 'src', 'b.astro'), '<p>Gym</p>');

  const built = await buildFonts(
    {
      ...baseOptions(root, [
        {
          family: 'Barlow Condensed',
          key: 'only-a',
          weights: [600],
          source: STATIC_FONT,
          include: ['src/a.astro'],
        },
        {
          family: 'Outfit Variable',
          key: 'only-b',
          variable: true,
          source: VARIABLE_FONT,
          include: ['src/b.astro'],
        },
      ]),
      baseline: [],
    },
    { root, logger: quiet }
  );

  const codepointsOf = async (face) =>
    (await readFontInfo(await readFile(join(root, 'public/fonts', face.file)))).codepoints;
  const has = (cps, ch) => cps.has(ch.codePointAt(0));

  const a = await codepointsOf(built.faces.find((f) => f.key === 'only-a'));
  const b = await codepointsOf(built.faces.find((f) => f.key === 'only-b'));

  for (const ch of 'Wolf') assert.ok(has(a, ch), `only-a に ${ch} が要る`);
  for (const ch of 'Gym') assert.ok(!has(a, ch), `only-a に ${ch} は要らない`);
  for (const ch of 'Gym') assert.ok(has(b, ch), `only-b に ${ch} が要る`);
  for (const ch of 'Wolf') assert.ok(!has(b, ch), `only-b に ${ch} は要らない`);

  // manifest には範囲の文字集合が残り、検査がそれを見る
  const manifest = JSON.parse(await readFile(join(root, 'public/fonts', 'manifest.json'), 'utf-8'));
  assert.ok(manifest.faces.every((f) => typeof f.scopedChars === 'string'));

  // 両方の語が出るページは、2 つの face の和で賄えるので通る
  await mkdir(join(root, 'dist'), { recursive: true });
  await writeFile(join(root, 'dist', 'index.html'), '<html><body><p>Wolf Gym</p></body></html>');
  const ok = await checkCoverage({ root, outDir: 'public/fonts', distDir: 'dist', logger: quiet });
  assert.equal(ok.ok, true, `失敗: ${JSON.stringify(ok.failures)}`);

  // どちらの範囲にも入れなかった文字は「どの face にも入っていない」で落ちる。
  // 範囲を絞ると face 単位の収集漏れ判定では拾えなくなるため、この判定が要る
  await writeFile(join(root, 'dist', 'index.html'), '<html><body><p>Wolf Gym Zzz</p></body></html>');
  const ng = await checkCoverage({ root, outDir: 'public/fonts', distDir: 'dist', logger: quiet });
  assert.equal(ng.ok, false);
  assert.ok(ng.undelivered.includes('Z'));
  assert.ok(ng.failures.some((f) => f.reason === 'どの face にも入っていない'));
});
