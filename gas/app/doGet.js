const DB_SHEET_NAME = 'データベース';
const LOG_SHEET_NAME = 'アクセスログ';

// Never expose an extra column or a raw exception through the anonymous API.
function doGet(e) {
  try {
    const json = fetchDatabaseJson(e?.parameter?.limit ?? 3000);
    logAccess_();
    return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
  } catch (error) {
    const code = error instanceof DraftError_ ? error.code : 'operation_failed';
    return draftJson_({ ok: false, error: code });
  }
}

// Count at most one row per JST day. A busy writer takes priority over analytics.
function logAccess_() {
  try {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(50)) return;
    try {
      const ss = SpreadsheetApp.getActiveSpreadsheet();
      let sheet = ss.getSheetByName(LOG_SHEET_NAME);
      if (!sheet) {
        sheet = ss.insertSheet(LOG_SHEET_NAME);
        sheet.appendRow(['日時', '件数']);
      }
      const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10) + ' JST';
      const lastRow = sheet.getLastRow();
      if (lastRow > 1 && sheet.getRange(lastRow, 1).getValue() === today) {
        const count = sheet.getRange(lastRow, 2);
        const value = Number(count.getValue());
        if (Number.isSafeInteger(value) && value >= 0) count.setValue(value + 1);
      } else {
        sheet.appendRow([today, 1]);
      }
      SpreadsheetApp.flush();
    } finally {
      lock.releaseLock();
    }
  } catch {
    console.log('logAccess_ failed');
  }
}

function fetchDatabaseJson(limit = 1000) {
  if (!['number', 'string'].includes(typeof limit) || !/^-?\d+$/.test(String(limit)) ||
      !Number.isSafeInteger(Number(limit))) throw new DraftError_('invalid_input');
  const max = Math.max(1, Math.min(Number(limit), 3000));
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(DB_SHEET_NAME);
  checkHeaders_(sheet, DB_HEADERS);
  const count = Math.min(sheet.getLastRow() - 1, max);
  if (count < 1) return '[]';
  const values = sheet.getRange(2, 1, count, DB_HEADERS.length).getValues();
  return JSON.stringify(values.map(row => Object.fromEntries(DB_HEADERS.map((header, i) => [header, row[i]]))));
}
