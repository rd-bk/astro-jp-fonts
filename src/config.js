/**
 * config.js — 受け取ったオプションを正規化し、書き方の誤りをここで落とす。
 *
 * 設定ミスは「豆腐が出る」「サイズが戻る」という**目で気づきにくい**壊れ方をする。
 * 実行時に静かに変な既定値へ倒れるより、ここで止めた方が安い。
 */
import { isAbsolute, join, resolve } from 'node:path';

/** 'M PLUS U Variable' → 'm-plus-u-variable' */
export function slugify(name) {
  return String(name)
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

const abs = (root, p) => (isAbsolute(p) ? p : resolve(root, p));

/** glob / RegExp の配列であることを確かめる。undefined はそのまま通す */
function normalizeGlobs(value, label) {
  if (value == null) return null;
  if (!Array.isArray(value)) throw new Error(`${label} は glob の配列にすること`);
  for (const v of value) {
    if (typeof v !== 'string' && !(v instanceof RegExp)) {
      throw new Error(`${label} の要素は文字列か RegExp にすること`);
    }
  }
  return value;
}

export function normalizeConfig(options = {}, { root = process.cwd() } = {}) {
  const {
    fonts,
    outDir = 'public/fonts',
    publicPath = '/fonts',
    cssOut = 'src/styles/fonts-generated.css',
    originalsDir = 'fonts-source',
    engine = 'harfbuzz',
    hinting = false,
    baseline,
    extraChars = '',
    extraRanges = [],
    include,
    exclude = [],
    extensions,
    text,
    check = true,
    watch = true,
    log = true,
  } = options;

  if (!Array.isArray(fonts) || fonts.length === 0) {
    throw new Error('fonts を1つ以上指定すること');
  }
  if (engine !== 'harfbuzz' && engine !== 'fonttools') {
    throw new Error(`engine は 'harfbuzz' か 'fonttools'（渡されたのは ${engine}）`);
  }

  const seenKeys = new Set();
  const normalizedFonts = fonts.map((font, i) => {
    if (!font?.family) throw new Error(`fonts[${i}]: family は必須`);
    if (!font.source) throw new Error(`${font.family}: source は必須`);
    const key = font.key ?? slugify(font.family);
    if (seenKeys.has(key)) {
      throw new Error(`key が重複している: ${key}（family ごとに一意な key を付けること）`);
    }
    seenKeys.add(key);

    const variable = Boolean(font.variable);
    const weights = variable ? null : (font.weights ?? [400]).map(Number);
    if (!variable && weights.some((w) => !Number.isFinite(w))) {
      throw new Error(`${font.family}: weights は数値の配列にすること`);
    }
    if (variable && font.weights) {
      throw new Error(
        `${font.family}: variable と weights は同時に指定できない。` +
          '可変のまま配るなら weightRange を、静的に切り出すなら variable を外して weights を使う'
      );
    }

    return {
      key,
      family: font.family,
      source: font.source,
      variable,
      weights,
      /** 可変で配るときの font-weight。省略時はサブセット後の fvar から自動で入れる */
      weightRange: font.weightRange ?? null,
      style: font.style ?? 'normal',
      display: font.display ?? 'swap',
      sizeAdjust: font.sizeAdjust ?? null,
      ascentOverride: font.ascentOverride ?? null,
      descentOverride: font.descentOverride ?? null,
      lineGapOverride: font.lineGapOverride ?? null,
      unicodeRange: font.unicodeRange ?? null,
      /** 可変軸を固定して静的化するときの軸値（既定は wght をそのウェイトに） */
      pinAxes: font.pinAxes ?? null,
      hinting: font.hinting ?? hinting,
      /* このファミリだけの収集範囲。多言語サイトで「和文は ja の文言だけ・
         ハングルは ko の文言だけ」と分けるためのもの。省略するとプロジェクト
         全体の文字集合を使う（従来どおり）。
         走査対象そのものは全体の include / exclude で決まり、ここはそこから
         さらに絞り込む。text() で外から足した文字はファイルに紐づかないので
         スコープ付きファミリーには入らない */
      include: normalizeGlobs(font.include, `${font.family}: include`),
      exclude: normalizeGlobs(font.exclude, `${font.family}: exclude`),
    };
  });

  const checkOptions =
    check === false
      ? { enabled: false }
      : {
          enabled: true,
          distDir: abs(root, check?.distDir ?? 'dist'),
          skip: check?.skip ?? [],
          /** 元フォントにも字形が無い文字を「警告」ではなく「失敗」にする */
          strict: check?.strict ?? false,
        };

  return {
    root,
    outDir: abs(root, outDir),
    publicPath: publicPath.replace(/\/$/, ''),
    cssOut: abs(root, cssOut),
    originalsDir: abs(root, originalsDir),
    charsetPath: join(abs(root, originalsDir), '.subset-chars.txt'),
    engine,
    fonts: normalizedFonts,
    collect: {
      root,
      include: include ?? ['src/**/*'],
      exclude,
      extensions,
      text,
    },
    baseline,
    extraChars,
    extraRanges,
    check: checkOptions,
    watch,
    log,
  };
}
