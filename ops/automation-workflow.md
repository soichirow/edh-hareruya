# オタクカード紹介の更新手順

リポジトリのルートで Node.js 22.13 以降を使う。実行入口は `scripts/otaku-automation/cli.mjs`。外部の npm パッケージは不要。標準出力は JSON、失敗時は標準エラーと終了コード 1。npm 経由で JSON を読むときは `--silent` を付ける。

## 設定

| 環境変数 | 用途・既定値 |
|---|---|
| `OTAKU_API_URL` | 確認用の行配列を返す GET URL。省略時は公開画面と同じ GAS API（上限3000行） |
| `OTAKU_YTDLP_BIN` | 既定は `~/Documents/ChatGPT/移行用/.tools/video-env/bin/yt-dlp` |
| `OTAKU_FFMPEG_BIN` | 既定は同じディレクトリの `ffmpeg` |
| `OTAKU_GAS_WEBHOOK_URL` | 実送信先。対象の doPost を公開した `https://script.google.com/macros/s/デプロイID/exec` のみ（クエリ・フラグメント不可） |
| `OTAKU_GAS_TOKEN` | 実送信用。GAS スクリプトプロパティ `AUTOMATION_API_TOKEN` と対応 |

送信設定は承認済みの実行環境から渡す。値をチャット、コマンド引数、ファイル、ログに残さない。ドライランでは不要。公開 API の GET は GAS 側でアクセスログを更新する。完全にローカルで検証するときは末尾のテストを使う。

## 初回セットアップ

以下は管理者が対象と変更内容の承認を得てから実施する。ローカルテストとドライランには不要。

1. 対象のスプレッドシートと紐づく GAS プロジェクト、現行のデプロイ版、復元手順を確認する。安全な環境で `openssl rand -hex 32` で生成した値を、GAS のプロジェクト設定にあるスクリプトプロパティ `AUTOMATION_API_TOKEN` と実行環境の `OTAKU_GAS_TOKEN` に設定する。認証値は空白や制御文字を含まない32〜256文字とし、JSON 本文で送る。クエリや Bearer ヘッダーを代用しない。生成値を共有画面やログに残さない。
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

初回に `info.json`、`ja.json3`、`transcript.txt`、`meta.json`、`video.mp4`、`frames/frame_MM-SS.jpg` を保存する。発話と均等サンプルから25秒以内の重複を除いた最大16点に、手動指定分を追加する。同一 ID の再実行は取得済み素材を再利用する。`--skip-video` で動画と画像を省略できる。この場合は時刻指定不可。再実行で `--skip-video` を指定すると、取得済み動画を残して前回の管理対象フレームを除く。通常の再実行でも前の追加時刻は引き継がない。手作業の画像は `frames/` の外へ置く。新規取得時の `info.json` には必要なメタデータだけを保存する。旧版のファイルに署名付き URL が含まれる場合があるので、共有・添付を避ける。

`prepare` と `enrich` は同じ保存先で同時に実行できない。出力先には公開用の `docs/`、GAS の `gas/`、シンボリックリンク、親ディレクトリ参照を使わない。ファイル名の誤りや作業中の変更で停止したら、次の手順で確認する。

- `.otaku-prepare-incomplete` があれば同じ動画の素材を確認し、`prepare` を完了させる。`info.json` の破損・欠損がある場合は元の保存先を保全し、別の空ディレクトリで取得し直す。素材を更新したら `enrich` をやり直す。
- `.otaku-enrich-incomplete` があれば前回の JSON が残っていても使わない。入力と素材を照合し直して `enrich` を完了させる。修正候補がない回の `repairs.json` は空配列になる。
- `.otaku-work.lock/` が残っていたら先行処理の有無を確認する。処理中なら完了を待つ。強制終了後や `.otaku-previous-frames/` が残ったときは、元の保存先を保全して別の空ディレクトリでやり直す。ロックを消したり、途中のファイルだけを取り出して送ったりしない。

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

- 下書き保存は `push-draft` から `--dry-run` を外す。同一ID・紹介順はステータスが「下書き」の場合だけ更新する。「保留」「承認済み」「反映済み」などは維持する。同じ内容の再送は更新日時を変えずスキップする。自動保存後に手編集がある行や、旧版で作られた下書きを異なる内容に更新する場合は `draft_changed` で止まる。シートで対象と手修正を確認する。下書きシートで追加・更新・スキップの各件数を確認する。
- 公開には `--video-id="$VIDEO_ID"` または全動画を明示する `--all` の一方だけが必要。対象の「下書き」「承認済み」をすべて確認し、「保留」「反映済み」は除外する。`publish-draft` の `--dry-run` を `--confirm` に置き換える。
  - 任意の `--expected-keys` には確認した全キーを `動画ID:紹介順` のカンマ区切りで渡す。GAS は対象の増減や入れ替えがあると `draft_changed` で停止する。新しい GAS では自動保存した「下書き」の手編集も検知する。キーの指定だけでは、旧版の下書き、正規の再保存、承認済みにした編集までは区別できないので反映直前に内容も確認する。省略すると指定範囲の実行時点の全対象を反映する。
  - 既存行の A〜I は保持する。J の未チェック（false）と空欄だけの空枠は J〜AC を更新し、J〜AC に値や数式があればスキップする。数値の0、J 以外の false、空文字を返す数式も保護する。
