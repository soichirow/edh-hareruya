import { describe, expect, it, vi } from 'vitest';
import { send } from '../scripts/otaku-automation/gas-client.mjs';
import { dbRow, env, id, response, row, runtime, testToken, videoItem, youtube } from './automation-fixtures.js';

const upsert = { action: 'upsert_draft', rows: [row] };
const publish = { action: 'publish_draft', approved: true, videoId: id, expectedKeys: [id + ':1'] };
const body = JSON.stringify({ ...upsert, token: testToken });
const badBody = JSON.stringify(upsert);

describe('認証異常はすべてロックの前に停止する', () => {
  it.each([null, '', ' ', 'a'.repeat(31), 'a'.repeat(257), 'a'.repeat(32) + '\0', ' '.repeat(10) + 'a'.repeat(30)])(
    '未設定・不正な長さのトークンを両端で拒否する（%#）', async token => {
      const { post, properties, LockService, sheets } = runtime();
      properties.AUTOMATION_API_TOKEN = token;
      expect(post({ ...upsert, token }).ok).toBe(false);
      expect(sheets.自動抽出下書き).toBeUndefined();
      expect(LockService.calls).toEqual([]);
      const fetchFn = vi.fn();
      await expect(send('push-draft', { rows: [row] }, {}, { env: { ...env, OTAKU_GAS_TOKEN: token }, fetchFn }))
        .rejects.toThrow();
      expect(fetchFn).not.toHaveBeenCalled();
    });

  it.each([
    {}, { postData: {} }, { postData: { contents: {} } }, { postData: { contents: 'null' } },
    { postData: { contents: '[{}]' } }, { postData: { contents: body.slice(0, -1) } },
    { postData: { contents: body, type: 'text/html' } },
    { postData: { contents: ' '.repeat(2000001) + body } },
    { postData: { contents: badBody }, parameter: { token: testToken } },
    { postData: { contents: badBody }, headers: { Authorization: 'Bearer ' + testToken } },
    { postData: { contents: body }, headers: { authorization: 'broken' } },
    { postData: { contents: body }, parameter: { token: testToken } },
    { postData: { contents: body }, parameters: { token: [testToken] } },
    ...['Bearer ' + testToken, 'z' + testToken.slice(1), testToken.slice(1) + 'z', [testToken], {}, false]
      .map(token => ({ postData: { contents: JSON.stringify({ ...upsert, token }) } })),
  ])('本文・ヘッダー・型の異常で書き込まず、入力を返さない（%#）', event => {
    const service = runtime();
    const result = service.gas.doPost(event);
    expect(JSON.parse(result._text).ok).toBe(false);
    expect(result._text).not.toContain(testToken);
    expect(JSON.stringify(service.console.error.mock.calls)).not.toContain(testToken);
    expect(service.LockService.calls).toEqual([]);
    expect(service.sheets.自動抽出下書き).toBeUndefined();
  });

  it('application/json と UTF-8 の本文認証は維持する', () => {
    const { gas } = runtime();
    const result = gas.doPost({ postData: { contents: body, type: 'application/json; charset=UTF-8' } });
    expect(JSON.parse(result._text)).toMatchObject({ ok: true, result: { inserted: 1 } });
  });
});

