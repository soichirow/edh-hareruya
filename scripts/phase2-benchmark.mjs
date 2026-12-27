// Run from the project root with node scripts/phase2-benchmark.mjs.
// All rows, services, and responses are synthetic. No network or credentials.
import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { buildSearchText, filterCards, sortCards } from '../docs/card-utils.js';
import { createGasRuntime } from '../tests/gas-adapter.js';
import {
  createMockSheet, createMockSpreadsheetApp, createMockUtilities,
  createMockPropertiesService, createMockContentService,
} from '../tests/gas-mocks.js';
import { loadPage } from '../tests/site-harness.js';
import { snapshot, compare, restoreCopy } from './otaku-automation/backup.mjs';
import { enrich } from './otaku-automation/enrich.mjs';
import { compareVideos } from './otaku-automation/rss.mjs';
import { HEADERS } from './otaku-automation/schema.mjs';

const size = 3000;
const draftHeaders = [...HEADERS, 'ステータス', '確信度', '根拠・メモ', '更新日時'];
const videos = ['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間'];
const identities = ['', 'G', 'B,R', 'W,U,B,R,G', 'R', 'W', 'U', 'G,U'];
const table = Array.from({ length: size }, (_, i) => {
  const episode = Math.floor(i / 4) + 1;
  const id = 'vid' + String(episode).padStart(8, '0');
  const name = (i * 97) % 2000;
  const special = episode % 29 === 0;
  const date = new Date(Date.UTC(2020, 0, episode * 2, 12));
  const ci = identities[(i * 3 + episode) % identities.length];
  return [
    '【EDH】オタクカード紹介 ' + episode, id, date.toISOString(), date.toISOString().slice(0, 10).replaceAll('-', '/') + ' 21:00:00',
    'https://www.youtube.com/watch?v=' + id, 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
    '00:18:09', special ? 'SP-' + (episode / 29) : episode, i % 4 + 1, i % 11 === 0,
    ['いってつ', 'ゲスト', 'ソラノ', 'タイシン'][i % 4], 'カード' + name, '統率者' + i % 12, '', '',
    i % 2 ? 'ドロー' : '速攻', false, 'カード' + name, 'Sample Card ' + name,
    '{2}{G}', 'クリーチャー — エルフ', i % 3 ? '戦場に出たとき、カードを１枚引く。\n飛行、速攻。' : 'Draw a card. Create a token.',
    '2', '1', ci, ci, 'https://cards.scryfall.io/normal/front/a/' + name + '.jpg',
    'https://scryfall.com/card/test/' + name, i % 31 ? (i * 7) % 12 : 1.5,
  ];
});
const objects = table.map(row => Object.fromEntries(HEADERS.map((key, i) => [key, row[i]])));
const prepared = objects.map(row => ({ ...row, _searchText: buildSearchText(row) }));
const valid = objects.slice(0, -1);
const source = [HEADERS, ...table];
const backup = snapshot(source);
const changed = source.map(row => [...row]);
changed.at(-1)[28] = 100;
const result = {};

async function measure(name, prepare, runs = 9) {
  const times = [];
  let stats;
  for (let i = -2; i < runs; i++) {
    const { run, read = () => ({}) } = await prepare();
    const start = performance.now();
    const value = await run();
    const elapsed = performance.now() - start;
    stats = read(value);
    if (i >= 0) times.push(elapsed);
  }
  times.sort((a, b) => a - b);
  result[name] = { ms: +times[Math.floor(runs / 2)].toFixed(3), ...stats };
}

function measureSheet(sheet, stats) {
  for (const read of ['getRange', 'getDataRange']) {
    const original = sheet[read];
    sheet[read] = (...args) => {
      const range = original(...args);
      for (const name of ['getValue', 'getValues', 'getFormulas', 'setValue', 'setValues']) {
        const method = range[name];
        if (!method) continue;
        range[name] = (...values) => {
          const data = method(...values);
          if (name.startsWith('set')) stats.writes++;
          else {
            stats.reads++;
            if (name === 'getFormulas') stats.formulas++;
            stats.cells += name === 'getValue' ? 1 : data.length * (data[0]?.length ?? 0);
          }
          return data;
        };
      }
      return range;
    };
  }
  return sheet;
}

