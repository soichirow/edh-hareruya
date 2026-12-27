const DB_HEADERS = [
  '動画タイトル', 'ID', '公開日(UTC)', '公開日(JST)', '動画URL', 'サムネイルURL', '再生時間',
  '話数', '紹介順', '今のうちだぞ', 'プレゼンター', '紹介カード', '関連する統率者',
  '関連する統率者2', '関連カード', 'テーマ', '上位互換？', 'カード名 (日本語)',
  'カード名 (英語)', 'マナコスト', 'カードタイプ', 'オラクルテキスト', 'Power',
  'Toughness', 'Colors', 'Color Identity', '画像URL', 'Scryfall', 'CMC',
];
const DRAFT_SHEET_NAME = '自動抽出下書き';
const DRAFT_HEADERS = DB_HEADERS.concat(['ステータス', '確信度', '根拠・メモ', '更新日時']);
const PUBLIC_ROW_LIMIT = 3000;
const MIN_ROWS_FOR_ID_SCAN = 128;
const MAX_LOCAL_GROUPS = 8;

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

// Group consecutive positions so range reads and writes do not scale with every cell.
function rowGroups_(items) {
  const groups = [];
  for (const item of [...items].sort((a, b) => a.position - b.position)) {
    const last = groups[groups.length - 1];
    if (last && last[0].position + last.length === item.position) last.push(item);
    else groups.push([item]);
  }
  return groups;
}

function readRowsChecked_(sheet, headers, targetIds) {
  checkHeaders_(sheet, headers);
  const count = sheet.getLastRow() - 1;
  if (count < 1) return [];
  const readAll = () => sheet.getRange(2, 1, count, headers.length).getValues();
  // One additional ID-column read is worth it only for long, localized operations.
  if (!targetIds || count < MIN_ROWS_FOR_ID_SCAN || targetIds.size > MAX_LOCAL_GROUPS) return readAll();
  const ids = sheet.getRange(2, 2, count, 1).getValues();
  const matches = [];
  ids.forEach(([value], index) => {
    const id = String(value ?? '').trim();
    if (targetIds.has(id)) matches.push({ id, position: index + 2 });
  });
  const groups = rowGroups_(matches);
  if (groups.length > MAX_LOCAL_GROUPS || matches.length > count / 2) return readAll();
  // Preserve absolute row indexes for sparse matches, including disjoint episodes.
  const rows = [];
  for (const group of groups) {
    const values = sheet.getRange(group[0].position, 1, group.length, headers.length).getValues();
    group.forEach(({ id, position }, i) => {
      if (String(values[i][1]).trim() !== id) throw new DraftError_('draft_changed');
      rows[position - 2] = values[i];
    });
  }
  return rows;
}

function readFormulas_(sheet, items, start, width) {
  const formulas = new Map();
  for (const group of rowGroups_(items)) {
    const values = sheet.getRange(group[0].position, start, group.length, width).getFormulas();
    group.forEach(({ position }, i) => formulas.set(position, values[i]));
  }
  return formulas;
}

function assertBatchUnchanged_(sheet, changes, protectedColumn) {
  for (const group of rowGroups_(changes)) {
    const range = sheet.getRange(group[0].position, 1, group.length, group[0].previous.length);
    const values = range.getValues();
    const formulas = range.getFormulas();
    group.forEach((change, i) => {
      if (change.previous.some((value, j) => {
        const current = values[i][j];
        if (isSheetDate_(value) && isSheetDate_(current)) return value.getTime() !== current.getTime();
        return current !== value;
      }) || formulas[i].some((formula, j) => formula && protectedColumn(j + 1, change))) {
        throw new DraftError_('draft_changed');
      }
    });
  }
}

function writeColumnBlock_(sheet, items, column, select) {
  for (const group of rowGroups_(items)) {
    const values = group.map(select);
    const position = group[0].position;
    if (values.length === 1 && values[0].length === 1) sheet.getRange(position, column).setValue(values[0][0]);
    else sheet.getRange(position, column, values.length, values[0].length).setValues(values);
  }
}

// Existing sheets also contain non-YouTube keys for special episodes.
function validateId_(id) {
  if (typeof id !== 'string' || !/^(?:[a-zA-Z0-9_][\w-]{0,63}|-[\w-]{10})$/.test(id)) {
    throw new DraftError_('invalid_input', '動画IDが不正です');
  }
  return id;
}

function checkCapacity_(sheet, additions = 0) {
  if (sheet && sheet.getLastRow() - 1 + additions >= PUBLIC_ROW_LIMIT) throw new DraftError_('row_limit');
}

