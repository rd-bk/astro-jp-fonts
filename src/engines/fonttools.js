/**
 * fonttools エンジン — Python の fontTools を呼ぶ。
 *
 * 既定は harfbuzz エンジンで、こちらは**逃げ道**として置いている。
 * harfbuzz と fontTools で結果が食い違ったとき（OpenType feature の残り方など）に
 * engine: 'fonttools' に切り替えて比べられるようにするため。
 *
 * 実行には fontTools が動く Python が要る。次の順で探す:
 *   1. python3 で `import fontTools, brotli` が通る
 *   2. uvx があれば fonttools[woff] を都度取得
 */
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PY_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'subset-font.py');

let cachedRunner;
export function resolvePythonRunner() {
  if (cachedRunner) return cachedRunner;
  /* woff2 の読み書きには brotli も要る。fontTools だけ見て選ぶと、
     brotli の無い python3 が当たったとき途中の stack trace で落ちる */
  if (spawnSync('python3', ['-c', 'import fontTools, brotli'], { stdio: 'ignore' }).status === 0) {
    cachedRunner = { cmd: 'python3', args: [], note: 'python3 + fontTools' };
  } else if (spawnSync('uvx', ['--version'], { stdio: 'ignore' }).status === 0) {
    cachedRunner = {
      cmd: 'uvx',
      args: ['--from', 'fonttools[woff]', 'python3'],
      note: 'uvx fonttools[woff]',
    };
  } else {
    throw new Error(
      'fontTools が使える Python が見つからない。\n' +
        '  uv tool install "fonttools[woff]"（uv があればこれが速い）\n' +
        '  もしくは venv 上で python3 -m pip install "fonttools[woff]" brotli\n' +
        "  （engine: 'harfbuzz' なら Python 自体が要らない）"
    );
  }
  return cachedRunner;
}

export async function subsetWithFontTools({ inputPath, charsetPath, pinAxes, hinting = false }) {
  const runner = resolvePythonRunner();
  const dir = await mkdtemp(join(tmpdir(), 'astro-jp-fonts-'));
  const outPath = join(dir, 'out.woff2');
  try {
    const pins = Object.entries(pinAxes ?? {}).flatMap(([tag, v]) => ['--pin', `${tag}=${v}`]);
    const r = spawnSync(
      runner.cmd,
      [
        ...runner.args,
        PY_SCRIPT,
        '--input', inputPath,
        '--output', outPath,
        '--text-file', charsetPath,
        ...pins,
        ...(hinting ? ['--keep-hinting'] : []),
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] }
    );
    if (r.error) throw new Error(`Python の起動に失敗（${runner.cmd}）: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`fontTools でのサブセット化に失敗: ${inputPath}`);
    return await readFile(outPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
