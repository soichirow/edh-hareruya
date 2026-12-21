import { describe, it, expect, vi } from 'vitest';
import { createGasRuntime } from './gas-adapter.js';
import {
  createMockContentService, createMockLockService, createMockPropertiesService,
  createMockSheet, createMockSpreadsheetApp, createMockUtilities,
} from './gas-mocks.js';

const headers = [
  '動画タイトル', 'ID', '公開日(UTC)', '公開日(JST)', '動画URL', 'サムネイルURL',
  '再生時間', '話数', '紹介順', '今のうちだぞ', 'プレゼンター', '紹介カード',
  '関連する統率者', '関連する統率者2', '関連カード', 'テーマ', '上位互換？',
  'カード名 (日本語)', 'カード名 (英語)', 'マナコスト', 'カードタイプ',
  'オラクルテキスト', 'Power', 'Toughness', 'Colors', 'Color Identity', '画像URL', 'Scryfall', 'CMC',
];
const mockToken = 'mock-token'.padEnd(32, 'x');
const empty = { inserted: 0, updated: 0, skipped: 0, videoIds: [] };
const draft = (id, order, fields = {}) => ({
  動画タイトル: '動画' + id, ID: id, 紹介順: order, 紹介カード: 'カード' + order, ...fields,
});
const dbRow = obj => headers.map(h => obj[h] ?? '');

function setup(rows = []) {
  const db = createMockSheet([...headers], rows.map(dbRow));
  const videos = createMockSheet(['タイトル', '動画ID', '公開日(UTC)', '公開日(JST)', 'URL', 'サムネイルURL', '再生時間']);
  const sheets = { データベース: db, 動画自動取得: videos };
  const SpreadsheetApp = createMockSpreadsheetApp(sheets);
  const properties = { AUTOMATION_API_TOKEN: mockToken };
  const lock = createMockLockService();
  const gas = createGasRuntime({
    SpreadsheetApp, console: { error: vi.fn() },
    ContentService: createMockContentService(),
    PropertiesService: createMockPropertiesService(properties),
    LockService: lock,
    Utilities: createMockUtilities(),
  });
  function post(input) {
    const contents = typeof input === 'string' ? input : JSON.stringify({ token: mockToken, ...input });
    const response = gas.doPost({ postData: { contents } });
    expect(response._type).toBe('JSON');
    expect(response._text).not.toContain('mock-token');
    return JSON.parse(response._text);
  }
  return { gas, db, videos, sheets, ui: SpreadsheetApp.getUi(), properties, lock, post };
}

describe('自動抽出下書き', () => {
  it('33列で作成し、同じIDと紹介順のみ更新して追加行は入力順で先頭に置く', () => {
    const { gas, sheets } = setup();
    expect(gas.upsertDraftRows_([draft('a', 1), draft('b', 1)])).toEqual({ inserted: 2, updated: 0, skipped: 0, total: 2 });
    const sheet = sheets.自動抽出下書き;
    expect(sheet.getMaxColumns()).toBe(33);
    const [header, first] = sheet._data;
    expect(header).toEqual([...headers, 'ステータス', '確信度', '根拠・メモ', '更新日時']);
    expect(first[29]).toBe('下書き');
    expect(first[32]).toMatch(/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/);
    const result = gas.upsertDraftRows_([
      draft('a', 3), draft('a', '1', { ステータス: '承認済み', 確信度: 0, '根拠・メモ': '変更', CMC: 0 }),
      draft('a', 2),
    ]);
    expect(result).toEqual({ inserted: 2, updated: 1, skipped: 0, total: 3 });
    expect(sheet._data.slice(1).map(r => [r[1], r[8]])).toEqual([['a', 3], ['a', 2], ['a', 1], ['b', 1]]);
    expect(sheet._data[3].slice(28, 32)).toEqual([0, '承認済み', 0, '変更']);
  });

  it.each([{ ID: 'a' }, { 紹介順: 1 }, { ID: ' ', 紹介順: 1 }])('必須項目の欠落で全件を中断する %o', invalid => {
    const { gas, sheets } = setup();
    expect(() => gas.upsertDraftRows_([draft('a', 1), invalid])).toThrow(/ID/);
    expect(sheets.自動抽出下書き).toBeUndefined();
  });

  it('下書きのヘッダーが異なると登録も反映もしない', () => {
    const { gas, sheets, db } = setup();
    gas.upsertDraftRows_([draft('a', 1)]);
    sheets.自動抽出下書き._data[0][28] = '旧列';
    expect(() => gas.upsertDraftRows_([draft('b', 1)])).toThrow(/ヘッダー/);
    expect(() => gas.publishApprovedDrafts({ skipUi: true })).toThrow(/ヘッダー/);
    expect(sheets.自動抽出下書き._data).toHaveLength(2);
    expect(db._data).toHaveLength(1);
  });
});