function cardKey_(id, order) {
  validateId_(id);
  const raw = String(order);
  if (raw.length > 64) throw new DraftError_('invalid_input', 'ID と紹介順が必要です');
  const canonical = raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw;
  if (!['string', 'number'].includes(typeof order) || !/^[1-9]\d*(?:\.\d+)?$/.test(raw) ||
      Number(raw) > Number.MAX_SAFE_INTEGER || String(Number(raw)) !== canonical) {
    throw new DraftError_('invalid_input', 'ID と紹介順が必要です');
  }
  return id + ':' + canonical;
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
    (['Power', 'Toughness'].includes(header) && /^[+-]\d+(?: \/\/ (?:[+-]?\d+|\*)?)?$/.test(value)) ||
    (header === 'オラクルテキスト' && /^[+-](?:\d+|X)[:：]/.test(value));
}

function draftCell_(value, header) {
  if (value === undefined || value === null) return '';
  if (header === 'CMC' && value !== '' && !validCmc_(value)) throw new DraftError_('invalid_input');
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

function isSheetDate_(value) {
  return value && typeof value === 'object' && Object.prototype.toString.call(value) === '[object Date]';
}

function validCmc_(value) {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0;
  return typeof value === 'string' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value.trim()) && Number.isFinite(Number(value));
}

function sameCell_(column, before, after) {
  if (before === after) return true;
  // Only numeric sheet columns allow coercion. Checkboxes and empty cells stay distinct.
  if (![8, 23, 24, 29].includes(column) || typeof before === typeof after) return false;
  const text = typeof before === 'string' ? before : after;
  const number = typeof before === 'number' ? before : after;
  return typeof text === 'string' && /^-?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) &&
    Number.isFinite(number) && Number(text) === number;
}

function matchesSavedDraft_(expected, saved) {
  return expected.slice(0, DRAFT_HEADERS.length - 1).every((value, i) => {
    const stored = saved[i];
    if (sameCell_(i + 1, value, stored)) return true;
    if (i === 8) return Number(stored) === value; // already validated by cardKey_
    if (i === 9 && value === '' && stored === false) return true;
    if (!isSheetDate_(stored)) return false;
    if (i === 2) return Date.parse(value) === stored.getTime();
    if (i === 3) return Utilities.formatDate(stored, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss') === value;
    return i === 6 && Utilities.formatDate(stored, 'Asia/Tokyo', 'HH:mm:ss') === value;
  });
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

// The saved digest protects manual edits. Check permitted type conversions
// against the actual row before recording its digest or skipping a retry.
function fingerprint_(value) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, JSON.stringify(value), Utilities.Charset.UTF_8);
  return Utilities.base64EncodeWebSafe(digest);
}

function draftContent_(row) {
  return fingerprint_(row.slice(0, DRAFT_HEADERS.length - 1));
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
  const targetIds = new Set(rows.map(row => row.ID.trim()));
  const existing = sheet ? indexCards_(readRowsChecked_(sheet, DRAFT_HEADERS, targetIds), targetIds) : new Map();
  const properties = fromWebhook ? PropertiesService.getScriptProperties() : null;
  const current = properties?.getProperties();
  const updates = [];
  const additions = [];
  const managed = new Set();
  for (const [key, cells] of incoming) {
    const match = existing.get(key);
    if (match) {
      if (match.row[29] !== '下書き') continue;
      if (JSON.stringify(match.row.slice(0, 32)) === JSON.stringify(cells.slice(0, 32))) continue;
      if (properties) {
        const { request, saved } = readDraftStamp_(current[DRAFT_STAMP + key]);
        if (!saved || saved !== draftContent_(match.row)) {
          throw new DraftError_('draft_changed');
        }
        if ((request && request === draftContent_(cells)) || matchesSavedDraft_(cells, match.row)) continue;
      }
      updates.push({ position: match.position, previous: match.row, cells });
    } else {
      additions.push(cells);
    }
    if (properties) managed.add(key);
  }
  assertBatchUnchanged_(sheet, updates, () => true);
  const stamps = {};
  if (managed.size) {
    // Reserve the exact encoded size of a SHA-256 digest, including its marker.
    for (const key of managed) stamps[DRAFT_STAMP + key] = '=' + draftContent_(incoming.get(key));
    reserveStamps_(ss, properties, current, stamps);
  }
  // Fail closed if a flush or post-write read is interrupted. A pending guard
  // cannot authorize automatic publication of an unverified sheet value.
  if (managed.size) properties.setProperties(Object.fromEntries(Object.keys(stamps).map(k => [k, 'pending'])), false);
  if (!sheet) {
    sheet = ss.insertSheet(DRAFT_SHEET_NAME);
    const width = sheet.getMaxColumns();
    if (width < DRAFT_HEADERS.length) sheet.insertColumnsAfter(width, DRAFT_HEADERS.length - width);
    sheet.appendRow(DRAFT_HEADERS);
  }
  writeColumnBlock_(sheet, updates, 1, ({ cells }) => sheetValues_(cells));
  insertRowsAt_(sheet, 2, additions);
  if (managed.size) {
    SpreadsheetApp.flush();
    const saved = indexCards_(readRowsChecked_(sheet, DRAFT_HEADERS, targetIds), targetIds);
    for (const key of managed) {
      const actual = saved.get(key)?.row;
      if (!actual || !matchesSavedDraft_(incoming.get(key), actual)) throw new DraftError_('operation_failed');
      stamps[DRAFT_STAMP + key] = '=' + draftContent_(actual);
    }
    properties.setProperties(stamps, false);
  }
  const skipped = incoming.size - updates.length - additions.length;
  return { inserted: additions.length, updated: updates.length, skipped, total: incoming.size };
}

