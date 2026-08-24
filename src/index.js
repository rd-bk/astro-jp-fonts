/**
 * index.js — Astro integration。
 *
 * ビルドの流れに2箇所ぶら下がる:
 *   astro:config:setup … フォント生成（**Vite が CSS を解決する前**に走る必要がある。
 *                        生成した fonts-generated.css を global.css から import するため）
 *   astro:build:done   … カバレッジ検査。収集漏れがあればビルドを失敗させる
 *
 * dev では src の変更を拾って生成し直す（watch: false で切れる）。
 * 文言を足した瞬間に豆腐が出るのを防ぐため、既定で有効にしている。
 */
import { fileURLToPath } from 'node:url';
import { relative } from 'node:path';

import { buildFonts } from './build.js';
import { checkCoverage } from './check.js';
import { globToRegExp } from './collect.js';

const DEBOUNCE_MS = 200;

export default function jpFonts(options = {}) {
  let root = process.cwd();
  let resolved = null;

  return {
    name: 'astro-jp-fonts',
    hooks: {
      'astro:config:setup': async ({ config, logger }) => {
        root = fileURLToPath(config.root);
        const result = await buildFonts(options, { root, logger });
        resolved = result.config;
      },

      'astro:server:setup': ({ server, logger }) => {
        if (!resolved || resolved.watch === false) return;
        const includeRes = resolved.collect.include.map(globToRegExp);
        const excludeRes = (resolved.collect.exclude ?? []).map(globToRegExp);
        /* 自分の生成物で再生成が起きると無限ループになる。必ず外す */
        const generated = [resolved.cssOut, resolved.charsetPath];

        let timer = null;
        let running = false;
        const onChange = (file) => {
          if (generated.includes(file)) return;
          if (file.startsWith(resolved.outDir)) return;
          const rel = relative(root, file).replace(/\\/g, '/');
          if (rel.startsWith('..')) return;
          if (!includeRes.some((re) => re.test(rel))) return;
          if (excludeRes.some((re) => re.test(rel))) return;

          clearTimeout(timer);
          timer = setTimeout(async () => {
            if (running) return;
            running = true;
            try {
              await buildFonts(options, { root, logger });
            } catch (err) {
              logger.error(`フォントの再生成に失敗: ${err.message}`);
            } finally {
              running = false;
            }
          }, DEBOUNCE_MS);
        };

        for (const event of ['add', 'change', 'unlink']) server.watcher.on(event, onChange);
      },

      'astro:build:done': async ({ dir, logger }) => {
        if (!resolved?.check?.enabled) return;
        const result = await checkCoverage({
          root,
          outDir: resolved.outDir,
          distDir: fileURLToPath(dir),
          skip: resolved.check.skip,
          strict: resolved.check.strict,
          logger,
        });
        if (!result.ok) {
          throw new Error(
            'フォントのカバレッジ検査に失敗した（配るフォントに無い文字が dist にある）。' +
              'このまま公開すると豆腐が出る'
          );
        }
      },
    },
  };
}

export { buildFonts } from './build.js';
export { checkCoverage } from './check.js';
export { PRESETS, DEFAULT_PRESETS } from './baseline.js';
