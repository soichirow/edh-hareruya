import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { compare, restoreCopy, snapshot } from '../scripts/otaku-automation/backup.mjs';
import { enrich } from '../scripts/otaku-automation/enrich.mjs';
import { captions, frameTimes, metadata, parseTimes, prepare } from '../scripts/otaku-automation/media.mjs';
import { check, compareVideos, parseFeed, videoFields } from '../scripts/otaku-automation/rss.mjs';
import { HEADERS, validateRepairs } from '../scripts/otaku-automation/schema.mjs';
import { convertISO8601ToTime, extractEpisodeNumber } from './gas-adapter.js';
import { card, dbRow, emptyRow, fields, id, info, lookup, response, row, secondId, video } from './automation-fixtures.js';

const feed = title => '<feed><entry><yt:videoId>' + id + '</yt:videoId><title>' + title +
  '</title><published>2025-01-01T16:00:00Z</published></entry></feed>';
const asObject = cells => Object.fromEntries(HEADERS.map((key, i) => [key, cells[i]]));
const line = (tStartMs, utf8) => ({ tStartMs, segs: [{ utf8 }] });

describe('動画情報・RSS・判定', () => {
  it.each([
    ['【EDHオタクカード紹介ＳＰ－０８】', 'SP-08'], ['オタクカード SP ２', 'SP-02'],
    ['ｵﾀｸｶｰﾄﾞ紹介ｓｐ＃１０', 'SP-10'], ['オタクカード紹介　第２１２話', 212],
    ['オタクカード＃２２１', 221], ['オタクカード SPIN 02', ''],
    ['オタクカード紹介 ' + '9'.repeat(400), ''],
  ])('RSS・取得メタデータ・GAS の話数を揃える（%#）', (title, episode) => {
    expect(videoFields(title, id, new Date()).episode).toBe(episode);
    expect(metadata({ ...info, title }).episode).toBe(episode);
    expect(extractEpisodeNumber(title)).toBe(episode);
    expect(parseFeed(feed(title))[0]?.episode).toBe(episode);
  });

  it.each([['PT'], ['PT1M5Sx'], ['xPT2H'], [null], [42], ['PT' + '9'.repeat(400) + 'H']])(
    '不正な再生時間をゼロや解析済みとして扱わない（%#）', value => {
      expect(convertISO8601ToTime(value)).toBe('');
    });
  it('日またぎ、秒未満、分の繰り上げを時分秒にする', () => {
    expect(convertISO8601ToTime('P1DT1H1M1.9S')).toBe('25:01:01');
    expect(convertISO8601ToTime('PT90M5S')).toBe('01:30:05');
  });

  it.each(['&#x110000;', '&#0;', '&#xD800;', '&#9999999999999999999999;'])(
    '不正な文字参照があるタイトルは入力値を出さず停止する（%s）', entity => {
      expect(() => parseFeed(feed('オタクカード' + entity))).toThrow('RSS');
    });

  it('絵文字、記号、CDATA を一度だけ復元する', () => {
    expect(parseFeed(feed('オタクカード３ &#x1F600; &amp; <![CDATA[<A> &amp;]]>'))[0].title)
      .toBe('オタクカード３ 😀 & <A> &amp;');
  });

  it.each([true, -1, 'X', 'NaN', 'Infinity', NaN, Infinity])(
    '数値の0、文字列の小数と不正なCMCを区別する（%j）', CMC => {
      const rows = [row, { ...row, 紹介順: '4.1', CMC: '0.5' }, { ...row, 紹介順: 5, CMC }];
      const result = compareVideos([], rows);
      expect(result.incompleteRows).toHaveLength(1);
      expect(result.incompleteRows[0]).toMatchObject({ order: 5, missingFields: ['CMC'] });
    });

  it.each([['プレゼンター', '手入力'], ['今のうちだぞ', true], ['上位互換？', false], ['CMC', 0]])(
    'L列が空でも %s に入力があれば自動反映の空枠候補に含めない', (key, value) => {
      const empty = asObject(emptyRow());
      const group = compareVideos([], [empty, { ...empty, [key]: value }, { ...empty, ID: secondId }]);
      expect(group.unenteredVideos.map(v => v.id)).toEqual([secondId]);
    });

  it('29列に非有限値が混入した場合はCLIで停止する', async () => {
    const fn = vi.fn().mockResolvedValueOnce(response(feed('オタクカード３')))
      .mockResolvedValueOnce(response([asObject(dbRow({ 話数: Infinity }))]));
    await expect(check(fn, 'https://example.org/api')).rejects.toThrow('29列');
  });

  it.each([false, true, 0, 1])('画像URLや英名を文字列以外で埋めても補完済みとしない（%j）', value => {
    const result = compareVideos([], [{ ...row, 画像URL: value, 'カード名 (英語)': value }]);
    expect(result.incompleteRows[0]?.missingFields).toEqual(['画像URL', 'カード名 (英語)']);
  });
});

