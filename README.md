# astro-jp-fonts

和文サイト向けの**ビルド時フォントサブセット化**。ソースに実在する文字だけを残した woff2 を作り、
`@font-face` の CSS を生成する。Astro の integration として使うほか、CLI でも動く。

実測で **1.3MB → 96KB（93% 削減）**。和文フォントは1ウェイトで 1〜6MB あり、
そのままでは配れない。unicode-range 分割（Fontsource 等）は「欠けない」代わりに
1ページで数百 KB を落とし続けるが、サイトの文字が確定しているなら**実際に使う字だけ**でよい。

- Python も pip も要らない（harfbuzz の wasm を使う）
- 可変フォントを**可変のまま**保持できる。2ウェイト以上使う書体はこの方が軽い
- ビルド後に **dist の全文字を突き合わせて検査**し、豆腐が出るなら失敗させる

## 使ってよい場面 / いけない場面

**サブセット化はコンテンツがビルド時に確定している場合だけ安全。**
無い字は豆腐（□）になり、しかも目視では気づきにくい。

| | 可否 |
|---|---|
| リポジトリ内の Markdown / Content Collections | OK |
| ビルド時に fetch する headless CMS（webhook で再ビルド） | OK。`text` オプションで本文を渡す |
| **ブラウザから実行時に fetch して描画する** | **NG** |
| **ユーザー投稿・検索フォームの入力の反映** | **NG** |

NG のケースでは Fontsource 等の unicode-range 分割配信に戻すこと。

## インストール

```sh
npm i github:rd-bk/astro-jp-fonts#v0.1.0
```

Node 22.12 以上。

**npm 12 以降は git 依存が既定で禁止**（`allow-git=none`）なので、
そのままだと `EALLOWGIT` で撥ねられる。プロジェクトの `.npmrc` に次を置く。

```ini
; この package.json に直接書いた git 依存だけを許す（依存の依存は許さない）
allow-git=root
```

CI の `npm ci` はこの `.npmrc` だけで通る。npm 11 以下では未知の設定として無視されるだけ。

ただし **`.npmrc` だけでは「追加」と「更新」ができない**。
`npm i <git spec>` の時点では package.json の記述がまだ古く、npm が
「root 由来の git 依存」と見なせずに撥ねるため。その1回だけ CLI で明示する。

```sh
npm i github:rd-bk/astro-jp-fonts#v0.1.1 --allow-git=all
```

## 使い方（Astro）

```js
// astro.config.mjs
import { defineConfig } from 'astro/config';
import jpFonts from 'astro-jp-fonts';

export default defineConfig({
  integrations: [
    jpFonts({
      fonts: [
        // 可変のまま1ファイルで全ウェイトを賄う
        {
          family: 'M PLUS U Variable',
          key: 'm-plus-u',
          variable: true,
          weightRange: '100 900',
          source: {
            url: 'https://raw.githubusercontent.com/google/fonts/main/ofl/mplusu/MPLUSU%5Bwght%5D.ttf',
            file: 'mplus-u-var.ttf',
          },
        },
        // 必要なウェイトだけ静的に切り出す
        {
          family: 'LINE Seed JP',
          weights: [700, 800],
          source: { fontsource: '@fontsource/line-seed-jp', subset: 'japanese' },
        },
      ],
      // 収集対象から外す（社内向けページなど、本番の読者に払わせたくないもの）
      exclude: ['src/pages/design.astro'],
    }),
  ],
});
```

生成された CSS を読み込む。

```css
/* src/styles/global.css */
@import './fonts-generated.css';   /* 生成物。手で編集しない */
```

`.gitignore` に生成物を入れておく。

```
/fonts-source/
/public/fonts/
/src/styles/fonts-generated.css
```

これだけで `astro dev` / `astro build` の両方でフォントが生成され、
ビルド後にカバレッジ検査が走る。dev では `src` の変更を拾って作り直す。

## 使い方（CLI・Astro 以外）

`jp-fonts.config.mjs` に同じオプションを default export して:

```sh
npx astro-jp-fonts build      # 生成
npx astro-jp-fonts check      # dist を検査（収集漏れがあれば exit 1）
npx astro-jp-fonts why 叫     # その文字がどのファイル由来か（文字集合が膨れた時に使う）
```

## オプション

