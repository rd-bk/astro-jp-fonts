/**
 * harfbuzz エンジン — hb-subset の wasm を直接叩いてサブセット化する。
 *
 * npm の `subset-font` を使わず自前で glue を書いているのは、**フラグを触るため**。
 * subset-font は hinting の破棄を外に出しておらず、TT hinting を持つ書体で
 * 出力が 6 割膨らむ（実測: Barlow Condensed 600 が 9.6KB → 15.3KB）。
 * ここで NO_HINTING を立てると fontTools 版と同じ大きさに収まる。
 *
 * fontTools 版（engines/fonttools.js）と出力を揃えるため、次を明示的に合わせている:
 *   - layout feature は全保持（fontTools の layout_features=["*"]）
 *   - name テーブルは **ID・言語とも全保持**。OFL の著作権表示 (ID 0/7/13/14) を
 *     落とさないため。harfbuzz の既定は ID 0-6 のみで、ライセンス文が消える
 *   - .notdef の輪郭を残す（notdef_outline=True 相当）
 *   - hinting は捨てる（hinting=False 相当）
 *   - 静的化するときだけ desubroutinize する。可変のまま残すときに掛けると
 *     gvar / CFF2 の対応が壊れる
 */
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as fontverter from 'fontverter';

/** hb_subset_flags_t（hb-subset.h の順番どおり） */
const FLAGS = {
  NO_HINTING: 0x0001,
  RETAIN_GIDS: 0x0002,
  DESUBROUTINIZE: 0x0004,
  NAME_LEGACY: 0x0008,
  SET_OVERLAPS_FLAG: 0x0010,
  PASSTHROUGH_UNRECOGNIZED: 0x0020,
  NOTDEF_OUTLINE: 0x0040,
  GLYPH_NAMES: 0x0080,
  NO_PRUNE_UNICODE_RANGES: 0x0100,
  NO_LAYOUT_CLOSURE: 0x0200,
};

/** hb_subset_sets_t */
const SETS = { NAME_ID: 4, NAME_LANG_ID: 5, LAYOUT_FEATURE_TAG: 6 };

const HB_MEMORY_MODE_WRITABLE = 2;

/** 'wght' → 0x77676874 */
function hbTag(tag) {
  return [...tag].reduce((a, ch) => (a << 8) + ch.charCodeAt(0), 0);
}

/**
 * harfbuzzjs が置いている wasm を探す。
 * 1.x は dist/harfbuzz-subset.wasm、0.10.x は パッケージ直下の hb-subset.wasm。
 * どちらも package.json の exports には載っていないので、
 * エントリポイントを解決してから隣のファイルを見に行く。
 */
function locateWasm() {
  const entry = fileURLToPath(import.meta.resolve('harfbuzzjs'));
  const dir = dirname(entry);
  const candidates = [
    join(dir, 'harfbuzz-subset.wasm'),
    join(dir, 'hb-subset.wasm'),
    join(dir, '..', 'hb-subset.wasm'),
    join(dir, '..', 'dist', 'harfbuzz-subset.wasm'),
  ];
  const found = candidates.find((p) => existsSync(p));
  if (!found) {
    throw new Error(
      `harfbuzzjs の subset wasm が見つからない。探した場所:\n  ${candidates.join('\n  ')}\n` +
        'harfbuzzjs のバージョンを確認すること（^1.6.0 で確認済み）'
    );
  }
  return found;
}

let hbPromise;
function loadHarfbuzz() {
  hbPromise ??= (async () => {
    const { instance } = await WebAssembly.instantiate(await readFile(locateWasm()));
    const hb = instance.exports;
    /* emscripten の STANDALONE_WASM ビルドは _initialize を呼ばないと
       静的初期化子が走らない。0.10.x には無いので有無で分ける */
    hb._initialize?.();
    return hb;
  })();
  return hbPromise;
}

