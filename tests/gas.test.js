import { describe, it, expect } from 'vitest';
import { HEADERS } from '../scripts/otaku-automation/schema.mjs';
import {
  createMockSheet,
  createMockPropertiesService,
  createMockSpreadsheetApp,
  createMockUrlFetchApp,
  createMockUtilities,
  createMockContentService,
} from './gas-mocks.js';
import {
  createGasRuntime,
  extractEpisodeNumber,
  convertISO8601ToTime,
  getJoined,
  getImageNormal,
  findImageCardPreferJa,
  isOtakuCardVideo,
  extractVideoData,
  createUpdateLatestVideos,
  createFetchJsonWithRetry,
  createDoGet,
} from './gas-adapter.js';

// ========================================
// convertISO8601ToTime（純粋関数）
// ========================================
describe('convertISO8601ToTime', () => {
  it('時間・分・秒すべてある場合', () => {
    expect(convertISO8601ToTime('PT1H30M45S')).toBe('01:30:45');
  });

  it('分・秒のみ', () => {
    expect(convertISO8601ToTime('PT5M30S')).toBe('00:05:30');
  });

  it('秒のみ', () => {
    expect(convertISO8601ToTime('PT45S')).toBe('00:00:45');
  });

  it('時間のみ', () => {
    expect(convertISO8601ToTime('PT2H')).toBe('02:00:00');
  });

  it('不正な文字列は空文字を返す', () => {
    expect(convertISO8601ToTime('')).toBe('');
    expect(convertISO8601ToTime('invalid')).toBe('');
  });

  it('ゼロパディングされる', () => {
    expect(convertISO8601ToTime('PT1M5S')).toBe('00:01:05');
  });
});

// ========================================
// getJoined（純粋関数）
// ========================================
describe('getJoined', () => {
  it('単面カードの日本語テキストを返す', () => {
    const card = { mana_cost: '{2}{W}', printed_name: '太陽の指輪' };
    expect(getJoined(card, 'mana_cost', 'printed_name')).toBe('太陽の指輪');
  });

  it('printed_keyがなければbase_keyを返す', () => {
    const card = { name: 'Sol Ring' };
    expect(getJoined(card, 'name', 'printed_name')).toBe('Sol Ring');
  });

  it('多面カードは // で結合する', () => {
    const card = {
      card_faces: [
        { mana_cost: '{1}', printed_name: '表面' },
        { mana_cost: '{2}', printed_name: '裏面' },
      ],
    };
    expect(getJoined(card, 'mana_cost', 'printed_name')).toBe('表面 // 裏面');
  });

  it('多面カードでprinted_keyがなければbase_keyを使う', () => {
    const card = {
      card_faces: [
        { name: 'Front' },
        { name: 'Back' },
      ],
    };
    expect(getJoined(card, 'name', 'printed_name')).toBe('Front // Back');
  });

  it('空のカードは空文字を返す', () => {
    expect(getJoined({}, 'name', 'printed_name')).toBe('');
  });
});

// ========================================
// getImageNormal（純粋関数）
// ========================================
describe('getImageNormal', () => {
  it('image_uris.normalを返す', () => {
    const card = { image_uris: { normal: 'https://example.com/img.jpg' } };
    expect(getImageNormal(card)).toBe('https://example.com/img.jpg');
  });

  it('多面カードは1面目の画像を返す', () => {
    const card = {
      card_faces: [
        { image_uris: { normal: 'https://example.com/front.jpg' } },
        { image_uris: { normal: 'https://example.com/back.jpg' } },
      ],
    };
    expect(getImageNormal(card)).toBe('https://example.com/front.jpg');
  });

  it('画像がない場合は空文字を返す', () => {
    expect(getImageNormal({})).toBe('');
  });

  it('card_facesがあるがimage_urisがない場合は空文字を返す', () => {
    const card = { card_faces: [{ name: 'Test' }] };
    expect(getImageNormal(card)).toBe('');
  });
});