function pendingDrafts_(sheet, videoId) {
  if (!sheet) return [];
  const rows = readRowsChecked_(sheet, DRAFT_HEADERS, videoId === undefined ? null : new Set([videoId]));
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
  const expected = new Set(expectedKeys.map(key => {
    const parts = key.split(':');
    if (parts.length !== 2) throw new DraftError_('invalid_input');
    return cardKey_(parts[0], parts[1]);
  }));
  const actual = new Set(pending.map(({ row }) => cardKey_(String(row[1]).trim(), row[8])));
  if (actual.size !== pending.length) throw new DraftError_('duplicate_key');
  if (expected.size !== expectedKeys.length || actual.size !== expected.size ||
      [...expected].some(key => !actual.has(key))) throw new DraftError_('draft_changed');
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
  checkCapacity_(db);
  const targetIds = new Set(pending.map(({ row }) => String(row[1]).trim()));
  const existing = indexCards_(readRowsChecked_(db, DB_HEADERS, targetIds), targetIds);
  const properties = PropertiesService.getScriptProperties();
  const stamps = options.fromWebhook ? properties.getProperties() : {};
  const empty = options.overwriteExisting === true ? [] : [...existing.values()].filter(({ row }) => !hasManualEntry_(row));
  const formulas = readFormulas_(db, empty, 10, DB_HEADERS.length - 9);
  const seen = new Set();
  const applied = [];
  const videos = new Map();
  const updates = [];
  const additions = new Map();
  for (const draft of pending) {
    const row = draft.row.slice(0, DB_HEADERS.length)
      .map((value, i) => {
        if ([2, 3, 6].includes(i) && isSheetDate_(value)) return value;
        if (i === 1 && Number.isSafeInteger(value)) return String(value);
        return draftCell_(value, DB_HEADERS[i]);
      });
    if (typeof row[11] !== 'string' || !row[11].trim()) throw new DraftError_('invalid_input');
    const id = String(row[1]).trim();
    row[1] = id;
    const key = cardKey_(id, row[8]);
    if (options.fromWebhook && draft.row[29] === '下書き') {
      const stamp = stamps[DRAFT_STAMP + key];
      if (stamp && readDraftStamp_(stamp).saved !== draftContent_(draft.row)) {
        throw new DraftError_('draft_changed');
      }
    }
    if (seen.has(key)) throw new DraftError_('duplicate_key', '下書きの ID と紹介順が重複しています');
    seen.add(key);
    const match = existing.get(key);
    if (match) {
      if (options.overwriteExisting !== true && (hasManualEntry_(match.row) ||
          formulas.get(match.position).some(Boolean))) {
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
    const latest = indexCards_(readRowsChecked_(db, DB_HEADERS, targetIds), targetIds);
    if (JSON.stringify([...latest]) !== JSON.stringify([...existing])) throw new DraftError_('draft_changed');
  }
  if (options.fromWebhook) {
    const drafts = pending.filter(({ row }) => row[29] === '下書き');
    const source = readFormulas_(sheet, drafts, 1, DRAFT_HEADERS.length);
    if ([...source.values()].some(values => values.some(Boolean))) throw new DraftError_('draft_changed');
  }
  assertBatchUnchanged_(db, updates, col => options.overwriteExisting !== true && col >= 10);
  writeColumnBlock_(db, updates, 10, ({ row }) => sheetValues_(row.slice(9), 9));
  insertMissingCards_(db, existing, additions);
  if (videoSheet && videos.size) {
    const ids = videoIdsInSheet_(videoSheet);
    insertRowsAt_(videoSheet, 2, [...videos.values()].filter(row => !ids.has(String(row[1]))));
  }
  const now = draftTimestamp_();
  writeColumnBlock_(sheet, applied, 30, () => ['反映済み']);
  writeColumnBlock_(sheet, applied, 33, () => [now]);
  if (applied.length) SpreadsheetApp.flush();
  for (const { row } of applied) {
    properties.deleteProperty(DRAFT_STAMP + cardKey_(String(row[1]).trim(), row[8]));
  }
  result.updated = updates.length;
  result.inserted = applied.length - updates.length;
  result.videoIds = [...videos.keys()];
  return result;
}

// 新規動画は先頭へ。既存動画の欠番は同じ動画の紹介順に合わせて挿入する。
function insertMissingCards_(db, existing, additions) {
  if (!additions.size) return;
  const newVideos = [];
  const batches = new Map();
  const byVideo = new Map();
  for (const item of existing.values()) {
    const id = String(item.row[1]).trim();
    if (!byVideo.has(id)) byVideo.set(id, []);
    byVideo.get(id).push(item);
  }
  for (const [id, rows] of additions) {
    const siblings = byVideo.get(id) ?? [];
    rows.sort((a, b) => Number(a[8]) - Number(b[8]));
    if (!siblings.length) {
      newVideos.push(...rows);
      continue;
    }
    let index = 0;
    for (const row of rows) {
      while (index < siblings.length && Number(siblings[index].row[8]) <= Number(row[8])) index++;
      const next = siblings[index];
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

// Group only adjacent changed cells. Gaps may hold formulas or manual edits.
function writeRepairs_(db, changes) {
  const blocks = new Map();
  for (const { position, cells } of changes) {
    for (let i = 0; i < cells.length;) {
      const column = cells[i][0];
      const values = [];
      while (i < cells.length && cells[i][0] === column + values.length) values.push(cells[i++][1]);
      const key = column + ':' + values.length;
      if (!blocks.has(key)) blocks.set(key, { column, items: [] });
      blocks.get(key).items.push({ position, values: sheetValues_(values, column - 1) });
    }
  }
  for (const { column, items } of blocks.values()) writeColumnBlock_(db, items, column, item => item.values);
}

function repairDatabaseCards_(repairs) {
  if (!Array.isArray(repairs) || !repairs.length) throw new DraftError_('invalid_input', 'repairs が必要です');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const db = ss.getSheetByName(DB_SHEET_NAME);
  checkCapacity_(db);
  const targetIds = new Set(repairs.map(item => String(item?.videoId ?? '').trim()));
  const existing = indexCards_(readRowsChecked_(db, DB_HEADERS, targetIds), targetIds);
  const notFound = [];
  const conflicts = [];
  const candidates = [];
  const seen = new Set();
  const properties = PropertiesService.getScriptProperties();
  const current = properties.getProperties();
  let skipped = 0;
  for (const item of repairs) {
    const { videoId, order, expectedCardName, fields } = item ?? {};
    if (typeof expectedCardName !== 'string' || !expectedCardName.trim() ||
        !fields || typeof fields !== 'object' || Array.isArray(fields) ||
        ('紹介カード' in fields && (typeof fields.紹介カード !== 'string' || !fields.紹介カード.trim()))) {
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
    const changed = cells.filter(([col, value]) => !sameCell_(col, match.row[col - 1], value));
    if (!changed.length) {
      skipped++;
      continue;
    }
    const stamp = fingerprint_([expectedCardName.trim(), cells]);
    const property = REPAIR_STAMP + key;
    if (current[property] === stamp) {
      conflicts.push({ videoId, order });
      continue;
    }
    candidates.push({ position: match.position, previous: match.row, cells: changed, property, stamp, videoId, order });
  }
  const formulas = readFormulas_(db, candidates, 1, DB_HEADERS.length);
  const changes = candidates.filter(({ position, cells, videoId, order }) => {
    if (!cells.some(([col]) => formulas.get(position)[col - 1])) return true;
    conflicts.push({ videoId, order });
    return false;
  });
  if (changes.length) {
    const stamps = Object.fromEntries(changes.map(change => [change.property, change.stamp]));
    reserveStamps_(ss, properties, current, stamps);
    assertBatchUnchanged_(db, changes, (col, change) => change.cells.some(([target]) => target === col));
    // A partial repair must not be replayed over subsequent manual edits.
    properties.setProperties(stamps, false);
    writeRepairs_(db, changes);
    SpreadsheetApp.flush();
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
