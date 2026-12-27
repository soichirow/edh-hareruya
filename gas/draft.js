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

function checkHeaders_(sheet, headers) {
  if (!sheet || sheet.getLastColumn() !== headers.length ||
      sheet.getRange(1, 1, 1, headers.length).getValues()[0].some((value, i) => value !== headers[i])) {
    throw new DraftError_('header_mismatch', 'シートのヘッダーが一致しません');
  }
}

function readRowsChecked_(sheet, headers) {
  checkHeaders_(sheet, headers);
  const count = sheet.getLastRow() - 1;
  return count > 0 ? sheet.getRange(2, 1, count, headers.length).getValues() : [];
}

// Existing sheets also contain non-YouTube keys for special episodes.
function validateId_(id) {
  if (typeof id !== 'string' || !/^(?:[a-zA-Z0-9_][\w-]{0,63}|-[\w-]{10})$/.test(id)) {
    throw new DraftError_('invalid_input', '動画IDが不正です');
  }
  return id;
}

function checkCapacity_(sheet, additions = 0) {
  if (sheet && sheet.getLastRow() - 1 + additions >= 3000) throw new DraftError_('row_limit');
}

function cardKey_(id, order) {
  validateId_(id);
  if (!['string', 'number'].includes(typeof order) || !/^[1-9]\d*$/.test(String(order)) ||
      !Number.isSafeInteger(Number(order))) {
    throw new DraftError_('invalid_input', 'ID と紹介順が必要です');
  }
  return id + ':' + Number(order);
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

// Formula markers after whitespace or invisible format characters are unsafe.
// The narrow exceptions are stored explicitly as text by sheetValues_.
function literalCell_(value, header) {
  return (header === 'ID' && /^(?:-[\w-]{10}|\d+)$/.test(value)) ||
    (['Power', 'Toughness'].includes(header) && /^[+-]\d+$/.test(value)) ||
    (header === 'オラクルテキスト' && /^[+-]\d+[:：]/.test(value));
}

function draftCell_(value, header) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') {
    if (value.length > 50000 || (/^[\s\u200b-\u200f\u2060]*[=+\-@\p{Cc}]/u.test(value) &&
        !literalCell_(value, header))) {
      throw new DraftError_('invalid_input', '数式や制御文字を先頭に指定できません');
    }
    if (value && ['動画URL', 'サムネイルURL', '画像URL', 'Scryfall'].includes(header) &&
        !/^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?:[/?#][^\s\\<>"\p{Cc}]*)?$/iu.test(value)) {
      throw new DraftError_('invalid_input', 'URL が不正です');
    }
    return value;
  }
  if (header === 'ID' || ['動画URL', 'サムネイルURL', '画像URL', 'Scryfall'].includes(header)) {
    throw new DraftError_('invalid_input');
  }
  if (typeof value === 'boolean' || Number.isFinite(value)) return value;
  throw new DraftError_('invalid_input', 'セルには文字列、数値または真偽値を指定してください');
}

function sheetValues_(values, offset = 0) {
  return values.map((value, i) => {
    if (typeof value !== 'string') return value;
    const header = DRAFT_HEADERS[offset + i];
    draftCell_(value, header);
    return literalCell_(value, header) ? "'" + value : value;
  });
}

function insertRowsAt_(sheet, position, rows) {
  if (!rows.length) return;
  const values = rows.map(row => sheetValues_(row));
  sheet.insertRowsAfter(position - 1, values.length);
  sheet.getRange(position, 1, values.length, values[0].length).setValues(values);
}

// Store only fingerprints of managed rows. Sheets may convert dates or times
// when writing, so compare the next request and the saved cells separately.
function fingerprint_(value) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(value), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(digest);
}

function draftContent_(row) {
  return fingerprint_(row.slice(0, DRAFT_HEADERS.length - 1));
}

function assertUnchanged_(sheet, position, previous, protectedColumns) {
  const range = sheet.getRange(position, 1, 1, previous.length);
  if (JSON.stringify(range.getValues()[0]) !== JSON.stringify(previous) ||
      (protectedColumns && range.getFormulas()[0].some((formula, i) => formula && protectedColumns(i + 1)))) {
    throw new DraftError_('draft_changed');
  }
}