describe('承認反映', () => {
  it('対象がなければ何も書かず、確認も出さない', () => {
    const { gas, ui } = setup();
    ui.alert = vi.fn();
    expect(gas.publishApprovedDrafts()).toEqual(empty);
    gas.upsertDraftRows_([draft('a', 1, { ステータス: '保留' }), draft('b', 2)]);
    expect(gas.publishApprovedDrafts({ videoId: 'a' })).toEqual(empty);
    expect(ui.alert).not.toHaveBeenCalled();
  });

  it.each(['欠落', '順序違い', '余分'])('DBの29列契約が異なれば反映・修正しない (%s)', kind => {
    const { gas, db, sheets, videos } = setup([draft('a', 1)]);
    const header = db._data[0];
    if (kind === '欠落') header.pop();
    if (kind === '順序違い') header.reverse();
    if (kind === '余分') header.push('別列');
    gas.upsertDraftRows_([draft('b', 2)]);
    expect(() => gas.publishApprovedDrafts({ skipUi: true })).toThrow(/ヘッダー/);
    expect(() => gas.repairDatabaseCards_([{ videoId: 'a', order: 1, expectedCardName: 'カード1', fields: { CMC: 3 } }])).toThrow(/ヘッダー/);
    expect(db._data).toHaveLength(2);
    expect(db._data[1][28]).toBe('');
    expect(sheets.自動抽出下書き._data[1][29]).toBe('下書き');
    expect(videos._data).toHaveLength(1);
  });

  it('空枠だけ更新し、入力済み行は明示的に上書きするまで残す', () => {
    const { gas, db, sheets, videos } = setup([
      draft('a', 1, { 紹介カード: '' }), draft('a', 2, { 紹介カード: '元のカード' }),
    ]);
    gas.upsertDraftRows_([draft('a', 1), draft('a', 2), draft('b', 1)]);
    const options = { videoId: 'a', skipUi: true };
    expect(gas.publishApprovedDrafts(options)).toEqual({ inserted: 0, updated: 1, skipped: 1, videoIds: ['a'] });
    expect(db._data[1]).toEqual(dbRow(draft('a', 1)));
    expect(db._data[2][11]).toBe('元のカード');
    expect(sheets.自動抽出下書き._data.slice(1).map(r => r[29])).toEqual(['反映済み', '下書き', '下書き']);
    expect(gas.publishApprovedDrafts(options)).toEqual({ ...empty, skipped: 1 });
    expect(gas.publishApprovedDrafts({ ...options, overwriteExisting: true })).toEqual({ ...empty, updated: 1, videoIds: ['a'] });
    expect(db._data[2][11]).toBe('カード2');
    expect(videos._data).toHaveLength(2);
    expect(videos._data[1]).toEqual(db._data[1].slice(0, 7));
    expect(gas.publishApprovedDrafts(options)).toEqual(empty);
  });

  it('新規動画をまとめ、既存動画の欠番を補い、各動画を紹介順で並べる', () => {
    const { gas, db, videos } = setup([draft('a', 1), draft('a', 3)]);
    gas.upsertDraftRows_([
      draft('b', 4), draft('a', 4), draft('b', 2), draft('a', 2),
      draft('b', 1), draft('b', 3, { ステータス: '承認済み' }),
    ]);
    expect(gas.publishApprovedDrafts({ skipUi: true })).toEqual({ ...empty, inserted: 6, videoIds: ['b', 'a'] });
    expect(db._data.slice(1).map(r => r[1] + r[8])).toEqual(['b1', 'b2', 'b3', 'b4', 'a1', 'a2', 'a3', 'a4']);
    expect(videos._data.slice(1).map(r => r[1])).toEqual(['b', 'a']);
  });

  it.each(['NO', 'CLOSE', 'YES', 'OK'])('メニューで件数と動画名を確認し、応答に従う (%s)', answer => {
    const { gas, ui, db, sheets } = setup();
    delete sheets.動画自動取得;
    gas.upsertDraftRows_([draft('a', 1)]);
    ui.alert = vi.fn(() => answer);
    gas.publishDraftsFromMenu();
    expect(ui.alert.mock.calls[0][1]).toMatch(/1 件.*\n動画a/);
    const accepted = ['YES', 'OK'].includes(answer);
    expect(db._data).toHaveLength(accepted ? 2 : 1);
    expect(ui.alert.mock.calls[1][0]).toContain(accepted ? '追加 1 件' : '追加 0 件');
  });

  it('確認中に変更された下書きを反映せず、ロックを解放する', () => {
    const { gas, ui, db, sheets, lock } = setup();
    gas.upsertDraftRows_([draft('a', 1)]);
    ui.alert = () => {
      sheets.自動抽出下書き._data[1][11] = '変更';
      return 'YES';
    };
    expect(() => gas.publishDraftsFromMenu()).toThrow(/確認中/);
    expect(db._data).toHaveLength(1);
    expect(lock.calls).toEqual([15000, 'release']);
  });
});