function gasCase(action, count = 4, cap = false, typed = false) {
  const stats = { reads: 0, formulas: 0, cells: 0, writes: 0 };
  const rows = table.slice(0, cap || action === 'get' ? size : size - 1).map(row => [...row]);
  const utilities = createMockUtilities();
  if (typed) {
    for (const row of rows) {
      row[2] = new Date(row[2]);
      row[3] = new Date(row[2]);
      row[6] = new Date('1899-12-29T15:18:09Z');
    }
    const format = utilities.formatDate;
    stats.formats = 0;
    utilities.formatDate = (...args) => { stats.formats++; return format(...args); };
  }
  const active = objects.slice(0, count);
  const draftRows = table.map((row, i) => [...row,
    i < count && action === 'publish' ? '下書き' : '反映済み', 0.98, '00:52 確認', '2026/01/01 00:00:00']);
  if (action === 'publish') for (const row of rows.slice(0, count)) row.fill('', 9);
  const props = {};
  const sheets = {
    データベース: measureSheet(createMockSheet(HEADERS, rows), stats),
    自動抽出下書き: measureSheet(createMockSheet(draftHeaders, draftRows), stats),
    動画自動取得: measureSheet(createMockSheet(videos, rows.filter((_, i) => i % 4 === 0).map(r => r.slice(0, 7))), stats),
    アクセスログ: createMockSheet(['日時', '件数']),
  };
  const gas = createGasRuntime({
    SpreadsheetApp: createMockSpreadsheetApp(sheets), PropertiesService: createMockPropertiesService(props),
    Utilities: utilities, ContentService: createMockContentService(),
  });
  const requests = {
    push: { action: 'upsert_draft', rows: active.map(row => ({ ...row, ID: 'new00000001' })) },
    publish: { action: 'publish_draft', approved: true, videoId: active[0].ID },
    repair: { action: 'repair_cards', approved: true, repairs: active.map(row => ({
      videoId: row.ID, order: row.紹介順, expectedCardName: row.紹介カード,
      fields: { Power: '4', Toughness: '3', CMC: 15 },
    })) },
  };
  if (action === 'get') return {
    run: () => gas.doGet({ parameter: { limit: '3000' } })._text,
    read(json) {
      const records = JSON.parse(json);
      assert.equal(records.length, size);
      assert.deepEqual(Object.keys(records[0]), HEADERS);
      if (!typed) assert.deepEqual(records.at(-1), objects.at(-1));
      return { ...stats, bytes: Buffer.byteLength(json) };
    },
  };
  return {
    run() {
      try { return gas.runDraftAction_(requests[action]); } catch (e) {
        if (cap && e.code === 'row_limit') return e.code;
        throw e;
      }
    },
    read(value) {
      if (cap) assert.equal(value, 'row_limit');
      else assert.equal(action === 'push' ? value.inserted : value.updated, count);
      const sizes = Object.entries(props).map(([k, v]) => Buffer.byteLength(k + v));
      return { ...stats, propertyBytes: sizes.reduce((a, b) => a + b, 0) };
    },
  };
}

