import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { HEADERS, validateRepairs, validateRows } from '../scripts/otaku-automation/schema.mjs';
import { send } from '../scripts/otaku-automation/gas-client.mjs';
import { dbRow, emptyRow, env, fields, id, response, row, runtime, secondId } from './automation-fixtures.js';

const push = (...rows) => ({ action: 'upsert_draft', rows });
const publish = { action: 'publish_draft', approved: true, videoId: id };
const repair = (order = 1, edits = { CMC: 2 }) => ({ videoId: id, order, expectedCardName: '森', fields: edits });
const fix = (...repairs) => ({ action: 'repair_cards', approved: true, repairs });
const key = 'otaku.draft.' + id + ':1';

describe('シートの値と動画内のキー', () => {
  it('同じ日時は1応答・書式ごとに1回だけ整形し、日付と再生時間を取り違えない', () => {
    const date = '2026-03-01T00:12:34Z';
    const rows = Array.from({ length: 4 }, (_, i) => dbRow({
      紹介順: i + 1, '公開日(JST)': new Date(date), 再生時間: new Date(date),
    }));
    const { gas, Utilities } = runtime(rows);
    const format = vi.spyOn(Utilities, 'formatDate');
    const data = JSON.parse(gas.fetchDatabaseJson(4));
    expect(data).toHaveLength(4);
    expect(data.every(item => item['公開日(JST)'] === '2026/03/01 09:12:34' && item.再生時間 === '09:12:34')).toBe(true);
    expect(format).toHaveBeenCalledTimes(2);
  });

  it('29列のまま日時、時刻、真偽値、SP、枝番を公開する', () => {
    const { gas } = runtime([dbRow({
      '公開日(UTC)': new Date('2026-01-01T15:00:00Z'),
      '公開日(JST)': new Date('2026-01-01T15:00:00Z'),
      再生時間: new Date('1899-12-29T15:03:15Z'),
      話数: 'SP-08', 紹介順: 4.1, 今のうちだぞ: true, '上位互換？': false,
    })]);
    const [value] = JSON.parse(gas.doGet({})._text);
    expect(Object.keys(value)).toEqual(HEADERS);
    expect(value).toMatchObject({
      '公開日(UTC)': '2026-01-01T15:00:00.000Z', '公開日(JST)': '2026/01/02 00:00:00',
      再生時間: '00:03:15', 話数: 'SP-08', 紹介順: 4.1, 今のうちだぞ: true, '上位互換？': false, CMC: 0,
    });
  });

  it('保存直後に日付・数値へ変換されても再送は重複せず、公開時に変更を検出する', () => {
    const { gas, post, SpreadsheetApp, sheets, db } = runtime();
    const flush = SpreadsheetApp.flush;
    SpreadsheetApp.flush = () => {
      const saved = sheets.自動抽出下書き?._data[1];
      if (saved) {
        saved[2] = new Date(saved[2]);
        saved[3] = new Date(saved[2]);
        saved[8] = String(saved[8]);
        saved[22] = 2;
      }
      flush();
    };
    const draft = { ...row, Power: '2', 話数: 'SP-08', 紹介順: 4.1 };
    expect(post(push(draft)).result?.inserted).toBe(1);
    expect(post(push(draft)).result?.skipped).toBe(1);
    expect(post({ ...publish, expectedKeys: [id + ':4.1'] }).result?.inserted).toBe(1);
    expect(db._data[1][2]).toBeInstanceOf(Date);
    expect(db._data[1][7]).toBe('SP-08');
    expect(JSON.parse(gas.fetchDatabaseJson())[0]['公開日(JST)']).toBe(row['公開日(JST)']);
  });

  it('CLI から文字列と数値の枝番で登録、空枠補完、修正を往復する', async () => {
    const { post, db } = runtime([emptyRow('4.10'), dbRow({ 紹介順: 5 })]);
    const deps = { env, fetchFn: async (_url, options) => response(post(JSON.parse(options.body))) };
    const draft = { ...row, 紹介順: 4.1, 話数: 'SP-08' };
    const result = await send('push-draft', { rows: [draft, { ...draft, 紹介順: '4.2' }] }, {}, deps);
    expect(result.result.inserted).toBe(2);
    const confirmed = await send('publish-draft', {}, {
      confirm: true, videoId: id, expectedKeys: [id + ':4.10', id + ':4.2'],
    }, deps);
    expect(confirmed.result).toEqual({ inserted: 1, updated: 1, skipped: 0 });
    expect(db._data.slice(1).map(r => r[8])).toEqual(['4.10', 4.2, 5]);
    const correction = repair('4.10', { ...fields, CMC: 2.5 });
    expect((await send('repair-cards', [correction], { confirm: true }, deps)).result.updated).toBe(1);
    expect(db._data[1][28]).toBe(2.5);
  });

  it.each([['123', 123], [123, '123']])('通常回の話数が %j から %j に変換されても同じ下書きとする', (before, after) => {
    const { post, SpreadsheetApp, sheets, db } = runtime();
    vi.spyOn(SpreadsheetApp, 'flush').mockImplementationOnce(() => {
      sheets.自動抽出下書き._data[1][7] = after;
    });
    const draft = { ...row, 話数: before };
    expect(post(push(draft)).result?.inserted).toBe(1);
    expect(post(push(draft)).result?.skipped).toBe(1);
    expect(post(publish).result?.inserted).toBe(1);
    expect(db._data[1][7]).toBe(after);
  });

  it('SP話数は数字部分だけが一致しても同じ下書きとみなさない', () => {
    const { post, SpreadsheetApp, sheets } = runtime();
    vi.spyOn(SpreadsheetApp, 'flush').mockImplementationOnce(() => {
      sheets.自動抽出下書き._data[1][7] = 8;
    });
    expect(post(push({ ...row, 話数: 'SP-08' })).error).toBe('operation_failed');
    expect(post(publish).error).toBe('draft_changed');
  });

  it('枝番の末尾ゼロを正規化し、同じキーを一括拒否する', async () => {
    const { post, sheets } = runtime();
    const drafts = ['4.10', 4.1].map(紹介順 => ({ ...row, 紹介順 }));
    expect(() => validateRows(drafts)).toThrow('重複');
    expect(() => validateRepairs(['4.10', 4.1].map(n => repair(n, fields)))).toThrow('重複');
    expect(post(push(...drafts)).error).toBe('duplicate_key');
    expect(sheets.自動抽出下書き).toBeUndefined();
    await expect(send('publish-draft', {}, { all: true, dryRun: true, expectedKeys: [id + ':4.1', id + ':4.10'] }))
      .rejects.toThrow('重複');
  });

  it.each(['0.1', 0, false, null, '4.', '4.1.2', '1e2', '+2', '01', '1.0000000000000000001', '9007199254740992'])(
    '曖昧な紹介順を GAS と CLI の双方で止める（%j）', order => {
      const { post } = runtime([dbRow()]);
      const draft = { ...row, 紹介順: order };
      expect(() => validateRows([draft])).toThrow();
      expect(post(push(draft)).error).toBe('invalid_input');
      expect(post(fix(repair(order))).error).toBe('invalid_input');
    });

  it('修正時に Power・CMC の数値化は同値、false と 0 は別値として扱う', () => {
    const { post, db } = runtime([dbRow({ Power: 2, CMC: '0', 今のうちだぞ: false })]);
    expect(post(fix(repair(1, { Power: '2', CMC: 0 }))).result?.skipped).toBe(1);
    expect(post(fix(repair(1, { 今のうちだぞ: 0 }))).result?.updated).toBe(1);
    expect(db._data[1][9]).toBe(0);
  });

  it.each([-1, 'X', 'NaN', 'Infinity', true, '0x20'])('GAS は CMC の異常値を保存しない（%j）', CMC => {
    const { post, db, sheets } = runtime([dbRow()]);
    expect(post(push({ ...row, CMC })).error).toBe('invalid_input');
    expect(sheets.自動抽出下書き).toBeUndefined();
    expect(post(fix(repair(1, { CMC }))).error).toBe('invalid_input');
    expect(db._data[1][28]).toBe(0);
  });

  it('見かけの値が一致しても、公開直前に下書きへ挿入された数式は検知する', () => {
    const { post, sheets, db, videos } = runtime();
    post(push(row));
    const original = videos.getLastColumn;
    videos.getLastColumn = () => {
      sheets.自動抽出下書き._formulas.set('2:12', '="森"');
      return original();
    };
    expect(post(publish).error).toBe('draft_changed');
    expect(db._data).toHaveLength(1);
  });
});

