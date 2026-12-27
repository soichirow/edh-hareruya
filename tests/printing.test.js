import { describe, expect, it, vi } from 'vitest';
import { cardFields, createLookup } from '../scripts/otaku-automation/scryfall.mjs';
import { HEADERS, validateRows } from '../scripts/otaku-automation/schema.mjs';
import { dbRow, printing, response, row, runtime } from './automation-fixtures.js';

const back = 'https://cards.scryfall.io/normal/back/b.jpg';
const front = 'https://cards.scryfall.io/normal/front/f.jpg';
const faces = [
  { name: 'Dawn', printed_name: '夜明け', mana_cost: '{X}{U}', colors: ['U'], printed_text: '表の本文',
    printed_type_line: 'クリーチャー', power: '-1', toughness: '2' },
  { name: 'Dusk', printed_name: '日暮れ', colors: ['R'], type_line: 'Land', oracle_text: 'Back text',
    image_uris: { normal: back } },
];
const dfc = {
  object: 'card', layout: 'modal_dfc', lang: 'ja', name: 'Dawn // Dusk', card_faces: faces,
  color_identity: ['U', 'R', 'G'], cmc: 1, scryfall_uri: printing.scryfall_uri,
};
const split = {
  ...dfc, layout: 'split', cmc: 4.5, image_uris: { normal: front },
  card_faces: [
    { ...faces[0], printed_type_line: 'インスタント', power: undefined, toughness: undefined },
    { ...faces[1], printed_type_line: 'ソーサリー', mana_cost: '{3}{R}' },
  ],
};
const adventure = {
  ...dfc, layout: 'adventure', cmc: 0, image_uris: { normal: front }, colors: ['U'],
  card_faces: [{ ...faces[0], power: '*', toughness: '1+*' }, { ...faces[1], mana_cost: '{1}{R}', type_line: 'Instant — Adventure' }],
};
const list = value => ({ object: 'list', data: [value] });

function gasLookup(value, name, patch = {}) {
  const service = runtime([dbRow({
    紹介カード: name, 'カード名 (日本語)': '', 'カード名 (英語)': '', 画像URL: '', ...patch,
  })]);
  service.UrlFetchApp._addResponse(200, list(value));
  service.UrlFetchApp._addResponse(404, {});
  const summary = service.gas.fetchMtgCardDataJa();
  const result = Object.fromEntries(HEADERS.slice(17).map((key, i) => [key, service.db._data[1][i + 17]]));
  return { ...service, result, summary };
}

