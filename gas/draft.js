const DB_HEADERS = [
  '動画タイトル', 'ID', '公開日(UTC)', '公開日(JST)', '動画URL', 'サムネイルURL', '再生時間',
  '話数', '紹介順', '今のうちだぞ', 'プレゼンター', '紹介カード', '関連する統率者',
  '関連する統率者2', '関連カード', 'テーマ', '上位互換？', 'カード名 (日本語)',
  'カード名 (英語)', 'マナコスト', 'カードタイプ', 'オラクルテキスト', 'Power',
  'Toughness', 'Colors', 'Color Identity', '画像URL', 'Scryfall', 'CMC',
];
const DRAFT_SHEET_NAME = '自動抽出下書き';
const DRAFT_HEADERS = DB_HEADERS.concat(['ステータス', '確信度', '根拠・メモ', '更新日時']);

// 既知の失敗だけを、入力値や例外メッセージを含まないコードに変換する。
class DraftError_ extends Error {
  constructor(code, message = code) {
    super(message);
    this.code = code;
  }
}

function draftTimestamp_() {
  return Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
}

function readRowsChecked_(sheet, headers) {
  if (!sheet) throw new DraftError_('header_mismatch', 'シートがありません');
  const [actual, ...rows] = sheet.getDataRange().getValues();
  if (!actual || actual.length !== headers.length || headers.some((h, i) => actual[i] !== h)) {
    throw new DraftError_('header_mismatch', 'シートのヘッダーが一致しません');
  }
  return rows;
}

function cardKey_(id, order) {
  if (typeof id !== 'string' || !id.trim() ||
      !['string', 'number'].includes(typeof order) ||
      !Number.isSafeInteger(Number(order)) || Number(order) < 1) {
    throw new DraftError_('invalid_input', 'ID と紹介順が必要です');
  }
  return id.trim() + ':' + Number(order);
}

function indexCards_(rows, targetIds) {
  const index = new Map();
  rows.forEach((row, i) => {
    const id = String(row[1] ?? '').trim();
    if (!id || !targetIds.has(id)) return;
    const key = cardKey_(id, row[8]);
    if (index.has(key)) throw new DraftError_('duplicate_key', 'ID と紹介順が重複しています');
    index.set(key, { row, position: i + 2 });
  });
  return index;
}

// 外部入力をスプレッドシートの数式として実行しない。
function draftCell_(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    if (/^\s*=/.test(value)) throw new DraftError_('invalid_input', '数式は指定できません');
    return value;
  }
  if (typeof value === 'boolean' || Number.isFinite(value)) return value;
  throw new DraftError_('invalid_input', 'セルには文字列、数値または真偽値を指定してください');
}

function insertRowsAt_(sheet, position, rows) {
  if (!rows.length) return;
  sheet.insertRowsAfter(position - 1, rows.length);
  sheet.getRange(position, 1, rows.length, rows[0].length).setValues(rows);
}

