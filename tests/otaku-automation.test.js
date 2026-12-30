import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { check, compareVideos, FEED, parseFeed } from '../scripts/otaku-automation/rss.mjs';
import { captions, frameTimes, metadata, parseTimes, prepare } from '../scripts/otaku-automation/media.mjs';
import { cardFields, createLookup } from '../scripts/otaku-automation/scryfall.mjs';
import { draftRow, HEADERS, validateRepairs, validateRows } from '../scripts/otaku-automation/schema.mjs';
import { enrich } from '../scripts/otaku-automation/enrich.mjs';
import { send } from '../scripts/otaku-automation/gas-client.mjs';
import { main } from '../scripts/otaku-automation/cli.mjs';

let out;
async function workspace() {
  out = await mkdtemp(join(tmpdir(), 'otaku-test-'));
  return out;
}
afterEach(async () => {
  if (out) await rm(out, { recursive: true, force: true });
  out = undefined;
});

const id = 'a_b-c123456';
const info = { title: 'オタクカード紹介 123', id, timestamp: 1735747200, duration: 3723, thumbnail: 'https://example.org/thumb' };
const video = metadata(info);
const xml = '<feed><entry><yt:videoId>' + id + '</yt:videoId><title>オタクカード紹介 123 &amp; &#x41;</title>' +
  '<published>2025-01-01T16:00:00+00:00</published></entry><entry><title>別動画</title></entry></feed>';
const response = (value, status = 200) => ({
  ok: status >= 200 && status < 300, status, json: async () => value, text: async () => value,
});

describe('動画の差分', () => {
  it('RSSから対象動画を抽出し、日付をまたいでJSTに変換する', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(response(xml)).mockResolvedValueOnce(response([]));
    const result = await check(fetchFn, 'https://example.org/api');
    expect(fetchFn.mock.calls.map(([url]) => url)).toEqual([FEED, 'https://example.org/api']);
    expect(result.newVideos).toEqual([{
      id, title: 'オタクカード紹介 123 & A', episode: 123, publishedAtUtc: '2025-01-01T16:00:00Z',
      publishedAtJst: '2025/01/02 01:00:00', url: video.url,
    }]);
    expect(parseFeed(xml.replace('オタクカード紹介 123 &amp; &#x41;', '<![CDATA[オタクカード２]]>'))[0].episode).toBe(2);
  });
  it('RSS外の空枠と一部入力を分け、CMCの0を保持する', () => {
    const empty = { ID: 'old', 動画タイトル: '過去', 話数: 1, 紹介カード: ' ' };
    const named = { ID: id, 紹介カード: '沼', 話数: 123, 紹介順: 2, プレゼンター: 'いってつ', CMC: 0 };
    const result = compareVideos(parseFeed(xml), [
      empty, empty, { ...empty, ID: id }, named,
      { ...named, 紹介順: 3, 画像URL: 'x', 'カード名 (英語)': 'Swamp', CMC: '0' },
      { ...named, 紹介順: 4, CMC: null, 画像URL: ' ', 'カード名 (英語)': 'Swamp' },
    ]);
    expect(result.newVideos).toEqual([]);
    expect(result.unenteredVideos).toEqual([{ id: 'old', title: '過去', episode: 1, rowCount: 2 }]);
    expect(result.incompleteRows).toEqual([
      { videoId: id, episode: 123, order: 2, presenter: 'いってつ', cardName: '沼', missingFields: ['画像URL', 'カード名 (英語)'] },
      { videoId: id, episode: 123, order: 4, presenter: 'いってつ', cardName: '沼', missingFields: ['画像URL', 'CMC'] },
    ]);
  });
  it('障害や不完全なデータを差分なしとみなさない', async () => {
    await expect(check(async () => response(null, 503), undefined, vi.fn())).rejects.toThrow('503');
    expect(() => parseFeed('<html>')).toThrow();
    expect(() => compareVideos([], [{}])).toThrow();
    expect(() => compareVideos([], Array(3000).fill({ ID: id, 紹介カード: '' }))).toThrow('3000');
  });
});