- 既存行の修正は `repair-cards` から `--dry-run` だけを外す。各要素に `expectedCardName` が必須。現在の L 列と異なる行は更新せず、競合に数える。直前と同じ修正を手直し後に再送した場合や、変更対象に数式がある場合も競合となる。`updated`（更新）、`skipped`（変更なし。0件なら省略）、`notFound`（未検出）、`conflicts`（競合）の件数を照合する。競合があれば最新の行を確認して候補を作り直し、再承認を得る。

HTTP 成功、`ok: true`、処理件数の整合を確認し、公開・修正後はシートの対象外セル、公開 API の件数・列値、画面の画像・色・CMC を再確認する。タイムアウト、5xx、ログイン画面、途中切断、不明な応答、確定失敗では自動再送しない。更新の一部が完了している可能性がある。対象キーごとに DB、下書きの状態、動画一覧、版履歴を先に照合する。

## 停止時の確認

- `row_limit` はデータ行が3000件以上、または今回の追加で到達する状態。取得範囲を確定できるようになるまで自動反映を保留する。
- `header_mismatch` は DB 29列・下書き33列・動画一覧7列の順序や名称を確認する。`draft_changed`、`source-rows-changed`、`lock_timeout` は先行実行と手編集を確認し、対象を取り直す。
- Scryfall の `rate-limited`、`consecutive-failures`、`time-budget` は待機指示と完了行を確認してから再開する。`write-unknown` は実際の書き込み状況が確認できるまで再開しない。
- 新しい GAS はスクリプトプロパティ `otaku.draft.<キー>` に自動保存した入力と保存結果のハッシュ、`otaku.repair.<キー>` に直近の修正内容のハッシュを保存する。下書き分は反映時に削除する。プロパティの書き込み失敗時も実シートを先に照合する。
- GAS の日次メール通知では `videoNoticePendingDate` が当日で、`videoNoticeDate` が当日でなければ送信結果を照合する。同日中の自動再送を抑止する。毎日21時の CLI 定例の設定はこのメール通知と独立している。

## 29列のローカルバックアップ・復旧訓練

対象は承認済みのローカルコピー。コマンドはネットワークも認証情報も使わない。元データはヘッダーを先頭に含む A〜AC の二次元 JSON 配列とし、空欄は空文字列にする。型は文字列、有限数、真偽値を区別する。すでに保存済みの公開 API の行オブジェクト配列も全行の列名と順序が一致し、1〜2999行であれば利用できる。取得範囲や欠落は自動判定できないので元の行数と照合する。空配列および3000行以上の API データを完全なバックアップとして扱わない。

1. 元のコピーを Git 対象外の `.otaku-backups/` に保管し、操作ごとに未使用のファイル名を指定する。以下の例では `source.json` が正常時のコピー、`check.json` が検証したい別のコピー。
2. `snapshot` で値と SHA-256 チェックサムを新規保存する。保存直後に再読込し、`matches` が true であることを確認する。
3. `verify` で比較する。終了コード1なら反映を止める。差分はセル値を含めず、変更セル数と先頭20箇所の行・列番号（1始まり）を返す。行削除後のずれも差分に含む。
4. `restore-copy` で別名の二次元配列へ復元し、再度 `verify` する。29列の完全一致、`matches: true`、`changedCells: 0` を確認する。既存ファイルへの上書きは拒否される。

```sh
backup=scripts/otaku-automation/backup.mjs
dir=.otaku-backups
node "$backup" snapshot "$dir/source.json" "$dir/before.snapshot.json"
node "$backup" verify "$dir/before.snapshot.json" "$dir/check.json"
node "$backup" restore-copy "$dir/before.snapshot.json" "$dir/restored.json"
node "$backup" verify "$dir/before.snapshot.json" "$dir/restored.json"
```

復元対象は JSON の値。数式、日付の表示形式、入力規則、権限、シートの版履歴は保存されない。チェックサムは偶発的な破損検知用で、元データと一緒に書き換えられた場合の真正性は保証しない。実シートを復元する場合は事前に版履歴と別保管の正常なバックアップを確認し、復元範囲を確定して別途承認を取る。ローカルコピーやスナップショットを配信・コミットしない。

## ローカル検証

```sh
npm test
npm run lint
```
