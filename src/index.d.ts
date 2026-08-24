/**
 * astro-jp-fonts の型定義。実装は JS（ビルド無し）なので手で書いている。
 */

export type PresetName =
  | 'ascii'
  | 'latin1'
  | 'kana'
  | 'kanaHalfwidth'
  | 'fullwidthDigits'
  | 'fullwidthAlpha'
  | 'punctuation'
  | 'symbols'
  | 'zwsp'
  | 'spaces';

/** ローカルの原本（プロジェクトルート相対 or 絶対パス） */
export type FileSource = string | { file: string };
/** node_modules の Fontsource を入力にする */
export interface FontsourceSource {
  fontsource: string;
  /** 既定: japanese があれば japanese、無ければ package の defSubset */
  subset?: string;
  /** metadata.json が無い package 向けの明示指定 */
  id?: string;
  /** 可変フォントの軸部分（既定 'wght'） */
  axes?: string;
}
/** 任意 URL から取得して originalsDir に置く */
export interface UrlSource {
  url: string;
  file?: string;
}
/** Google Fonts から素の TTF を取得する（静的ウェイト向け） */
export interface GoogleSource {
  google: string | true;
}

export type FontSource = FileSource | FontsourceSource | UrlSource | GoogleSource;

export interface FontDefinition {
  family: string;
  key?: string;
  source: FontSource;
  /** 可変のまま保持する。weights とは併用不可 */
  variable?: boolean;
  /** 静的に切り出すウェイト（既定 [400]） */
  weights?: number[];
  /** 可変のときの font-weight。省略時はサブセット後の fvar から入る */
  weightRange?: string;
  style?: string;
  display?: string;
  sizeAdjust?: string;
  ascentOverride?: string;
  descentOverride?: string;
  lineGapOverride?: string;
  unicodeRange?: string;
  /** 可変軸を明示的に固定する（例 { wdth: 75 }） */
  pinAxes?: Record<string, number>;
  /** TT hinting を残すか（既定 false） */
  hinting?: boolean;
  /**
   * このファミリだけの収集範囲（プロジェクト全体の include からさらに絞る）。
   * 多言語サイトで「和文は ja の文言だけ・ハングルは ko の文言だけ」と
   * 分けるためのもの。省略すると全体の文字集合を使う。
   * text() で外から足した文字はファイルに紐づかないので範囲に入らない。
   */
  include?: (string | RegExp)[];
  /** このファミリだけの除外 */
  exclude?: (string | RegExp)[];
}

export interface CheckOptions {
  distDir?: string;
  /** 検査しないページ（dist 相対の glob） */
  skip?: string[];
  /** どの原本にも字形が無い文字も失敗にする */
  strict?: boolean;
}

export interface JpFontsOptions {
  fonts: FontDefinition[];
  include?: string[];
  exclude?: (string | RegExp)[];
  extensions?: string[];
  /** ビルド時に外から文字を足す（CMS の本文など） */
  text?: () => string | string[] | Promise<string | string[]>;
  baseline?: PresetName[] | string;
  extraChars?: string;
  extraRanges?: string[];
  outDir?: string;
  publicPath?: string;
  cssOut?: string;
  originalsDir?: string;
  engine?: 'harfbuzz' | 'fonttools';
  hinting?: boolean;
  check?: boolean | CheckOptions;
  watch?: boolean;
  log?: boolean;
}

export interface BuiltFace {
  /** `<key>-<weight|var>`。manifest.json の files マップの key */
  id: string;
  key: string;
  family: string;
  file: string;
  weight: string | number;
  style: string;
  variable: boolean;
  bytes: number;
  originalPath: string;
  /** include / exclude で範囲を絞った face だけ、その範囲の文字集合が入る */
  scopedChars: string | null;
}

export interface BuildResult {
  charset: string;
  charsetSize: number;
  faces: BuiltFace[];
  files: string[];
  perFile: Map<string, Set<string>>;
  built: number;
}

export interface CheckResult {
  ok: boolean;
  pages: number;
  chars: number;
  failures: { key: string; reason: string; chars: string; file?: string }[];
  /** どの原本にも字形が無い文字（書体を選び直すしかない。既定では警告） */
  uncovered: string;
  /** 原本には在るのに、どの face のサブセットにも入っていない文字（＝豆腐。失敗） */
  undelivered: string;
  unknownOriginals: string[];
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

/** Astro integration */
export default function jpFonts(options: JpFontsOptions): {
  name: string;
  hooks: Record<string, unknown>;
};

export function buildFonts(
  options: JpFontsOptions,
  ctx?: { root?: string; logger?: Logger }
): Promise<BuildResult>;

export function checkCoverage(opts: {
  root?: string;
  outDir: string;
  distDir: string;
  skip?: string[];
  strict?: boolean;
  logger?: Logger;
}): Promise<CheckResult>;

export const PRESETS: Record<PresetName, string>;
export const DEFAULT_PRESETS: PresetName[];
