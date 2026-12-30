import { describe, expect, it, vi } from 'vitest';
import { check, parseFeed } from '../scripts/otaku-automation/rss.mjs';
import { metadata } from '../scripts/otaku-automation/media.mjs';
import { createLookup } from '../scripts/otaku-automation/scryfall.mjs';
import { card, dbRow, id, info, printing, response, runtime, testToken, videoItem, youtube } from './automation-fixtures.js';

const entry = '<entry><yt:videoId>' + id + '</yt:videoId><title>オタクカード紹介 123</title>' +
  '<published>2025-01-01T16:00:00Z</published></entry>';
const feed = '<feed>' + entry + '</feed>';
const testApi = 'https://example.org/api';
const pending = () => dbRow({ 画像URL: '' });
const list = { object: 'list', data: [printing] };
const placeholderList = { object: 'list', data: [{ ...printing, image_status: 'placeholder' }] };
const english = { ...printing, lang: 'en' };

describe('Scryfall の障害', () => {
  it.each([500, 502, 503, 'ネットワーク'])('一時障害 %s から同じ検索を再試行し両環境で復旧する', async status => {
    const service = runtime([pending()]);
    const fetchFn = vi.fn();
    if (typeof status === 'number') {
      service.UrlFetchApp._addResponse(status, {});
      fetchFn.mockResolvedValueOnce(response({}, status));
    } else {
      service.UrlFetchApp._addError(testToken);
      fetchFn.mockRejectedValueOnce(new Error(testToken));
    }
    service.UrlFetchApp._addResponse(200, list);
    fetchFn.mockResolvedValueOnce(response(list));
    const wait = vi.fn();
    expect((await createLookup(fetchFn, wait)(card)).fields.CMC).toBe(0);
    expect(wait.mock.calls.flat()).toEqual([150, 500]);
    expect(service.gas.fetchMtgCardDataJa().succeeded).toBe(1);
    const urls = service.UrlFetchApp._urls;
    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe(urls[1]);
    expect(service.Utilities._sleeps).toEqual([500]);
  });

  it('CLI は日本語の仮画像を検出後、英語画像の照会前にも150ms待つ', async () => {
    const wait = vi.fn();
    const fetchFn = vi.fn().mockResolvedValueOnce(response(placeholderList)).mockResolvedValueOnce(response(english));
    await createLookup(fetchFn, wait)(card);
    expect(fetchFn.mock.calls[1][0]).toContain('/cards/named?exact=Forest');
    expect(wait.mock.calls.flat()).toEqual([150, 150]);
    expect(wait.mock.invocationCallOrder[1]).toBeGreaterThan(fetchFn.mock.invocationCallOrder[0]);
    expect(wait.mock.invocationCallOrder[1]).toBeLessThan(fetchFn.mock.invocationCallOrder[1]);
  });

  it.each([503, '通信断'])('英語画像照会の再試行が尽きたらCLIは要確認とし、GASは再取得可能にする（%s）', async status => {
    const { gas, UrlFetchApp, db } = runtime([pending()]);
    UrlFetchApp._addResponse(200, placeholderList);
    const fetchFn = vi.fn().mockResolvedValueOnce(response(placeholderList));
    if (status === 503) {
      fetchFn.mockResolvedValue(response({}, status));
      for (let i = 0; i < 6; i++) UrlFetchApp._addResponse(status, {});
    } else {
      fetchFn.mockRejectedValue(new Error(testToken));
      for (let i = 0; i < 6; i++) UrlFetchApp._addError(testToken);
    }
    const found = await createLookup(fetchFn, vi.fn())(card);
    expect(found.fields.画像URL).toBe(printing.image_uris.normal);
    expect(found.warnings).toEqual(['有効な画像なし（要確認）']);
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 0, failed: 1, aborted: null });
    expect(UrlFetchApp._urls).toHaveLength(7);
    expect(db._data[1]).toEqual(pending());

    UrlFetchApp._addResponse(200, list);
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 1, skipped: 0 });
    expect(db._data[1][26]).toBe(printing.image_uris.normal);
  });

  it('429 で大文字小文字が混在する Retry-After と HTTP 日時を処理する', async () => {
    const now = 1700000000000;
    const date = new Date(now + 5000).toUTCString();
    const service = runtime([pending()], { Date: class extends Date { static now() { return now; } } });
    service.UrlFetchApp._addResponse(429, {}, { 'rEtRy-AfTeR': date });
    service.UrlFetchApp._addResponse(200, list);
    expect(service.gas.fetchMtgCardDataJa().succeeded).toBe(1);
    expect(service.Utilities._sleeps[0]).toBe(5000);
    const fetchFn = vi.fn().mockResolvedValueOnce({ ...response(null, 429), headers: { get: () => date } })
      .mockResolvedValueOnce(response(list));
    const wait = vi.fn();
    const spy = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      await createLookup(fetchFn, wait)(card);
      expect(wait.mock.calls.flat()).toEqual([150, 5000]);
    } finally {
      spy.mockRestore();
    }
  });

  it('長すぎる待機指定を切り詰めて次のカードを早く送信しない', async () => {
    const { gas, UrlFetchApp, db } = runtime([pending(), pending()]);
    UrlFetchApp._addResponse(429, {}, { 'Retry-After': '600' });
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ failed: 1, aborted: 'rate-limited' });
    expect(UrlFetchApp._urls).toHaveLength(1);
    expect(db._data[1]).toEqual(pending());
    const fetchFn = vi.fn(async () => ({ ...response({}, 429), headers: { get: () => '600' } }));
    await expect(createLookup(fetchFn, vi.fn())(card)).rejects.toThrow('待機指示');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it.each(['待機指示', '回数上限'])('画像取得時の 429 でも全体を止める（%s）', async kind => {
    const { gas, UrlFetchApp, db } = runtime([pending(), pending()]);
    const headers = kind === '待機指示' ? { 'Retry-After': '300' } : {};
    UrlFetchApp._addResponse(200, placeholderList);
    for (let i = 0; i < 6; i++) UrlFetchApp._addResponse(429, {}, headers);
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ failed: 1, aborted: 'rate-limited' });
    expect(UrlFetchApp._urls).toHaveLength(kind === '待機指示' ? 2 : 7);
    expect(db._data.slice(1)).toEqual([pending(), pending()]);
    const fetchFn = vi.fn(async () => ({ ...response({}, 429), headers: { get: () => headers['Retry-After'] } }))
      .mockResolvedValueOnce(response(placeholderList));
    await expect(createLookup(fetchFn, vi.fn())(card)).rejects.toThrow('Scryfall');
    expect(fetchFn).toHaveBeenCalledTimes(kind === '待機指示' ? 2 : 5);
  });

  it.each([
    { mana_cost: { value: 'G' } }, { card_faces: [false] }, { card_faces: [{ printed_text: ['a'] }] },
    { colors: [null] }, { color_identity: ['GG'] }, { card_faces: '偽' },
  ])('不正な入れ子の値をセル文字列に変換しない %j', async invalid => {
    const { gas, UrlFetchApp, db } = runtime([pending()]);
    const value = { object: 'list', data: [{ ...printing, ...invalid }] };
    UrlFetchApp._addResponse(200, value);
    UrlFetchApp._addResponse(200, english);
    expect(gas.fetchMtgCardDataJa().failed).toBe(1);
    expect(db._data[1]).toEqual(pending());
    const fetchFn = vi.fn().mockResolvedValueOnce(response(value)).mockResolvedValueOnce(response(english));
    await expect(createLookup(fetchFn, vi.fn())(card)).rejects.toThrow('Scryfall');
  });

  it.each(['完全一致', 'あいまい一致', '英名ヒント'])('GAS は別名の検索結果を採用しない（%s）', kind => {
    const { gas, UrlFetchApp, db } = runtime([pending()]);
    const other = { ...printing, printed_name: '沼', name: 'Swamp' };
    if (kind !== '完全一致') UrlFetchApp._addResponse(404, {});
    if (kind === '英名ヒント') UrlFetchApp._addResponse(404, {});
    UrlFetchApp._addResponse(200, kind === '完全一致' ? { object: 'list', data: [other] } : other);
    expect(gas.fetchMtgCardDataJa().failed).toBe(1);
    expect(db._data[1]).toEqual(pending());
  });

  it('英語画像が別カードなら日本語の仮画像も書き込まない', () => {
    const { gas, UrlFetchApp, db } = runtime([pending()]);
    UrlFetchApp._addResponse(200, placeholderList);
    UrlFetchApp._addResponse(200, { ...english, name: 'Swamp', image_uris: { normal: 'https://example.org/other' } });
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 0, failed: 1 });
    expect(UrlFetchApp._urls).toHaveLength(2);
    expect(db._data[1]).toEqual(pending());
  });

  it.each(['本文切断', '配列', 'null', 'データ欠落', 'カード型不正'])('不正な応答で補完値を消さない（%s）', async kind => {
    const { gas, UrlFetchApp, db } = runtime([pending()]);
    const value = { 本文切断: '{"data":', 配列: [], null: null, データ欠落: {}, カード型不正: { object: 'list', data: [{}] } }[kind];
    UrlFetchApp._addResponse(200, value);
    expect(gas.fetchMtgCardDataJa().failed).toBe(1);
    expect(UrlFetchApp._urls).toHaveLength(1);
    expect(db._data[1]).toEqual(pending());
    const fetchFn = vi.fn(async () => kind === '本文切断' ? new globalThis.Response(value) : response(value));
    await expect(createLookup(fetchFn, vi.fn())(card)).rejects.toThrow('Scryfall');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('成功後に連続失敗の回数をリセットし、次の3連続失敗で中断する', () => {
    const rows = Array.from({ length: 7 }, (_, i) => dbRow({ 紹介順: i + 1, 画像URL: '' }));
    const { gas, UrlFetchApp, db } = runtime(rows);
    for (let i = 0; i < 2; i++) UrlFetchApp._addResponse(400, {});
    UrlFetchApp._addResponse(200, placeholderList);
    UrlFetchApp._addResponse(200, english);
    for (let i = 0; i < 3; i++) UrlFetchApp._addResponse(400, {});
    expect(gas.fetchMtgCardDataJa()).toMatchObject({
      aborted: 'consecutive-failures', processed: 6, failed: 5, succeeded: 1,
    });
    expect(UrlFetchApp._urls).toHaveLength(7);
    expect(db._data[3][26]).toBe(printing.image_uris.normal);
    expect(db._data[7][26]).toBe('');
  });

  it.each(['待機直前', '応答直後', '画像取得直前', 'ロック取得直後'])('5分の予算を超える場合は更新前に止まる（%s）', kind => {
    let time = 0;
    const { gas, UrlFetchApp, db, Utilities, LockService } = runtime([pending()], {
      Date: class extends Date { static now() { return time; } },
    });
    const fetch = UrlFetchApp.fetch;
    UrlFetchApp.fetch = (...args) => {
      if (kind === '待機直前') time = 299000;
      if (kind === '応答直後') time = 300000;
      if (kind === '画像取得直前') time = 299850;
      return fetch(...args);
    };
    if (kind === '待機直前') UrlFetchApp._addResponse(429, {}, { 'Retry-After': '5' });
    UrlFetchApp._addResponse(200, placeholderList);
    UrlFetchApp._addResponse(200, english);
    if (kind === 'ロック取得直後') LockService.getScriptLock().waitLock = () => { time = 300000; };
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ aborted: 'time-budget', succeeded: 0, failed: 0 });
    expect(UrlFetchApp._urls).toHaveLength(kind === 'ロック取得直後' ? 2 : 1);
    // Only the lock case can afford the second request and its preceding wait.
    expect(Utilities._sleeps).toEqual(kind === 'ロック取得直後' ? [150] : []);
    expect(db._data[1]).toEqual(pending());
  });
});