describe('字幕・時刻の境界', () => {
  it('字幕の重複、制御文字、順不同、範囲外を除き、同じ秒の別発話は残す', () => {
    const data = { events: [
      line(1300, '音🎵'), line(5500, '範囲外'), line(1000, '  漢字\u0000\n\t<字幕> '),
      line(1300, '音🎵'), line(4000, '\u200B'), line(3000, '👩‍💻'),
    ] };
    expect(captions(data, 5)).toEqual([
      { seconds: 1, text: '漢字 <字幕>' }, { seconds: 1, text: '音🎵' }, { seconds: 3, text: '👩‍💻' },
    ]);
  });

  it.each([[], [line(5000, '動画の終了点')], [line(NaN, '不正')], [line(-1, '負数')],
    [line(Infinity, '不正')], [line(50, '\u0000 \u200b')]])('有効な字幕がなければ停止する（%#）', (...events) => {
    expect(() => captions({ events }, 5)).toThrow('字幕');
  });

  it.each([0, -1, NaN, Infinity, '100', Number.MAX_SAFE_INTEGER + 1])('再生秒数 %j を退ける', duration => {
    expect(() => frameTimes([], duration)).toThrow();
    expect(() => metadata({ ...info, duration })).toThrow();
  });

  it('全角や重複を含む指定を1回にまとめ、最終秒を超えない', () => {
    const extra = parseTimes('００：０５， 0:05,00:00,00:09');
    expect(extra).toEqual([5, 0, 9]);
    const times = frameTimes([{ seconds: 9, text: 'こちら' }, { seconds: 10, text: 'こちら' }], 10, extra);
    expect(times).toEqual(expect.arrayContaining([0, 5, 9]));
    expect(times.length).toBe(new Set(times).size);
    expect(times.every(t => Number.isSafeInteger(t) && t >= 0 && t < 10)).toBe(true);
    expect(() => frameTimes([], 10, [10])).toThrow('範囲外');
    expect(() => parseTimes('9'.repeat(400) + ':00')).toThrow('時刻');
  });
});