await measure('doGet', () => gasCase('get'));
await measure('doGetDates', () => gasCase('get', 4, false, true));
for (const name of ['push', 'publish', 'repair']) {
  await measure(name + 'Cap', () => gasCase(name, 4, true));
  await measure(name, () => gasCase(name));
}
await measure('repair100', () => gasCase('repair', 100));
// Simulate retained history in batches below the webhook body limit. The mock
// itself has no quotas: the numbers expose how much space each design needs.
function propertyHistory(coerce = false) {
  const props = {};
  const db = createMockSheet(HEADERS, table.slice(0, -1).map(r => [...r]));
  const sheets = { データベース: db };
  const app = createMockSpreadsheetApp(sheets);
  if (coerce) {
    app.flush = () => {
      for (const row of sheets.自動抽出下書き._data.slice(1)) {
        if (typeof row[2] !== 'string') continue;
        row[3] = row[2] = new Date(row[2]);
        row[22] = Number(row[22]);
      }
    };
  }
  const gas = createGasRuntime({
    SpreadsheetApp: app,
    PropertiesService: createMockPropertiesService(props), Utilities: createMockUtilities(),
  });
  const bytes = () => Object.entries(props).reduce((n, [k, v]) => n + Buffer.byteLength(k + v), 0);
  const batch = 250;
  for (let i = 0; i < size; i += batch) {
    const rows = objects.slice(i, i + batch);
    assert.equal(gas.runDraftAction_({ action: 'upsert_draft', rows }).inserted, rows.length);
  }
  const draftBytes = bytes();
  const repairs = valid.map(row => ({
    videoId: row.ID, order: row.紹介順, expectedCardName: row.紹介カード, fields: { CMC: 15 },
  }));
  for (let i = 0; i < repairs.length; i += batch) {
    const items = repairs.slice(i, i + batch);
    assert.equal(gas.runDraftAction_({ action: 'repair_cards', approved: true, repairs: items }).updated, items.length);
  }
  const used = bytes();
  const repeat = gas.runDraftAction_({ action: 'repair_cards', approved: true, repairs: repairs.slice(0, batch) });
  assert.equal(repeat.skipped, batch);
  assert.equal(bytes(), used);
  assert.equal(Object.keys(props).length, size * 2 - 1);
  return { draftBytes, totalBytes: used, maxValue: Math.max(...Object.values(props).map(v => Buffer.byteLength(v))) };
}
result.history = propertyHistory();
result.typedHistory = propertyHistory(true);
await measure('index', () => ({ run: () => objects.map(buildSearchText) }));
for (const [name, options] of Object.entries({
  all: {}, colors: { colors: ['R', 'B', 'C'] }, text: { query: 'カードを１枚' }, combined: { query: 'カード', presenter: 'いってつ', colors: ['G', 'C'] },
})) await measure(name, () => ({
  run: () => filterCards(prepared, options), read: matches => ({ matches: matches.length }),
}));
for (const key of ['cmc', 'color', 'episode']) await measure('sort_' + key, () => ({
  run: () => sortCards([...prepared], key, 'desc'),
}));
const page = () => loadPage({ data: objects, retainElements: false });
await measure('initial', () => ({
  run: page, read: p => ({ elements: p.counters.elements, cards: p.get('grid').children.length }),
}));
const saved = {};
await loadPage({ data: objects, saved, retainElements: false });
assert.ok(saved['edh-cards-cache']);
await measure('warm', () => ({
  run: () => loadPage({ data: objects, saved: { ...saved }, retainElements: false }),
  read: p => ({ elements: p.counters.elements, cards: p.get('grid').children.length }),
}));
await measure('load49', async () => {
  const p = await page();
  const initial = p.counters.elements;
  return {
    run() { for (let i = 1; i < 50; i++) p.get('loadMoreBtn').events.click(); },
    read() {
      assert.equal(p.get('grid').children.length, size);
      return { elements: p.counters.elements - initial, cards: p.get('grid').children.length };
    },
  };
}, 3);
const feed = Array.from({ length: 15 }, (_, i) => ({ id: i === 0 ? 'new00000001' : objects[i * 4].ID }));
await measure('compareCap', () => ({ run: () => assert.throws(() => compareVideos(feed, objects), /3000/) }));
await measure('compareVideos', () => ({
  run: () => compareVideos(feed, valid),
  read: diff => { assert.deepEqual(diff.newVideos, [feed[0]]); return {}; },
}));
await measure('snapshot', () => ({ run: () => snapshot(source) }));
await measure('restore', () => ({ run: () => restoreCopy(backup) }));
await measure('diff', () => ({
  run: () => compare(backup, changed), read: diff => { assert.equal(diff.changedCells, 1); return {}; },
}));
const changes = objects.map(row => ({
  videoId: row.ID, order: row.紹介順, cardName: row.紹介カード, cardNameEn: row['カード名 (英語)'],
}));
const fields = new Map(objects.map(row => [row.紹介カード, Object.fromEntries(HEADERS.slice(17).map(k => [k, row[k]]))]));
await mkdir('.tmp-otaku-sync', { recursive: true });
const dir = await mkdtemp(join('.tmp-otaku-sync', 'synthetic-'));
try {
  await measure('enrich', () => {
    let calls = 0;
    return {
      run: () => enrich({ repairs: changes }, dir, async ({ cardNameJa }) => {
        calls++;
        return { fields: fields.get(cardNameJa), method: '日本語完全一致', warnings: [] };
      }),
      read(v) { assert.equal(v.repairs, size); return { calls }; },
    };
  }, 5);
} finally {
  await rm(dir, { recursive: true, force: true });
}
console.log(JSON.stringify(result, null, 2));