function upsertDraftRows_(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new DraftError_('invalid_input', 'rows が必要です');
  const now = draftTimestamp_();
  const incoming = new Map();
  for (const row of rows) {
    const key = cardKey_(row?.ID, row?.['紹介順']);
    if (incoming.has(key)) throw new DraftError_('duplicate_key');
    const cells = DB_HEADERS.map(h => draftCell_(row[h]));
    cells[1] = row.ID.trim();
    cells[8] = Number(row['紹介順']);
    cells.push(draftCell_(row['ステータス'] || '下書き'), draftCell_(row['確信度']),
      draftCell_(row['根拠・メモ']), now);
    incoming.set(key, cells);
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(DRAFT_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(DRAFT_SHEET_NAME);
    const width = sheet.getMaxColumns();
    if (width < DRAFT_HEADERS.length) sheet.insertColumnsAfter(width, DRAFT_HEADERS.length - width);
    sheet.appendRow(DRAFT_HEADERS);
  }
  const targetIds = new Set(rows.map(row => row.ID.trim()));
  const existing = indexCards_(readRowsChecked_(sheet, DRAFT_HEADERS), targetIds);
  let skipped = 0;
  let updated = 0;
  const additions = [];
  for (const [key, cells] of incoming) {
    const match = existing.get(key);
    if (!match) {
      additions.push(cells);
    } else if (match.row[29] !== '下書き') {
      skipped++;
    } else {
      sheet.getRange(match.position, 1, 1, cells.length).setValues([cells]);
      updated++;
    }
  }
  insertRowsAt_(sheet, 2, additions);
  return { inserted: additions.length, updated, skipped, total: incoming.size };
}

function pendingDrafts_(sheet, videoId) {
  if (!sheet) return [];
  const rows = readRowsChecked_(sheet, DRAFT_HEADERS);
  const pending = [];
  rows.forEach((row, i) => {
    if (!['下書き', '承認済み'].includes(row[29])) return;
    if (videoId !== undefined && String(row[1]).trim() !== videoId) return;
    pending.push({ row, position: i + 2 });
  });
  return pending;
}

function checkExpectedKeys_(pending, expectedKeys) {
  if (expectedKeys === undefined) return;
  if (!Array.isArray(expectedKeys) || expectedKeys.some(key => typeof key !== 'string')) {
    throw new DraftError_('invalid_input');
  }
  const expected = new Set(expectedKeys);
  const actual = new Set(pending.map(({ row }) => cardKey_(String(row[1]), row[8])));
  if (actual.size !== pending.length) throw new DraftError_('duplicate_key');
  if (expected.size !== expectedKeys.length || actual.size !== expected.size ||
      expectedKeys.some(key => !actual.has(key))) throw new DraftError_('draft_changed');
}

function publishApprovedDrafts(options = {}) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(DRAFT_SHEET_NAME);
  const pending = pendingDrafts_(sheet, options.videoId);
  const result = { inserted: 0, updated: 0, skipped: 0, videoIds: [] };
  checkExpectedKeys_(pending, options.expectedKeys);
  if (!pending.length) return result;

  if (!options.skipUi && SpreadsheetApp.getUi) {
    const ui = SpreadsheetApp.getUi();
    const titles = [...new Set(pending.map(({ row }) => row[0] || row[1]))];
    const answer = ui.alert('下書きを本番へ反映',
      pending.length + ' 件を反映しますか？\n' + titles.join('\n'), ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES && answer !== ui.Button.OK) return result;

    // ダイアログ表示中はロックを保持できない。確認後に取得し、対象の変更を検知する。
    return withDraftLock_(() => {
      if (JSON.stringify(pendingDrafts_(sheet, options.videoId)) !== JSON.stringify(pending)) {
        throw new DraftError_('draft_changed', '確認中に下書きが変更されました。もう一度確認してください');
      }
      return applyDrafts_(ss, sheet, pending, options, result);
    });
  }
  return applyDrafts_(ss, sheet, pending, options, result);
}

function hasManualEntry_(row) {
  // 未チェックの J 列は空枠。K〜Q は数値の 0 なども入力値として保護する。
  return row[9] === true || (typeof row[9] === 'string' && row[9].trim() !== '') ||
    row.slice(10, 17).some(value => String(value ?? '').trim() !== '');
}

function applyDrafts_(ss, sheet, pending, options, result) {
  const db = ss.getSheetByName(DB_SHEET_NAME);
  const targetIds = new Set(pending.map(({ row }) => String(row[1]).trim()));
  const existing = indexCards_(readRowsChecked_(db, DB_HEADERS), targetIds);
  const seen = new Set();
  const applied = [];
  const videos = new Map();
  const updates = [];
  const additions = new Map();
  for (const draft of pending) {
    const row = draft.row.slice(0, DB_HEADERS.length)
      .map(value => typeof value === 'string' ? draftCell_(value) : value);
    const id = String(row[1]).trim();
    const key = cardKey_(id, row[8]);
    if (seen.has(key)) throw new DraftError_('duplicate_key', '下書きの ID と紹介順が重複しています');
    seen.add(key);
    const match = existing.get(key);
    if (match) {
      if (options.overwriteExisting !== true && hasManualEntry_(match.row)) {
        result.skipped++;
        continue;
      }
      updates.push({ position: match.position, row });
    } else {
      if (!additions.has(id)) additions.set(id, []);
      additions.get(id).push(row);
    }
    applied.push(draft);
    if (!videos.has(id)) videos.set(id, row.slice(0, 7));
  }

  for (const { position, row } of updates) {
    db.getRange(position, 10, 1, DB_HEADERS.length - 9).setValues([row.slice(9)]);
  }
  insertMissingCards_(db, existing, additions);
  const videoSheet = ss.getSheetByName('動画自動取得');
  if (videoSheet && videos.size) {
    const ids = new Set(videoSheet.getDataRange().getValues().slice(1).map(row => String(row[1])));
    insertRowsAt_(videoSheet, 2, [...videos.values()].filter(row => !ids.has(String(row[1]))));
  }
  const now = draftTimestamp_();
  for (const { position } of applied) {
    sheet.getRange(position, 30).setValue('反映済み');
    sheet.getRange(position, 33).setValue(now);
  }
  result.updated = updates.length;
  result.inserted = applied.length - updates.length;
  result.videoIds = [...videos.keys()];
  return result;
}