function upsertDraftRows_(rows, fromWebhook = false) {
  if (!Array.isArray(rows) || !rows.length) throw new DraftError_('invalid_input', 'rows が必要です');
  const now = draftTimestamp_();
  const incoming = new Map();
  for (const row of rows) {
    const key = cardKey_(row?.ID, row?.['紹介順']);
    if (incoming.has(key)) throw new DraftError_('duplicate_key');
    if (Object.keys(row).some(key => !DRAFT_HEADERS.includes(key)) ||
        typeof row['紹介カード'] !== 'string' || !row['紹介カード'].trim() ||
        (row['ステータス'] !== undefined && !(fromWebhook ? ['下書き'] :
          ['下書き', '保留', '承認済み', '反映済み']).includes(row['ステータス'])) ||
        (row['確信度'] !== undefined && row['確信度'] !== '' &&
          (!Number.isFinite(row['確信度']) || row['確信度'] < 0 || row['確信度'] > 1))) {
      throw new DraftError_('invalid_input');
    }
    const cells = DB_HEADERS.map(h => draftCell_(row[h], h));
    cells[1] = row.ID.trim();
    cells[8] = Number(row['紹介順']);
    cells.push(draftCell_(row['ステータス'] || '下書き'), draftCell_(row['確信度']),
      draftCell_(row['根拠・メモ']), now);
    incoming.set(key, cells);
  }

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (fromWebhook) {
    const db = ss.getSheetByName(DB_SHEET_NAME);
    checkHeaders_(db, DB_HEADERS);
    checkCapacity_(db);
  }
  let sheet = ss.getSheetByName(DRAFT_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(DRAFT_SHEET_NAME);
    const width = sheet.getMaxColumns();
    if (width < DRAFT_HEADERS.length) sheet.insertColumnsAfter(width, DRAFT_HEADERS.length - width);
    sheet.appendRow(DRAFT_HEADERS);
  }
  const targetIds = new Set(rows.map(row => row.ID.trim()));
  const existing = indexCards_(readRowsChecked_(sheet, DRAFT_HEADERS), targetIds);
  const properties = fromWebhook ? PropertiesService.getScriptProperties() : null;
  const updates = [];
  const additions = [];
  const managed = new Map();
  for (const [key, cells] of incoming) {
    const match = existing.get(key);
    if (match) {
      if (match.row[29] !== '下書き') continue;
      if (JSON.stringify(match.row.slice(0, 32)) === JSON.stringify(cells.slice(0, 32))) continue;
      if (properties) {
        const stamp = properties.getProperty('otaku.draft.' + key);
        const [request, saved] = (stamp || '').split(':');
        if (!saved || saved !== draftContent_(match.row) ||
            sheet.getRange(match.position, 1, 1, DRAFT_HEADERS.length).getFormulas()[0].some(Boolean)) {
          throw new DraftError_('draft_changed');
        }
        if (request === draftContent_(cells)) continue;
      }
      updates.push({ position: match.position, previous: match.row, cells });
    } else {
      additions.push(cells);
    }
    if (properties) managed.set(key, draftContent_(cells));
  }
  // Check the entire batch before changing any previously managed row.
  for (const { position, previous } of updates) assertUnchanged_(sheet, position, previous, () => true);
  for (const { position, cells } of updates) {
    sheet.getRange(position, 1, 1, cells.length).setValues([sheetValues_(cells)]);
  }
  insertRowsAt_(sheet, 2, additions);
  if (managed.size) {
    SpreadsheetApp.flush();
    const saved = indexCards_(readRowsChecked_(sheet, DRAFT_HEADERS), targetIds);
    const stamps = {};
    for (const [key, request] of managed) {
      stamps['otaku.draft.' + key] = request + ':' + draftContent_(saved.get(key).row);
    }
    properties.setProperties(stamps, false);
  }
  const skipped = incoming.size - updates.length - additions.length;
  return { inserted: additions.length, updated: updates.length, skipped, total: incoming.size };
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
  if (options.skipUi || !SpreadsheetApp.getUi) return withDraftLock_(() => publishDrafts_(options));
  return publishDrafts_(options);
}

