import { vi } from 'vitest';
import { createGasRuntime } from './gas-adapter.js';
import {
  createMockContentService, createMockLockService, createMockPropertiesService, createMockSheet,
  createMockSpreadsheetApp, createMockUrlFetchApp, createMockUtilities,
} from './gas-mocks.js';
import { draftRow, HEADERS } from '../scripts/otaku-automation/schema.mjs';
import { metadata } from '../scripts/otaku-automation/media.mjs';
import { cardFields } from '../scripts/otaku-automation/scryfall.mjs';

export const id = 'card_123456';
export const secondId = 'card_765432';
export const info = {
  id, title: 'オタクカード紹介 123', timestamp: 1735747200, duration: 180,
  thumbnail: 'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg', availability: 'public', live_status: 'not_live',
};
export const video = metadata(info);
export const captions = { events: [{ tStartMs: 2000, segs: [{ utf8: '一枚目' }] }] };
export const card = { order: 1, presenter: 'ゲスト', cardNameJa: '森', confidence: 0.96, evidence: '00:02 確認' };
export const printing = {
  object: 'card', name: 'Forest', printed_name: '森', lang: 'ja', cmc: 0,
  image_uris: { normal: 'https://cards.scryfall.io/normal/front/a.jpg' },
  scryfall_uri: 'https://scryfall.com/card/test/1/forest', color_identity: ['G'], colors: [],
};
export const fields = cardFields(printing, '森');
export const lookup = async () => ({ fields, method: '日本語完全一致', warnings: [] });
export const row = draftRow(video, card, fields, '2026/01/02 10:00:00');
export const dbRow = (values = {}) => HEADERS.map(key => ({ ...row, ...values })[key] ?? '');
export const emptyRow = (order = 1) => [...dbRow().slice(0, 8), order, false, ...Array(19).fill('')];
export const testToken = 'x'.repeat(40);
export const env = { OTAKU_GAS_TOKEN: testToken, OTAKU_GAS_WEBHOOK_URL: 'https://script.google.com/macros/s/mock/exec' };
export const response = (data, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => data, text: async () => data,
});

export function runtime(data = [], overrides = {}) {
  const db = createMockSheet([...HEADERS], data);
  const videos = createMockSheet(['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間']);
  const sheets = { データベース: db, 動画自動取得: videos };
  const properties = { AUTOMATION_API_TOKEN: testToken };
  const globals = {
    SpreadsheetApp: createMockSpreadsheetApp(sheets), PropertiesService: createMockPropertiesService(properties),
    ContentService: createMockContentService(), Utilities: createMockUtilities(), LockService: createMockLockService(),
    UrlFetchApp: createMockUrlFetchApp(), Logger: { log: vi.fn() }, console: { log: vi.fn(), error: vi.fn() },
    ...overrides,
  };
  const gas = createGasRuntime(globals);
  const post = payload => JSON.parse(gas.doPost({ postData: {
    type: 'application/json', contents: JSON.stringify({ token: testToken, ...payload }),
  } })._text);
  return { gas, db, videos, sheets, properties, post, ...globals };
}

export function youtube(items) {
  return {
    Channels: { list: () => ({ items: [{ contentDetails: { relatedPlaylists: { uploads: 'playlist' } } }] }) },
    PlaylistItems: { list: () => ({ items: items.map(({ id }) => ({ contentDetails: { videoId: id } })) }) },
    Videos: { list: () => ({ items }) },
  };
}

export const videoItem = {
  id, snippet: { title: info.title, liveBroadcastContent: 'none', publishedAt: video.publishedAtUtc },
  status: { privacyStatus: 'public' }, contentDetails: { duration: 'PT3M' },
};
