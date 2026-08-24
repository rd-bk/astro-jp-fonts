/**
 * sfnt.js — フォントから「持っている文字」と可変軸だけを読む最小のリーダ。
 *
 * カバレッジ検査（check.js）に必要なのは cmap と fvar だけなので、
 * fontkit のような汎用パーサを積まずに自前で読む。依存を減らすためで、
 * ここが増えるようなら fontkit に置き換えてよい。
 *
 * 対応する cmap subtable は 0 / 4 / 6 / 12。Unicode を持つ書体は
 * このどれかに必ず入っている（サブセット化後は 4 か 12 になる）。
 */
import * as fontverter from 'fontverter';

/** @param {Buffer|Uint8Array} input TTF/OTF/WOFF/WOFF2 */
export async function readFontInfo(input) {
  const buf = Buffer.from(await fontverter.convert(input, 'truetype'));
  const tables = readTableDirectory(buf);
  return {
    codepoints: tables.cmap ? readCmap(buf, tables.cmap.offset) : new Set(),
    axes: tables.fvar ? readFvarAxes(buf, tables.fvar.offset) : [],
    unitsPerEm: tables.head ? buf.readUInt16BE(tables.head.offset + 18) : null,
  };
}

function readTableDirectory(buf) {
  const tag = buf.readUInt32BE(0);
  /* ttcf（コレクション）は先頭フォントの table directory へ飛ぶ */
  const base = tag === 0x74746366 ? buf.readUInt32BE(12) : 0;
  const numTables = buf.readUInt16BE(base + 4);
  const tables = {};
  for (let i = 0; i < numTables; i++) {
    const rec = base + 12 + i * 16;
    if (rec + 16 > buf.length) break;
    tables[buf.toString('latin1', rec, rec + 4).trim()] = {
      offset: buf.readUInt32BE(rec + 8),
      length: buf.readUInt32BE(rec + 12),
    };
  }
  return tables;
}

function readFvarAxes(buf, off) {
  const axesArrayOffset = buf.readUInt16BE(off + 4);
  const axisCount = buf.readUInt16BE(off + 8);
  const axisSize = buf.readUInt16BE(off + 10);
  const axes = [];
  for (let i = 0; i < axisCount; i++) {
    const a = off + axesArrayOffset + i * axisSize;
    axes.push({
      tag: buf.toString('latin1', a, a + 4),
      min: buf.readInt32BE(a + 4) / 65536,
      default: buf.readInt32BE(a + 8) / 65536,
      max: buf.readInt32BE(a + 12) / 65536,
    });
  }
  return axes;
}

function readCmap(buf, cmapOff) {
  const numTables = buf.readUInt16BE(cmapOff + 2);
  const found = new Set();
  for (let i = 0; i < numTables; i++) {
    const rec = cmapOff + 4 + i * 8;
    const platformId = buf.readUInt16BE(rec);
    const encodingId = buf.readUInt16BE(rec + 2);
    const isUnicode =
      platformId === 0 || (platformId === 3 && (encodingId === 1 || encodingId === 10));
    if (!isUnicode) continue;
    readSubtable(buf, cmapOff + buf.readUInt32BE(rec + 4), found);
  }
  return found;
}

function readSubtable(buf, off, out) {
  const format = buf.readUInt16BE(off);
  if (format === 0) {
    for (let c = 0; c < 256; c++) if (buf.readUInt8(off + 6 + c) !== 0) out.add(c);
  } else if (format === 4) {
    const segCount = buf.readUInt16BE(off + 6) / 2;
    const ends = off + 14;
    const starts = ends + segCount * 2 + 2;
    const deltas = starts + segCount * 2;
    const rangeOffsets = deltas + segCount * 2;
    for (let s = 0; s < segCount; s++) {
      const end = buf.readUInt16BE(ends + s * 2);
      const start = buf.readUInt16BE(starts + s * 2);
      /* format 4 は末尾に start=end=U+FFFF の番兵セグメントを必ず持つ。
         非文字なので本文に出ることはなく、数えると fontkit 等と1字ずれる。落とす */
      if (start > end || start === 0xffff) continue;
      const delta = buf.readInt16BE(deltas + s * 2);
      const rangeOffset = buf.readUInt16BE(rangeOffsets + s * 2);
      for (let c = start; c <= end; c++) {
        let gid;
        if (rangeOffset === 0) {
          gid = (c + delta) & 0xffff;
        } else {
          /* 仕様どおり idRangeOffset は**自分自身の位置**からの相対 */
          const gi = rangeOffsets + s * 2 + rangeOffset + (c - start) * 2;
          if (gi + 2 > buf.length) continue;
          gid = buf.readUInt16BE(gi);
          if (gid !== 0) gid = (gid + delta) & 0xffff;
        }
        if (gid !== 0) out.add(c);
      }
    }
  } else if (format === 6) {
    const first = buf.readUInt16BE(off + 6);
    const count = buf.readUInt16BE(off + 8);
    for (let i = 0; i < count; i++) if (buf.readUInt16BE(off + 10 + i * 2) !== 0) out.add(first + i);
  } else if (format === 12) {
    const nGroups = buf.readUInt32BE(off + 12);
    for (let g = 0; g < nGroups; g++) {
      const rec = off + 16 + g * 12;
      const start = buf.readUInt32BE(rec);
      const end = buf.readUInt32BE(rec + 4);
      const startGid = buf.readUInt32BE(rec + 8);
      for (let c = start; c <= end && c - start < 0x110000; c++) {
        if (startGid + (c - start) !== 0) out.add(c);
      }
    }
  }
  /* 13（多対一）・14（異体字）は本文カバレッジの判定に要らないので読まない */
}