describe('YouTube・公開 API の障害', () => {
  it.each([500, 502, 503, 'タイムアウト', '読込中断'])('RSS の一時障害 %s は回数を制限して復旧する', async status => {
    const fetchFn = vi.fn();
    if (status === 'タイムアウト') fetchFn.mockRejectedValueOnce(new Error(testToken));
    else if (status === '読込中断') fetchFn.mockResolvedValueOnce({ ok: true, text: async () => { throw new Error(testToken); } });
    else fetchFn.mockResolvedValueOnce(response(null, status));
    fetchFn.mockResolvedValueOnce(response(feed)).mockResolvedValueOnce(response([]));
    const wait = vi.fn();
    expect((await check(fetchFn, testApi, wait)).newVideos[0].id).toBe(id);
    expect(wait.mock.calls.flat()).toEqual([250]);
    expect(fetchFn.mock.calls[0][1].signal).toBeInstanceOf(globalThis.AbortSignal);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('コメントや CDATA 内の entry 要素を動画として扱わない', () => {
    expect(parseFeed('<feed><!--' + entry + '--><![CDATA[' + entry + ']]></feed>')).toEqual([]);
    const example = feed.replace('紹介 123', '紹介 123 <![CDATA[<entry> &amp;]]>');
    expect(parseFeed(example)[0].title).toContain('<entry> &amp;');
  });

  it.each(['<feed><entry</feed>', '<feed><!--中断</feed>', '<feed><![CDATA[中断</feed>', feed.slice(0, -3), feed.replace('</entry>', ''), feed.replace('</title>', ''),
    feed.replace(id, 'invalid'), feed + '<entry>', '<html>login</html>', '<feed><entry></entry></feed>'])(
    'RSS の破損・途中切断なら DB 取得に進まない（%#）', async xml => {
      const fetchFn = vi.fn(async () => response(xml));
      await expect(check(fetchFn, testApi, vi.fn())).rejects.toThrow();
      expect(fetchFn).toHaveBeenCalledOnce();
    });

  it('RSS の障害が続く場合は3回で停止する', async () => {
    const fetchFn = vi.fn().mockRejectedValue(new Error(testToken));
    const wait = vi.fn();
    await expect(check(fetchFn, testApi, wait)).rejects.toThrow('YouTube RSS');
    expect(wait.mock.calls.flat()).toEqual([250, 500]);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it.each([
    { status: undefined }, { status: { privacyStatus: 'public', uploadStatus: 'failed' } },
    { liveStreamingDetails: { scheduledStartTime: '2026-01-01' } },
    { liveStreamingDetails: { actualStartTime: '2026-01-01' } },
  ])('公開が確認できない動画や終了していない配信を追加しない %j', state => {
    const { gas, db, videos } = runtime([], { YouTube: youtube([{ ...videoItem, ...state }]) });
    expect(gas.newUpdate()).toBe(0);
    expect(db._data).toHaveLength(1);
    expect(videos._data).toHaveLength(1);
  });

  it.each(['live', 'upcoming', 'private', 'unlisted'])('配信中・予定・非公開・限定公開を登録しない（%s）', state => {
    const live = ['live', 'upcoming'].includes(state);
    const tag = live ? 'yt:liveBroadcastContent' : 'yt:privacyStatus';
    expect(parseFeed(feed.replace('</entry>', '<' + tag + '>' + state + '</' + tag + '></entry>'))).toEqual([]);
    const item = live ? { ...videoItem, snippet: { ...videoItem.snippet, liveBroadcastContent: state } }
      : { ...videoItem, status: { privacyStatus: state } };
    const { gas, videos, db } = runtime([], { YouTube: youtube([item]) });
    expect(gas.newUpdate()).toBe(0);
    expect(videos._data).toHaveLength(1);
    expect(db._data).toHaveLength(1);
    expect(() => metadata({ ...info, ...(live ? { live_status: 'is_' + state } : { availability: state }) })).toThrow('公開済み');
  });

  it.each(['Channels', 'PlaylistItems', 'Videos'])('YouTube の %s が失敗したらデータ不変で詳細を秘匿する', stage => {
    const YouTube = youtube([videoItem]);
    YouTube[stage].list = () => { throw new Error(testToken); };
    const { gas, db, videos, LockService } = runtime([dbRow()], { YouTube });
    expect(() => gas.newUpdate()).toThrow('YouTube の動画情報');
    expect(db._data[1]).toEqual(dbRow());
    expect(videos._data).toHaveLength(1);
    expect(LockService.calls).toEqual([]);
  });

  it.each(['3000行', '列不足', '途中切断', '503', 'ログイン画面', '転送'])('公開APIの異常を差分なしとして扱わない（%s）', async kind => {
    const result = {
      '3000行': response(Array(3000).fill({})), 列不足: response([{ ID: id, 紹介カード: '森' }]),
      途中切断: new globalThis.Response('[{'), '503': response({}, 503),
      ログイン画面: new globalThis.Response('<html>'), 転送: { status: 302, headers: { get: () => 'http://example.org/' } },
    }[kind];
    const fetchFn = vi.fn().mockResolvedValueOnce(response(feed)).mockResolvedValueOnce(result);
    await expect(check(fetchFn, testApi, vi.fn())).rejects.toThrow(kind === '3000行' ? '3000' : '公開API');
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it('GAS の公開 GET から許容した1回の転送だけを追跡し、29列を照合する', async () => {
    const { gas } = runtime([dbRow()]);
    const fetchFn = vi.fn().mockResolvedValueOnce(response(feed))
      .mockResolvedValueOnce({ status: 302, headers: { get: () => 'https://script.googleusercontent.com/macros/echo?mock=1' } })
      .mockResolvedValueOnce(response(JSON.parse(gas.fetchDatabaseJson())));
    expect(await check(fetchFn, 'https://script.google.com/macros/s/mock/exec', vi.fn())).toEqual({
      newVideos: [], unenteredVideos: [], incompleteRows: [],
    });
    expect(fetchFn.mock.calls[2][1].redirect).toBe('error');
  });
});