describe('doPost', () => {
  it('不正JSONと未認証リクエストはロック取得前に拒否する', () => {
    const { post, properties, lock, sheets } = setup();
    expect(post('{')).toEqual({ ok: false, error: 'invalid_json' });
    for (const token of [null, 123, 'short', 'mock-tokeN']) {
      expect(post({ token, action: 'upsert_draft' })).toEqual({ ok: false, error: 'unauthorized' });
    }
    for (const value of [null, '', ' ']) {
      properties.AUTOMATION_API_TOKEN = value;
      expect(post({})).toEqual({ ok: false, error: 'token_not_configured' });
    }
    properties.AUTOMATION_API_TOKEN = mockToken.slice(0, 31);
    expect(post({ token: properties.AUTOMATION_API_TOKEN })).toEqual({ ok: false, error: 'token_too_short' });
    expect(lock.calls).toEqual([]);
    expect(sheets.自動抽出下書き).toBeUndefined();
  });

  it.each(['publish_draft', 'repair_cards'])('承認に真偽値trueが必要 (%s)', action => {
    const { post, lock, db } = setup();
    for (const approved of [undefined, false, 'true', 1]) {
      expect(post({ action, approved })).toEqual({ ok: false, error: 'approval_required' });
    }
    expect(lock.calls).toEqual(Array(4).fill([15000, 'release']).flat());
    expect(db._data).toHaveLength(1);
  });

  it('不明な操作と例外では入力や例外を返さずロックを解放する', () => {
    const { post, lock, gas } = setup();
    expect(post({ action: 'invalid' })).toEqual({ ok: false, error: 'unknown_action' });
    gas.upsertDraftRows_ = () => { throw new Error('mock-token'); };
    expect(post({ action: 'upsert_draft' })).toEqual({ ok: false, error: 'operation_failed' });
    expect(gas.console.error.mock.calls).toEqual([['doPost failed: unknown_action'], ['doPost failed: operation_failed']]);
    expect(lock.calls).toEqual([15000, 'release', 15000, 'release']);
  });

  it('登録から指定動画の承認反映までUIを使わず実行する', () => {
    const { post, db, ui, lock } = setup([draft('a', 1, { 紹介カード: '旧' })]);
    ui.alert = vi.fn();
    expect(post({ action: 'upsert_draft', rows: [draft('a', 1), draft('b', 1)] }))
      .toEqual({ ok: true, result: { inserted: 2, updated: 0, skipped: 0, total: 2 } });
    expect(post({ action: 'publish_draft', approved: true, videoId: 'a', overwriteExisting: true }))
      .toEqual({ ok: true, result: { ...empty, updated: 1, videoIds: ['a'] } });
    expect(db._data.slice(1)).toEqual([dbRow(draft('a', 1))]);
    expect(ui.alert).not.toHaveBeenCalled();
    expect(lock.calls).toEqual([15000, 'release', 15000, 'release']);
  });

  it('修正は一致した行のJ〜ACだけに限定し、未登録のキーを返す', () => {
    const { post, db } = setup([draft('a', 1), draft('a', 2)]);
    const fields = { ID: 'b', 紹介順: 9, 動画タイトル: '変更禁止', 今のうちだぞ: true, 紹介カード: '訂正', CMC: 0, 不明: 1 };
    const repairs = [
      { videoId: 'a', order: 2, expectedCardName: 'カード2', fields },
      { videoId: 'b', order: 1, expectedCardName: 'カード1', fields },
    ];
    expect(post({ action: 'repair_cards', approved: true, repairs })).toEqual({
      ok: true, result: { updated: 1, notFound: [{ videoId: 'b', order: 1 }], conflicts: [] },
    });
    expect(db._data.slice(1)).toEqual([
      dbRow(draft('a', 1)), dbRow(draft('a', 2, { 今のうちだぞ: true, 紹介カード: '訂正', CMC: 0 })),
    ]);
  });
});

