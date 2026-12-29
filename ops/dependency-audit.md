# 依存関係と実行環境の点検

## Phase 2（2026年12月28日 JST）

対象は `bf39ff3` とローカル修正。**既存のインストールはロックと21か所で異なる。ロックからの隔離インストールは整合した。** どちらでも17ファイル648件、ESLint、通信を遮断した CLI の確認が通った。テストの合格だけでは、修正済みの依存パッケージを使っているかは判断できない。今回の変更でパッケージ、ロック、既存のインストール、CDN の版、実行環境、定例設定は更新していない。

### 実測したインストールの差

`node -v` は `v26.15.1`、`npm -v` は `11.21.3`。`package.json` に `engines` と実行時の `dependencies` はなく、`devDependencies` は3件。`package-lock.json` は形式3。`npm ls --all --json` は両方で終了0だったので、さらにロックのルート以外の167パスごとに実際の `package.json` の版を比較した。追加分は `node_modules/.package-lock.json` の記録とも突き合わせた。

| 確認対象 | 実在 | 版違い | 必須の不足 | 未導入の任意依存 | ロック外 | Vitest |
|---|---:|---:|---:|---:|---:|---|
| 既存の `node_modules` | 117 | 20 | 1 | 49 | 0 | 3.2.4 |
| 空の隔離先で `npm ci --ignore-scripts --no-audit --no-fund` | 118 | 0 | 0 | 49 | 0 | 3.2.7 |

任意依存には他の OS・CPU 向けのバイナリが含まれる。必須の不足は `@humanfs/types@0.15.0`。既存の20件の差を、既存 → ロックの順で示す。

| 対象 | 件数 | 版 |
|---|---:|---|
| `vitest` と `@vitest/{expect,mocker,pretty-format,runner,snapshot,spy,utils}` | 8 | 3.2.4 → 3.2.7 |
| `esbuild`、`@esbuild/darwin-arm64` | 2 | 0.27.7 → 0.28.2 |
| `@humanfs/core`、`@humanfs/node` | 2 | 0.19.1 → 0.19.2、0.16.7 → 0.16.8 |
| `@jridgewell/sourcemap-codec`、`brace-expansion`、`cross-spawn`、`nanoid` | 4 | 1.5.5 → 1.6.0、5.0.5 → 5.1.6、7.0.6 → 7.1.2、3.3.11 → 3.3.20 |
| `postcss`、`source-map-js`、`tinyspy`、`vite` | 4 | 8.5.8 → 8.5.35、1.2.1 → 1.3.0、4.0.4 → 4.0.6、7.3.1 → 7.3.8 |

**ロック基準の監査**では `npm audit --json` は終了1で6パッケージ。重大2件は `vitest`、`tinypool`、中4件は `@vitest/mocker`、`eslint`、`@eslint/config-array`、`minimatch`。`npm audit --omit=dev --json` は終了0で0件。下記の Phase 1 の残件と一致した。既存インストールの安全性や GAS・CDN・動画ツールをこの0件で保証することはできない。既存領域を消さずに再現性を確保できる対処は、隔離先でのロック再現と、テスト用 UI・開発サーバーを公開しない運用。既存の `node_modules` を作り直す操作は実行していない。

### バージョンと保守期限

公開レジストリの `npm view` で版・エンジン条件を照合した。最新の値とサポート範囲は点検日現在。期限の公表を確認できないものには日付を推定していない。

