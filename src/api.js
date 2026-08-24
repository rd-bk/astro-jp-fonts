/**
 * api.js — Astro を経由せずに使うための入口。
 *
 * CLI（cli.js）と、Astro 以外のビルド（Vite / Eleventy / 素の npm script）から使う。
 */
export { buildFonts } from './build.js';
export { checkCoverage, textFromHtml } from './check.js';
export { collectChars, toCharset, DEFAULT_EXTENSIONS, globToRegExp } from './collect.js';
export { normalizeConfig, slugify } from './config.js';
export { PRESETS, DEFAULT_PRESETS, resolveBaseline, expandRanges } from './baseline.js';
export { readFontInfo } from './sfnt.js';
export { subsetWithHarfbuzz } from './engines/harfbuzz.js';
export { subsetWithFontTools, resolvePythonRunner } from './engines/fonttools.js';