function publishDrafts_(options) {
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
  // Only an unchecked J and empty J:AC cells make a reusable slot.
  return row.slice(9).some((value, i) => !(i === 0 && value === false) &&
    value !== '' && value !== null && value !== undefined);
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
      .map((value, i) => typeof value === 'string' ? draftCell_(value, DB_HEADERS[i]) : value);
    if (typeof row[11] !== 'string' || !row[11].trim()) throw new DraftError_('invalid_input');
    const id = String(row[1]).trim();
    const key = cardKey_(id, row[8]);
    if (options.fromWebhook && draft.row[29] === '下書き') {
      const stamp = PropertiesService.getScriptProperties().getProperty('otaku.draft.' + key);
      if ((stamp && stamp.split(':')[1] !== draftContent_(draft.row)) ||
          sheet.getRange(draft.position, 1, 1, DRAFT_HEADERS.length).getFormulas()[0].some(Boolean)) {
        throw new DraftError_('draft_changed');
      }
    }
    if (seen.has(key)) throw new DraftError_('duplicate_key', '下書きの ID と紹介順が重複しています');
    seen.add(key);
    const match = existing.get(key);
    if (match) {
      if (options.overwriteExisting !== true && (hasManualEntry_(match.row) ||
          db.getRange(match.position, 10, 1, DB_HEADERS.length - 9).getFormulas()[0].some(Boolean))) {
        result.skipped++;
        continue;
      }
      updates.push({ position: match.position, previous: match.row, row });
    } else {
      if (!additions.has(id)) additions.set(id, []);
      additions.get(id).push(row);
    }
    applied.push(draft);
    if (!videos.has(id)) videos.set(id, row.slice(0, 7));
  }

  const videoSheet = ss.getSheetByName('動画自動取得');
  if (videoSheet && videos.size) checkHeaders_(videoSheet, VIDEO_HEADER);
  checkCapacity_(db, applied.length - updates.length);
  // A script lock serializes scripts but does not prevent human edits.
  if (JSON.stringify(pendingDrafts_(sheet, options.videoId)) !== JSON.stringify(pending)) {
    throw new DraftError_('draft_changed');
  }
  if (additions.size) {
    const latest = indexCards_(readRowsChecked_(db, DB_HEADERS), targetIds);
    if (JSON.stringify([...latest]) !== JSON.stringify([...existing])) throw new DraftError_('draft_changed');
  }
  for (const { position, previous } of updates) {
    assertUnchanged_(db, position, previous, col => options.overwriteExisting !== true && col >= 10);
  }
  for (const { position, row } of updates) {
    db.getRange(position, 10, 1, DB_HEADERS.length - 9).setValues([sheetValues_(row.slice(9), 9)]);
  }
  insertMissingCards_(db, existing, additions);
  if (videoSheet && videos.size) {
    const ids = new Set(videoSheet.getDataRange().getValues().slice(1).map(row => String(row[1]).trim()));
    insertRowsAt_(videoSheet, 2, [...videos.values()].filter(row => !ids.has(String(row[1]))));
  }
  const now = draftTimestamp_();
  for (const { position, row } of applied) {
    sheet.getRange(position, 30).setValue('反映済み');
    sheet.getRange(position, 33).setValue(now);
    PropertiesService.getScriptProperties().deleteProperty('otaku.draft.' + cardKey_(String(row[1]).trim(), row[8]));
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
  checkCapacity_(db);
  const targetIds = new Set(repairs.map(item => String(item?.videoId ?? '').trim()));
  const existing = indexCards_(readRowsChecked_(db, DB_HEADERS), targetIds);
  const notFound = [];
  const conflicts = [];
  const changes = [];
  const seen = new Set();
  const properties = PropertiesService.getScriptProperties();
  let skipped = 0;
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
      .map(([name, value]) => [DB_HEADERS.indexOf(name) + 1, draftCell_(value, name)])
      .sort(([a], [b]) => a - b);
    if (!cells.length) throw new DraftError_('invalid_input');
    const changed = cells.filter(([col, value]) => match.row[col - 1] !== value);
    if (!changed.length) {
      skipped++;
      continue;
    }
    const stamp = fingerprint_([expectedCardName.trim(), cells]);
    const property = 'otaku.repair.' + key;
    const formulas = db.getRange(match.position, 1, 1, DB_HEADERS.length).getFormulas()[0];
    if (properties.getProperty(property) === stamp || changed.some(([col]) => formulas[col - 1])) {
      conflicts.push({ videoId, order });
      continue;
    }
    changes.push({ position: match.position, previous: match.row, cells: changed, property, stamp });
  }
  // 対象外セルの数式を値に置き換えないよう、指定された列だけを書き込む。
  for (const { position, previous, cells } of changes) {
    assertUnchanged_(db, position, previous, col => cells.some(([target]) => target === col));
  }
  for (const { position, cells } of changes) {
    for (const [col, value] of cells) db.getRange(position, col).setValue(sheetValues_([value], col - 1)[0]);
  }
  if (changes.length) {
    SpreadsheetApp.flush();
    properties.setProperties(Object.fromEntries(changes.map(change => [change.property, change.stamp])), false);
  }
  return { updated: changes.length, ...(skipped ? { skipped } : {}), notFound, conflicts };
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
  if (typeof expected !== 'string' || typeof supplied !== 'string' ||
      expected.length < 32 || expected.length > 256 || supplied.length > 256) return false;
  let diff = expected.length ^ supplied.length;
  for (let i = 0; i < 256; i++) diff |= expected.charCodeAt(i) ^ supplied.charCodeAt(i);
  return diff === 0;
}