describe('プロパティ容量とハッシュ保護', () => {
  const bytes = properties => Object.entries(properties).reduce((n, [k, v]) => n + Buffer.byteLength(k + v), 0);
  function fill(properties, target) {
    for (let i = 0; bytes(properties) < target; i++) properties['unrelated.' + i] = 'あ'.repeat(2500);
  }

  it.each(['push', 'repair'])('管理ハッシュの保存先が書き込みを拒否したら %s のシートは変更しない', action => {
    const { post, PropertiesService, db, sheets } = runtime([dbRow()]);
    PropertiesService.getScriptProperties().setProperties = () => { throw new Error('保存に失敗'); };
    expect(post(action === 'push' ? push(row) : fix(repair())).error).toBe('operation_failed');
    expect(sheets.自動抽出下書き).toBeUndefined();
    expect(db._data[1][28]).toBe(0);
  });

  it('書き込みと再読込の間の手編集を正規の保存値として記録しない', () => {
    const { post, SpreadsheetApp, db, sheets } = runtime();
    vi.spyOn(SpreadsheetApp, 'flush').mockImplementationOnce(() => {
      sheets.自動抽出下書き._data[1][15] = '手動変更';
    });
    expect(post(push(row)).error).toBe('operation_failed');
    expect(post(publish).error).toBe('draft_changed');
    expect(db._data).toHaveLength(1);
    expect(sheets.自動抽出下書き._data[1][15]).toBe('手動変更');
  });

  it('通常の管理ハッシュは重複を省き、旧形式も検証してから更新・反映する', () => {
    const { post, properties } = runtime();
    expect(post(push(row)).result.inserted).toBe(1);
    const short = properties[key];
    expect(short.length).toBeLessThanOrEqual(45);
    const stamp = short.replace(/^=/, '');
    properties[key] = stamp + ':' + stamp;
    expect(post(push({ ...row, テーマ: '改訂' })).result.updated).toBe(1);
    expect(post(publish).result.inserted).toBe(1);
    expect(properties[key]).toBeUndefined();
  });

  it('日付や数値の型変換がある全行も1ハッシュで保持し、同じ依頼だけを無変更とする', () => {
    const { post, properties, SpreadsheetApp, sheets } = runtime();
    vi.spyOn(SpreadsheetApp, 'flush').mockImplementationOnce(() => {
      const cells = sheets.自動抽出下書き._data[1];
      cells[2] = new Date(cells[2]);
      cells[3] = new Date(cells[2]);
      cells[22] = 2;
      cells[9] = false;
    });
    const draft = { ...row, Power: '2' };
    expect(post(push(draft)).result.inserted).toBe(1);
    expect(properties[key].length).toBeLessThanOrEqual(45);
    expect(post(push(draft)).result.skipped).toBe(1);
    expect(post(push({ ...draft, Power: '3' })).result.updated).toBe(1);
    sheets.自動抽出下書き._data[1][22] = '人の修正';
    expect(post(push(draft)).error).toBe('draft_changed');
    expect(post(publish).error).toBe('draft_changed');
  });

  it('実データ相当のキーと最大セル長でも値は1件9KB未満、繰り返し修正でキー数が増えない', () => {
    const { post, properties } = runtime([dbRow()]);
    post(push({ ...row, オラクルテキスト: '字'.repeat(50000) }));
    for (let i = 1; i <= 20; i++) expect(post(fix(repair(1, { CMC: i }))).result.updated).toBe(1);
    const managed = Object.entries(properties).filter(([name]) => name.startsWith('otaku.'));
    expect(managed).toHaveLength(2);
    expect(managed.every(([k, v]) => Buffer.byteLength(k + v) < 9000)).toBe(true);
  });

  it.each(['push', 'repair'])('他のプロパティもUTF-8で計算し、上限に余裕がなければ %s で変更前に止まる', action => {
    const { post, properties, db, sheets } = runtime([dbRow()]);
    fill(properties, 481000);
    const before = { ...properties };
    expect(post(action === 'push' ? push(row) : fix(repair())).error).toBe('property_limit');
    expect(properties).toEqual(before);
    expect(sheets.自動抽出下書き).toBeUndefined();
    expect(db._data[1][28]).toBe(0);
  });

  it('容量不足を CLI に伝え、更新も再送も行わない', async () => {
    const { post, properties, sheets } = runtime();
    fill(properties, 481000);
    const fetchFn = vi.fn(async (_url, options) => response(post(JSON.parse(options.body))));
    await expect(send('push-draft', { rows: [row] }, {}, { env, fetchFn })).rejects.toThrow(/property_limit.*容量|容量.*property_limit/);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(sheets.自動抽出下書き).toBeUndefined();
  });

  it('孤立していても1回で整理するキーは100件までに限定する', () => {
    const { post, properties } = runtime([dbRow()]);
    const prefix = 'otaku.repair.' + secondId + ':';
    for (let i = 1; i <= 104; i++) properties[prefix + i] = 'a'.repeat(43) + '=';
    fill(properties, 415000);
    expect(post(fix(repair())).result.updated).toBe(1);
    expect(Object.keys(properties).filter(key => key.startsWith(prefix))).toHaveLength(4);
    expect(post(fix(repair(1, { CMC: 3 }))).result.updated).toBe(1);
    expect(Object.keys(properties).filter(key => key.startsWith(prefix))).toHaveLength(0);
  });

  it('下書きシートのヘッダーを検証できなければ整理対象にしない', () => {
    const { post, properties, sheets } = runtime([dbRow()]);
    post(push(row));
    const old = properties[key];
    sheets.自動抽出下書き._data[0][29] = '別の項目';
    sheets.自動抽出下書き._data[1][29] = '反映済み';
    fill(properties, 415000);
    expect(post(fix(repair())).result.updated).toBe(1);
    expect(properties[key]).toBe(old);
  });

  it('逼迫時だけ孤立した管理ハッシュを整理し、保留中の下書き、既存修正、他用途の値を保護する', () => {
    const { post, properties, sheets, db } = runtime([dbRow(), dbRow({ 紹介順: 2 })]);
    post(push(row, { ...row, 紹介順: 2 }));
    sheets.自動抽出下書き._data[1][29] = '保留';
    sheets.自動抽出下書き._data[2][29] = '反映済み';
    post(fix(repair()));
    const active = properties[key];
    const activeRepair = properties['otaku.repair.' + id + ':1'];
    properties['otaku.repair.' + secondId + ':1'] = activeRepair;
    properties['otaku.repair.invalid'] = '手動メモ';
    properties.videoNoticeDate = '2026-12-01';
    fill(properties, 415000);
    expect(post(fix(repair(2))).result?.updated).toBe(1);
    expect(properties['otaku.draft.' + id + ':2']).toBeUndefined();
    expect(properties['otaku.repair.' + secondId + ':1']).toBeUndefined();
    expect(properties[key]).toBe(active);
    expect(properties['otaku.repair.' + id + ':1']).toBe(activeRepair);
    expect(properties['otaku.repair.invalid']).toBe('手動メモ');
    expect(properties.videoNoticeDate).toBe('2026-12-01');
    db._data[1][28] = 9;
    expect(post(fix(repair())).result.conflicts).toHaveLength(1);
  });
});

