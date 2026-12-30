import { URL } from 'node:url';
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
const list = (...data) => ({ object: 'list', data });

function gasLookup(value, name, patch = {}, { others = [], english } = {}) {
  const service = runtime([dbRow({
    紹介カード: name, 'カード名 (日本語)': '', 'カード名 (英語)': '', 画像URL: '', ...patch,
  })]);
  service.UrlFetchApp._addResponse(200, list(value, ...others));
  if (english) service.UrlFetchApp._addResponse(200, english);
  const summary = service.gas.fetchMtgCardDataJa();
  const result = Object.fromEntries(HEADERS.slice(17).map((key, i) => [key, service.db._data[1][i + 17]]));
  return { ...service, result, summary };
}

describe('多面カードを扱う両方の取得経路', () => {
  it('片面の名前を本体にだけ収録した版でも日英の対応を判定する', async () => {
    const value = { ...dfc, printed_name: '夜明け // 日暮れ', card_faces: [{}, { image_uris: { normal: back } }] };
    const fn = vi.fn().mockResolvedValueOnce(response(list(value)));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: '日暮れ', cardNameEn: 'Dusk' });
    expect(found.warnings).toEqual([]);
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
      UrlFetchApp._addResponse(200, list({ ...printing, image_status: 'placeholder' }));
      UrlFetchApp._addResponse(200, { ...printing, lang: 'en' });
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
      const fetchFn = vi.fn().mockResolvedValueOnce(response(list(value)));
      const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: name, cardNameEn: value.name });
      expect(found.warnings).toEqual([]);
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
      expect(UrlFetchApp._urls).toHaveLength(1);
      expect(fetchFn).toHaveBeenCalledOnce();
    });

  it('顔ごとの項目がなければ本体のタイプとコストに戻し、区切りだけを出さない', () => {
    const body = { ...dfc, card_faces: faces.map(({ name, printed_name }) => ({ name, printed_name })),
      image_uris: { normal: front }, printed_type_line: '土地', mana_cost: '{U} // {R}' };
    const expected = { カードタイプ: '土地', マナコスト: '{U} // {R}', Power: '', Toughness: '', オラクルテキスト: '' };
    expect(cardFields(body, '夜明け')).toMatchObject(expected);
    expect(gasLookup(body, '夜明け').result).toMatchObject(expected);
  });

  it('日本語対英語の別の面を指定したときは誤って日英完全一致としない', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(list(dfc)));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: '夜明け', cardNameEn: 'Dusk' });
    expect(found.warnings.join(' ')).toContain('不一致');
  });

  it('同一面の英名、空白・大文字小文字・全角の違いは誤警告しない', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(list(split)));
    const found = await createLookup(fn, vi.fn())({ cardNameJa: ' 日暮れ ', cardNameEn: 'ＤＵＳＫ' });
    expect(found.warnings).toEqual([]);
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
    expect(found.warnings).toContain('日本語画像なし（英語画像を使用）');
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
});