// 新規動画は先頭へ。既存動画の欠番は同じ動画の紹介順に合わせて挿入する。
function insertMissingCards_(db, existing, additions) {
  const newVideos = [];
  const batches = new Map();
  for (const [id, rows] of additions) {
    const siblings = [...existing.values()].filter(({ row }) => String(row[1]).trim() === id);
    rows.sort((a, b) => Number(a[8]) - Number(b[8]));
    if (!siblings.length) {
      newVideos.push(...rows);
      continue;
    }
    for (const row of rows) {
      const next = siblings.find(item => Number(item.row[8]) > Number(row[8]));
      const position = next ? next.position : siblings[siblings.length - 1].position + 1;
      // 隣接する動画の末尾と先頭が同じ挿入位置を共有する場合も、動画を分断しない。
      if (!batches.has(position)) batches.set(position, { tail: [], head: [] });
      const batch = batches.get(position);
      if (next) batch.head.push(row);
      else batch.tail.push(row);
    }
  }
  for (const position of [...batches.keys()].sort((a, b) => b - a)) {
    const { tail, head } = batches.get(position);
    insertRowsAt_(db, position, tail.concat(head));
  }
  insertRowsAt_(db, 2, newVideos);
}

function publishDraftsFromMenu() {
  const result = publishApprovedDrafts({ skipUi: false });
  SpreadsheetApp.getUi().alert('追加 ' + result.inserted + ' 件、更新 ' + result.updated +
    ' 件、スキップ ' + result.skipped + ' 件');
  return result;
}

function repairDatabaseCards_(repairs) {
  if (!Array.isArray(repairs) || !repairs.length) throw new DraftError_('invalid_input', 'repairs が必要です');
  const db = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DB_SHEET_NAME);
  const targetIds = new Set(repairs.map(item => String(item?.videoId ?? '').trim()));
  const existing = indexCards_(readRowsChecked_(db, DB_HEADERS), targetIds);
  const notFound = [];
  const conflicts = [];
  const changes = [];
  const seen = new Set();
  for (const item of repairs) {
    const { videoId, order, expectedCardName, fields } = item ?? {};
    if (typeof expectedCardName !== 'string' || !expectedCardName.trim() ||
        !fields || typeof fields !== 'object' || Array.isArray(fields)) {
      throw new DraftError_('invalid_input');
    }
    const key = cardKey_(videoId, order);
    if (seen.has(key)) throw new DraftError_('duplicate_key');
    seen.add(key);
    const match = existing.get(key);
    if (!match) {
      notFound.push({ videoId, order });
      continue;
    }
    if (String(match.row[11] ?? '').trim() !== expectedCardName.trim()) {
      conflicts.push({ videoId, order });
      continue;
    }
    const cells = Object.entries(fields)
      .filter(([name]) => DB_HEADERS.indexOf(name) >= 9)
      .map(([name, value]) => [DB_HEADERS.indexOf(name) + 1, draftCell_(value)]);
    if (cells.length) changes.push({ position: match.position, cells });
  }
  // 対象外セルの数式を値に置き換えないよう、指定された列だけを書き込む。
  for (const { position, cells } of changes) {
    for (const [col, value] of cells) db.getRange(position, col).setValue(value);
  }
  return { updated: changes.length, notFound, conflicts };
}

function withDraftLock_(operation) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
  } catch {
    throw new DraftError_('lock_timeout');
  }
  try {
    return operation();
  } finally {
    try {
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  }
}

function tokenMatches_(expected, supplied) {
  if (typeof supplied !== 'string' || supplied.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return diff === 0;
}

function draftJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function runDraftAction_(payload) {
  if (payload.action === 'upsert_draft') return upsertDraftRows_(payload.rows);
  if (payload.action !== 'publish_draft' && payload.action !== 'repair_cards') {
    throw new DraftError_('unknown_action');
  }
  if (payload.approved !== true) throw new DraftError_('approval_required');
  if (payload.action === 'repair_cards') return repairDatabaseCards_(payload.repairs);

  const { videoId, all, expectedKeys } = payload;
  if ((videoId !== undefined) === (all === true) ||
      (videoId !== undefined && (typeof videoId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(videoId)))) {
    throw new DraftError_('invalid_input');
  }
  return publishApprovedDrafts({
    videoId, expectedKeys, overwriteExisting: payload.overwriteExisting === true, skipUi: true,
  });
}

function doPost(e) {
  try {
    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch {
      throw new DraftError_('invalid_json');
    }
    const token = PropertiesService.getScriptProperties().getProperty('AUTOMATION_API_TOKEN');
    if (!token?.trim()) throw new DraftError_('token_not_configured');
    if (token.trim().length < 32) throw new DraftError_('token_too_short');
    if (!tokenMatches_(token, payload?.token)) throw new DraftError_('unauthorized');

    const result = withDraftLock_(() => runDraftAction_(payload));
    return draftJson_({ ok: true, result });
  } catch (error) {
    const code = error instanceof DraftError_ ? error.code : 'operation_failed';
    console.error('doPost failed: ' + code);
    return draftJson_({ ok: false, error: code });
  }
}