it('先頭の動画に1番を補う場合も、新規動画がその間に割り込まない', () => {
  const { gas, db } = setup([draft('a', 2)]);
  gas.upsertDraftRows_([draft('a', 1), draft('b', 1)]);
  gas.publishApprovedDrafts({ skipUi: true });
  expect(db._data.slice(1).map(row => row[1] + row[8])).toEqual(['b1', 'a1', 'a2']);
});

it('数式として解釈される入力は行挿入前に拒否する', () => {
  const { post, sheets } = setup();
  const rows = [draft('a', 1), draft('b', 1, { 紹介カード: '=1+1' })];
  expect(post({ action: 'upsert_draft', rows })).toEqual({ ok: false, error: 'invalid_input' });
  expect(sheets.自動抽出下書き).toBeUndefined();
});

it('隣接する2動画の境目に両方の欠番を補う', () => {
  const { gas, db } = setup([draft('a', 1), draft('b', 3)]);
  gas.upsertDraftRows_([draft('b', 2), draft('a', 3), draft('b', 1), draft('a', 2)]);
  gas.publishApprovedDrafts({ skipUi: true });
  expect(db._data.slice(1).map(row => row[1] + row[8])).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3']);
});

describe('再送と同時編集の保護', () => {
  const publish = { action: 'publish_draft', approved: true, videoId: 'a' };
  const repair = { videoId: 'a', order: 1, expectedCardName: 'カード1', fields: { CMC: 2 } };
  const fix = { action: 'repair_cards', approved: true, repairs: [repair] };

  it('下書き以外のステータスと手直し済みの行は再送しても保持する', () => {
    const { gas, sheets } = setup();
    const statuses = ['保留', '承認済み', '反映済み', '下書き'];
    gas.upsertDraftRows_(statuses.map((ステータス, i) => draft('a', i + 1, { ステータス, テーマ: '手動' })));
    const rows = sheets.自動抽出下書き._data;
    const before = rows.slice(1, 4).map(row => [...row]);
    expect(gas.upsertDraftRows_(statuses.map((_, i) => draft('a', i + 1))))
      .toEqual({ inserted: 0, updated: 1, skipped: 3, total: 4 });
    expect(rows.slice(1, 4)).toEqual(before);
    expect(rows[4][15]).toBe('');
  });

  it('J列のfalseは空枠とし、既存のA〜IとJ〜Qの各手入力を保持する', () => {
    const edits = [{ 今のうちだぞ: true }, ...headers.slice(9, 17).map(h => ({ [h]: '手入力' }))];
    const rows = [{ 今のうちだぞ: false }, ...edits].map((values, i) =>
      draft('a', i + 1, { 動画タイトル: '既存', 話数: 99, 紹介カード: '', ...values }));
    const { gas, db, post } = setup(rows);
    gas.upsertDraftRows_(rows.map((_, i) => draft('a', i + 1, { CMC: 0 })));
    const range = vi.spyOn(db, 'getRange');
    expect(post({ ...publish, overwriteExisting: 'false' }).result).toMatchObject({ updated: 1, skipped: edits.length });
    expect(range).toHaveBeenCalledWith(2, 10, 1, 20);
    expect(db._data[1].slice(0, 9)).toEqual(dbRow(rows[0]).slice(0, 9));
    expect(db._data[1][11]).toBe('カード1');
    expect(db._data[1][28]).toBe(0);
    expect(db._data.slice(2)).toEqual(rows.slice(1).map(dbRow));
  });

  it('無関係な重複や紹介順の不備を無視し、元の行位置で反映・修正する', () => {
    const history = [draft('b', 1), draft('b', 1), draft('b', 'おまけ')];
    const { gas, db, post } = setup([...history, draft('a', 1, { 紹介カード: '' })]);
    gas.upsertDraftRows_([draft('a', 1)]);
    expect(post(publish).result.updated).toBe(1);
    expect(post(fix).result.updated).toBe(1);
    expect(db._data[4][28]).toBe(2);
    expect(db._data.slice(1, 4)).toEqual(history.map(dbRow));
  });

  it.each([[1, 'duplicate_key'], ['おまけ', 'invalid_input'], ['', 'invalid_input']])(
    '対象動画内の紹介順不備は反映・修正の両方で停止する (%s)', (order, error) => {
      const { gas, db, post } = setup([draft('a', 1), draft('a', order)]);
      gas.upsertDraftRows_([draft('a', 3)]);
      expect(post(publish)).toEqual({ ok: false, error });
      expect(post(fix)).toEqual({ ok: false, error });
      expect(db._data).toHaveLength(3);
      expect(db._data[1][28]).toBe('');
    });

  it('修正前の名が必須で、現在のL列と異なる行だけ競合として返す', () => {
    const { post, db } = setup([draft('a', 1, { 紹介カード: ' カード1 ' }), draft('a', 2)]);
    for (const expectedCardName of [undefined, ' ', 1]) {
      expect(post({ ...fix, repairs: [repair, { ...repair, order: 2, expectedCardName }] }))
        .toEqual({ ok: false, error: 'invalid_input' });
      expect(db._data[1][28]).toBe('');
    }
    expect(post({ ...fix, repairs: [repair, { ...repair, order: 2 }] })).toEqual({
      ok: true, result: { updated: 1, conflicts: [{ videoId: 'a', order: 2 }], notFound: [] },
    });
    expect(db._data[1][28]).toBe(2);
    expect(db._data[2]).toEqual(dbRow(draft('a', 2)));
  });

  it('対象の省略と二重指定を拒否し、対象キーの過不足・重複・入れ替えを検出する', () => {
    const { post, db, gas } = setup();
    gas.upsertDraftRows_([draft('a', 1), draft('a', 2, { ステータス: '承認済み' }),
      draft('a', 3, { ステータス: '保留' }), draft('b', 1)]);
    for (const scope of [{ videoId: undefined }, { videoId: '' }, { all: true }, { videoId: undefined, all: 'true' }]) {
      expect(post({ ...publish, ...scope })).toEqual({ ok: false, error: 'invalid_input' });
    }
    for (const expectedKeys of [[], ['a:1'], ['a:1', 'a:2', 'a:3'], ['a:1', 'a:1'], ['a:1', 'b:1']]) {
      expect(post({ ...publish, expectedKeys })).toEqual({ ok: false, error: 'draft_changed' });
    }
    expect(db._data).toHaveLength(1);
    expect(post({ ...publish, expectedKeys: ['a:2', 'a:1'] }).result.inserted).toBe(2);
    expect(post({ ...publish, expectedKeys: ['a:1'] }).error).toBe('draft_changed');
    expect(post({ ...publish, videoId: undefined, all: true, expectedKeys: ['b:1'] }).result.inserted).toBe(1);
  });

  it('ロック取得失敗と列構成不一致を区別し、入力や例外をログに含めない', () => {
    const { lock, post, gas, db } = setup([draft('a', 1)]);
    vi.spyOn(lock.getScriptLock(), 'waitLock').mockImplementationOnce(() => { throw new Error('mock-token'); });
    expect(post(fix)).toEqual({ ok: false, error: 'lock_timeout' });
    expect(lock.calls).toEqual([]);
    db._data[0][11] = 'mock-token';
    expect(post(fix)).toEqual({ ok: false, error: 'header_mismatch' });
    expect(gas.console.error.mock.calls).toEqual([['doPost failed: lock_timeout'], ['doPost failed: header_mismatch']]);
    expect(db._data[1][28]).toBe('');
  });
});