describe('GAS Webhook の結果照合', () => {
  const correct = { inserted: 1, updated: 0, skipped: 0, total: 1 };
  it.each([
    ['500', () => response({ ok: false, error: 'unauthorized' }, 500)],
    ['502', () => response({ ok: true, result: correct }, 502)],
    ['503', () => response(null, 503)],
    ['タイムアウト', () => { throw new Error(testToken); }],
    ['切断', () => ({ ok: true, status: 200, json: async () => { throw new Error(testToken); } })],
    ['ログイン画面', () => new globalThis.Response('<html>login</html>')],
    ['結果なし', () => response({ ok: true })],
    ['途中の処理件数', () => response({ ok: true, result: { updated: 1 } })],
    ['不一致', () => response({ ok: true, result: { ...correct, updated: 1 } })],
    ['負数', () => response({ ok: true, result: { ...correct, inserted: -1, updated: 2 } })],
    ['文字列の件数', () => response({ ok: true, result: { ...correct, inserted: '1' } })],
    ['Google 認証への転送', () => ({ status: 302, headers: { get: () => 'https://accounts.google.com/' } })],
    ['転送先に資格情報', () => ({ status: 303, headers: { get: () => 'https://u@script.googleusercontent.com/macros/echo' } })],
    ['転送先のパス不一致', () => ({ status: 302, headers: { get: () => 'https://script.googleusercontent.com/other' } })],
    ['POST を維持する転送', () => response(null, 307)],
  ])('%s で成功扱いも再送もしない', async (_, action) => {
    const fetchFn = vi.fn(action);
    const error = await send('push-draft', { rows: [row] }, {}, { env, fetchFn }).catch(e => e);
    expect(error.message).toContain('再送せず');
    expect(error.message).not.toContain(testToken);
    expect(fetchFn).toHaveBeenCalledOnce();
    const [, options] = fetchFn.mock.calls[0];
    expect(options.method).toBe('POST');
    expect(options.redirect).toBe('manual');
    expect(options.signal).toBeInstanceOf(globalThis.AbortSignal);
    expect(JSON.stringify(options.headers)).not.toContain(testToken);
  });

  it('初回処理後の GET が切断された場合にも POST は1回だけ', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce({
      status: 303, headers: { get: () => 'https://script.googleusercontent.com/macros/echo?echo=mock' },
    }).mockRejectedValueOnce(new Error(testToken));
    await expect(send('push-draft', { rows: [row] }, {}, { env, fetchFn })).rejects.toThrow('再送せず');
    expect(fetchFn.mock.calls.map(([, opts]) => opts.method)).toEqual(['POST', 'GET']);
    expect(fetchFn.mock.calls[1][1].body).toBeUndefined();
    expect(fetchFn.mock.calls[1][1].signal).toBe(fetchFn.mock.calls[0][1].signal);
  });

  it('公開成功でも承認キー数と異なる場合は照合待ちにする', async () => {
    const fetchFn = vi.fn(async () => response({ ok: true, result: { updated: 1, inserted: 0, skipped: 0, videoIds: [id] } }));
    await expect(send('publish-draft', {}, { videoId: id, expectedKeys: [id + ':1', id + ':2'], confirm: true },
      { env, fetchFn })).rejects.toThrow('再送せず');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('ロック取得不能・承認後の差分をそれぞれ返し DB と動画一覧は不変', async () => {
    const { gas, post, LockService, db, videos, sheets } = runtime();
    const fetchFn = vi.fn(async (_url, options) => response(JSON.parse(gas.doPost({
      postData: { type: 'application/json', contents: options.body },
    })._text)));
    post(upsert);
    const lock = LockService.getScriptLock();
    const release = vi.spyOn(lock, 'releaseLock');
    vi.spyOn(lock, 'waitLock').mockImplementationOnce(() => { throw new Error(testToken); });
    const options = { videoId: id, confirm: true, expectedKeys: publish.expectedKeys };
    await expect(send('publish-draft', {}, options, { env, fetchFn })).rejects.toThrow('lock_timeout');
    expect(release).not.toHaveBeenCalled();
    sheets.自動抽出下書き._data[1][29] = '保留';
    await expect(send('publish-draft', {}, options, { env, fetchFn })).rejects.toThrow('draft_changed');
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(release).toHaveBeenCalledOnce();
    expect(db._data).toHaveLength(1);
    expect(videos._data).toHaveLength(1);
  });

  it('書き込み後の確定失敗でもロックを解放し、自動で再実行しない', async () => {
    const service = runtime();
    service.SpreadsheetApp.flush = () => { throw new Error(testToken); };
    const fetchFn = vi.fn(async (_url, options) => response(service.post(JSON.parse(options.body))));
    const error = await send('push-draft', { rows: [row] }, {}, { env, fetchFn }).catch(e => e);
    expect(error.message).toContain('operation_failed');
    expect(error.message).toContain('再送せず');
    expect(error.message).not.toContain(testToken);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(service.LockService.calls).toEqual([15000, 'release']);
    expect(service.sheets.自動抽出下書き._data).toHaveLength(2);
  });

  it.each(['28列', '列順違い', 'シートなし'])('DB が%sなら下書きを新規作成しない', kind => {
    const { sheets, db, post } = runtime();
    if (kind === '28列') db._data[0].pop();
    if (kind === '列順違い') [db._data[0][2], db._data[0][3]] = [db._data[0][3], db._data[0][2]];
    if (kind === 'シートなし') delete sheets.データベース;
    expect(post(upsert)).toEqual({ ok: false, error: 'header_mismatch' });
    expect(sheets.自動抽出下書き).toBeUndefined();
  });

  it('既に3000行なら登録・修正・更新を拒否する', () => {
    const { gas, db, post, sheets } = runtime([dbRow()]);
    vi.spyOn(db, 'getLastRow').mockReturnValue(3001);
    expect(post(upsert).error).toBe('row_limit');
    expect(post({ action: 'repair_cards', approved: true, repairs: [
      { videoId: id, order: 1, expectedCardName: '森', fields: { CMC: 9 } },
    ] }).error).toBe('row_limit');
    expect(() => gas.fetchMtgCardDataJa()).toThrow('row_limit');
    expect(db._data[1][28]).toBe(0);
    expect(sheets.自動抽出下書き).toBeUndefined();
  });

  it('追加入力で3000行に達する場合も動画一覧や空枠を書き込まない', () => {
    const { gas, db, post, sheets, videos } = runtime([], { YouTube: youtube([videoItem]) });
    post(upsert);
    vi.spyOn(db, 'getLastRow').mockReturnValue(3000);
    expect(post(publish).error).toBe('row_limit');
    expect(() => gas.newUpdate()).toThrow('row_limit');
    expect(db._data).toHaveLength(1);
    expect(videos._data).toHaveLength(1);
    expect(sheets.自動抽出下書き._data[1][29]).toBe('下書き');
  });
});