// ========================================
// fetchJsonWithRetry_（モック付き）
// ========================================
describe('findImageCardPreferJa', () => {
  it('日本語版が仮画像のときだけ英語画像を完全一致で検索する', () => {
    const jaCard = {
      object: 'card',
      lang: 'ja',
      name: 'Sol Ring',
      image_status: 'placeholder',
      image_uris: { normal: 'https://img.scryfall.com/ja.jpg' },
    };
    const fetchedUrls = [];
    const fetchJson = (url) => {
      fetchedUrls.push(url);
      return {
        object: 'card',
        lang: 'en', name: 'Sol Ring',
        image_uris: { normal: 'https://img.scryfall.com/en.jpg' },
      };
    };

    const imageCard = findImageCardPreferJa(jaCard, {}, fetchJson);

    expect(imageCard.lang).toBe('en');
    expect(getImageNormal(imageCard)).toBe('https://img.scryfall.com/en.jpg');
    expect(fetchedUrls).toEqual(['https://api.scryfall.com/cards/named?exact=Sol%20Ring']);
  });

  it('英語画像の照会で404以外のエラーを呼び出し元に返す', () => {
    const card = { lang: 'ja', name: 'Sol Ring', image_status: 'placeholder' };
    const failure = Object.assign(new Error('unavailable'), { status: 503 });
    expect(() => findImageCardPreferJa(card, {}, () => { throw failure; })).toThrow(failure);
    const notFound = Object.assign(new Error('not found'), { status: 404 });
    expect(findImageCardPreferJa(card, {}, () => { throw notFound; })).toBe(card);
  });

  it('日本語画像が有効ならそのまま返し通信しない', () => {
    const jaCard = {
      object: 'card',
      lang: 'ja',
      name: 'Sol Ring',
      image_uris: { normal: 'https://img.scryfall.com/ja.jpg' },
    };
    const fetchedUrls = [];
    const fetchJson = url => fetchedUrls.push(url);

    expect(findImageCardPreferJa(jaCard, {}, fetchJson)).toBe(jaCard);
    expect(fetchedUrls).toEqual([]);
  });
});

describe('fetchJsonWithRetry_', () => {
  it('200で正常レスポンスを返す', () => {
    const mockFetch = createMockUrlFetchApp();
    const mockUtil = createMockUtilities();
    mockFetch._addResponse(200, { data: 'ok' });
    const fn = createFetchJsonWithRetry(mockFetch, mockUtil);
    expect(fn('https://api.example.com', {})).toEqual({ data: 'ok' });
  });

  it('429でリトライして最終的に成功する', () => {
    const mockFetch = createMockUrlFetchApp();
    const mockUtil = createMockUtilities();
    mockFetch._addResponse(429, '');
    mockFetch._addResponse(429, '');
    mockFetch._addResponse(200, { data: 'retry-ok' });
    const fn = createFetchJsonWithRetry(mockFetch, mockUtil);
    expect(fn('https://api.example.com', {})).toEqual({ data: 'retry-ok' });
  });

  it('429が最大リトライ回数を超えたらエラー', () => {
    const mockFetch = createMockUrlFetchApp();
    const mockUtil = createMockUtilities();
    // maxRetries=1 → attempt 0 (429) + attempt 1 (429) → fail
    mockFetch._addResponse(429, '');
    mockFetch._addResponse(429, '{"details":"rate limited"}');
    const fn = createFetchJsonWithRetry(mockFetch, mockUtil);
    expect(() => fn('https://api.example.com', {}, 1)).toThrow('rate limited');
  });

  it('500エラーはリトライして最終的に成功する', () => {
    const mockFetch = createMockUrlFetchApp();
    const mockUtil = createMockUtilities();
    mockFetch._addResponse(500, '{"details":"server error"}');
    mockFetch._addResponse(200, { data: '500-retry-ok' });
    const fn = createFetchJsonWithRetry(mockFetch, mockUtil);
    expect(fn('https://api.example.com', {})).toEqual({ data: '500-retry-ok' });
  });

  it('404エラーのdetailsメッセージを返す', () => {
    const mockFetch = createMockUrlFetchApp();
    const mockUtil = createMockUtilities();
    mockFetch._addResponse(404, '{"details":"not found"}');
    const fn = createFetchJsonWithRetry(mockFetch, mockUtil);
    expect(() => fn('https://api.example.com', {})).toThrow('not found');
  });
});