function draftJson_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function runDraftAction_(payload) {
  if (payload.action === 'upsert_draft') return upsertDraftRows_(payload.rows, true);
  if (payload.action !== 'publish_draft' && payload.action !== 'repair_cards') {
    throw new DraftError_('unknown_action');
  }
  if (payload.approved !== true) throw new DraftError_('approval_required');
  if (payload.action === 'repair_cards') return repairDatabaseCards_(payload.repairs);

  const { videoId, all, expectedKeys } = payload;
  if ((videoId !== undefined) === (all === true) || (all !== undefined && typeof all !== 'boolean')) {
    throw new DraftError_('invalid_input');
  }
  if (videoId !== undefined) validateId_(videoId);
  return publishDrafts_({
    videoId, expectedKeys, overwriteExisting: payload.overwriteExisting === true, skipUi: true, fromWebhook: true,
  });
}

function doPost(e) {
  try {
    const body = e?.postData;
    if (typeof body?.contents !== 'string' || body.contents.length > 2000000 ||
        (body.type !== undefined && (typeof body.type !== 'string' ||
          !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(body.type)))) {
      throw new DraftError_('invalid_json');
    }
    let payload;
    try {
      payload = JSON.parse(body.contents);
    } catch {
      throw new DraftError_('invalid_json');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new DraftError_('invalid_json');
    const token = PropertiesService.getScriptProperties().getProperty('AUTOMATION_API_TOKEN');
    if (typeof token !== 'string' || !token.trim()) throw new DraftError_('token_not_configured');
    if (token.trim().length < 32) throw new DraftError_('token_too_short');
    // The Apps Script web event has no standard Authorization header field.
    // Do not accept query parameters or a Bearer prefix as a fallback.
    if (/[\s\p{Cc}]/u.test(token) || !tokenMatches_(token, payload.token) ||
        e.parameter?.token !== undefined || e.parameters?.token !== undefined ||
        Object.keys(e.headers ?? {}).some(key => key.toLowerCase() === 'authorization')) {
      throw new DraftError_('unauthorized');
    }

    const result = withDraftLock_(() => runDraftAction_(payload));
    return draftJson_({ ok: true, result });
  } catch (error) {
    const code = error instanceof DraftError_ ? error.code : 'operation_failed';
    console.error('doPost failed: ' + code);
    return draftJson_({ ok: false, error: code });
  }
}