describe('動画素材', () => {
  const json3 = { events: [
    { tStartMs: 0 }, { tStartMs: 50999, segs: [{ utf8: 'こちら' }, { utf8: 'です\n' }] },
    { tStartMs: 55000, segs: [{ utf8: '\n' }] }, { tStartMs: 200000, segs: [{ utf8: 'いってつさん' }] },
  ] };
  it('発話を連結し、候補を間引いてから手動指定を加える', () => {
    const lines = captions(json3);
    expect(lines[0]).toEqual({ seconds: 50, text: 'こちらです' });
    const times = frameTimes(lines, 1200);
    expect(times).toEqual(expect.arrayContaining([52, 202]));
    expect(times.length).toBeLessThanOrEqual(16);
    expect(times.every((t, i) => !i || t - times[i - 1] > 25)).toBe(true);
    expect(times.at(-1)).toBeGreaterThan(900);
    expect(frameTimes(lines, 1200, parseTimes('00:51,04:38'))).toEqual(expect.arrayContaining([51, 52, 278]));
    expect(() => parseTimes('01:60')).toThrow();
    expect(() => frameTimes([], 5, [5])).toThrow();
    expect(() => captions({ events: [] })).toThrow();
  });
  it('序盤に切替が集中しても後半をサンプルする', () => {
    const cues = Array.from({ length: 25 }, (_, i) => ({ seconds: i * 30, text: '続いて' }));
    const times = frameTimes(cues, 3200);
    expect(times.at(-1)).toBeGreaterThan(2400);
    expect(times.length).toBe(16);
  });
  it('先頭がハイフンの動画IDを -- 以降に指定して保存済み素材を開ける', async () => {
    const videoId = '-0123456789';
    await workspace();
    await writeFile(join(out, 'info.json'), JSON.stringify({ ...info, id: videoId }));
    await writeFile(join(out, 'ja.json3'), JSON.stringify(json3));
    const result = await main(['prepare', '--skip-video', '--out', out, '--', videoId]);
    expect(result.meta.videoId).toBe(videoId);
  });

  it('字幕のみの取得後、同じ動画で切り出しを追加できる', async () => {
    await workspace();
    const run = vi.fn(async (_bin, args, cwd) => {
      if (args.includes('--skip-download')) {
        await writeFile(join(cwd, 'video.info.json'), JSON.stringify(info));
        await writeFile(join(cwd, 'video.ja.json3'), JSON.stringify(json3));
      } else if (args.includes('--remux-video')) {
        expect(args).toContain('18/best[height<=360]/worst[ext=mp4]');
        await writeFile(join(cwd, 'video.mp4'), 'mp4');
      } else {
        expect(args).toContain('video.mp4');
        await writeFile(join(cwd, args.at(-1)), 'jpg');
      }
    });
    const summary = await prepare(id, out, { skipVideo: true, run });
    expect(run).toHaveBeenCalledTimes(1);
    expect(summary.frames).toEqual([]);
    expect(summary.meta).toMatchObject({ videoId: id, episode: 123, duration: '01:02:03', publishedAtJst: '2025/01/02 01:00:00' });
    expect(await readFile(join(out, 'transcript.txt'), 'utf8')).toBe('[00:50] こちらです\n[03:20] いってつさん\n');
    expect((await prepare(id, out, { timestamps: '04:38', run })).frames).toContain('frames/frame_04-38.jpg');
    await expect(prepare('other123456', out, { run })).rejects.toThrow('別の動画');
  });
});

const card = { order: 1, presenter: 'いってつ', cardNameJa: '沼', cardNameEn: 'Swamp', confidence: 0.98, evidence: '00:52 | 画面\n字幕' };
const swamp = { object: 'card', name: 'Swamp', lang: 'en', cmc: 0, color_identity: ['B'], colors: [],
  scryfall_uri: 'https://scryfall.com/card/test', image_uris: { normal: 'https://example.org/swamp.jpg' } };
