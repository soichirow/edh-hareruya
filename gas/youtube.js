/**
 * YouTube動画取得
 * 晴れる屋MTGチャンネルから「オタクカード」を含む動画を取得
 */

const HARERUYA_CHANNEL_ID = 'UC1l7GtlvAmCOXRlxjImbWvw';
const VIDEO_HEADER = ['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間'];

/**
 * オタクカード動画かどうかを判定
 * @param {Object} item - YouTube Videos.list のアイテム
 * @return {boolean}
 */
function isOtakuCardVideo_(item) {
  const title = item.snippet && item.snippet.title ? item.snippet.title : '';
  if (!title.includes('オタクカード')) return false;
  if (item.snippet.liveBroadcastContent && item.snippet.liveBroadcastContent !== 'none') return false;
  return true;
}

/**
 * 動画アイテムからシート用の行データを生成
 * @param {Object} item - YouTube Videos.list のアイテム
 * @return {Array}
 */
function extractVideoRow_(item) {
  const title = item.snippet.title;
  const videoId = item.id;
  const publishedAtUTC = item.snippet.publishedAt;
  const publishedDateJST = Utilities.formatDate(new Date(publishedAtUTC), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  const thumbnailUrl = (item.snippet.thumbnails && item.snippet.thumbnails.high)
    ? item.snippet.thumbnails.high.url
    : ((item.snippet.thumbnails && item.snippet.thumbnails.default) ? item.snippet.thumbnails.default.url : '');
  const durationISO = (item.contentDetails && item.contentDetails.duration) ? item.contentDetails.duration : '';
  const duration = convertISO8601ToTime(durationISO);
  return [title, videoId, publishedAtUTC, publishedDateJST, url, thumbnailUrl, duration];
}

/**
 * ISO8601の再生時間を "HH:mm:ss" に変換
 * @param {string} duration - ISO8601形式（例: "PT1H30M45S"）
 * @return {string} "HH:mm:ss" 形式
 */
function convertISO8601ToTime(duration) {
  const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return '';
  const hours = parseInt(match[1] || 0, 10);
  const minutes = parseInt(match[2] || 0, 10);
  const seconds = parseInt(match[3] || 0, 10);
  const hh = hours > 0 ? String(hours).padStart(2, '0') : '00';
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hh + ':' + mm + ':' + ss;
}

/**
 * 最新動画の差分更新（メニュー: 最新動画取得）
 * 「動画自動取得」シートに、まだ存在しない動画だけを追加する
 */
function newUpdate() {
  // YouTubeから最新50件取得
  const channelResponse = YouTube.Channels.list('contentDetails', { id: HARERUYA_CHANNEL_ID });
  const uploadsPlaylistId = channelResponse.items[0].contentDetails.relatedPlaylists.uploads;

  const playlistResponse = YouTube.PlaylistItems.list('snippet,contentDetails', {
    playlistId: uploadsPlaylistId,
    maxResults: 50,
    pageToken: '',
  });

  if (!playlistResponse.items) {
    Logger.log('動画が取得できませんでした');
    return 0;
  }

  const videoIds = playlistResponse.items.map(function(item) { return item.contentDetails.videoId; }).join(',');
  const videoDetails = YouTube.Videos.list('contentDetails,snippet,liveStreamingDetails', { id: videoIds });

  const candidates = videoDetails.items.filter(isOtakuCardVideo_).map(extractVideoRow_);
  return withDraftLock_(() => insertNewVideos_(candidates));
}

function videoIdsInSheet_(sheet) {
  const count = sheet.getLastRow() - 1;
  if (count < 1) return new Set();
  return new Set(sheet.getRange(2, 2, count, 1).getValues().map(([id]) => String(id).trim()));
}

function insertNewVideos_(candidates) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName('動画自動取得');
  if (!sheet) {
    sheet = ss.insertSheet('動画自動取得');
    sheet.appendRow(VIDEO_HEADER);
  }

  // API待機中に下書き反映や別の更新が完了している可能性がある。
  const existingIds = videoIdsInSheet_(sheet);
  const newRows = [];
  for (const row of candidates) {
    const id = String(row[1]);
    if (existingIds.has(id)) continue;
    existingIds.add(id);
    newRows.push(row);
  }

  const db = ss.getSheetByName('データベース');
  const slots = [];
  if (db && newRows.length) {
    const dbIds = videoIdsInSheet_(db);
    const width = db.getLastColumn() || 29;
    for (const row of newRows) {
      if (dbIds.has(String(row[1]))) continue;
      const episode = extractEpisodeNumber_(row[0]);
      for (let order = 1; order <= 4; order++) {
        slots.push([...row, episode, order, ...Array(width - 9).fill('')]);
      }
    }
  }
  insertRowsAt_(sheet, 2, newRows);
  if (slots.length) insertRowsAt_(db, 2, slots);
  Logger.log('最新動画取得: 新規 ' + newRows.length + '件を追加（データベースに ' + slots.length + '行）');
  return newRows.length;
}