| | 既定 | 説明 |
|---|---|---|
| `fonts` | 必須 | 下表参照 |
| `include` | `['src/**/*']` | 文字を集める glob（プロジェクトルート相対） |
| `exclude` | `[]` | 除外する glob / RegExp |
| `extensions` | astro, ts, js, md, json, … | 走査する拡張子 |
| `text` | — | ビルド時に外から文字を足す関数。CMS の本文はここで渡す |
| `baseline` | `['ascii','kana','fullwidthDigits','punctuation','symbols','zwsp','spaces']` | 常に含めるプリセット |
| `extraChars` | `''` | 常に含める文字を直接指定 |
| `extraRanges` | `[]` | `['U+2460-24FF']` 形式で範囲指定 |
| `outDir` | `public/fonts` | woff2 と manifest.json の出力先 |
| `publicPath` | `/fonts` | CSS に書く URL の前置き |
| `cssOut` | `src/styles/fonts-generated.css` | 生成する `@font-face` |
| `originalsDir` | `fonts-source` | 取得した原本の置き場（**public の外**にすること） |
| `engine` | `'harfbuzz'` | `'fonttools'` にすると Python 経由になる |
| `check` | `true` | `{ distDir, skip, strict }` で調整。`false` で無効 |
| `watch` | `true` | dev でソース変更を拾って作り直す |

### `fonts[]`

| | 説明 |
|---|---|
| `family` | CSS の `font-family`。必須 |
| `key` | 出力ファイル名の頭。既定は family から生成 |
| `source` | 入力。下の4通り |
| `variable` | `true` で**可変のまま**保持。`weights` とは併用不可 |
| `weights` | 静的に切り出すウェイト。既定 `[400]` |
| `weightRange` | 可変のときの `font-weight`（例 `'100 900'`）。省略時は fvar から自動 |
| `style` / `display` | 既定 `normal` / `swap` |
| `sizeAdjust` | 全角送りが 1em でない書体を CSS 側の補正なしで揃える |
| `ascentOverride` / `descentOverride` / `lineGapOverride` | 行送りの上書き |
| `unicodeRange` | face に `unicode-range` を付ける |
| `pinAxes` | 可変軸を明示的に固定（例 `{ wdth: 75 }`） |
| `hinting` | 既定 `false`（TT hinting を捨てる。**残すと欧文書体で 6 割膨らむ**） |

### `source` の書き方

```js
source: 'fonts-source/foo.ttf'                          // ローカルの原本
source: 'fonts-source/foo-{weight}.ttf'                 // ウェイトごとに別ファイル
source: (weight) => `fonts-source/foo-${weight}.ttf`    // 関数でもよい
source: { fontsource: '@fontsource/line-seed-jp', subset: 'japanese' }
source: { url: 'https://…/Foo%5Bwght%5D.ttf', file: 'foo-var.ttf' }  // 取得して originalsDir に置く
source: { google: 'M PLUS Rounded 1c' }                 // Google Fonts から素の TTF を取得
```

静的フォントは**ウェイトごとに別ファイル**なのが普通なので、複数ウェイトを
1つのパスで指すと「中身が同じ face が weight 違いで並ぶ」事故になる。
これは黙って通さずビルドを落とすので、`{weight}` で分けること
（1ファイルで全ウェイトを賄いたいなら可変フォントを入力にして `variable: true`）。

`fontsource` が一番軽い（原本を repo に持たなくて済む）。ただし**和文の可変フォント**は
Fontsource 側が 100 個超の chunk に割っていて 1 ファイルに戻せないので、`url` で
google/fonts の可変 TTF を直接取ること（該当時はエラーで案内する）。

## preload を書く

出力名には入力由来の content hash が入るので、`<link rel="preload">` は
`manifest.json` の `files` から引く。**ファーストビューに出る face だけ**にすること
（全部 preload すると帯域を食い合って逆に遅くなる）。

```astro
---
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const fonts = JSON.parse(
  readFileSync(resolve(process.cwd(), 'public/fonts/manifest.json'), 'utf-8')
);
---
<link rel="preload" as="font" type="font/woff2" href={`/fonts/${fonts.files['inter-400']}`} crossorigin />
```

`files` の key は `<key>-<weight>`（可変フォントは `<key>-var`）。

## 多言語サイト — ファミリごとに収集範囲を絞る

既定ではプロジェクト全体の文字集合を**全ファミリー**に当てる。
和文だけなら妥当だが、5 言語のサイトで Noto Sans JP / SC / TC / KR を並べると、
どのフォントも 5 言語ぶんの文字を抱えて数倍に膨れる。
しかも「JP にハングルの字形が無い」といった当たり前の警告で検査が埋まる。