const fields = cardFields(swamp, '沼');
const row = draftRow(video, card, fields, '2025/01/02 01:00:00');
const repair = { videoId: id, order: 2, expectedCardName: '沼', fields };

describe('Scryfall 照合', () => {
  it('最新の日本語印刷に画像があれば追加検索しない', async () => {
    const ja = { ...swamp, lang: 'ja', printed_name: '沼', printed_type_line: '基本土地', image_uris: { normal: 'ja' } };
    const fn = vi.fn().mockResolvedValueOnce(response({ data: [ja, {}] }));
    const result = await createLookup(fn, vi.fn())(card);
    const [[url, options]] = fn.mock.calls;
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ q: '!"沼" lang:ja', unique: 'prints', order: 'released', dir: 'desc' });
    expect(options.headers['User-Agent']).toMatch(/Otaku/);
    expect(fn).toHaveBeenCalledOnce();
    expect(result.warnings).toEqual([]);
    expect(result.fields).toMatchObject({ カードタイプ: '基本土地', 画像URL: ja.image_uris.normal, CMC: 0 });
  });
  it.each([1, 2, 3])('検索失敗が%d回のときも順序と和名を維持する', async misses => {
    const fn = vi.fn();
    for (let i = 0; i < misses; i++) fn.mockResolvedValueOnce(response({}, 404));
    fn.mockResolvedValueOnce(response(swamp));
    const result = await createLookup(fn, vi.fn())(card);
    expect(result.fields).toEqual(fields);
    expect(fn.mock.calls.slice(1).map(([url]) => Object.fromEntries(new URL(url).searchParams)))
      .toEqual([{ exact: 'Swamp' }, { fuzzy: 'Swamp' }, { fuzzy: '沼' }].slice(0, misses));
    const imageWarning = '日本語画像なし（英語画像を使用）';
    expect(result.warnings).toEqual(misses > 1 ? ['あいまい一致を目視確認', imageWarning] : [imageWarning]);
  });
  it('通信失敗、429、5xxを再試行し、レート制限の待ち時間を守る', async () => {
    const wait = vi.fn();
    const fn = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValueOnce({
      ...response(null, 429), headers: { get: () => '3' },
    }).mockResolvedValueOnce(response(null, 503)).mockResolvedValueOnce(response({ data: [swamp] }));
    await createLookup(fn, wait)(card);
    expect(wait.mock.calls.flat()).toEqual([150, 500, 3000, 2000]);
    expect(new Set(fn.mock.calls.map(([url]) => url)).size).toBe(1);
  });
  it('未照合や継続障害を空の行にしない', async () => {
    await expect(createLookup(async () => response(null, 404), vi.fn())(card)).rejects.toThrow('該当カード');
    const fn = vi.fn(async () => response(null, 503));
    await expect(createLookup(fn, vi.fn())(card)).rejects.toThrow('503');
    expect(fn).toHaveBeenCalledTimes(4);
  });
  it('両面の色、面ごとの和訳、表の画像を維持する', () => {
    const faces = [{ printed_text: '表', image_uris: { normal: 'front' }, colors: ['B'] }, { oracle_text: 'Back', colors: ['R'] }];
    expect(cardFields({ card_faces: faces, color_identity: ['B', 'R', 'G'] }, '両面')).toMatchObject({
      オラクルテキスト: '表 // Back', 画像URL: 'front', Colors: 'B,R', 'Color Identity': 'B,R,G',
    });
  });
});