describe('範囲単位の更新', () => {
  it('修正の競合応答で紹介順の表記だけが違っても、送信したキーと照合する', async () => {
    const fetchFn = vi.fn(async () => response({
      ok: true, result: { updated: 0, notFound: [], conflicts: [{ videoId: id, order: '4.10' }] },
    }));
    const value = await send('repair-cards', [repair(4.1, fields)], { confirm: true }, { env, fetchFn });
    expect(value.result).toEqual({ updated: 0, notFound: 0, conflicts: 1 });
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('9区間に対象動画が散ったら一括読取に戻し、元の位置だけを修正する', () => {
    const data = Array.from({ length: 180 }, (_, i) => dbRow({ ID: i % 20 === 0 ? id : secondId, 紹介順: i + 1 }));
    const { db, post } = runtime(data);
    const reads = vi.spyOn(db, 'getRange');
    expect(post(fix(repair(161))).result.updated).toBe(1);
    expect(db._data[161][28]).toBe(2);
    expect(db._data.slice(1).filter(r => r[28] === 2)).toHaveLength(1);
    expect(reads).toHaveBeenCalledWith(2, 1, data.length, 29);
  });

  it('離れた対象・複数の連続列を正しい行へ書き込み、間の手入力・数式を上書きしない', () => {
    const data = Array.from({ length: 140 }, (_, i) => dbRow({ ID: i === 90 ? secondId : id, 紹介順: i + 1 }));
    const { db, post } = runtime(data);
    db._formulas.set('3:24', '=1');
    const result = post(fix(...[140, 1, 2, 3].map(n => repair(n, { Power: '3', Toughness: '2', CMC: 3 }))));
    expect(result.result).toEqual({ updated: 3, notFound: [], conflicts: [{ videoId: id, order: 2 }] });
    expect(db._data[2]).toEqual(dbRow({ 紹介順: 2 }));
    expect(db._data[91][1]).toBe(secondId);
    for (const i of [140, 1, 3]) expect(db._data[i].slice(22, 24)).toEqual(['3', '2']);
  });

  it('更新対象の少ない長いシートでは全29列を全件読み直さない', () => {
    const data = Array.from({ length: 240 }, (_, i) => dbRow({ ID: i === 234 ? id : secondId, 紹介順: i + 1 }));
    const { db, post } = runtime(data);
    const reads = vi.spyOn(db, 'getRange');
    expect(post(fix(repair(235))).result.updated).toBe(1);
    expect(db._data[235][28]).toBe(2);
    expect(reads).not.toHaveBeenCalledWith(2, 1, data.length, 29);
  });

  it('手動下書きの ID に前後空白があってもトリムして反映し、動画自動取得に重複登録しない', () => {
    const { post, db, sheets, videos } = runtime();
    expect(post(push(row)).result?.inserted).toBe(1);
    sheets.自動抽出下書き._data[1][1] = ' ' + id + ' ';
    sheets.自動抽出下書き._data[1][29] = '承認済み';
    expect(post(publish).result?.inserted).toBe(1);
    expect(db._data[1][1]).toBe(id);
    expect(videos._data[1][1]).toBe(id);
    const second = { ...row, 紹介順: 2, 紹介カード: '沼' };
    expect(post(push(second)).result?.inserted).toBe(1);
    sheets.自動抽出下書き._data[1][1] = id + ' ';
    sheets.自動抽出下書き._data[1][29] = '承認済み';
    expect(post(publish).result?.inserted).toBe(1);
    expect(videos._data).toHaveLength(2);
  });

  it('upsert_draft が draft_changed で失敗するときはプロパティの整理を行わない', () => {
    const { post, properties, sheets } = runtime();
    expect(post(push(row)).result?.inserted).toBe(1);
    properties['otaku.draft.orphan00001:1'] = '=' + 'a'.repeat(44);
    properties.filler = 'x'.repeat(405000);
    const before = { ...properties };
    const draftSheet = sheets.自動抽出下書き;
    const origGetRange = draftSheet.getRange.bind(draftSheet);
    let mutated = false;
    draftSheet.getRange = (...args) => {
      const range = origGetRange(...args);
      if (!mutated && args[0] === 2 && args[1] === 1 && args[2] === 1 && args[3] === 33) {
        mutated = true;
        draftSheet._data[1][15] = '競合編集';
      }
      return range;
    };
    expect(post(push({ ...row, テーマ: '更新後' })).error).toBe('draft_changed');
    expect(properties).toEqual(before);
  });
});