describe('照合と素材の変更検出', () => {
  let out;
  beforeEach(async () => { out = await mkdtemp(join(tmpdir(), 'otaku-edges-')); });
  afterEach(async () => { await rm(out, { recursive: true, force: true }); });

  it('BOM 付き字幕を読めて、空ファイルや動画長超過だけの字幕は成果物にしない', async () => {
    const file = join(out, 'ja.json3');
    await writeFile(join(out, 'info.json'), JSON.stringify(info));
    await writeFile(file, '\ufeff' + JSON.stringify({ events: [line(1000, '１枚目')] }));
    await prepare(id, out, { skipVideo: true });
    expect(await readFile(join(out, 'transcript.txt'), 'utf8')).toBe('[00:01] １枚目\n');
    await writeFile(file, '');
    await expect(prepare(id, out, { skipVideo: true })).rejects.toThrow('JSON');
    await writeFile(file, JSON.stringify({ events: [line(info.duration * 1000, '範囲外')] }));
    await expect(prepare(id, out, { skipVideo: true })).rejects.toThrow('字幕');
    await expect(enrich({ video, cards: [card] }, out, lookup)).rejects.toThrow('未完了');
  });

  it('同じ照合名の通信だけをまとめ、別の英名と別の実行ではキャッシュを持ち越さない', async () => {
    const calls = vi.fn(lookup);
    const cards = [card, { ...card, order: 2 }, { ...card, order: 3, cardNameEn: 'Forest' }];
    for (const n of [2, 4]) {
      expect((await enrich({ video, cards }, out, calls)).rows).toBe(3);
      expect(calls).toHaveBeenCalledTimes(n);
    }
  });

  it('入力ファイルを成果物で上書きしない', async () => {
    const input = join(out, 'enriched.json');
    const original = JSON.stringify({ video, cards: [card] });
    await writeFile(input, original);
    const calls = vi.fn(lookup);
    await expect(enrich(input, out, calls)).rejects.toThrow('入力');
    expect(calls).not.toHaveBeenCalled();
    expect(await readFile(input, 'utf8')).toBe(original);
  });

  it.each([{ cardNameEn: NaN }, { cardNameJa: '　' }])('照合名の型や空白をキャッシュ参照前に検証する（%#）', async change => {
    const calls = vi.fn(lookup);
    await expect(enrich({ video, cards: [card, { ...card, order: 2, ...change }] }, out, calls))
      .rejects.toThrow(/カード名|cardNameJa/);
    expect(calls).not.toHaveBeenCalled();
  });

  it.each(['input.json', 'meta.json'])('照合中に %s が変われば前回分も送信対象にしない', async file => {
    const input = join(out, 'input.json');
    await writeFile(input, JSON.stringify({ video, cards: [card] }));
    await writeFile(join(out, 'meta.json'), JSON.stringify(video));
    const changed = async () => {
      await writeFile(join(out, file), JSON.stringify({ videoId: secondId }));
      return lookup();
    };
    await expect(enrich(input, out, changed)).rejects.toThrow('変更');
    await expect(readFile(join(out, '.otaku-enrich-incomplete'))).resolves.toBeDefined();
  });

  it('不正なキーや修正入力を Scryfall へ送らない', async () => {
    const calls = vi.fn(lookup);
    await expect(enrich({ video, cards: [card, { ...card, order: '1.00' }] }, out, calls)).rejects.toThrow('重複');
    await expect(enrich({ repairs: [{ videoId: id, cardName: '森', order: 1, fields: false }] }, out, calls))
      .rejects.toThrow('fields');
    expect(calls).not.toHaveBeenCalled();
  });

  it.each([false, 2, ''])('紹介カードの変更先が文字列の和名でない場合は拒否（%j）', name => {
    expect(() => validateRepairs([{ videoId: id, order: 2, expectedCardName: '森', fields: { ...fields, 紹介カード: name } }]))
      .toThrow('紹介カード');
  });
});

describe('バックアップの型・欠損検査', () => {
  it.each([NaN, Infinity, -Infinity, null, {}, new Date()])('JSON に落とせないセルを保存しない（%#）', value => {
    const source = [HEADERS, dbRow({ CMC: value })];
    source[1][28] = value;
    expect(() => snapshot(source)).toThrow('29列');
  });
  it.each(['行', 'セル'])('疎な配列で%sが欠落しても検出する', kind => {
    const source = [HEADERS, dbRow(), dbRow()];
    const backup = snapshot(source);
    if (kind === '行') delete source[1];
    else delete source[1][28];
    expect(() => snapshot(source)).toThrow('29列');
    expect(compare(backup, source).matches).toBe(false);
    expect(compare(backup, source).valid).toBe(false);
  });
  it('破損した作成時刻を含むスナップショットで復元しない', () => {
    const backup = snapshot([HEADERS, dbRow()]);
    backup.createdAt = '不明';
    expect(() => restoreCopy(backup)).toThrow('スナップショット');
  });
});