describe('多面カードを扱う両方の取得経路', () => {
  it('片面の名前を本体にだけ収録した版でも日英の対応を判定する', async () => {
    const value = { ...dfc, printed_name: '夜明け // 日暮れ', card_faces: [{}, { image_uris: { normal: back } }] };
    const fn = vi.fn().mockResolvedValueOnce(response(list(value))).mockResolvedValueOnce(response(null, 404));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: '日暮れ', cardNameEn: 'Dusk' });
    expect(found.warnings).toEqual(['英語画像なし']);
    expect(found.fields.画像URL).toBe(back);
    expect(gasLookup(value, '日暮れ').summary.succeeded).toBe(1);
  });

  it('和名と画像とCMCだけが揃い、英名が欠けた行も再取得する', () => {
    const { summary, result } = gasLookup(printing, '森', { 'カード名 (日本語)': '森', 画像URL: front, CMC: 0 });
    expect(summary.succeeded).toBe(1);
    expect(result['カード名 (英語)']).toBe('Forest');
  });

  it.each([false, 0])('URL列が文字列以外なら画像を再取得する（%j）', value => {
    const { summary, result } = gasLookup(printing, '森', {
      'カード名 (日本語)': '森', 'カード名 (英語)': 'Forest', 画像URL: value, CMC: 0,
    });
    expect(summary.succeeded).toBe(1);
    expect(result.画像URL).toBe(printing.image_uris.normal);
  });

  it.each([true, 0])('紹介カードが文字列以外なら名前に変換して検索しない（%j）', value => {
    const { summary, UrlFetchApp } = gasLookup(printing, value);
    expect(summary.skipped).toBe(1);
    expect(UrlFetchApp._urls).toHaveLength(0);
  });

  it('同一カードの画像照合も含めて連続したリクエストに間隔を設ける', () => {
    const missing = dbRow({ 画像URL: '' });
    const { gas, UrlFetchApp, Utilities } = runtime([missing, [...missing]]);
    const times = [];
    const fetch = UrlFetchApp.fetch;
    UrlFetchApp.fetch = (...args) => {
      times.push(Utilities._sleeps.reduce((a, b) => a + b, 0));
      return fetch(...args);
    };
    for (let i = 0; i < 2; i++) {
      UrlFetchApp._addResponse(200, list(printing));
      UrlFetchApp._addResponse(404, {});
    }
    expect(gas.fetchMtgCardDataJa().succeeded).toBe(2);
    expect(times).toEqual([0, 150, 300, 450]);
  });

  it.each([
    ['両面', dfc, '夜明け／／日暮れ', back, '{X}{U} // ', 'クリーチャー // Land', '-1 // ', '2 // ', 'U,R'],
    ['分割', split, '夜明け', front, '{X}{U} // {3}{R}', 'インスタント // ソーサリー', '', '', 'U,R'],
    ['出来事', adventure, '日暮れ', front, '{X}{U} // {1}{R}', 'クリーチャー // Instant — Adventure', '* // ', '1+* // ', 'U'],
  ])('%s の12列、片面画像、片面だけの値とカード全体のCMCを揃える',
    async (_, value, name, image, mana, type, power, toughness, colors) => {
      const { gas, result, summary, UrlFetchApp } = gasLookup(value, name);
      const fetchFn = vi.fn().mockResolvedValueOnce(response(list(value))).mockResolvedValueOnce(response(null, 404));
      const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: name, cardNameEn: value.name });
      expect(found.warnings).toEqual(['英語画像なし']);
      const expected = {
        'カード名 (日本語)': '夜明け // 日暮れ', 'カード名 (英語)': value.name, マナコスト: mana, カードタイプ: type,
        オラクルテキスト: '表の本文 // Back text', Power: power, Toughness: toughness, Colors: colors,
        'Color Identity': 'U,R,G', 画像URL: image, Scryfall: printing.scryfall_uri, CMC: value.cmc,
      };
      expect(found.fields).toEqual(expected);
      expect(() => validateRows([{ ...row, ...expected }])).not.toThrow();
      expect(summary.succeeded).toBe(1);
      expect(result).toEqual(expected);
      expect(gas.fetchMtgCardDataJa()).toMatchObject({ skipped: 1, processed: 0 });
      expect(UrlFetchApp._urls).toHaveLength(2);
    });

  it('顔ごとの項目がなければ本体のタイプとコストに戻し、区切りだけを出さない', () => {
    const body = { ...dfc, card_faces: faces.map(({ name, printed_name }) => ({ name, printed_name })),
      image_uris: { normal: front }, printed_type_line: '土地', mana_cost: '{U} // {R}' };
    const expected = { カードタイプ: '土地', マナコスト: '{U} // {R}', Power: '', Toughness: '', オラクルテキスト: '' };
    expect(cardFields(body, '夜明け')).toMatchObject(expected);
    expect(gasLookup(body, '夜明け').result).toMatchObject(expected);
  });

  it('日本語対英語の別の面を指定したときは誤って日英完全一致としない', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(list(dfc))).mockResolvedValueOnce(response(null, 404));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: '夜明け', cardNameEn: 'Dusk' });
    expect(found.warnings.join(' ')).toContain('不一致');
  });

  it('同一面の英名、空白・大文字小文字・全角の違いは誤警告しない', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(list(split))).mockResolvedValueOnce(response(null, 404));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: ' 日暮れ ', cardNameEn: 'ＤＵＳＫ' });
    expect(found.warnings).toEqual(['英語画像なし']);
  });

  it.each(['和名', '英名'])('完全一致応答で別カードを返した場合は %s で停止する', async kind => {
    const fn = vi.fn();
    if (kind === '英名') fn.mockResolvedValueOnce(response(null, 404));
    fn.mockResolvedValueOnce(response(kind === '英名' ? { ...printing, lang: 'en' } : list(printing)));
    await expect(createLookup(fn, vi.fn())({ cardNameJa: '沼', cardNameEn: 'Swamp' })).rejects.toThrow('一致');
  });

  it('あいまい検索の候補は和名と英名の警告付きで確認用に残す', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(null, 404)).mockResolvedValueOnce(response(null, 404))
      .mockResolvedValueOnce(response({ ...printing, lang: 'en' }));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: '沼', cardNameEn: 'Swamp' });
    expect(found.warnings).toContain('あいまい一致を目視確認');
    expect(found.warnings).toContain('入力英名と不一致');
  });

  it.each(['X', 'Infinity', -1, true])('名前が一致しても CMC が %j なら取得し直す', CMC => {
    const { summary, result } = gasLookup(printing, '森', {
      'カード名 (日本語)': '森', 'カード名 (英語)': 'Forest', 画像URL: front, CMC,
    });
    expect(summary.succeeded).toBe(1);
    expect(result.CMC).toBe(0);
  });

  it.each([NaN, Infinity, -Infinity, -1, '2', false])('外部応答の不正な CMC を照合結果にしない（%j）', cmc => {
    expect(() => cardFields({ ...printing, cmc }, '森')).toThrow('Scryfall');
  });

  it('英語の画像候補が別カードなら日本語印刷の裏面画像を使う', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(list(dfc))).mockResolvedValueOnce(response({ ...printing, lang: 'en' }));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: '夜明け', cardNameEn: 'Dawn' });
    expect(found.fields.画像URL).toBe(back);
    expect(found.warnings).toEqual(['英語画像なし']);
  });
});
