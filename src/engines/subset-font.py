#!/usr/bin/env python3
"""fontTools でフォントを文字集合に絞り、woff2 に書き出す。

入力は TTF / OTF / WOFF / WOFF2 のどれでもよい（fontsource が配る woff2 をそのまま食える）。

可変フォントの扱いは2通り:
  --pin wght=700 …  その値に instance 化して静的にする（他の軸は既定値で固定）
  --pin なし     …  **可変のまま**保持する。2ウェイト以上使う書体はこちらが軽い

harfbuzz エンジン（engines/harfbuzz.js）と出力を揃えるため、
name テーブルは ID・言語とも全保持している（OFL の著作権表示を落とさないため）。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont


def parse_pin(values: list[str]) -> dict[str, float]:
    out: dict[str, float] = {}
    for item in values or []:
        if "=" not in item:
            raise SystemExit(f"--pin は tag=value の形式にすること: {item}")
        tag, raw = item.split("=", 1)
        out[tag.strip()] = float(raw)
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--text-file", required=True)
    parser.add_argument("--pin", action="append", default=[], help="可変軸を固定する (例 wght=700)")
    parser.add_argument("--keep-hinting", action="store_true")
    args = parser.parse_args()

    text = Path(args.text_file).read_text(encoding="utf-8")
    pins = parse_pin(args.pin)

    font = TTFont(args.input)
    is_var = "fvar" in font
    if is_var and pins:
        axes = {a.axisTag: a.defaultValue for a in font["fvar"].axes}
        axes.update({k: v for k, v in pins.items() if k in axes})
        font = instantiateVariableFont(font, axes)
        is_var = False

    options = Options()
    options.flavor = "woff2"
    options.with_zopfli = False
    options.layout_features = ["*"]
    options.name_IDs = ["*"]
    options.name_languages = ["*"]
    options.name_legacy = True
    options.glyph_names = False
    options.notdef_outline = True
    options.recalc_bounds = True
    options.recalc_timestamp = False
    options.hinting = args.keep_hinting
    options.drop_tables = ["DSIG"]
    # 【重要】可変を保つときは desubroutinize を掛けない。
    # 掛けると gvar / CFF2 の対応が壊れ、ウェイトを変えたときに字形が崩れる。
    options.desubroutinize = not is_var

    subsetter = Subsetter(options=options)
    subsetter.populate(text=text)
    subsetter.subset(font)

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    # 【注意】font.flavor を明示しないと Options.flavor だけでは効かず、
    # 中身が TTF のまま .woff2 という名前で保存されてしまう
    font.flavor = "woff2"
    font.save(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
