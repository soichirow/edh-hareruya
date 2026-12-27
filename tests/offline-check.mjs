// Explicit preload for the read-only CLI smoke test. No production requests:
// NODE_OPTIONS=--import=./tests/offline-check.mjs npm run --silent automation:check -- --json
import { strict as assert } from 'node:assert';
import { Socket } from 'node:net';
import process from 'node:process';
import { FEED } from '../scripts/otaku-automation/rss.mjs';
import { HEADERS } from '../scripts/otaku-automation/schema.mjs';
import { createDoGet } from './gas-adapter.js';
import { createMockSheet, createMockSpreadsheetApp, createMockContentService } from './gas-mocks.js';

Socket.prototype.connect = () => { throw new Error('通信は禁止されています'); };
const api = 'https://offline.invalid/cards';
process.env.OTAKU_API_URL = api;
const record = fields => HEADERS.map(key => fields[key] ?? '');
const db = createMockSheet(HEADERS, [
  record({ ID: 'empty000001', 動画タイトル: '空枠', 話数: 1, 紹介順: 1, 今のうちだぞ: false }),
  record({ ID: 'gap00000001', 話数: 2, 紹介順: 4.1, 紹介カード: '森', 'カード名 (英語)': 'Forest', CMC: 0 }),
]);
const { doGet } = createDoGet({
  SpreadsheetApp: createMockSpreadsheetApp({ データベース: db }),
  ContentService: createMockContentService(),
});
const calls = [];
globalThis.fetch = async (url, options) => {
  assert.equal(options.method ?? 'GET', 'GET');
  calls.push(url);
  if (url === FEED) return new globalThis.Response(
    '<feed><entry><yt:videoId>new00000001</yt:videoId><title>オタクカード紹介ＳＰ－０８</title>' +
    '<published>2026-01-01T15:00:00Z</published></entry></feed>');
  assert.equal(url, api);
  return new globalThis.Response(doGet({ parameter: { limit: '3000' } })._text);
};
if (process.argv[1]?.endsWith('/cli.mjs')) {
  process.once('beforeExit', () => assert.deepEqual(calls, [FEED, api]));
}
