# 晴れる屋コマンダーオタクカード紹介カード一覧

晴れる屋 MTG の YouTube チャンネルで紹介された「コマンダーオタクカード」を検索・閲覧する非公式ファンサイトです。

- [正規サイト](https://commander-hareruya.so1ro.com/) を Cloudflare Workers Assets で配信します。
- [旧 GitHub Pages](https://soichirow.github.io/edh-hareruya/) は以前のリンクとの互換用です。正規サイトと公開版が異なる場合があります。

## 反映状況（2026年12月29日 JST）

正規サイト（Cloudflare Workers）と旧 GitHub Pages には、画面デザイン改善（deslop-ui）・検索対象の拡張・24時間/7日のキャッシュ期限・CSP ハッシュ指定・表示条件の URL 同期・GA4 同意時の検索語対策を含む最新の `main`（`docs/`）を公開しています。GAS ウェブアプリのクラウド Head と稼働版は別管理のため、変更時は個別に比較・更新します。

## カードを探す

- 和英のカード名、関連する統率者2枠、関連カード、テーマ、オラクルテキストを部分一致で検索できます。ひらがな・カタカナ、全角・半角、英字の大小、連続する空白や `//` 前後の空白をそろえて比較します。
- プレゼンター、固有色、マナ総量で絞り込めます。色を選ぶと、固有色（`Color Identity`）が選択色の部分集合のカードを表示します。白と青なら白単・青単・白青が対象です。無色を含めるには「無色」も選びます。色の指定がなければ全色が対象です。
- 固有色・話数・マナ総量で並べ替えられます。マナ総量（`CMC`）は0と小数も有効で、欠損・無効値は昇降順とも末尾です。話数は通常回、SP、欠損・判定不能の順を保ち、通常回と SP の各グループ内で数値順を切り替えます。
- 画像の拡大、お気に入り、ダークモード、日本語・英語の切り替えが使えます。拡大中は左右の矢印キーや前後ボタンでカードを切り替え、Esc で閉じます。
- 検索語（`kw`）、プレゼンター（`presenter`）、固有色（`colors`）、マナ総量（`cmc`）、並べ替え（`sort`・`dir`）、お気に入りのみ（`fav=1`）、明示した言語（`lang`）を URL に反映します。お気に入りの登録内容はブラウザーごとに保存します。保存済みの言語だけでは URL に `lang` を付けません。
- 旧リンクの `?q=` は `kw` に移行し、両方あれば `kw` を優先します。Google Analytics 4（GA4）は同意後にだけ読み込み、旧 `q` を URL から削除できない場合は読み込みを見送ります。`page_location` はクエリ・フラグメントを含まない `location.origin + location.pathname` に固定します。
- ページを開くたびに API から取得します。前回の取得から24時間未満なら保存データを先に表示します。24時間以上7日未満なら取得失敗時だけ古いデータを表示します。失敗時は警告と「再試行」、保存データがあれば取得時刻（JST）も表示します。7日経つと保存データの表示を終了します。

## 構成と反映先

| 対象 | 反映方法 |
|---|---|
| 正規サイト | [配信設定](wrangler.jsonc) の Worker `commander-hareruya` に [docs/](docs/) を配信し、対象のデプロイと実際の応答を照合します。[docs/_headers](docs/_headers) の CSP でインラインのモジュールと CSS をそれぞれ `script-src`・`style-src` の SHA-256 ハッシュで許可します |
| 旧 URL | `main` への push で `main/docs` から GitHub Pages へ公開されます。反映状況と配信コミットを確認します |
| データ API | [Google Apps Script](gas/) のクラウド Head とウェブアプリのデプロイ版を個別に管理します |
| カード情報 | Google Spreadsheet の「データベース」29列を公開 API が読みます。[更新ツール](scripts/otaku-automation/)で動画候補と Scryfall の照合結果を確認します |

`main` への push で旧 URL（GitHub Pages、`main/docs`）は更新されますが、正規サイト（Cloudflare Workers）・GAS・シートの反映にはそれぞれ別の操作と確認が必要です。[公開範囲とデータ契約](docs/site-governance.md)を先に確認してください。

## ローカル確認

依存関係を再現する場合は、作業用の `node_modules/` がない新しい検証用コピーで `npm ci --ignore-scripts` を実行します。`npm ci` は既存の依存を削除して [package-lock.json](package-lock.json) から入れ直します。Node.js と npm の対応範囲は[依存監査](ops/dependency-audit.md)を参照してください。

依存が入ったリポジトリのルートで次を実行します。

```sh
npm test
npm run lint
NODE_OPTIONS=--import=./tests/offline-check.mjs npm run --silent automation:check -- --json
git diff --check
```

Vitest は GAS や画面を模擬環境で検証し、ESLint は JS・MJS を検査します。3本目は外部通信を遮断し、模擬 RSS と模擬 GAS を使います。通常の `automation:check` は公開 API にアクセスし、シートのアクセスログが変わる場合があります。**公開サイトの E2E は別工程**です。承認後に配信された版を特定し、実ブラウザーで[スマホ幅と PC 幅の確認](docs/site-governance.md#公開時の確認)を行います。

## 運用と記録

- 作業を始めるときは[エージェント向け指針](AGENTS.md)、動画の登録・修正時は[更新手順と承認済み定例](ops/automation-workflow.md)を参照してください。
- 障害時は[運用・復旧 Runbook](ops/runbook.md)の手順で照合します。結果が分からない書き込みは再送しません。
- 2026年12月27〜28日の記録は [Phase 1](ops/phase1-audit.md)、[Phase 2](ops/phase2-audit.md)、[Phase 3](ops/phase3-audit.md)、[データ整合性](ops/data-integrity-audit.md)、[依存関係](ops/dependency-audit.md)、[Phase 4](ops/phase4-audit.md) にあります。開発版の公開・データ修正には別途承認が必要です。

## クレジット

- カードデータ・画像は [Scryfall API](https://scryfall.com/) を使用しています。
- 動画の出典は[晴れる屋 MTG YouTube チャンネル](https://www.youtube.com/@hareruya_mtg)です。
- このサイトは[ファンコンテンツ・ポリシー](https://company.wizards.com/ja/legal/fancontentpolicy)に沿った非公式のファンコンテンツです。ウィザーズ社の認可・許諾を受けたものではありません。題材の一部にウィザーズ・オブ・ザ・コースト社の財産を含みます。© Wizards of the Coast LLC.
