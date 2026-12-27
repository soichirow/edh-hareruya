# 依存パッケージの点検記録（2026年12月27日）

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

## 更新の範囲と残件

- 作業コピーで `npm update @humanfs/node brace-expansion cross-spawn nanoid postcss source-map-js vite vitest --package-lock-only --ignore-scripts` を実行し、Vite 7.3.8 の許容範囲内で `npm update esbuild --package-lock-only --ignore-scripts` を適用。マニフェスト変更や既存パッケージのメジャー更新はない。ロックファイルから別の空ディレクトリへ `npm ci --ignore-scripts` を行い依存関係を検証した。
- `vitest`、`@vitest/mocker`、`tinypool` の3件は現行の Vitest 3 系では解消できない。監査ツールの提案は Vitest 5.1.2。実行環境、設定、ワーカー、モックの互換性を別途確認し、メジャー更新を判断する。
- `eslint`、`@eslint/config-array`、`minimatch` の3件は自動修正候補に ESLint 10.17.0 がある。ただし隔離コピーでの試行では minimatch 10→11、file-entry-cache 8→11、flat-cache 4→6、keyv 4→5 の更新を伴った。今回は保留した。
- 再確認はロックファイルを使い、`npm audit --json`、`npm audit --omit=dev --json`、`npm test`、`npm run lint` を実行する。監査結果と更新候補は日時によって変わる。

## 勧告ごとの確認先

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