/**
 * @param {Buffer|Uint8Array} input   TTF / OTF / WOFF / WOFF2
 * @param {string} text               残す文字
 * @param {object} opts
 * @param {Record<string, number>} [opts.pinAxes]  可変軸を固定する（例 { wght: 700 }）。
 *                                                 指定すると**残りの軸も既定値で固定**され静的になる
 * @param {boolean} [opts.hinting=false]           TT hinting を残すか
 * @param {'woff2'|'truetype'} [opts.targetFormat='woff2']
 * @returns {Promise<Buffer>}
 */
export async function subsetWithHarfbuzz(input, text, { pinAxes, hinting = false, targetFormat = 'woff2' } = {}) {
  const hb = await loadHarfbuzz();
  const sfnt = await fontverter.convert(input, 'truetype');
  const makeStatic = pinAxes && Object.keys(pinAxes).length > 0;

  const fontPtr = hb.malloc(sfnt.byteLength);
  /* malloc で memory が伸びると ArrayBuffer が detach される。
     **毎回取り直す**こと（使い回すと大きいフォントで無言で壊れる） */
  new Uint8Array(hb.memory.buffer).set(new Uint8Array(sfnt), fontPtr);

  const blob = hb.hb_blob_create(fontPtr, sfnt.byteLength, HB_MEMORY_MODE_WRITABLE, 0, 0);
  const face = hb.hb_face_create(blob, 0);
  hb.hb_blob_destroy(blob);

  const inputHandle = hb.hb_subset_input_create_or_fail();
  if (inputHandle === 0) {
    hb.hb_face_destroy(face);
    hb.free(fontPtr);
    throw new Error('hb_subset_input_create_or_fail が 0 を返した');
  }

  try {
    /* 「全部残す」は set を空にして反転させる（--font-features=* 等と同じ） */
    for (const which of [SETS.LAYOUT_FEATURE_TAG, SETS.NAME_ID, SETS.NAME_LANG_ID]) {
      const set = hb.hb_subset_input_set(inputHandle, which);
      hb.hb_set_clear(set);
      hb.hb_set_invert(set);
    }

    const unicodes = hb.hb_subset_input_unicode_set(inputHandle);
    for (const ch of text) hb.hb_set_add(unicodes, ch.codePointAt(0));

    let flags = hb.hb_subset_input_get_flags(inputHandle) | FLAGS.NOTDEF_OUTLINE | FLAGS.NAME_LEGACY;
    if (!hinting) flags |= FLAGS.NO_HINTING;
    if (makeStatic) flags |= FLAGS.DESUBROUTINIZE;
    hb.hb_subset_input_set_flags(inputHandle, flags);

    if (makeStatic) {
      /* 先に全軸を既定値で固定してから、指定された軸を上書きする。
         **順序が逆だと pin_all_axes_to_default が指定値を潰す。** */
      hb.hb_subset_input_pin_all_axes_to_default(inputHandle, face);
      for (const [axis, value] of Object.entries(pinAxes)) {
        if (!hb.hb_subset_input_pin_axis_location(inputHandle, face, hbTag(axis), value)) {
          /* 原本が可変かどうかは読んでみるまで分からない。呼び出し側が
             「固定なしでやり直す」判断をできるよう、種類の分かるエラーにする */
          const err = new Error(`可変軸 ${axis} を ${value} に固定できない（この書体に ${axis} 軸が無い）`);
          err.code = 'AXIS_NOT_FOUND';
          err.axis = axis;
          throw err;
        }
      }
    }

    const result = hb.hb_subset_or_fail(face, inputHandle);
    if (result === 0) throw new Error('hb_subset_or_fail が 0 を返した（入力フォントが壊れている可能性）');

    let out;
    try {
      const outBlob = hb.hb_face_reference_blob(result);
      const offset = hb.hb_blob_get_data(outBlob, 0);
      const length = hb.hb_blob_get_length(outBlob);
      out = Buffer.from(new Uint8Array(hb.memory.buffer).subarray(offset, offset + length));
      hb.hb_blob_destroy(outBlob);
    } finally {
      hb.hb_face_destroy(result);
    }

    return targetFormat === 'truetype' ? out : await fontverter.convert(out, 'woff2');
  } finally {
    hb.hb_subset_input_destroy(inputHandle);
    hb.hb_face_destroy(face);
    hb.free(fontPtr);
  }
}