describe('29列と管理列', () => {
  it('運用文書のA〜ACに一致し、修正は指定した項目と照合結果に限定する', async () => {
    const doc = await readFile(new URL('../docs/site-governance.md', import.meta.url), 'utf8');
    const headers = [];
    for (const [, col, name] of doc.matchAll(/\| ([A-Z]{1,2}) \| ([^|]+?) (?=\|)/g)) {
      const index = [...col].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
      headers[index - 1] = name;
    }
    expect(headers).toHaveLength(29);
    expect(HEADERS).toEqual(headers);
    await workspace();
    const input = {
      video, cards: [{ ...card, commander: 'A', commander2: 'B', relatedCard: 'C', theme: 'D', imaNoUchi: false, upperCompat: true }],
      repairs: [{ videoId: id, order: 2, cardName: '沼', fields: { 紹介カード: '沼' } }],
    };
    const lookup = vi.fn(async () => ({ fields, method: '英語完全一致', warnings: [] }));
    await enrich(input, out, lookup);
    expect(lookup).toHaveBeenCalledTimes(2);
    const file = join(out, 'enriched.json');
    const { rows, repairs } = JSON.parse(await readFile(file, 'utf8'));
    expect(Object.keys(rows[0])).toEqual([...headers, 'ステータス', '確信度', '根拠・メモ', '更新日時']);
    expect(Object.values(rows[0]).slice(8, 17)).toEqual([1, false, 'いってつ', '沼', 'A', 'B', 'C', 'D', true]);
    expect(rows[0]).toMatchObject({ ステータス: '下書き', 確信度: 0.98, '根拠・メモ': card.evidence });
    expect(repairs).toEqual([{ ...repair, fields: { 紹介カード: '沼', ...fields } }]);
    expect(JSON.parse(await readFile(join(out, 'repairs.json'), 'utf8'))).toEqual(repairs);
    const report = await readFile(join(out, 'report.md'), 'utf8');
    expect(report).toContain('00:52 &#124; 画面<br>字幕');
    expect(report).toContain('紹介カード＝沼');
    expect(report).toContain('[画像](' + swamp.image_uris.normal + ')');
    expect(await main(['push-draft', file, '--dry-run'])).toEqual({ action: 'upsert_draft', dryRun: true, count: 1, targets: [[id, 1]] });
    expect(await main(['repair-cards', file, '--confirm', '--dry-run'])).toMatchObject({ action: 'repair_cards', targets: [[id, 2]] });
  });
  it('修正だけでも照合し、照合名と異なる紹介カードを拒否する', async () => {
    await workspace();
    const item = { videoId: id, order: 2, cardName: '沼' };
    const lookup = async () => ({ fields, method: '英語完全一致', warnings: [] });
    expect(await enrich({ repairs: [item] }, out, lookup)).toEqual({ out, rows: 0, repairs: 1 });
    expect(JSON.parse(await readFile(join(out, 'repairs.json'), 'utf8'))).toEqual([repair]);
    await expect(enrich({ repairs: [{ ...item, fields: { 紹介カード: '森' } }] }, out, lookup)).rejects.toThrow('一致しません');
    await expect(enrich({ repairs: [{ ...item, fields: { 話数: 1 } }] }, out, lookup)).rejects.toThrow('J〜Q');
  });
  it('和名訂正時もcheckの元のカード名または明示した照合値を保持する', async () => {
    await workspace();
    const original = { videoId: id, order: 1, cardName: '旧名', cardNameJa: '沼', fields: { 紹介カード: '沼' } };
    const repairs = [original, { ...original, order: 2, expectedCardName: '別の旧名' }];
    await enrich({ repairs }, out, async () => ({ fields, method: '完全一致', warnings: [] }));
    const saved = JSON.parse(await readFile(join(out, 'repairs.json'), 'utf8'));
    expect(saved.map(item => item.expectedCardName)).toEqual(['旧名', '別の旧名']);
    expect(await readFile(join(out, 'report.md'), 'utf8')).toContain('修正前のL列＝別の旧名');
  });

  it('列不足、余分な列、重複、数式、動画基本列の修正を拒否する', () => {
    const missing = { ...row };
    delete missing.Power;
    for (const bad of [missing, { ...row, extra: 1 }, { ...row, テーマ: '=1' }, { ...row, CMC: '' }, { ...row, 紹介順: 0 }, { ...row, 動画URL: '' }]) {
      expect(() => validateRows([bad])).toThrow();
    }
    expect(() => validateRows([row, { ...row, 紹介順: '1' }])).toThrow('重複');
    expect(() => validateRepairs([{ ...repair, fields: { ...fields, ID: 'other' } }])).toThrow();
  });
});

