import { describe, expect, it, vi } from 'vitest';
import { send } from '../scripts/otaku-automation/gas-client.mjs';
import { dbRow, emptyRow, env, fields, id, printing, response, row, runtime, secondId, videoItem, youtube } from './automation-fixtures.js';

const push = (...rows) => ({ action: 'upsert_draft', rows });
const publish = { action: 'publish_draft', approved: true, videoId: id };
const scope = { ...publish, expectedKeys: [id + ':1'] };
const repair = { videoId: id, order: 1, expectedCardName: '森', fields: { CMC: 2 } };
const fix = (...repairs) => ({ action: 'repair_cards', approved: true, repairs });
const none = { inserted: 0, updated: 0, skipped: 0, videoIds: [] };

function writes(sheet) {
  const calls = [];
  const range = sheet.getRange;
  sheet.getRange = (...args) => {
    const result = range(...args);
    for (const method of ['setValue', 'setValues']) {
      const original = result[method];
      if (!original) continue;
      result[method] = value => {
        calls.push([method, ...args]);
        return original(value);
      };
    }
    return result;
  };
  return calls;
}

describe('下書きの再実行', () => {
  it.each(['下書き', '承認済み', '保留', '反映済み'])('%s の同じ行を再送しても更新日時を含め書き込まない', status => {
    const { post, sheets } = runtime();
    expect(post(push(row)).result.inserted).toBe(1);
    const sheet = sheets.自動抽出下書き;
    sheet._data[1][29] = status;
    sheet._data[1][32] = '前回の日時';
    const before = sheet.getDataRange().getValues();
    const calls = writes(sheet);
    expect(post(push({ ...row, 更新日時: '再照合時刻' })).result).toEqual({ inserted: 0, updated: 0, skipped: 1, total: 1 });
    expect(calls).toEqual([]);
    expect(sheet._data).toEqual(before);
  });

  it.each(['承認済み', '保留', '反映済み'])('%s の行は異なる内容の再送でも手入力を維持する', status => {
    const { post, sheets } = runtime();
    post(push(row));
    const sheet = sheets.自動抽出下書き;
    sheet._data[1][29] = status;
    sheet._data[1][15] = '人が修正';
    expect(post(push({ ...row, テーマ: '新規案' })).result.skipped).toBe(1);
    expect(sheet._data[1][15]).toBe('人が修正');
  });

  it('同じキーでも自動作成時の未編集の下書きだけは新版に一度更新できる', () => {
    const { post, sheets } = runtime();
    post(push(row));
    const calls = writes(sheets.自動抽出下書き);
    const changed = push({ ...row, テーマ: '新版' });
    expect(post(changed).result.updated).toBe(1);
    expect(post(changed).result.skipped).toBe(1);
    expect(calls).toHaveLength(1);
    expect(sheets.自動抽出下書き._data[1][15]).toBe('新版');
  });

  it('人が手直しした下書きは再送・自動反映を止め、承認後に手直し内容を反映する', () => {
    const { post, db, sheets } = runtime();
    post(push(row));
    const sheet = sheets.自動抽出下書き;
    sheet._data[1][10] = '手直し';
    expect(post(push({ ...row, 紹介順: 2 }, row)).error).toBe('draft_changed');
    expect(sheet._data).toHaveLength(2);
    expect(post(scope).error).toBe('draft_changed');
    expect(db._data).toHaveLength(1);
    sheet._data[1][29] = '承認済み';
    expect(post(scope).result.inserted).toBe(1);
    expect(db._data[1][10]).toBe('手直し');
  });

  it('同一リクエスト内の数値と文字列の同じキーは一括拒否する', () => {
    const { post, sheets, db } = runtime([dbRow()]);
    expect(post(push(row, { ...row, 紹介順: '1' })).error).toBe('duplicate_key');
    expect(post(fix(repair, { ...repair, order: '1' })).error).toBe('duplicate_key');
    expect(sheets.自動抽出下書き).toBeUndefined();
    expect(db._data[1]).toEqual(dbRow());
  });

  it('ハイフン先頭の動画も一意なキーのまま保存・反映する', () => {
    const { post, db } = runtime();
    const videoId = '-0123456789';
    const draft = { ...row, ID: videoId };
    expect(post(push(draft)).result.inserted).toBe(1);
    expect(post(push(draft)).result.skipped).toBe(1);
    expect(post({ ...publish, videoId }).result.inserted).toBe(1);
    expect(db._data[1][1]).toBe(videoId);
  });
});