`include` / `exclude` をファミリ側に書くと、そのフォントの文字集合だけを絞れる。

```js
const OTHER = (self) =>
  ['ja', 'en', 'zh-cn', 'zh-tw', 'ko']
    .filter((l) => l !== self)
    .map((l) => `src/i18n/locales/${l}.json`);

jpFonts({
  fonts: [
    { family: 'Noto Sans JP', key: 'noto-jp', variable: true,
      source: { url: '…' }, exclude: OTHER('ja') },
    { family: 'Noto Sans KR', key: 'noto-kr', variable: true,
      source: { url: '…' }, exclude: OTHER('ko') },
  ],
});
```

`baseline` は常に全ファミリーに入る。`text()` で外から足した文字は
ファイルに紐づかないので、範囲を絞ったファミリーには**入らない**。

範囲を絞ると、face 単位の「収集漏れ」判定だけでは豆腐を拾えなくなる
（載せないと決めた文字と、載せ忘れた文字が区別できない）。
そのため検査は **「原本には在るのに、どの face のサブセットにも入っていない」**
という判定も行い、これは失敗にする。

## カバレッジ検査

サブセット化の唯一の危険は「無い字が豆腐になる」ことで、しかも1文字だけ□でも見落とす。
そこでビルド後に dist の HTML を全部読み、配るフォントと突き合わせる。

- **収集漏れ**（原本には字形があるのにサブセットに入っていない）→ **ビルドを失敗させる**
- **未カバー**（どの原本にも字形が無い）→ 警告。`check.strict` で失敗にもできる

実際にこの検査で見つかった実例:

- 収集スクリプトのタグ除去正規表現が JS の `<` に食いつき、日本語が 600 字ぶん消えていた
- `budoux` が実行時に挿す U+200B が収集されていなかった

## エンジン

| | 依存 | 備考 |
|---|---|---|
| `harfbuzz`（既定） | 無し（wasm 同梱） | Python 不要。CI にそのまま載る |
| `fonttools` | Python + fontTools + brotli | 挙動を比べたいときの逃げ道 |

同一入力・同一文字集合（1077 字）での実測。差は 0.6% 以内:

| face | harfbuzz | fontTools |
|---|---|---|
| M PLUS U（可変保持） | 277.3 KB | 276.8 KB |
| LINE Seed JP 700 | 228.4 KB | 228.3 KB |
| Barlow Condensed 600 | 9.6 KB | 9.6 KB |
| Outfit（可変保持） | 22.9 KB | 22.7 KB |

## 削減率の実測（和文 1 書体・604 字）

| 方式 | 1ウェイトあたり |
|---|---|
| 分割配信（unicode-range） | 16.5 KB × 必要枚数（欠けない） |
| **サブセット** | **96 KB で全ウェイト（可変保持）** |
| サブセット（漢字を全部残す） | 1.2 MB ≒ 削減にならない |

かな全域（約 200 字）は常に入れる。**文言を少し直しただけで豆腐が出る**のを防ぐためで、
漢字と違って費用がほぼ無い。逆に常用漢字を全部入れると元の大きさに戻る。

## 踏んだ罠（実装に織り込み済み）

- **タグ除去 `<[^>]*>` は JS の比較演算子に食いつく。** `a.date < b.date` の `<` から
  次の `>` までが消え、その間の日本語が丸ごと落ちる。タグは `</?英字` に限定する
- **行コメント除去 `//.*$` は文字列リテラルの中の `//` にも当たる。** 文字列は先に回収し、
  `://` は除去対象から外す
- **Markdown にコード用の除去を掛けない。** URL の `//` 以降が消える
- **`split('')` はサロゲートペアを割る。** 非 BMP の漢字や絵文字が U+FFFD になって
  フォントに入らない。`[...str]` で回す
- **woff2 の圧縮は非決定的。** 出力を hash するとファイル名が毎回変わるので、
  ハッシュは入力（原本 + 文字集合 + ウェイト）から取る
- **原本は `public` の外に置く。** Astro は `public` を dist へ全コピーするので、
  4MB の TTF がそのまま配信対象になる

## ライセンス

コードは MIT。**フォント自体のライセンスは各自で確認すること。**
サブセット化・woff2 変換・自前ホスティングが許諾されているか（OFL なら可、`fsType` の確認）は
書体ごとに違う。name テーブルは ID・言語とも全保持しているので、著作権表示は落ちない。
