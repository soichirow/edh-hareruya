# Phase 4　作業指針・文書整合・運用復旧の監査

2026年12月28日 JST。基準は `chore/foundation-hardening-20261227` の `6b2b5dd`。開始時の作業ツリーに差分なし。対象は Markdown 8ファイル（新規5、改訂3）。実装・依存・配信設定・定例設定の変更は0件。

**[Phase 2 セクション4](phase2-audit.md)の指摘14件を文書上ですべて解消した。** これはローカルの仕様との照合結果。クラウド Head と稼働版の一致、公開 E2E、実シートの修正・復元を確認したという意味はない。今回の作業は本番未反映。

## 1　エージェント向けの入口（#5）

| ルートのファイル | 行数 | UTF-8 バイト数 | 役割 |
|---|---:|---:|---|
| [AGENTS.md](../AGENTS.md) | 43 | 4,285 | 共通の正本。権限と停止条件、変更場所、29列契約、通信を遮断する確認方法、定例・障害・復旧の参照先 |
| [CLAUDE.md](../CLAUDE.md) | 1 | 11 | `@AGENTS.md` だけを記載し、Claude Code の import で取り込む |
| [GEMINI.md](../GEMINI.md) | 1 | 13 | `@./AGENTS.md` だけを記載し、既定設定の Gemini CLI から取り込む |