describe('公開の再実行と競合', () => {
  it.each([true, false])('再実行は1回目の挿入・空枠補完を繰り返さない（空枠 %s）', slot => {
    const { db, videos, post, sheets } = runtime(slot ? [emptyRow()] : []);
    post(push(row));
    const first = post(scope);
    expect(first.result).toEqual({ ...none, inserted: slot ? 0 : 1, updated: slot ? 1 : 0, videoIds: [id] });
    const calls = writes(db);
    expect(post(scope).error).toBe('draft_changed');
    expect(post(publish).result).toEqual(none);
    expect(post(push(row)).result.skipped).toBe(1);
    expect(calls).toEqual([]);
    expect(db._data).toHaveLength(2);
    expect(db._data[1][11]).toBe(row.紹介カード);
    expect(videos._data).toHaveLength(2);
    expect(sheets.自動抽出下書き._data[1][29]).toBe('反映済み');
  });

  it.each([[9, 0], [10, '編集'], [11, '手入力済み'], [16, false], [17, '日本語'], [21, '補足'], [26, '画像'], [28, 0]])(
    '既存の入力を空枠扱いしない（列 %i）', (col, value) => {
      const slot = emptyRow();
      slot[col] = value;
      const { db, post } = runtime([slot]);
      const before = [...slot];
      post(push(row));
      for (let i = 0; i < 2; i++) expect(post(scope).result).toEqual({ ...none, skipped: 1 });
      expect(db._data).toHaveLength(2);
      expect(db._data[1]).toEqual(before);
    });

  it('空文字を返す数式を上書きしない', () => {
    const { post, db } = runtime([emptyRow()]);
    db._formulas.set('2:20', '=""');
    post(push(row));
    const calls = writes(db);
    expect(post(scope).result.skipped).toBe(1);
    expect(calls).toEqual([]);
  });

  it.each(['下書き', '新規行', '数式'])('確定直前に変更された%sを上書きしない', kind => {
    const { post, db, videos, sheets } = runtime(kind === '新規行' ? [] : [emptyRow()]);
    post(push(row));
    const sheet = sheets.自動抽出下書き;
    const getLastColumn = videos.getLastColumn;
    videos.getLastColumn = () => {
      if (kind === '下書き') sheet._data[1][10] = '確認中の手修正';
      if (kind === '新規行') db.appendRow(dbRow({ プレゼンター: '他の入力' }));
      if (kind === '数式') db._formulas.set('2:22', '=""');
      return getLastColumn();
    };
    const calls = writes(db);
    expect(post(scope).error).toBe('draft_changed');
    expect(calls).toEqual([]);
    expect(sheet._data[1][29]).toBe('下書き');
    expect(db._data).toHaveLength(2);
    expect(videos._data).toHaveLength(1);
  });

  it('動画一覧の列不一致はDB変更前に検出する', () => {
    const { post, db, videos } = runtime([emptyRow()]);
    post(push(row));
    videos._data[0][1] = '別列';
    expect(post(scope).error).toBe('header_mismatch');
    expect(db._data[1]).toEqual(emptyRow());
  });

  it('2回の起動が重なっても片方だけが更新し、後からロックを得ても再登録しない', () => {
    let held = false;
    const lock = {
      waitLock() { if (held) throw new Error('busy'); held = true; },
      releaseLock: vi.fn(() => { held = false; }),
    };
    const { post, db, SpreadsheetApp, videos } = runtime([], { LockService: { getScriptLock: () => lock } });
    post(push(row));
    let other;
    vi.spyOn(SpreadsheetApp, 'flush').mockImplementationOnce(() => { other = post(scope); });
    expect(post(scope).result.inserted).toBe(1);
    expect(other.error).toBe('lock_timeout');
    expect(held).toBe(false);
    expect(lock.releaseLock).toHaveBeenCalledTimes(2);
    expect(post(scope).error).toBe('draft_changed');
    expect(db._data).toHaveLength(2);
    expect(videos._data).toHaveLength(2);
  });

  it('書き込み準備中に同じ空枠に手入力が入れば直前の照合で止まる', () => {
    const { post, db } = runtime([emptyRow()]);
    post(push(row));
    const original = db.getRange;
    db.getRange = (...args) => {
      const result = original(...args);
      if (args[1] === 10) {
        const check = result.getFormulas;
        result.getFormulas = () => {
          db._data[1][10] = '直前の手入力';
          return check();
        };
      }
      return result;
    };
    expect(post(scope).error).toBe('draft_changed');
    expect(db._data[1][10]).toBe('直前の手入力');
    expect(db._data[1][11]).toBe('');
  });
});