// ========================================
// doGet（モック付き）
// ========================================
describe('doGet (JSON API)', () => {
  function setupDoGet() {
    const dbSheet = createMockSheet(
      [...HEADERS],
      [['Sol Ring', '', 1], ['Lightning Bolt', 'R', 1]].map(([name, colors, cmc]) =>
        HEADERS.map(h => ({ 'カード名 (英語)': name, Colors: colors, CMC: cmc })[h] ?? ''))
    );
    const SpreadsheetApp = createMockSpreadsheetApp({ 'データベース': dbSheet });
    const ContentService = createMockContentService();

    const { doGet, fetchDatabaseJson } = createDoGet({
      SpreadsheetApp,
      ContentService,
      DB_SHEET_NAME: 'データベース',
    });

    return { doGet, fetchDatabaseJson };
  }

  it('何度呼ばれてもアクセスログは1日1行に集計する', () => {
    const dbSheet = createMockSheet([...HEADERS], [['Sol Ring']]);
    const logSheet = createMockSheet(['日時']);
    const SpreadsheetApp = createMockSpreadsheetApp({ 'データベース': dbSheet, 'アクセスログ': logSheet });
    const { doGet } = createDoGet({ SpreadsheetApp, ContentService: createMockContentService() });

    for (let i = 0; i < 5; i++) doGet({ parameter: {} });

    expect(logSheet._data).toHaveLength(2);
    expect(logSheet._data[1][1]).toBe(5);
  });

  it('前日の行が最後にあれば新しい日の行を足す', () => {
    const dbSheet = createMockSheet([...HEADERS], [['Sol Ring']]);
    const logSheet = createMockSheet(['日時'], [['2000-01-01 JST', 7]]);
    const SpreadsheetApp = createMockSpreadsheetApp({ 'データベース': dbSheet, 'アクセスログ': logSheet });
    const { doGet } = createDoGet({ SpreadsheetApp, ContentService: createMockContentService() });

    doGet({ parameter: {} });

    expect(logSheet._data).toHaveLength(3);
    expect(logSheet._data[1][1]).toBe(7);
    expect(logSheet._data[2][1]).toBe(1);
  });

  it('JSONレスポンスを返す', () => {
    const { doGet } = setupDoGet();
    const result = doGet({ parameter: {} });
    expect(result._text).toBeDefined();
    const parsed = JSON.parse(result._text);
    expect(parsed).toHaveLength(2);
    expect(Object.keys(parsed[0])).toEqual(HEADERS);
    expect(parsed[0]['カード名 (英語)']).toBe('Sol Ring');
  });

  it('limitパラメータが効く', () => {
    const { doGet } = setupDoGet();
    const result = doGet({ parameter: { limit: '1' } });
    const parsed = JSON.parse(result._text);
    expect(parsed).toHaveLength(1);
  });

  it('パラメータなしでもJSONを返す', () => {
    const { doGet } = setupDoGet();
    const result = doGet(null);
    const parsed = JSON.parse(result._text);
    expect(parsed).toHaveLength(2);
  });

  it('fetchDatabaseJsonのlimitは1-3000にクランプ', () => {
    const { fetchDatabaseJson } = setupDoGet();
    const r1 = JSON.parse(fetchDatabaseJson(0));
    expect(r1.length).toBeGreaterThanOrEqual(1);
    const r2 = JSON.parse(fetchDatabaseJson(99999));
    expect(r2).toHaveLength(2);
  });
});