describe('CLI・GAS の画像選択', () => {
  const older = { ...printing, image_uris: { normal: front }, cmc: 7, printed_text: '旧版', scryfall_uri: 'https://scryfall.com/old' };
  const english = { ...older, lang: 'en' };
  const placeholder = { ...printing, image_status: 'placeholder' };

  async function checkImages([primary, ...others], name, expectedImage, fallback, warnings = []) {
    const fetchFn = vi.fn().mockResolvedValueOnce(response(list(primary, ...others)));
    if (fallback) fetchFn.mockResolvedValueOnce(response(fallback));
    const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: name, cardNameEn: primary.name });
    const { summary, result, UrlFetchApp } = gasLookup(primary, name, {}, { others, english: fallback });
    const expected = { ...cardFields(primary, name), 画像URL: expectedImage };
    expect(found).toEqual({ fields: expected, method: '日本語完全一致', warnings });
    expect(summary.succeeded).toBe(1);
    expect(result).toEqual(expected);
    for (const urls of [fetchFn.mock.calls.map(([url]) => url), UrlFetchApp._urls]) {
      expect(urls).toHaveLength(fallback ? 2 : 1);
      expect(urls[0]).toContain('/cards/search?');
      if (fallback) expect(Object.fromEntries(new URL(urls[1]).searchParams)).toEqual({ exact: primary.name });
    }
  }

  it('最新の日本語画像を優先し、古い版や英語版の画像を使わない', async () => {
    await checkImages([printing, older], '森', printing.image_uris.normal);
  });

  it.each([
    ['placeholder', placeholder],
    ['missing', { ...printing, image_status: 'missing' }],
    ['画像なし', { ...printing, image_uris: undefined }],
    ['空文字', { ...printing, image_uris: { normal: '' } }],
  ])('最新が %s のとき同名の最初の有効な日本語版から画像だけを採用する', async (_, primary) => {
    await checkImages([
      primary, null, { ...printing, object: 'list' }, { ...printing, lang: 'en' }, { ...printing, name: 'Swamp' },
      { ...printing, card_faces: [false] }, { ...printing, image_uris: { normal: 123 } }, placeholder, older, printing,
    ], '森', front);
  });

  it('全日本語版が仮画像・欠損なら同名の英語画像だけを使う', async () => {
    await checkImages([placeholder, { ...older, image_status: 'missing' }, { ...printing, image_uris: undefined }],
      '森', front, english, ['日本語画像なし（英語画像を使用）']);
  });

  it.each([
    { name: 'Swamp' }, { lang: 'de' }, { image_status: 'placeholder' }, { image_status: 'missing' },
    { card_faces: [false] }, { image_uris: undefined },
  ])('英語画像候補が不適格ならCLIは要確認とし、GASは行を変更しない（%j）', async patch => {
    const candidate = { ...english, ...patch };
    const fetchFn = vi.fn().mockResolvedValueOnce(response(list(placeholder))).mockResolvedValueOnce(response(candidate));
    const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: '森', cardNameEn: 'Forest' });
    expect(found.fields).toEqual(cardFields(placeholder, '森'));
    expect(found.warnings).toEqual(['有効な画像なし（要確認）']);

    const pending = dbRow({ 画像URL: '' });
    const { gas, UrlFetchApp, db } = runtime([[...pending]]);
    UrlFetchApp._addResponse(200, list(placeholder));
    UrlFetchApp._addResponse(200, candidate);
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 0, failed: 1 });
    expect(db._data[1]).toEqual(pending);
    for (const urls of [fetchFn.mock.calls.map(([url]) => url), UrlFetchApp._urls]) {
      expect(urls).toHaveLength(2);
      expect(urls[1]).toContain('/cards/named?exact=Forest');
    }
  });

  it('日本語印刷がないときは英語完全一致の画像を再照会せず使う', async () => {
    const en = { ...english, printed_name: undefined };
    const fetchFn = vi.fn().mockResolvedValueOnce(response(null, 404)).mockResolvedValueOnce(response(en));
    const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: '森', cardNameEn: 'Forest' });
    expect(found).toMatchObject({
      method: '英語完全一致', warnings: ['日本語画像なし（英語画像を使用）'], fields: { 画像URL: front },
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[1][0]).toContain('/cards/named?exact=Forest');

    const { gas, UrlFetchApp, db } = runtime([dbRow({ 画像URL: '' })]);
    UrlFetchApp._addResponse(200, list());
    UrlFetchApp._addResponse(404, {}); // GAS tries the supplied name before the English hint.
    UrlFetchApp._addResponse(200, en);
    expect(gas.fetchMtgCardDataJa().succeeded).toBe(1);
    expect(UrlFetchApp._urls).toHaveLength(3);
    expect(UrlFetchApp._urls[2]).toContain('/cards/named?exact=Forest');
    expect(db._data[1][26]).toBe(front);
  });

  it('英語完全一致の画像が欠損なら英語画像使用と案内せず、GASも英名ヒントから書き込まない', async () => {
    const missing = { ...english, image_status: 'missing' };
    const fetchFn = vi.fn().mockResolvedValueOnce(response(list())).mockResolvedValueOnce(response(missing));
    const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: '森', cardNameEn: 'Forest' });
    expect(found.warnings).toEqual(['有効な画像なし（要確認）']);

    const pending = dbRow({ 画像URL: '' });
    const { gas, UrlFetchApp, db } = runtime([[...pending]]);
    UrlFetchApp._addResponse(404, {});
    UrlFetchApp._addResponse(404, {});
    UrlFetchApp._addResponse(200, missing);
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ succeeded: 0, failed: 1 });
    expect(db._data[1]).toEqual(pending);
  });

  it('日英とも画像URLがなければCLIの検証で止まり、GASは行を変更しない', async () => {
    const data = list({ ...printing, image_uris: undefined });
    const fetchFn = vi.fn().mockResolvedValueOnce(response(data)).mockResolvedValueOnce(response(null, 404));
    const found = await createLookup(fetchFn, vi.fn())({ cardNameJa: '森' });
    expect(found.fields.画像URL).toBe('');
    expect(found.warnings).toEqual(['有効な画像なし（要確認）']);
    expect(() => validateRows([{ ...row, ...found.fields }])).toThrow('HTTPS の URL');

    const pending = dbRow({ 画像URL: '' });
    const { gas, UrlFetchApp, db } = runtime([[...pending]]);
    UrlFetchApp._addResponse(200, data);
    UrlFetchApp._addResponse(404, {});
    expect(gas.fetchMtgCardDataJa().failed).toBe(1);
    expect(db._data[1]).toEqual(pending);
  });

  it('多面カードも日本語の別印刷、次に同名の英語版から面画像を探す', async () => {
    const primary = { ...dfc, image_status: 'missing' };
    const alternate = { ...dfc, card_faces: [{ image_uris: { normal: front } }, {}] };
    await checkImages([primary, alternate], '夜明け', front);
    await checkImages([primary], '夜明け', front, { ...alternate, lang: 'en' }, ['日本語画像なし（英語画像を使用）']);
  });
});