describe('修復の再実行', () => {
  it('修復済みセルと同一値の列は書き直さず、修復後の手直しは競合として扱う', () => {
    const { post, db } = runtime([dbRow()]);
    const calls = writes(db);
    const payload = fix({ ...repair, fields: { ...fields, CMC: 2 } });
    expect(post(payload).result.updated).toBe(1);
    expect(calls).toEqual([['setValue', 2, 29]]);
    expect(post(payload).result).toEqual({ updated: 0, skipped: 1, notFound: [], conflicts: [] });
    db._data[1][28] = 3;
    expect(post(payload).result.conflicts).toEqual([{ videoId: id, order: 1 }]);
    expect(db._data[1][28]).toBe(3);
    expect(calls).toHaveLength(1);
  });

  it('カード名変更後は旧名を想定した同一リクエストを拒否する', () => {
    const { post, db } = runtime([dbRow()]);
    const version = fix({ ...repair, fields: { 紹介カード: '新名' } });
    expect(post(version).result.updated).toBe(1);
    expect(post(version).result.conflicts).toHaveLength(1);
    expect(db._data[1][11]).toBe('新名');
  });

  it('修復対象に数式があれば同じ行の他の値も含め保護する', () => {
    const { post, db } = runtime([dbRow()]);
    db._formulas.set('2:29', '=0');
    const calls = writes(db);
    expect(post(fix({ ...repair, fields: { CMC: 2, Power: '1' } })).result.conflicts).toHaveLength(1);
    expect(calls).toEqual([]);
  });

  it('CLI と実際の doPost をモック接続し、変更なしの件数も突き合わせる', async () => {
    const { gas } = runtime([dbRow()]);
    const fetchFn = async (_url, options) => response(JSON.parse(gas.doPost({
      postData: { type: 'application/json', contents: options.body },
    })._text));
    const data = [{ ...repair, fields }];
    const result = await send('repair-cards', data, { confirm: true }, { env, fetchFn });
    expect(result.result).toEqual({ updated: 0, skipped: 1, conflicts: 0, notFound: 0 });
  });
});

