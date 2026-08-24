#!/usr/bin/env node
/**
 * cli.js — Astro を使わないプロジェクト、および手動実行用。
 *
 *   astro-jp-fonts build            フォントを生成する
 *   astro-jp-fonts check            dist を検査する（収集漏れがあれば exit 1）
 *   astro-jp-fonts why <文字>       その文字がどのファイル由来かを出す（文字集合が膨れた時用）
 *
 * 設定は jp-fonts.config.mjs（既定）から default export を読む。
 * Astro を使っているなら astro.config.mjs に integration として書けばよく、CLI は要らない。
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { buildFonts } from './build.js';
import { checkCoverage } from './check.js';
import { collectChars } from './collect.js';
import { normalizeConfig } from './config.js';

const CONFIG_CANDIDATES = [
  'jp-fonts.config.mjs',
  'jp-fonts.config.js',
  'jp-fonts.config.json',
  '.jp-fonts.json',
];

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=');
      args[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true);
    } else {
      args._.push(a);
    }
  }
  return args;
}

async function loadConfig(root, explicit) {
  const path = explicit
    ? resolve(root, explicit)
    : CONFIG_CANDIDATES.map((c) => resolve(root, c)).find((p) => existsSync(p));
  if (!path || !existsSync(path)) {
    throw new Error(
      `設定ファイルが無い。${CONFIG_CANDIDATES.join(' / ')} のいずれかを置くか --config で指定すること`
    );
  }
  if (path.endsWith('.json')) {
    const { readFile } = await import('node:fs/promises');
    return JSON.parse(await readFile(path, 'utf-8'));
  }
  const mod = await import(pathToFileURL(path).href);
  const value = mod.default ?? mod.config;
  return typeof value === 'function' ? await value() : value;
}

const HELP = `astro-jp-fonts — 和文サイト向けのビルド時フォントサブセット化

  astro-jp-fonts build [--config <path>] [--root <path>]
  astro-jp-fonts check [--config <path>] [--root <path>] [--dist <path>] [--strict]
  astro-jp-fonts why <文字> [--config <path>]
`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0] ?? 'build';
  const root = resolve(args.root ?? process.cwd());

  if (command === 'help' || args.help) {
    console.log(HELP);
    return 0;
  }

  const options = await loadConfig(root, args.config);

  if (command === 'build') {
    await buildFonts(options, { root });
    return 0;
  }

  if (command === 'check') {
    const config = normalizeConfig(options, { root });
    if (!config.check.enabled && !args.dist) {
      console.log('check: false なので検査しない');
      return 0;
    }
    const result = await checkCoverage({
      root,
      outDir: config.outDir,
      distDir: args.dist ?? config.check.distDir ?? 'dist',
      skip: config.check.skip ?? [],
      strict: args.strict ? true : config.check.strict,
    });
    return result.ok ? 0 : 1;
  }

  if (command === 'why') {
    const target = args._[1];
    if (!target) throw new Error('調べたい文字を渡すこと: astro-jp-fonts why 叫');
    const config = normalizeConfig(options, { root });
    const { perFile } = await collectChars(config.collect);
    const hits = [...perFile.entries()].filter(([, set]) => [...target].every((ch) => set.has(ch)));
    if (hits.length === 0) {
      console.log(`「${target}」は収集対象のどのファイルにも無い（baseline か extraChars で足す）`);
      return 1;
    }
    console.log(`「${target}」を含むファイル ${hits.length} 件:`);
    for (const [file] of hits) console.log(`  ${file}`);
    return 0;
  }

  console.error(`知らないコマンド: ${command}\n\n${HELP}`);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`失敗: ${err.message}`);
    if (process.env.DEBUG) console.error(err);
    process.exit(1);
  });