/**
 * 開始日以降の動画のうち、紹介カードがまだ1件も入力されていない動画を返す。
 * データベースに該当行がない動画も、入力待ちとして扱う。
 */
function findUnenteredVideos_(ss, startDateJst) {
  const videoSheet = ss.getSheetByName('動画自動取得');
  const dbSheet = ss.getSheetByName('データベース');
  if (!videoSheet || !dbSheet) throw new Error('動画自動取得またはデータベースシートがありません');

  const dbRows = dbSheet.getDataRange().getValues();
  if (dbRows[0][1] !== 'ID' || dbRows[0][11] !== '紹介カード') {
    throw new Error('データベースシートの列構成が想定と異なります');
  }
  const enteredIds = {};
  for (let i = 1; i < dbRows.length; i++) {
    const id = String(dbRows[i][1] || '').trim();
    if (id && String(dbRows[i][11] || '').trim()) enteredIds[id] = true;
  }

  const videoRows = videoSheet.getDataRange().getValues();
  if (videoRows[0][1] !== '動画ID' || videoRows[0][2] !== '公開日(UTC)') {
    throw new Error('動画自動取得シートの列構成が想定と異なります');
  }
  const pending = [];
  const seen = {};
  for (let i = 1; i < videoRows.length; i++) {
    const id = String(videoRows[i][1] || '').trim();
    if (!id || seen[id] || enteredIds[id]) continue;
    const publishedAt = new Date(videoRows[i][2]);
    if (isNaN(publishedAt.getTime())) continue;
    const publishedDateJst = Utilities.formatDate(publishedAt, 'Asia/Tokyo', 'yyyy-MM-dd');
    if (publishedDateJst < startDateJst) continue;
    seen[id] = true;
    pending.push({ title: String(videoRows[i][0] || ''), id: id });
  }
  return pending;
}

/** YouTubeを更新し、未入力動画があれば実行アカウント本人へ1日1通通知する。 */
function checkYouTubeUpdatesDaily() {
  newUpdate();
  const today = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
  const properties = PropertiesService.getScriptProperties();
  const startDateJst = properties.getProperty('videoNoticeStartDateJst') || today;
  const pending = findUnenteredVideos_(SpreadsheetApp.getActiveSpreadsheet(), startDateJst);
  if (pending.length === 0) return 0;

  const recipient = Session.getEffectiveUser().getEmail();
  if (!recipient) throw new Error('通知先メールアドレスを取得できません');
  if (properties.getProperty('videoNoticeDate') === today) return pending.length;

  const lines = pending.slice(0, 20).map(function(video) {
    return video.title + '\nhttps://www.youtube.com/watch?v=' + encodeURIComponent(video.id);
  });
  if (pending.length > 20) lines.push('ほか ' + (pending.length - 20) + ' 件');
  MailApp.sendEmail({
    to: recipient,
    subject: '【オタクカード】紹介カード未入力の動画 ' + pending.length + '件',
    body: '次の動画は紹介カードがまだ入力されていません。\n\n' + lines.join('\n\n') + '\n\nデータベースの「紹介カード」列を確認してください。',
  });
  properties.setProperty('videoNoticeDate', today);
  return pending.length;
}

/** 日次トリガーを重複させずに設定する。GAS上で一度だけ手動実行する。 */
function setupDailyVideoCheck() {
  if (!Session.getEffectiveUser().getEmail()) throw new Error('通知先メールアドレスを取得できません');
  const handler = 'checkYouTubeUpdatesDaily';
  const properties = PropertiesService.getScriptProperties();
  if (!properties.getProperty('videoNoticeStartDateJst')) {
    properties.setProperty('videoNoticeStartDateJst', Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd'));
  }
  const exists = ScriptApp.getProjectTriggers().some(function(trigger) {
    return trigger.getHandlerFunction() === handler;
  });
  if (exists) return false;
  ScriptApp.newTrigger(handler).timeBased().everyDays(1).atHour(9).inTimezone('Asia/Tokyo').create();
  return true;
}

/**
 * タイトルから話数を抽出
 * @param {string} title - 動画タイトル（例: "【MTG】...【EDHオタクカード184】"）
 * @return {number|string} 話数（見つからなければ空文字）
 */
function extractEpisodeNumber_(title) {
  const match = title.normalize('NFKC').match(/オタクカード(?:紹介)?\s*(\d+)/);
  return match ? parseInt(match[1], 10) : '';
}