| 対象 | 採用・動作確認 | 保守状況と判断 |
|---|---|---|
| Node.js | 26.15.1。運用手順の下限は 22.13 | [公式日程](https://raw.githubusercontent.com/nodejs/Release/main/schedule.json)では22系と24系は保守 LTS、終了予定は順に2027-04-30、2028-04-30。26系は2026-10-28から現役 LTS、2027-10-20に保守移行、2029-04-30に終了予定。22系を使う環境は期限前に26系で検証する。22・24系での実行は今回未確認。 |
| npm | 11.21.3。最新は [12.2.3](https://registry.npmjs.org/npm/12.2.3) | [公式方針](https://github.com/npm/cli/wiki/Support-Policy)に専用の LTS はなく、通常更新は最新メジャー。過去版への修正は条件付き。11.21.3 は `^20.17.0 \|\| >=22.9.0`、12.2.3 は `^22.22.2 \|\| ^24.15.0 \|\| >=26.0.0`。12系は手順上の最小環境22.13では動作対象外。 |
| Vitest | 宣言 `^3.1.1`、ロック3.2.7、最新 [5.1.2](https://registry.npmjs.org/vitest/5.1.2) | [保守一覧](https://vitest.dev/releases)では5.1が通常更新、5.0と4.1が重要修正・セキュリティ修正の対象。3系は対象外。5.1.2は Node `^22.12.0 \|\| ^24.0.0 \|\| >=26.0.0`、Vite は6.4以上の対応系列が必要。[Vite 7.3](https://vite.dev/releases) は重要修正・セキュリティ修正の対象。 |
| ESLint | 宣言 `^10.2.0`、実体・ロック10.2.0、最新 [10.17.0](https://eslint.org/blog/2026/12/eslint-v10.17.0-released/) | [保守一覧](https://eslint.org/version-support/)では10系が現行で終了日未定。10.2 → 10.17 自体はマイナー更新。Phase 1 の試行で間接依存のメジャー更新を伴ったため保留。 |
| @eslint/js | 宣言 `^10.0.1`、実体・ロック・[最新](https://registry.npmjs.org/@eslint%2fjs/10.0.1)とも10.0.1 | ESLint `^10.0.0` に対応。両者の Node 条件は `^20.19.0 \|\| ^22.13.0 \|\| >=24`。個別の EOL は確認できない。23系は範囲外。 |

### 更新を別作業にした理由と移行時の確認項目

- [ ] 既存のロックとテスト結果を保存し、隔離先で更新を一種類ずつ試す。Node 22.13での互換維持を要件にする場合、npm 12への移行とは分ける。`engines` の追加と最低版の変更も別途判断する。
- [ ] Vitest は [3 → 4 の変更](https://v4.vitest.dev/guide/migration.html)と [4 → 5 の変更](https://vitest.dev/guide/migration.html)を順に確認。Node、Vite、ワーカーの分離、コンストラクターのモック、`vi.mock` による子プロセス代替、`vi.spyOn`、環境変数・グローバルの復元を確認する。5系は `clearMocks` が既定で有効になり、`-t` が照合するテスト名の区切りも変わる。テストが減っていないかファイル単位で比べる。
- [ ] ESLint は `minimatch` 10→11、`file-entry-cache` 8→11、`flat-cache` 4→6、`keyv` 4→5を含むロック差分を確認。`@eslint/js` の推奨規則、GAS のグローバル、除外対象、`.mjs` と HTML 内 JavaScript の判定を比較する。自動修正は適用しない。
- [ ] 更新候補ごとに `npm ci --ignore-scripts`、`npm ls --all`、開発依存込みと除外時の `npm audit`、`npm test`、`npm run lint -- --max-warnings=0`、[ローカル CLI 確認](phase2-audit.md)を実施。警告・残存する勧告と対象 OS の差を確認してから採否を決める。

### 配信・外部サービス・動画ツール

| 対象 | 確認した範囲 | 対応と残る確認 |
|---|---|---|
| Cloudflare | [設定](../wrangler.jsonc)の `compatibility_date` は `2025-12-01`。`workers_dev` は無効、`docs/` を独自ドメインに配信し、末尾スラッシュは自動。スキーマ参照は `wrangler@latest` で、CLI は開発依存に固定されていない。 | [互換性日付](https://developers.cloudflare.com/workers/configuration/compatibility-dates/)は挙動の切替日で EOL の指定ではない。今回は維持。変更時は有効になるフラグ、ルート・末尾スラッシュ・404・CSP・静的資産・正規 URL を比較する。本番反映状態は未確認。 |
| Bootstrap と jsDelivr | [HTML](../docs/index.html)は CSS と JS bundle とも5.3.3。現在の安定系列は[公式一覧](https://getbootstrap.com/docs/versions/)の5.3系で、最新パッチは [5.3.9](https://github.com/twbs/bootstrap/releases/tag/v5.3.9)。5.3.3単体の保守期限や修正保証は確認できない。 | 取得した4ファイルの SHA-384 は下表の照合先とすべて一致。パッチ候補は CSS、JS、両方の SRI、[docs/_headers](../docs/_headers) の CSP で許可するバージョン固定 URL（`script-src` の JS bundle と `style-src` の CSS）を一緒に更新する。モーダル、モバイル用フィルター、ダークモード、キーボード、配信失敗時の挙動を実ブラウザーで検証してから採用。今回は版を固定した。 |
| Apps Script | [マニフェスト](../gas/appsscript.json)は [V8](https://developers.google.com/apps-script/guides/v8-runtime)、Asia/Tokyo、YouTube 高度なサービス v3、デプロイ者として実行、匿名アクセス許可。V8 の固定 EOL は確認できない。 | [公式上限](https://developers.google.com/apps-script/guides/services/quotas)は1値9 KB、1ストア500 KB、プロパティの読み書きは個人の日次5万回・Workspace 50万回、実行6分。アプリ側の保存予算、整理条件、5分の中断は[監査記録](phase2-audit.md)参照。実ストア残量・デプロイ版は未確認。 |
| Scryfall | `cards/search`、`cards/named`、画像・シンボル CDN を使用。[公式 FAQ](https://scryfall.com/docs/faqs/i-m-having-trouble-accessing-the-scryfall-api-or-i-m-blocked-17)は毎秒10件未満、呼び出し元を示す User-Agent と Accept、重複取得の抑制を求めている。 | GAS は同一処理の連続検索と画像照合に150 ms以上の間隔を置く。CLI は照合名の組を同一処理・同一区分内で再利用する。429、再試行、形式異常を模擬検証。別プロセスの合算頻度、サービスの長期提供期限は未確認。大量取得時は公式の一括データ利用を検討する。 |
| YouTube | CLI は `/feeds/videos.xml` を参照。GAS は Data API v3 で最新50件を確認。[公式の Atom 通知ガイド](https://developers.google.com/youtube/v3/guides/push_notifications)が説明する購読用トピックは `/xml/feeds/videos.xml`。 | 現行の直接取得 URL の履歴件数保証や EOL を公式ガイドからは確認できない。RSS 圏外の新着、公開状態と配信終了は別途確認が必要。切断・文字参照異常、非公開・配信中の明示、重複は模擬試験で確認した。 |
| yt-dlp | 手順の既定ツールで `yt-dlp --version` が `2026.12.12`、終了0。[公式リリース](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12)も確認。 | 動画・字幕取得、自動更新、認証付き実行は行っていない。個別版の EOL は確認できない。 |
| FFmpeg | 同じ既定先で `ffmpeg --version` の先頭表示は `9.0.2`。[公式配布ページ](https://ffmpeg.org/download.html)にも同版がある。 | **終了8**。指定の長いオプションは受理されず、起動時の版表示までを確認した。指定外のオプションによる再実行、変換、更新は行っていない。個別版の EOL は確認できない。 |

| CDN 版 | CSS バイト | JS bundle バイト | SRI の照合先 |
|---|---:|---:|---|
| 5.3.3 | 232,803 | 80,721 | [現在の2タグ](../docs/index.html)と一致 |
| 5.3.9 | 232,360 | 80,669 | [公式の2タグ](https://getbootstrap.com/docs/5.3/getting-started/download/)と一致 |

## Phase 1（2026年12月27日）


開始点は `1222c5a`。npm 11.21.3 の `npm audit --json` で報告された14パッケージ（直接2、間接12、重複を除く勧告38件）を点検した。内訳は重大4、高4、中5、低1。更新後は6パッケージ（直接2、間接4、重大2、中4）。勧告が複数のパッケージに関連する場合がある。

いずれも開発依存で、`npm audit --omit=dev --json` は0件。配信対象は静的な `docs/`、GAS は `gas/`、定例 CLI は Node.js の標準機能とリポジトリ内のモジュールを使う。静的サイトが別途読み込む外部資産や、OS に入っている動画ツールの脆弱性は npm の集計外。開発端末では信頼していないコードを走らせず、テスト用 UI や開発サーバーを外部へ公開しない。

| パッケージ | 依存 | 変更前 | 変更後 | 確認した影響 |
|---|---|---|---|---|
| `eslint` | 直接 | 10.2.0（中） | 10.2.0（中） | minimatch の照合処理に依存 |
| `vitest` | 直接 | 3.2.4（重大） | 3.2.7（重大） | UI サーバーの問題は修正。モックとワーカーの問題が残存 |
| `@eslint/config-array` | 間接 | 0.23.4（中） | 0.23.4（中） | minimatch の照合処理に依存 |
| `@humanfs/node` | 間接 | 0.16.7（中） | 0.16.8（解消） | シンボリックリンクをたどるファイルコピー |
| `@vitest/mocker` | 間接 | 3.2.4（中） | 3.2.7（中） | モック登録やリダイレクトでの読み取り・コード実行 |
| `brace-expansion` | 間接 | 5.0.5（高） | 5.1.6（解消） | パターン展開時の CPU・メモリ・スタック枯渇 |
| `cross-spawn` | 間接 | 7.0.6（重大） | 7.1.2（解消） | Windows のコマンド・引数処理 |
| `esbuild` | 間接 | 0.27.7（低） | 0.28.2（解消） | Windows 開発サーバーからのファイル読み取り |
| `minimatch` | 間接 | 10.2.5（中） | 10.2.5（中） | 過大な glob の処理と不正確なエスケープ |
| `nanoid` | 間接 | 3.3.11（高） | 3.3.20（解消） | 想定外のサイズによるループや桁あふれ |
| `postcss` | 間接 | 8.5.8（高） | 8.5.35（解消） | CSS 出力とソースマップ参照時のファイル読み取り |
| `source-map-js` | 間接 | 1.2.1（高） | 1.3.0（解消） | ソースマップ処理時の停止 |
| `tinypool` | 間接 | 1.1.1（重大） | 1.1.1（重大） | ワーカー設定への不正なプロパティ混入 |
| `vite` | 間接 | 7.3.1（重大） | 7.3.8（解消） | 開発サーバー・ファイル配信・エディタ起動 |

### 更新の範囲と残件

- 作業コピーで `npm update @humanfs/node brace-expansion cross-spawn nanoid postcss source-map-js vite vitest --package-lock-only --ignore-scripts` を実行し、Vite 7.3.8 の許容範囲内で `npm update esbuild --package-lock-only --ignore-scripts` を適用。マニフェスト変更や既存パッケージのメジャー更新はない。ロックファイルから別の空ディレクトリへ `npm ci --ignore-scripts` を行い依存関係を検証した。
- `vitest`、`@vitest/mocker`、`tinypool` の3件は現行の Vitest 3 系では解消できない。監査ツールの提案は Vitest 5.1.2。実行環境、設定、ワーカー、モックの互換性を別途確認し、メジャー更新を判断する。
- `eslint`、`@eslint/config-array`、`minimatch` の3件は自動修正候補に ESLint 10.17.0 がある。ただし隔離コピーでの試行では minimatch 10→11、file-entry-cache 8→11、flat-cache 4→6、keyv 4→5 の更新を伴った。今回は保留した。
- 再確認はロックファイルを使い、`npm audit --json`、`npm audit --omit=dev --json`、`npm test`、`npm run lint` を実行する。監査結果と更新候補は日時によって変わる。

### 勧告ごとの確認先

- `@humanfs/node`　[GHSA-p498-v437-472g](https://github.com/advisories/GHSA-p498-v437-472g)
- `@vitest/mocker`　[GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)、[GHSA-qxg6-89mg-rqv8](https://github.com/advisories/GHSA-qxg6-89mg-rqv8)
- `brace-expansion`　[GHSA-jxxr-4gwj-5jf2](https://github.com/advisories/GHSA-jxxr-4gwj-5jf2)、[GHSA-3jxr-9vmj-r5cp](https://github.com/advisories/GHSA-3jxr-9vmj-r5cp)、[GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg)、[GHSA-rgw5-rvv9-x895](https://github.com/advisories/GHSA-rgw5-rvv9-x895)、[GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr)、[GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7)、[GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p)
- `cross-spawn`　[GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m)、[GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh)、[GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)
- `esbuild`　[GHSA-g7r4-m6w7-qqqr](https://github.com/advisories/GHSA-g7r4-m6w7-qqqr)
- `minimatch`　[GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249)、[GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)
- `nanoid`　[GHSA-28wg-ghj8-5hjv](https://github.com/advisories/GHSA-28wg-ghj8-5hjv)、[GHSA-2v37-7h3g-55p8](https://github.com/advisories/GHSA-2v37-7h3g-55p8)、[GHSA-xwg4-73v4-xw9w](https://github.com/advisories/GHSA-xwg4-73v4-xw9w)
- `postcss`　[GHSA-qx2v-qp2m-jg93](https://github.com/advisories/GHSA-qx2v-qp2m-jg93)、[GHSA-6g55-p6wh-862q](https://github.com/advisories/GHSA-6g55-p6wh-862q)、[GHSA-fxqj-rqcc-2cmp](https://github.com/advisories/GHSA-fxqj-rqcc-2cmp)、[GHSA-r28c-9q8g-f849](https://github.com/advisories/GHSA-r28c-9q8g-f849)
- `source-map-js`　[GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q)
- `tinypool`　[GHSA-5gmw-xhrv-c9v3](https://github.com/advisories/GHSA-5gmw-xhrv-c9v3)、[GHSA-85c8-ppgw-ccpr](https://github.com/advisories/GHSA-85c8-ppgw-ccpr)
- `vite`　[GHSA-4w7w-66w2-5vf9](https://github.com/advisories/GHSA-4w7w-66w2-5vf9)、[GHSA-v2wj-q39q-566r](https://github.com/advisories/GHSA-v2wj-q39q-566r)、[GHSA-p9ff-h696-f583](https://github.com/advisories/GHSA-p9ff-h696-f583)、[GHSA-v6wh-96g9-6wx3](https://github.com/advisories/GHSA-v6wh-96g9-6wx3)、[GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv)、[GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw)、[GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm)、[GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw)、[GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22)、[GHSA-fx2h-pf6j-xcff](https://github.com/advisories/GHSA-fx2h-pf6j-xcff)、[GHSA-p4f5-76q4-ffq7](https://github.com/advisories/GHSA-p4f5-76q4-ffq7)
- `vitest`　[GHSA-5xrq-8626-4rwp](https://github.com/advisories/GHSA-5xrq-8626-4rwp)、[GHSA-82fw-gwwq-j7x9](https://github.com/advisories/GHSA-82fw-gwwq-j7x9)