`wc -lc AGENTS.md CLAUDE.md GEMINI.md` で末尾改行込みの行数とバイト数を測定。共通ルールの本文は1か所。両入口はそれぞれ同じ実ファイルまで1段で解決し、追加の指示・再帰・循環はない。定例の判断条件は[更新手順](automation-workflow.md#承認済み定例)、障害時の操作は [Runbook](runbook.md)、公開範囲と見出しは[データ契約](../docs/site-governance.md#列契約)を正本とする。監査の件数は日付付きの記録に残し、入口に固定しない。

### 公式資料と採用理由

2026年12月28日 JST に各提供元の一次資料を確認。各製品の上限と探索方法を区別した。製品の設定や個人の指示ファイルを変更せず、入口の検証はファイルの内容・解決先と公式仕様の照合に限定した。

#### OpenAI Codex

- [AGENTS.md 公式ガイド](https://learn.chatgpt.com/docs/agent-configuration/agents-md)（[旧公式 URL](https://developers.openai.com/codex/guides/agents-md/) から転送）。起動時に Codex ホームの共通指示を読み、プロジェクトのルートから作業ディレクトリまでたどる。各階層で `AGENTS.override.md`、`AGENTS.md`、設定された代替名の順に空でない1ファイルまでを採用し、作業場所に近い指示を優先する。`project_doc_max_bytes` の既定はプロジェクト指示の合計32 KiB。ルート1か所で全領域を扱えるため、追加の上書きファイルは置かない。
- [ベストプラクティス](https://learn.chatgpt.com/guides/best-practices)（[旧公式 URL](https://developers.openai.com/codex/learn/best-practices/) から転送）。短い案内に実際のテスト・lint・完了判定を置き、長い監査や作業別の手順は通常の相対リンクで必要時に開く。Codex に他製品の `@path` 展開を期待しない。

#### Anthropic Claude Code

- [メモリとプロジェクト指示](https://code.claude.com/docs/en/memory)。管理ポリシー、個人、プロジェクト、ローカルの順で、上位ディレクトリから作業場所へ連結する。同じ階層では `CLAUDE.local.md` が後に続き、配下は必要時に読む。個人用ファイルは[除外設定](../.gitignore)に既存の指定があり、`git check-ignore -v CLAUDE.local.md` で確認した。
- 200行未満は簡潔さの目安。4 MiB超は読み飛ばされ、必要時に読むファイルには別の文字数制限もある。検証できる具体的な指示に絞る。コード範囲外の `@path` は参照元からの相対パスで最大4段まで展開される。import は入力の節約にならないため、長い Runbook を import しない。
- 公式ガイドでは v2.1.277 以降に `AGENTS.md` の直接読み込みがある。既定設定では作業場所か上位にプロジェクトの `CLAUDE.md` 等があればそちらを使う。今回は明示 import を維持する。両方を読む設定でも import 済みの同一ファイルは再読込を省く。管理者設定による読み込み制限は別途確認する。
- [Hooks](https://code.claude.com/docs/en/hooks) と[権限](https://code.claude.com/docs/en/permissions)。Markdown は判断材料で、常に操作を阻止できる仕組みではない。強制が必要な場合は `PreToolUse` の拒否やツール権限の deny・ask を管理者が別途設計する。今回フックや権限は追加していない。

#### Google Antigravity と Gemini CLI

- [Antigravity の Rules](https://antigravity.google/docs/rules/)、[探索範囲と優先順位](https://antigravity.google/docs/customization-discovery/)、[Gemini CLI からの移行](https://antigravity.google/docs/cli/gcli-migration/)。Antigravity はワークスペースからリポジトリのルートまでの各階層で両ファイルを直接発見する。下位フォルダーへは探索を広げない。単独の指示ファイルは frontmatter 不要で常時有効。ルールは累積で、同名スキルの優先順位とは異なる。確認したガイドには、併存時に一方が必ず勝つ規定や、別ファイル間で本文が自動的に重複排除される保証はない。
- Antigravity の `@[label](path)` は内容を展開し、`@filename` は参照パスに解決する。展開後の各ルールは **24 KB（24,000バイト）** で打ち切られる。常時有効なルール等には合計20,000トークンの予算もある。`model_decision` はパスと説明だけを先に渡す段階的な読み込み（progressive disclosure）。今回は専用ルールを増やさず、短い共通指示から必要な文書へリンクする。
- [Gemini CLI のコンテキスト](https://geminicli.com/docs/cli/gemini-md/)、[設定](https://geminicli.com/docs/reference/configuration/)、[import 処理](https://geminicli.com/docs/reference/memport/)。既定のファイル名は `GEMINI.md`。グローバル、環境・ワークスペース、ファイル参照時に信頼済みルートまで見つけた指示を連結する。`context.fileName` に `AGENTS.md` を指定すれば直接読める。相対 import は `@./file.md`、既定の深さは5段。循環防止と、別の入口から同じ内容が渡された場合の重複排除は区別する。Antigravity の24 KBを CLI 共通の上限とはみなさない。
- **配置の判断**　既定の Gemini CLI でも共通手順に到達させるため、1行の入口を採用した。Antigravity ではその1行はパス参照にとどまり、正本を二重に展開しない。CLI で両ファイル名を同時指定した場合の優先順位や本文の自動重複排除には依存しない。独自設定を使う場合は入口を一方に絞り、`/memory show` で読み込みを確認する。設定変更は行っていない。

#### オープン標準

[Agentic AI Foundation のプロジェクト](https://aaif.io/projects/agents-md)と [AGENTS.md 公式仕様](https://agents.md/)を確認した。必須フィールドのない通常の Markdown をルートに置き、開発・検証・注意事項を人向けの README と分担する。標準では編集対象に近い指示を優先し、明示した依頼を尊重する。製品別の探索、import、サイズ制限は各提供元に従う。

## 2　差異の解消チェックリスト（#4）

[元の14項目](phase2-audit.md)の番号を維持した。対象は [README](../README.md) 3件、[サイト運用](../docs/site-governance.md) 4件、[自動化手順](automation-workflow.md) 7件。過去の監査原文は変更していない。

| 番号 | 結果 | 改訂内容と照合先 |
|---|---|---|
| R1 | 済 | [配信設定](../wrangler.jsonc)に合わせ、正規 Worker、旧 Pages、GAS、シートの変更・確認単位を分離 |
| R2 | 済 | [カード処理](../docs/card-utils.js)と[画面](../docs/index.html)に合わせ、検索範囲と正規化、固有色の部分集合・無色、CMC の0と小数、SP と欠損、一覧の期限を明記 |
| R3 | 済 | [ロック](../package-lock.json)からの隔離再現、[npm の実コマンド](../package.json)、[通信遮断](../tests/offline-check.mjs)、公開後の実ブラウザー E2E を分離 |
| G1 | 済 | [canonical](../docs/index.html)、[robots](../docs/robots.txt)、[sitemap](../docs/sitemap.xml)、[ヘッダー](../docs/_headers)を確認。旧 URL の公開元・復旧・確認は独立させた |
| G2 | 済 | [フッター](../docs/index.html)の連絡先表記と X・Bluesky を確認。専用窓口の指定は未確認 |
| G3 | 済 | [保存判定](../docs/card-utils.js)と[再取得処理](../docs/index.html)を照合。セル変更、取得成功時刻、24時間の警告、7日での表示終了、再試行を区別 |
| G4 | 済 | [doGet と logAccess_](../gas/app/doGet.js)の JST 日別加算、50 ms のロック待ち、記録省略と GET の書き込み可能性を明記 |
| A1 | 済 | [CLI](../scripts/otaku-automation/cli.mjs)の運用下限と engines 未宣言、[開発依存・npm の要件](dependency-audit.md)、通常 GET と通信遮断付き検証を区別 |
| A2 | 済 | [全行の比較](../scripts/otaku-automation/rss.mjs)と [GAS の空枠判定](../gas/draft.js)を比較。J の false、L の空白、数式、画像・英名の型と CMC の無効値を補足 |
| A3 | 済 | [時刻・字幕](../scripts/otaku-automation/media.mjs)、[照合](../scripts/otaku-automation/enrich.mjs)、[ファイル保護](../scripts/otaku-automation/local-files.mjs)に沿って、全角・重複・終端、発話0件、同名入出力、処理中の変更を説明 |
| A4 | 済 | [orderKey](../scripts/otaku-automation/schema.mjs)、[対象指定・競合応答](../scripts/otaku-automation/gas-client.mjs)、[cardKey_](../gas/draft.js)で枝番・重複の扱いを照合。`4.10` と `4.1` は同一 |
| A5 | 済 | 定例登録と[判定・警告](../scripts/otaku-automation/scryfall.mjs)、[確認表生成](../scripts/otaku-automation/enrich.mjs)を照合。期限、確信度0.90、完全一致の運用判断と確認フラグの機能を区別 |
| A6 | 済 | [保存管理](../gas/draft-store.js)と[下書き処理](../gas/draft.js)に合わせ、保存ハッシュ1個、旧形式、pending、容量予算、整理範囲、結果不明時の照合を記載 |
| A7 | 済 | [バックアップ処理](../scripts/otaku-automation/backup.mjs)を確認。配列の抜け、日時書式、値だけの SHA-256、別名復元、数式・書式・入力規則・権限・履歴の対象外を明記 |

### 監査時点の区別

- 2026-09-14 の公開版37、868行、旧 URL と当時のリスクは当時の記録として[履歴](../docs/site-governance.md#監査の履歴)に保存。正常版の指定には使わない。
- 2026-12-27〜28 の [Phase 1](phase1-audit.md)、[Phase 2](phase2-audit.md)、[Phase 3](phase3-audit.md)、[データ整合性](data-integrity-audit.md)、[依存監査](dependency-audit.md)を相互参照。Phase 3 取得時は公開 API 937行、表示可能936行、修正候補は重複除外後48行。今回の取得・修正は0件。
- Cloudflare の実デプロイ経路、Pages の現行公開元、GAS のクラウド Head との差・デプロイ版、実シート、通知トリガーは今回未照合。公開・データ修正・復旧は要承認。ローカルの [GAS 構成](runbook.md#gas-の復旧)は `gas/draft-store.js` を含む。

## 3　運用と復旧（#7、#13）

[Runbook](runbook.md) は責務7区分、T3 と GAS の定期実行、障害15ケース（認証・書き込み7、取得・補完・通知5、公開画面と配信3）、復旧3系統、承認・定期点検・引き継ぎを収録した。

- 2026-12-28 JST に T3 の `list_scheduled_tasks` で一覧と完全な ID による詳細を読み取り、識別名末尾 `otaku-daily-check-2100` と対象タイトルの一致を確認。登録は有効、曜日制限なし、次回表示は同日12:00 UTC（21:00 JST）。承認日・期限、対象2区分、補完不足の報告限定、停止条件、全キー指定を[定例手順](automation-workflow.md#承認済み定例)と照合した。設定の再保存・停止・再開・削除・即時実行は0件。
- GAS の [onOpen](../gas/app/OnOpen.js) と [setupDailyVideoCheck](../gas/youtube.js) を静的に確認した。登録操作と9時台の時間主導実行は別で、実際の登録有無は未確認。T3 の登録確認は実データの反映確認を兼ねない。
- 運用の一次資料は [GAS のトリガー](https://developers.google.com/apps-script/guides/triggers/installable)、[プロパティ](https://developers.google.com/apps-script/guides/properties)、[割当](https://developers.google.com/apps-script/guides/services/quotas)、[デプロイ管理](https://developers.google.com/apps-script/concepts/deployments)、[シートの版履歴](https://support.google.com/docs/answer/190843?hl=ja)、[Cloudflare の静的ヘッダー](https://developers.cloudflare.com/workers/static-assets/headers/)、[Pages の公開元](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)。

## 4　ローカル検証

Node.js 26.15.1、npm 11.21.3、既存 Vitest 3.2.4、ESLint 10.2.0。ロックの Vitest は3.2.7。既存インストールを維持し、このフェーズでは依存の再導入・更新はしていない。テスト用の一時領域はリポジトリ内に限定した。

| 検査 | 結果 |
|---|---|
| `npm test` | 17ファイル667件すべて合格、失敗・スキップ0件。異常系の模擬エラー出力を含む |
| `npm run lint` | 終了0、エラー・警告0件。Markdown の整合性は別に確認 |
| `NODE_OPTIONS=--import=./tests/offline-check.mjs npm run --silent automation:check -- --json` | 終了0。模擬 RSS・模擬 GAS の GET 各1回、外部接続0件。新着 SP-08、全行空枠、紹介順4.1の画像不足が各1件 |
| `git diff --check` | 終了0。未追跡の新規文書も別途検査 |
| [CLI 例](automation-workflow.md) | 模擬の動画ツール・字幕・Scryfall 応答を使い、通常と時刻指定の prepare、JSON 入力例を使った enrich、送信3種のドライランを実行。修正は合成の修正候補を追加して確認。すべて終了0 |
| [復旧手順](runbook.md#復旧手順) | CSP 本文の SHA-256 一致。合成3行×29列に対し snapshot、原本検証、差分比較、別名復元、復元検証を実行。値変更と型変更の2セルを検出して終了1、復元後は差分0で終了0。出力2ファイルとも0600 |

### 文書の検証

- `git ls-files -co --exclude-standard -- '*.md'` に含まれる既存8件と新規5件、計13文書を対象にした。依存物や無視された作業データは含めない。コードブロックとインラインコードを除外し、各文書の場所から相対パスを解決した。リポジトリのファイル・ディレクトリとの大文字小文字を含む一致と実在を確かめ、フラグメントはリンク先の見出しと照合した。
- 相対リンクは延べ300件、参照先64か所、切れ0件。見出し付き50件（同一文書内12件を含む）もすべて一致。別集計の入口 import は2件とも正本を参照。外部 URL の一括疎通は行っていない。
- 変更した8文書は末尾改行、行末空白、表19個の列数、端末固有パス・メール・実デプロイ URL の混入を点検した。新規文書を含め問題なし。
- 実装の見出し配列と文書の列記号を照合し、CLI・GAS・文書の29列が順序と表記まで一致。下書き33列、動画7列、メニュー4件、更新 CLI 6コマンドとローカル検証4コマンド、上限・保存予算、枝番、空白・未入力の判定、色・話数・保存期限も照合した。14件の番号と順序は Phase 2 と一致し、障害表の番号は01〜15が各1回。

### 変更ファイル

- 新規5件　[AGENTS.md](../AGENTS.md)、[CLAUDE.md](../CLAUDE.md)、[GEMINI.md](../GEMINI.md)、[ops/runbook.md](runbook.md)、本書 `ops/phase4-audit.md`。
- 改訂3件　[README.md](../README.md)、[docs/site-governance.md](../docs/site-governance.md)、[ops/automation-workflow.md](automation-workflow.md)。