describe('送信の制御', () => {
  const env = { OTAKU_GAS_WEBHOOK_URL: 'https://script.google.com/macros/s/mock_id-1/exec', OTAKU_GAS_TOKEN: 'dummy-secret'.repeat(3) };
  const data = { rows: [row], repairs: [repair] };
  it('承認なしの反映と修正を拒否し、ドライランは設定も通信も不要', async () => {
    const fetchFn = vi.fn();
    const deps = { fetchFn, env: {} };
    await expect(send('publish-draft', {}, {}, deps)).rejects.toThrow('--confirm');
    await expect(send('repair-cards', data, { dryRun: true }, deps)).rejects.toThrow('--confirm');
    await expect(send('repair-cards', data, {}, deps)).rejects.toThrow('--confirm');
    await expect(send('push-draft', data, {}, deps)).rejects.toThrow('OTAKU_GAS_TOKEN');
    expect(await send('publish-draft', {}, { dryRun: true, all: true }, deps)).toMatchObject({ videoId: '全動画' });
    await expect(main(['publish-draft', '--video-id=', '--dry-run'])).rejects.toThrow('動画ID');
    await expect(main(['publish-draft', '--dryrun'])).rejects.toThrow();
    await expect(main(['enrich', 'input.json'])).rejects.toThrow('--out');
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('公開範囲の省略・併用、不正な承認キーをドライランでも拒否する', async () => {
    for (const args of [[], ['--all', '--video-id=a'], ['--all', '--expected-keys='],
      ['--video-id=a', '--expected-keys=b:1'], ['--all', '--expected-keys=a:1,a:1'], ['--all', '--expected-keys=a:0']]) {
      await expect(main(['publish-draft', '--dry-run', ...args])).rejects.toThrow();
    }
    expect(await main(['publish-draft', '--dry-run', '--video-id=-0123456789', '--expected-keys=-0123456789:1,-0123456789:2']))
      .toMatchObject({ videoId: '-0123456789', expectedKeys: ['-0123456789:1', '-0123456789:2'] });
    expect(await main(['publish-draft', '--dry-run', '--all'])).toMatchObject({ videoId: '全動画' });
  });

  it('全件の承認と対象キーを送信し、修正競合は件数だけを表示する', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce(response({ ok: true, result: {
      inserted: 2, updated: 0, skipped: 0, videoIds: ['a', 'b'],
    } })).mockResolvedValueOnce(response({ ok: true, result: { conflicts: [repair], notFound: [], updated: 0 } }));
    const expectedKeys = ['a:2', 'b:1'];
    await send('publish-draft', {}, { confirm: true, all: true, expectedKeys }, { env, fetchFn });
    expect(JSON.parse(fetchFn.mock.calls[0][1].body)).toMatchObject({ action: 'publish_draft', approved: true, all: true, expectedKeys });
    expect((await send('repair-cards', data, { confirm: true }, { env, fetchFn })).result)
      .toEqual({ updated: 0, conflicts: 1, notFound: 0 });
  });

  it.each([true, false])('修正前の名がない場合は送信前に拒否する (dryRun=%s)', async dryRun => {
    const fetchFn = vi.fn();
    for (const expectedCardName of [undefined, ' ', 1]) {
      await expect(send('repair-cards', [{ ...repair, expectedCardName }], { confirm: true, dryRun }, { env, fetchFn }))
        .rejects.toThrow('expectedCardName');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('GASの指定形式以外のURLには認証情報を送らない', async () => {
    const fetchFn = vi.fn();
    const url = env.OTAKU_GAS_WEBHOOK_URL;
    for (const target of [url.replace('https:', 'http:'), url.replace('.com', '.com.example.org'),
      url.replace('.com', '.com@example.org'), url.replace('/exec', '/dev'), url + '?x=1', url + '#fragment',
      url.replace('mock_id-1', '../other'), url.replace('mock_id-1', '')]) {
      await expect(send('push-draft', data, {}, { env: { ...env, OTAKU_GAS_WEBHOOK_URL: target }, fetchFn }))
        .rejects.toThrow('送信先');
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('既知コードにだけ日本語の説明を付け、未知コードを表示しない', async () => {
    for (const code of ['draft_changed', 'lock_timeout', 'duplicate_key', 'header_mismatch', 'token_too_short',
      'unauthorized', 'invalid_input', 'unknown_action', 'token_not_configured', 'invalid_json', 'operation_failed', 'approval_required']) {
      const fetchFn = async () => response({ ok: false, error: code });
      const error = await send('push-draft', data, {}, { env, fetchFn }).catch(e => e);
      expect(error.message).toContain('(' + code + ')');
      expect(error.message).toMatch(/[ぁ-んァ-ン一-龥]/);
    }
    for (const code of ['constructor', '__proto__', env.OTAKU_GAS_TOKEN]) {
      const fetchFn = async () => response({ ok: false, error: code });
      const error = await send('push-draft', data, {}, { env, fetchFn }).catch(e => e);
      expect(error.message).not.toContain(code);
      expect(error.message).toContain('再送せず');
    }
  });

  it.each([
    ['push-draft', { action: 'upsert_draft', rows: [row] }],
    ['repair-cards', { action: 'repair_cards', repairs: [repair], approved: true }],
    ['publish-draft', { action: 'publish_draft', videoId: id, approved: true }],
  ])('%s のペイロードだけを送信し、結果には秘密を含めない', async (command, expected) => {
    const counts = command === 'repair-cards' ? { updated: 1, notFound: [], conflicts: [] }
      : { inserted: 0, updated: 1, skipped: 0, ...(command === 'push-draft' ? { total: 1 } : { videoIds: [id] }) };
    const fetchFn = vi.fn(async () => response({ ok: true, result: { ...counts, echo: env.OTAKU_GAS_TOKEN } }));
    const result = await send(command, data, { confirm: true, videoId: id }, { env, fetchFn });
    const [[url, options]] = fetchFn.mock.calls;
    expect(url).toBe(env.OTAKU_GAS_WEBHOOK_URL);
    expect(options.method).toBe('POST');
    expect(JSON.parse(options.body)).toEqual({ token: env.OTAKU_GAS_TOKEN, ...expected });
    expect(result.result).toEqual(command === 'repair-cards' ? { updated: 1, notFound: 0, conflicts: 0 }
      : { inserted: 0, updated: 1, skipped: 0, ...(command === 'push-draft' ? { total: 1 } : {}) });
    expect(JSON.stringify(result)).not.toContain(env.OTAKU_GAS_TOKEN);
  });
  it('GASのリダイレクトはGETのみで追跡する', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce({
      status: 302, headers: { get: () => 'https://script.googleusercontent.com/macros/echo' },
    }).mockResolvedValueOnce(response({ ok: true, result: { inserted: 1, updated: 0, skipped: 0, total: 1 } }));
    await send('push-draft', data, {}, { env, fetchFn });
    expect(fetchFn.mock.calls[1][1].body).toBeUndefined();
  });
  it('HTTP失敗、ok不正、通信例外、JSON不正を再送せず秘密も出力しない', async () => {
    for (const fn of [
      async () => response({ ok: true }, 500),
      async () => response({ ok: 'true', error: env.OTAKU_GAS_TOKEN }),
      async () => { throw new Error(env.OTAKU_GAS_TOKEN); },
      async () => ({ ok: true, json: () => { throw new Error(env.OTAKU_GAS_TOKEN); } }),
    ]) {
      const fetchFn = vi.fn(fn);
      const error = await send('push-draft', data, {}, { env, fetchFn }).catch(e => e);
      expect(error.message).toContain('再送せず');
      expect(error.message).not.toContain(env.OTAKU_GAS_TOKEN);
      expect(fetchFn).toHaveBeenCalledTimes(1);
    }
  });
});