// logSearch テストは削除（GAS版WebApp廃止、ログ機能不要）

// ========================================
// isOtakuCardVideo（純粋関数）
// ========================================
describe('isOtakuCardVideo', () => {
  it('タイトルに「オタクカード」を含む通常動画はtrue', () => {
    const item = { snippet: { title: '【MTG】EDHオタクカード184', liveBroadcastContent: 'none' } };
    expect(isOtakuCardVideo(item)).toBe(true);
  });

  it('タイトルに「オタクカード」がなければfalse', () => {
    const item = { snippet: { title: 'MTG開封動画', liveBroadcastContent: 'none' } };
    expect(isOtakuCardVideo(item)).toBe(false);
  });

  it('ライブ配信はfalse', () => {
    const item = { snippet: { title: 'EDHオタクカードLIVE', liveBroadcastContent: 'live' } };
    expect(isOtakuCardVideo(item)).toBe(false);
  });

  it('liveBroadcastContentがnoneなら通す', () => {
    const item = { snippet: { title: 'EDHオタクカード100', liveBroadcastContent: 'none' } };
    expect(isOtakuCardVideo(item)).toBe(true);
  });

  it('liveBroadcastContentが未設定なら通す', () => {
    const item = { snippet: { title: 'EDHオタクカード50' } };
    expect(isOtakuCardVideo(item)).toBe(true);
  });
});

// ========================================
// extractVideoData（純粋関数）
// ========================================
describe('extractVideoData', () => {
  const mockUtilities = createMockUtilities();

  it('動画データを正しい配列形式で返す', () => {
    const item = {
      id: 'abc123',
      snippet: {
        title: 'EDHオタクカード184',
        publishedAt: '2026-03-30T10:00:17Z',
        thumbnails: { high: { url: 'https://i.ytimg.com/vi/abc123/hqdefault.jpg' } },
      },
      contentDetails: { duration: 'PT15M30S' },
    };
    const result = extractVideoData(item, mockUtilities);
    expect(result).toHaveLength(7);
    expect(result[0]).toBe('EDHオタクカード184');
    expect(result[1]).toBe('abc123');
    expect(result[4]).toBe('https://www.youtube.com/watch?v=abc123');
    expect(result[6]).toBe('00:15:30');
  });

  it('サムネイルがない場合は空文字', () => {
    const item = {
      id: 'xyz',
      snippet: { title: 'Test', publishedAt: '2026-01-01T00:00:00Z', thumbnails: {} },
      contentDetails: { duration: 'PT5M' },
    };
    const result = extractVideoData(item, mockUtilities);
    expect(result[5]).toBe('');
  });
});

