/**
 * baseline.js — 本文に出てこなくても常に入れておく文字。
 *
 * かな全域を常に入れるのは、**文言を少し直しただけで豆腐が出る**のを防ぐため。
 * かなは全部でも 200 字ほどで、漢字と違って費用がほぼ無い。
 * 逆に漢字を widely 入れると削減効果がほぼ消える（README の実測表）。
 */

const range = (from, to) => {
  let s = '';
  for (let cp = from; cp <= to; cp++) s += String.fromCodePoint(cp);
  return s;
};

/** 使えるプリセット。`baseline` に名前で並べる */
export const PRESETS = {
  /** 半角の印字可能 ASCII */
  ascii: range(0x20, 0x7e),
  /** Latin-1 の記号・アクセント付き（欧文書体を混ぜるときに要る） */
  latin1: range(0x00a0, 0x00ff),
  /** ひらがな + カタカナ全域 */
  kana: range(0x3041, 0x309f) + range(0x30a1, 0x30ff),
  /** 半角カナ */
  kanaHalfwidth: range(0xff61, 0xff9f),
  /** 全角数字。和文では日常的に出るので既定に入れている */
  fullwidthDigits: range(0xff10, 0xff19),
  /** 全角英字（数字は fullwidthDigits） */
  fullwidthAlpha: range(0xff21, 0xff3a) + range(0xff41, 0xff5a),
  /**
   * 和文の約物（句読点・各種括弧・中黒・長音・ダッシュ類）。
   * ダッシュは見た目が似ていて**取り違えても気づけない**ので
   * ‐ ‑ – — ― をまとめて入れておく。1字ずつ豆腐を踏むより安い
   */
  punctuation:
    '、。，．・：；？！゛゜´｀¨＾￣＿ヽヾゝゞ〃仝々〆〇ー‐‑–—―／＼〜～‖｜…‥‘’“”（）〔〕［］｛｝〈〉《》「」『』【】',
  /** よく出る記号（単位・通貨・囲み・矢印・数学記号） */
  symbols:
    '＋－±×÷＝≠＜＞≦≧∞∴♂♀°′″℃￥＄￠￡％＃＆＊＠§☆★○●◎◇◆□■△▲▽▼※〒〓©®™†‡¶✓✕≒' +
    '←→↑↓↔⇒⇔⟵⟶',
  /** budoux / wrapJa 等が**実行時に**挿し込む幅ゼロスペース。
      ソースに literal で出てこないので、明示しないと収集から漏れる */
  zwsp: '​',
  /** 改行を許さない結合子・全角スペース */
  spaces: ' ⁠　',
};

/** 既定のプリセット構成 */
export const DEFAULT_PRESETS = [
  'ascii',
  'kana',
  'fullwidthDigits',
  'punctuation',
  'symbols',
  'zwsp',
  'spaces',
];

/**
 * "U+3042" / "U+4E00-4E10" / "U+3000-303F,U+FF01-FF60" を文字列へ展開する。
 * @param {string|string[]} spec
 */
export function expandRanges(spec) {
  const tokens = (Array.isArray(spec) ? spec : String(spec).split(',')).flatMap((t) =>
    String(t).split(',')
  );
  let out = '';
  for (const raw of tokens) {
    const token = raw.trim().replace(/^[uU]\+/, '');
    if (!token) continue;
    const [a, b] = token.split('-');
    const from = parseInt(a, 16);
    const to = b === undefined ? from : parseInt(b, 16);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) {
      throw new Error(`unicode range の書式が不正: ${raw}（例: U+3042 / U+4E00-4E10）`);
    }
    if (to - from > 0x20000) throw new Error(`unicode range が広すぎる: ${raw}`);
    out += range(from, to);
  }
  return out;
}

/**
 * @param {string[]|string} baseline プリセット名の配列。文字列を直接渡してもよい
 */
export function resolveBaseline(baseline = DEFAULT_PRESETS) {
  if (typeof baseline === 'string' && !(baseline in PRESETS)) return baseline;
  const names = Array.isArray(baseline) ? baseline : [baseline];
  return names
    .map((name) => {
      const preset = PRESETS[name];
      if (preset === undefined) {
        throw new Error(
          `baseline のプリセット名が不正: ${name}（使えるのは ${Object.keys(PRESETS).join(', ')}）`
        );
      }
      return preset;
    })
    .join('');
}
