# オタクカード紹介の更新手順

リポジトリのルートで Node.js 22.13 以降を使う。実行入口は `scripts/otaku-automation/cli.mjs`。外部の npm パッケージは不要。標準出力は JSON、失敗時は標準エラーと終了コード 1。npm 経由で JSON を読むときは `--silent` を付ける。

## 設定

| 環境変数 | 用途・既定値 |
|---|---|
| `OTAKU_API_URL` | 確認用の行配列を返す GET URL。省略時は公開画面と同じ GAS API（上限3000行） |
| `OTAKU_YTDLP_BIN` | 既定は `/Users/cardm/Documents/ChatGPT/移行用/.tools/video-env/bin/yt-dlp` |
| `OTAKU_FFMPEG_BIN` | 既定は同じディレクトリの `ffmpeg` |
| `OTAKU_GAS_WEBHOOK_URL` | 実送信先。対象の doPost を公開した `https://script.google.com/macros/s/デプロイID/exec` のみ（クエリ・フラグメント不可） |
| `OTAKU_GAS_TOKEN` | 実送信用。GAS スクリプトプロパティ `AUTOMATION_API_TOKEN` と対応 |

送信設定は承認済みの実行環境から渡す。値をチャット、コマンド引数、ファイル、ログに残さない。ドライランでは不要。公開 API の GET は GAS 側でアクセスログを更新する。完全にローカルで検証するときは末尾のテストを使う。

## 初回セットアップ

以下は管理者が対象と変更内容の承認を得てから実施する。ローカルテストとドライランには不要。

1. 対象のスプレッドシートと紐づく GAS プロジェクト、現行のデプロイ版、復元手順を確認する。安全な環境で `openssl rand -hex 32` で生成した値を、GAS のプロジェクト設定にあるスクリプトプロパティ `AUTOMATION_API_TOKEN` と実行環境の `OTAKU_GAS_TOKEN` に設定する。GAS は未設定と32文字未満のトークンを拒否する。生成値を共有画面やログに残さない。
2. ローカル検証後、対象を確認して `gas/` で `clasp push` を実行する。初回は GAS エディタで必要な権限を確認し、実行アカウントで承認する。権限確認だけを目的に更新処理を実行しない。
3. GAS の「デプロイを管理」で対象ウェブアプリの実行ユーザーとアクセス範囲を確認し、既存デプロイを新バージョンに更新する。初回でデプロイがなければ承認された設定で作成する。`clasp push` だけでは公開版は更新されない。対象の /exec URL を `OTAKU_GAS_WEBHOOK_URL` に設定する。
4. アクセスログの更新を伴うことを確認し、対象の /exec に `?format=json&limit=1` を付けて `doGet` を確認する。HTTP 成功、JSON 配列、既存データがあれば先頭行の29列と内容を確認する。GET の確認では POST の書き込み成功までは検証できない。

## 手動で候補を作成する

1. `npm run --silent automation:check -- --json` を実行する。`newVideos` は直近の YouTube RSS にある未登録動画、`unenteredVideos` は全行が空枠の登録動画、`incompleteRows` は入力済みで画像・CMC・英名のいずれかが欠けた行。RSS には配信中・配信予定の動画も混じり得る。公開状態を確認し、配信が終了して字幕と映像が揃うまで処理を保留する。RSS 掲載範囲より古い未登録動画は検出できない。公開 API が3000行に達したら全件性を確認できないため停止する。
2. 動画ごとに `VIDEO_ID` に実際の ID を指定して実行する。初回は空の保存先を使う。先頭が `-` の ID も渡せるよう、prepare の位置引数はオプションの後に `-- "$VIDEO_ID"` と書き、公開は `--video-id="$VIDEO_ID"` と書く。

```sh
work=".tmp-otaku-sync/${VIDEO_ID:?動画IDを指定してください}"
npm run --silent automation:prepare -- --out "$work" -- "$VIDEO_ID"
npm run --silent automation:prepare -- --out "$work" --timestamps 00:52,04:38 -- "$VIDEO_ID"
```

初回に `info.json`、`ja.json3`、`transcript.txt`、`meta.json`、`video.mp4`、`frames/frame_MM-SS.jpg` を保存する。発話と均等サンプルから25秒以内の重複を除いた最大16点に、手動指定分を追加する。同一 ID の再実行は取得済み素材を再利用する。`--skip-video` で動画と画像を省略できる。この場合は時刻指定不可。

3. AI が画面と字幕を突き合わせ、`$work/input.json` を作る。下の `video` を **meta.json の全内容** で置き換える。紹介順は1始まり。確信度と時刻を含む根拠を付け、判読できない箇所は推測で埋めない。

```json
{
  "video": {},
  "cards": [
    {
      "order": 1, "presenter": "いってつ", "cardNameJa": "沼", "cardNameEn": "Swamp",
      "commander": "", "commander2": "", "relatedCard": "", "theme": "",
      "imaNoUchi": "", "upperCompat": "", "confidence": 0.98, "evidence": "00:52 画面のカード名"
    }
  ],
  "repairs": []
}
```