// ========================================
// updateLatestVideos（差分更新 + データベース連携）
// ========================================
describe('updateLatestVideos', () => {
  function createMockYouTube(videoItems) {
    return {
      Channels: {
        list: () => ({ items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU123' } } }] }),
      },
      PlaylistItems: {
        list: () => ({
          items: videoItems.map(v => ({ contentDetails: { videoId: v.id }, snippet: {} })),
        }),
      },
      Videos: {
        list: () => ({ items: videoItems.map(item => ({ status: { privacyStatus: 'public' }, ...item })) }),
      },
    };
  }

  it('API取得後のロック待ちで登録された動画と同一応答内の重複を除く', () => {
    const videos = createMockSheet(['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間']);
    const db = createMockSheet([...HEADERS]);
    const SpreadsheetApp = createMockSpreadsheetApp({ 動画自動取得: videos, データベース: db });
    const items = ['a', 'b', 'b', 'c'].map(id => ({
      id, status: { privacyStatus: 'public' }, snippet: { title: 'オタクカード１', publishedAt: '2026-01-01T00:00:00Z' },
    }));
    const YouTube = createMockYouTube(items);
    const events = [];
    YouTube.Videos.list = () => { events.push('api'); return { items }; };
    const LockService = { getScriptLock: () => ({
      waitLock() {
        events.push('lock');
        videos.appendRow(['既存', 'a']);
        db.appendRow(['既存', 'a']);
        db.appendRow(['既存', 'c']);
      },
      releaseLock() { events.push('release'); },
    }) };
    SpreadsheetApp.flush = () => events.push([videos.getLastRow(), db.getLastRow()]);
    const { updateLatestVideos } = createUpdateLatestVideos({
      SpreadsheetApp, YouTube, LockService, Utilities: createMockUtilities(), Logger: { log() {} },
    });
    expect(updateLatestVideos()).toBe(2);
    expect(events).toEqual(['api', 'lock', [4, 7], 'release']);
    expect(videos._data.slice(1).map(row => row[1])).toEqual(['b', 'c', 'a']);
    expect(db._data.slice(1).map(row => row[1])).toEqual(['b', 'b', 'b', 'b', 'a', 'c']);
  });

  it('既存シートに新しい動画だけ追加する', () => {
    const existingSheet = createMockSheet(
      ['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間'],
      [['EDHオタクカード1', 'old1', '2026-01-01', '', '', '', '']]
    );
    const sheets = { '動画自動取得': existingSheet };
    const SpreadsheetApp = createMockSpreadsheetApp(sheets);

    const mockItems = [
      { id: 'old1', snippet: { title: 'EDHオタクカード1', publishedAt: '2026-01-01T00:00:00Z', liveBroadcastContent: 'none', thumbnails: {} }, contentDetails: { duration: 'PT10M' } },
      { id: 'new1', snippet: { title: 'EDHオタクカード2', publishedAt: '2026-04-01T00:00:00Z', liveBroadcastContent: 'none', thumbnails: {} }, contentDetails: { duration: 'PT15M' } },
    ];
    const YouTube = createMockYouTube(mockItems);

    const { updateLatestVideos } = createUpdateLatestVideos({ SpreadsheetApp, YouTube, Utilities: createMockUtilities(), Logger: { log: () => {} } });

    const added = updateLatestVideos();
    expect(added).toBe(1); // new1だけ追加
  });

  it('シートが存在しない場合は作成して全件追加', () => {
    const sheets = {};
    const SpreadsheetApp = createMockSpreadsheetApp(sheets);

    const mockItems = [
      { id: 'v1', snippet: { title: 'EDHオタクカード1', publishedAt: '2026-01-01T00:00:00Z', liveBroadcastContent: 'none', thumbnails: {} }, contentDetails: { duration: 'PT10M' } },
    ];
    const YouTube = createMockYouTube(mockItems);

    const { updateLatestVideos } = createUpdateLatestVideos({ SpreadsheetApp, YouTube, Utilities: createMockUtilities(), Logger: { log: () => {} } });

    const added = updateLatestVideos();
    expect(added).toBe(1);
    expect(sheets['動画自動取得']).toBeDefined();
  });

  it('全て既存なら0件追加', () => {
    const existingSheet = createMockSheet(
      ['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間'],
      [['EDHオタクカード1', 'v1', '2026-01-01', '', '', '', '']]
    );
    const sheets = { '動画自動取得': existingSheet };
    const SpreadsheetApp = createMockSpreadsheetApp(sheets);

    const mockItems = [
      { id: 'v1', snippet: { title: 'EDHオタクカード1', publishedAt: '2026-01-01T00:00:00Z', liveBroadcastContent: 'none', thumbnails: {} }, contentDetails: { duration: 'PT10M' } },
    ];
    const YouTube = createMockYouTube(mockItems);

    const { updateLatestVideos } = createUpdateLatestVideos({ SpreadsheetApp, YouTube, Utilities: createMockUtilities(), Logger: { log: () => {} } });

    const added = updateLatestVideos();
    expect(added).toBe(0);
  });

  it('新動画1本につきデータベースに4行挿入する', () => {
    const videoSheet = createMockSheet(
      ['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間'],
      []
    );
    // データベースシート: 29列のヘッダー
    const dbHeaders = ['動画タイトル','ID','公開日(UTC)','公開日(JST)','動画URL','サムネイルURL','再生時間','話数','紹介順','今のうちだぞ','プレゼンター','紹介カード','関連する統率者','関連する統率者2','関連カード','テーマ','上位互換？','カード名 (日本語)','カード名 (英語)','マナコスト','カードタイプ','オラクルテキスト','Power','Toughness','Colors','Color Identity','画像URL','Scryfall','CMC'];
    const dbSheet = createMockSheet(dbHeaders, []);
    const sheets = { '動画自動取得': videoSheet, 'データベース': dbSheet };
    const SpreadsheetApp = createMockSpreadsheetApp(sheets);

    const mockItems = [
      { id: 'new1', snippet: { title: '【MTG】EDHオタクカード200', publishedAt: '2026-04-06T10:00:00Z', liveBroadcastContent: 'none', thumbnails: { high: { url: 'https://example.com/thumb.jpg' } } }, contentDetails: { duration: 'PT15M' } },
    ];
    const YouTube = createMockYouTube(mockItems);
    const { updateLatestVideos } = createUpdateLatestVideos({ SpreadsheetApp, YouTube, Utilities: createMockUtilities(), Logger: { log: () => {} } });

    const added = updateLatestVideos();
    expect(added).toBe(1);

    // データベースに4行追加されている（ヘッダー + 4行 = 5行）
    const dbData = dbSheet._data;
    expect(dbData.length).toBe(5); // header + 4 rows

    // 各行の紹介順が1〜4
    expect(dbData[1][8]).toBe(1); // 紹介順 = 9列目(0-indexed: 8)
    expect(dbData[2][8]).toBe(2);
    expect(dbData[3][8]).toBe(3);
    expect(dbData[4][8]).toBe(4);

    // 動画タイトル・話数が入っている
    expect(dbData[1][0]).toBe('【MTG】EDHオタクカード200');
    expect(dbData[1][7]).toBe(200); // 話数
  });

  it('話数をタイトルから自動抽出する', () => {
    const videoSheet = createMockSheet(
      ['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間'],
      []
    );
    const dbHeaders = ['動画タイトル','ID','公開日(UTC)','公開日(JST)','動画URL','サムネイルURL','再生時間','話数','紹介順','今のうちだぞ','プレゼンター','紹介カード','関連する統率者','関連する統率者2','関連カード','テーマ','上位互換？','カード名 (日本語)','カード名 (英語)','マナコスト','カードタイプ','オラクルテキスト','Power','Toughness','Colors','Color Identity','画像URL','Scryfall','CMC'];
    const dbSheet = createMockSheet(dbHeaders, []);
    const sheets = { '動画自動取得': videoSheet, 'データベース': dbSheet };
    const SpreadsheetApp = createMockSpreadsheetApp(sheets);

    const mockItems = [
      { id: 'v1', snippet: { title: '【MTG】テスト【EDHオタクカード185】', publishedAt: '2026-04-06T00:00:00Z', liveBroadcastContent: 'none', thumbnails: {} }, contentDetails: { duration: 'PT10M' } },
    ];
    const YouTube = createMockYouTube(mockItems);
    const { updateLatestVideos } = createUpdateLatestVideos({ SpreadsheetApp, YouTube, Utilities: createMockUtilities(), Logger: { log: () => {} } });

    updateLatestVideos();
    expect(dbSheet._data[1][7]).toBe(185); // 話数
  });
});

describe('動画の日次チェック', () => {
  it.each([
    ['【EDHオタクカード219】', 219],
    ['【EDHオタクカード紹介220】', 220],
    ['【EDHオタクカード紹介 221】', 221],
    ['【EDHオタクカード紹介　２２２】', 222],
    ['オタクカード番外編', ''],
  ])('話数を抽出する %s', (title, expected) => {
    expect(extractEpisodeNumber(title)).toBe(expected);
  });

  it('4つのメニューが実在する関数を順番に呼び出す', () => {
    const SpreadsheetApp = createMockSpreadsheetApp();
    const gas = createGasRuntime({ SpreadsheetApp });
    gas.onOpen();
    const items = SpreadsheetApp.getUi().menu.items;
    expect(items).toEqual([
      ['最新動画取得', 'newUpdate'],
      ['動画の毎日チェックを設定', 'setupDailyVideoCheck'],
      ['下書きを本番へ反映', 'publishDraftsFromMenu'],
      ['カードデータ取得', 'fetchMtgCardDataJa'],
    ]);
    for (const [, name] of items) expect(typeof gas[name]).toBe('function');
  });

  it('開始日のJST境界、重複、入力済みを判定し、同日に2回実行しても通知は1回', () => {
    const videos = createMockSheet(['タイトル', '動画ID', '公開日(UTC)'], [
      ['対象外', 'old', '2026-01-01T14:59:59Z'],
      ['未入力', 'empty', '2026-01-01T15:00:00Z'],
      ['重複', 'empty', '2026-01-01T15:00:00Z'],
      ['入力済み', 'done', '2026-01-02T00:00:00Z'],
      ['未登録', 'new', '2026-01-02T01:00:00Z'],
    ]);
    const db = createMockSheet(['タイトル', 'ID', ...Array(9), '紹介カード'], [
      ['', 'empty', ...Array(9), ' '], ['', 'done', ...Array(9), 'カード'],
    ]);
    const sent = [];
    const gas = createGasRuntime({
      SpreadsheetApp: createMockSpreadsheetApp({ 動画自動取得: videos, データベース: db }),
      PropertiesService: createMockPropertiesService({ videoNoticeStartDateJst: '2026-01-02' }),
      Session: { getEffectiveUser: () => ({ getEmail: () => 'test@example.invalid' }) },
      Utilities: createMockUtilities(),
      MailApp: { sendEmail: msg => sent.push(msg) },
    });
    let updates = 0;
    gas.newUpdate = () => updates++;
    expect(gas.checkYouTubeUpdatesDaily()).toBe(2);
    expect(gas.checkYouTubeUpdatesDaily()).toBe(2);
    expect(updates).toBe(2);
    expect(sent).toHaveLength(1);
    expect(sent[0].body).toContain('未入力');
    expect(sent[0].body).toContain('未登録');
    expect(sent[0].body).not.toMatch(/重複|対象外|入力済み/);
  });

  it('日本時間9時台の日次トリガーと開始日を一度だけ設定する', () => {
    const triggers = [];
    const properties = {};
    const gas = createGasRuntime({
      Utilities: createMockUtilities(),
      PropertiesService: createMockPropertiesService(properties),
      Session: { getEffectiveUser: () => ({ getEmail: () => 'test@example.invalid' }) },
      ScriptApp: {
        getProjectTriggers: () => triggers,
        newTrigger: name => ({
          timeBased() { return this; },
          everyDays(n) { expect(n).toBe(1); return this; },
          atHour(h) { expect(h).toBe(9); return this; },
          inTimezone(tz) { expect(tz).toBe('Asia/Tokyo'); return this; },
          create() { triggers.push({ getHandlerFunction: () => name }); },
        }),
      },
    });
    expect(gas.setupDailyVideoCheck()).toBe(true);
    expect(properties.videoNoticeStartDateJst).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    properties.videoNoticeStartDateJst = '2025-01-01';
    expect(gas.setupDailyVideoCheck()).toBe(false);
    expect(properties.videoNoticeStartDateJst).toBe('2025-01-01');
    expect(triggers.map(t => t.getHandlerFunction())).toEqual(['checkYouTubeUpdatesDaily']);
  });
});
