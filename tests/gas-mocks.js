/**
 * GAS グローバルサービスのモック
 */

export function createMockSheet(headers = [], data = []) {
  const allValues = headers.length ? [headers, ...data] : [...data];
  let width = Math.max(26, headers.length);
  const sheet = {
    _name: 'MockSheet',
    _data: allValues,
    getDataRange: () => ({
      getValues: () => [...allValues.map(r => [...r])],
    }),
    getRange: (...args) => {
      if (args.length === 4) {
        const [row, col, numRows, numCols] = args;
        return {
          getValues: () => {
            const result = [];
            for (let r = 0; r < numRows; r++) {
              const rowData = [];
              for (let c = 0; c < numCols; c++) {
                rowData.push(allValues[row - 1 + r]?.[col - 1 + c] ?? '');
              }
              result.push(rowData);
            }
            return result;
          },
          setValues: (vals) => {
            for (let r = 0; r < numRows; r++) {
              while (allValues.length <= row - 1 + r) allValues.push(new Array(sheet.getLastColumn()).fill(''));
              for (let c = 0; c < numCols; c++) {
                allValues[row - 1 + r][col - 1 + c] = vals[r][c];
              }
            }
          },
          clearContent: () => {
            for (let r = 0; r < numRows; r++) {
              if (allValues[row - 1 + r]) {
                for (let c = 0; c < numCols; c++) {
                  allValues[row - 1 + r][col - 1 + c] = '';
                }
              }
            }
          },
          sort: () => {},
        };
      }
      if (args.length === 2) {
        const [row, col] = args;
        return {
          getValue: () => allValues[row - 1]?.[col - 1] ?? '',
          setValue: (value) => { allValues[row - 1][col - 1] = value; },
        };
      }
      return { setValues: () => {}, clearContent: () => {}, sort: () => {} };
    },
    getLastRow: () => allValues.length,
    getLastColumn: () => allValues[0]?.length ?? 0,
    getMaxColumns: () => width,
    insertColumnsAfter: (after, count) => {
      if (after !== width) throw new Error('列の追加位置が不正です');
      width += count;
    },
    getName: () => sheet._name,
    getSheetId: () => 0,
    getParent: () => ({ getId: () => 'mock-ss-id' }),
    getFormUrl: () => null,
    appendRow: (row) => {
      if (row.length > width) throw new Error('列数が不足しています');
      allValues.push([...row]);
    },
    clearContents: () => { allValues.length = 0; },
    insertRowsAfter: (afterRow, howMany) => {
      for (let i = 0; i < howMany; i++) {
        allValues.splice(afterRow, 0, new Array(sheet.getLastColumn()).fill(''));
      }
    },
    setFrozenRows: () => {},
    createTextFinder: (_str) => ({
      replaceAllWith: () => {},
    }),
    copyTo: () => sheet,
    hideSheet: () => sheet,
    showSheet: () => sheet,
    activate: () => {},
  };
  return sheet;
}

export function createMockSpreadsheetApp(sheets = {}) {
  const menu = {
    items: [],
    addItem(label, handler) { this.items.push([label, handler]); return this; },
    addToUi() {},
  };
  const ui = {
    menu,
    createMenu: () => menu,
    Button: { YES: 'YES', OK: 'OK', NO: 'NO', CLOSE: 'CLOSE' },
    ButtonSet: { YES_NO: 'YES_NO' },
    alert: () => 'NO',
  };
  const ss = {
    getSheetByName: (name) => sheets[name] || null,
    insertSheet: (name) => {
      const newSheet = createMockSheet([]);
      newSheet._name = name;
      sheets[name] = newSheet;
      return newSheet;
    },
    getSheets: () => Object.values(sheets),
    moveActiveSheet: () => {},
  };
  return {
    getActiveSpreadsheet: () => ss,
    getUi: () => ui,
    getActiveSheet: () => Object.values(sheets)[0] || createMockSheet([]),
    flush: () => {},
    openByUrl: () => ss,
  };
}

export function createMockUrlFetchApp() {
  const responses = [];
  const urls = [];
  return {
    _urls: urls,
    _addResponse: (code, body, headers) => { responses.push({ code, body, headers: headers || {} }); },
    _addError: (message) => { responses.push({ error: message }); },
    fetch: (url) => {
      urls.push(url);
      const resp = responses.shift() || { code: 200, body: '{}', headers: {} };
      if (resp.error !== undefined) {
        throw new Error(resp.error);
      }
      return {
        getResponseCode: () => resp.code,
        getContentText: () => typeof resp.body === 'string' ? resp.body : JSON.stringify(resp.body),
        getAllHeaders: () => resp.headers || {},
      };
    },
  };
}

export function createMockUtilities() {
  const sleeps = [];
  return {
    _sleeps: sleeps,
    sleep: (ms) => { sleeps.push(ms); },
    formatDate: (date, tz, fmt) => {
      if (tz !== 'Asia/Tokyo') throw new Error('JST 以外のタイムゾーンです');
      const iso = new Date(date.getTime() + 9 * 3600000).toISOString();
      if (fmt === 'yyyy-MM-dd') return iso.slice(0, 10);
      return iso.slice(0, 19).replaceAll('-', '/').replace('T', ' ');
    },
  };
}

export function createMockContentService() {
  return {
    createTextOutput: (text) => ({
      _text: text,
      setMimeType: function (type) { this._type = type; return this; },
    }),
    MimeType: { JSON: 'JSON' },
  };
}

// HtmlService モックは廃止（GAS WebApp → GitHub Pages移行済み）

export function createMockPropertiesService(values = {}) {
  const properties = {
    getProperty: key => values[key] ?? null,
    setProperty: (key, value) => { values[key] = value; },
  };
  return { getScriptProperties: () => properties };
}

export function createMockLockService() {
  const calls = [];
  const lock = {
    waitLock: ms => calls.push(ms),
    releaseLock: () => calls.push('release'),
  };
  return { calls, getScriptLock: () => lock };
}