describe('動画・カード取得の再実行', () => {
  it('同じ動画一覧を連続で取得しても動画1件と空枠4件を維持する', () => {
    const { gas, db, videos } = runtime([], { YouTube: youtube([videoItem, videoItem]) });
    expect(gas.newUpdate()).toBe(1);
    db._data[1][11] = '手入力';
    const calls = writes(db);
    expect(gas.newUpdate()).toBe(0);
    expect(calls).toEqual([]);
    expect(videos._data).toHaveLength(2);
    expect(db._data.slice(1).map(row => row[8])).toEqual([1, 2, 3, 4]);
    expect(db._data[1][11]).toBe('手入力');
  });

  it('DB登録後に動画一覧への挿入が失敗しても再開時に空枠を重複させない', () => {
    const { gas, db, videos } = runtime([], { YouTube: youtube([videoItem]) });
    vi.spyOn(videos, 'insertRowsAfter').mockImplementationOnce(() => { throw new Error('停止'); });
    expect(() => gas.newUpdate()).toThrow();
    expect(db._data).toHaveLength(5);
    expect(videos._data).toHaveLength(1);
    expect(gas.newUpdate()).toBe(1);
    expect(db._data).toHaveLength(5);
    expect(videos._data).toHaveLength(2);
  });

  it('動画取得のロック待ちで別の実行が登録した場合も追加しない', () => {
    const { gas, LockService, db, videos } = runtime([], { YouTube: youtube([videoItem]) });
    LockService.getScriptLock().waitLock = () => {
      videos.appendRow(dbRow().slice(0, 7));
      db.appendRow(dbRow());
    };
    expect(gas.newUpdate()).toBe(0);
    expect(db._data).toHaveLength(2);
    expect(videos._data).toHaveLength(2);
  });

  it.each([true, false])('動画通知の結果が不明でも同日に重複送信しない（正常終了 %s）', success => {
    let held = false;
    const lock = {
      waitLock() { if (held) throw new Error('busy'); held = true; },
      releaseLock() { held = false; },
    };
    const sendEmail = vi.fn(() => {
      expect(held).toBe(true);
      expect(() => gas.checkYouTubeUpdatesDaily()).toThrow('lock_timeout');
      if (!success) throw new Error('外部応答');
    });
    const { gas, videos, properties } = runtime([], {
      YouTube: youtube([]), MailApp: { sendEmail }, LockService: { getScriptLock: () => lock },
      Session: { getEffectiveUser: () => ({ getEmail: () => 'mock' }) },
    });
    properties.videoNoticeStartDateJst = '2020-01-01';
    videos.appendRow(dbRow().slice(0, 7));
    for (let i = 0; i < 2; i++) {
      if (success) expect(gas.checkYouTubeUpdatesDaily()).toBe(1);
      else expect(() => gas.checkYouTubeUpdatesDaily()).toThrow('再送せず');
    }
    expect(held).toBe(false);
    expect(sendEmail).toHaveBeenCalledOnce();
  });

  it('カード取得の先行処理が反映したデータを上書きせず、次回は API 取得も不要', () => {
    const { gas, db, UrlFetchApp, LockService } = runtime([dbRow({ 画像URL: '' })]);
    UrlFetchApp._addResponse(200, { object: 'list', data: [printing] });
    UrlFetchApp._addResponse(404, {});
    LockService.getScriptLock().waitLock = () => { db._data[1][26] = 'https://cards.scryfall.io/prior.jpg'; };
    const calls = writes(db);
    expect(gas.fetchMtgCardDataJa().aborted).toBe('source-rows-changed');
    expect(gas.fetchMtgCardDataJa().skipped).toBe(1);
    expect(calls).toEqual([]);
    expect(UrlFetchApp._urls).toHaveLength(2);
    expect(db._data[1][26]).toContain('prior.jpg');
  });

  it('取得が途中で中断しても再実行では完了したカードを飛ばす', () => {
    const { gas, db, UrlFetchApp } = runtime([dbRow({ 画像URL: '' }), dbRow({ ID: secondId, 画像URL: '' })]);
    const calls = writes(db);
    const add = () => {
      UrlFetchApp._addResponse(200, { object: 'list', data: [printing] });
      UrlFetchApp._addResponse(404, {});
    };
    add();
    UrlFetchApp._addResponse(400, {});
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 1, failed: 1 });
    add();
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 1, skipped: 1 });
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ processed: 0, skipped: 2 });
    expect(calls).toEqual([['setValues', 2, 18, 1, 12], ['setValues', 3, 18, 1, 12]]);
    expect(UrlFetchApp._urls).toHaveLength(5);
  });
});