修正のみなら `cards` は空配列で `video` は省略可。`repairs` には `incompleteRows` の対象を選び、必要に応じて `cardNameJa` と `cardNameEn` を追加する。`check` で確認した現在の L 列を `cardName` に残す。`enrich` はこの値（明示した場合は `expectedCardName`）を修正前の名前として保存する。Scryfall で照合する和名は `cardNameJa`、省略時は `cardName` または `expectedCardName` を使う。通常は R〜AC の12列を更新する。J〜Q の訂正は対象列だけを `fields` に明記する。例えば和名の誤記も直す場合は `{"videoId":"対象ID","order":2,"cardName":"沼の誤記","cardNameJa":"沼","fields":{"紹介カード":"沼"}}`。A〜I は変更できない。

4. Scryfall で照合し、該当する操作だけをドライランする。失敗した回の出力や古いファイルは使わない。

```sh
npm run --silent automation:enrich -- "$work/input.json" --out "$work"
npm run --silent automation:push-draft -- "$work/enriched.json" --dry-run
# 紹介順1と2の2件を確認済みの場合。実際の対象キーに合わせる。
npm run --silent automation:publish-draft -- --video-id="$VIDEO_ID" --expected-keys="${VIDEO_ID}:1,${VIDEO_ID}:2" --dry-run
npm run --silent automation:repair-cards -- "$work/enriched.json" --confirm --dry-run
```

`enriched.json` の `rows` は[29列契約](../docs/site-governance.md)の順に管理4列（ステータス、確信度、根拠・メモ、更新日時）を加えたオブジェクト配列。`repairs` は `repairs.json` にも保存される。`report.md` で動画ID・紹介順・出演者・根拠・和英名・画像・変更列を確認する。あいまい一致や名称の不一致は必ず画面と再照合する。修正はドライランにも `--confirm` が必要。公開のドライランでは送信対象の指定だけを確認し、シートの件数は取得しない。

## 定期実行用の定型プロンプト（自動反映・承認済み定例）

T3 Code の `schedule_task`（毎日 21:00 JST）には、2026-12-22 に本人承認を得た自動反映ルールを設定済み。

- **対象**：新着動画（`newVideos`）および全行空枠動画（`unenteredVideos`）の `push-draft` → `publish-draft`（新規追加・空枠埋めのみ。既存入力済み行の上書き、`repair-cards`、`clasp`、`git push` は自動実行しない）
- **有効期限**：**2027-06-30 まで**（期限後は下書き・ドライラン報告のみで停止し、延長確認を求める）
- **自動停止条件**：配信中/予定・判読不能、確信度 0.90 未満、Scryfall が日英完全一致以外、画像 URL/CMC 欠損、3000 行上限到達、応答不明・エラー時は本番反映せず報告で停止（応答不明時は再送しない）
- **入力保護**：未登録ゲスト・店舗名のプレゼンターは空欄＋テーマ併記、`=`/`+`/`-`/`@` 始まりのテーマは全角記号等へ正規化する
- **認証トークン**：`~/.config/otaku-automation/token`（権限 `600`）を環境変数経由でのみ渡し、中身を読まない・表示しない

## 手動で承認を得てから反映する（例外・既存行修正時）

送信前に対象シート、29列の順序、行数、復元方法、変更前の値を確認する。各操作についてチャットで対象と内容の承認を受け、上記の該当コマンドを次のように実行する。

- 下書き保存は `push-draft` から `--dry-run` を外す。同一ID・紹介順はステータスが「下書き」の場合だけ更新する。「保留」「承認済み」「反映済み」などは維持する。下書きシートで追加・更新・スキップの各件数を確認する。
- 公開には `--video-id="$VIDEO_ID"` または全動画を明示する `--all` の一方だけが必要。対象の「下書き」「承認済み」をすべて確認し、「保留」「反映済み」は除外する。`publish-draft` の `--dry-run` を `--confirm` に置き換える。
  - 任意の `--expected-keys` には確認した全キーを `動画ID:紹介順` のカンマ区切りで渡す。GAS は対象の増減や入れ替えがあると `draft_changed` で停止する。キーが同じままの内容変更は検出できないため、反映直前にも内容を確認する。省略すると指定範囲の実行時点の全対象を反映する。
  - 既存行の A〜I は保持する。J の未チェック（false）と空欄だけの空枠は J〜AC を更新し、J〜Q に手入力があればスキップする。
- 既存行の修正は `repair-cards` から `--dry-run` だけを外す。各要素に `expectedCardName` が必須。現在の L 列と異なる行は更新せず、競合に数える。`updated`（更新）、`notFound`（未検出）、`conflicts`（競合）の件数を照合する。競合があれば最新の行を確認して候補を作り直し、再承認を得る。

HTTP 成功と `ok: true` を確認し、公開・修正後はシートの対象外セル、公開 API の件数・列値、画面の画像・色・CMC を再確認する。応答不明時は再送せず、シートの現状と履歴を先に照合する。

## ローカル検証

```sh
npm test
npm run lint
```
