import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { prepare } from '../scripts/otaku-automation/media.mjs';
import { enrich } from '../scripts/otaku-automation/enrich.mjs';
import { main } from '../scripts/otaku-automation/cli.mjs';
import {
  captions, card, dbRow, id, info, lookup, printing, runtime, secondId, testToken, video,
} from './automation-fixtures.js';

vi.mock('node:child_process', () => ({ execFile: vi.fn() }));

function mockTools(failure) {
  return vi.fn(async (_bin, args, cwd) => {
    const save = (file, contents) => writeFile(join(cwd, file), contents);
    if (args.includes('--skip-download')) {
      await save('video.info.json', JSON.stringify(info));
      if (failure === '字幕なし') return;
      if (failure === '字幕切断') return save('video.ja.json3', '{"events":');
      return save('video.ja.json3', JSON.stringify(captions));
    }
    if (args.includes('--remux-video')) {
      await save('video.mp4', failure === '空の動画' ? '' : 'mock');
      if (failure === '動画中断') throw new Error('中断');
      return;
    }
    if (failure === '画像なし') return;
    await save(args.at(-1), 'frame');
    if (failure === '画像中断') throw new Error('中断');
  });
}

const input = { video, cards: [card], repairs: [{ videoId: id, order: 2, cardName: '森' }] };
let dir;
const path = name => join(dir, name);
const draft = () => main(['push-draft', path('enriched.json'), '--dry-run']);
const repair = () => main(['repair-cards', path('repairs.json'), '--confirm', '--dry-run']);

describe('中断と再開', () => {
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'otaku-restart-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it.each(['字幕なし', '字幕切断', '動画中断', '空の動画', '画像なし', '画像中断'])(
    '%s の場合は途中ファイルを使わず、同じ作業先で再開できる', async failure => {
      const run = mockTools(failure);
      await expect(prepare(id, dir, { run })).rejects.toThrow();
      expect(await readdir(dir)).toEqual(['.otaku-prepare-incomplete']);
      await expect(enrich(input, dir, lookup)).rejects.toThrow('prepare');
      const result = await prepare(id, dir, { run: mockTools() });
      expect(result.frames.length).toBeGreaterThan(0);
      expect((await readdir(dir)).filter(name => name.startsWith('.otaku'))).toEqual([]);
      await enrich(input, dir, lookup);
      expect((await draft()).count).toBe(1);
    });

  it('動画取得のタイムアウトで一時出力を回収し、子プロセスの詳細を渡さない', async () => {
    execFile.mockImplementationOnce((_bin, _args, options, done) => {
      expect(options.shell).toBe(false);
      expect(options.timeout).toBe(900000);
      done(Object.assign(new Error(testToken), { killed: true }));
    });
    const error = await prepare(id, dir).catch(e => e);
    expect(error.message).toContain('タイムアウト');
    expect(error.message).not.toContain(testToken);
    expect(await readdir(dir)).toEqual(['.otaku-prepare-incomplete']);
  });

  it('再取得が失敗しても旧フレームは差し替えず、新しい照合が済むまで前回分の送信を拒否する', async () => {
    const prior = await prepare(id, dir, { timestamps: '00:28', run: mockTools() });
    await enrich(input, dir, lookup);
    await expect(prepare(id, dir, { run: mockTools('画像中断') })).rejects.toThrow();
    expect((await readdir(path('frames'))).sort()).toEqual(prior.frames.map(file => file.slice(7)).sort());
    await expect(draft()).rejects.toThrow('未完了');
    await expect(repair()).rejects.toThrow('未完了');
    await prepare(id, dir, { run: mockTools() });
    await expect(draft()).rejects.toThrow('未完了');
    await enrich(input, dir, lookup);
    expect((await draft()).count).toBe(1);
  });

  it('enrich の途中失敗で前回の下書き・修正を送信せず、成功後だけ利用する', async () => {
    await enrich(input, dir, lookup);
    const before = await readFile(path('enriched.json'), 'utf8');
    const interrupted = vi.fn().mockResolvedValueOnce(await lookup()).mockRejectedValueOnce(new Error('中断'));
    await expect(enrich(input, dir, interrupted)).rejects.toThrow('中断');
    expect(await readFile(path('enriched.json'), 'utf8')).toBe(before);
    await expect(draft()).rejects.toThrow('未完了');
    await expect(repair()).rejects.toThrow('未完了');
    await enrich({ video, cards: [card] }, dir, lookup);
    expect((await draft()).count).toBe(1);
    expect(JSON.parse(await readFile(path('repairs.json'), 'utf8'))).toEqual([]);
    await expect(repair()).rejects.toThrow('空');
  });

  it.each(['破損', '欠損'])('取得済みメタデータの%s後は前回の出力を送らない', async fault => {
    await prepare(id, dir, { run: mockTools() });
    await enrich(input, dir, lookup);
    if (fault === '破損') await writeFile(path('info.json'), '{"id":');
    else await rm(path('info.json'));
    const run = mockTools();
    await expect(prepare(id, dir, { run })).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    await expect(draft()).rejects.toThrow('未完了');
    await expect(repair()).rejects.toThrow('未完了');
    await expect(enrich(input, dir, lookup)).rejects.toThrow('prepare');
  });

  it('入力 JSON の破損も未完了とし、古い照合結果を使わせない', async () => {
    await enrich(input, dir, lookup);
    await writeFile(path('input.json'), '{"cards":');
    await expect(main(['enrich', path('input.json'), '--out', dir])).rejects.toThrow('JSON');
    await expect(draft()).rejects.toThrow('未完了');
  });

  it('強制終了でロックが残った作業先を自動解除せず、作業中の成果物を保持する', async () => {
    await enrich(input, dir, lookup);
    await mkdir(path('.otaku-work.lock'));
    const file = path('.otaku-work.lock/partial');
    await writeFile(file, '保護');
    await expect(prepare(id, dir, { run: mockTools() })).rejects.toThrow('処理中');
    await expect(enrich(input, dir, lookup)).rejects.toThrow('処理中');
    await expect(draft()).rejects.toThrow('未完了');
    expect(await readFile(file, 'utf8')).toBe('保護');
  });
});

describe('ローカル成果物の冪等性', () => {
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'otaku-idempotent-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('同じ素材は再取得せず、フレームは今回の時刻指定のものだけに置き換える', async () => {
    const run = mockTools();
    const first = await prepare(id, dir, { run, timestamps: '00:28' });
    expect(first.frames).toContain('frames/frame_00-28.jpg');
    const second = await prepare(id, dir, { run, timestamps: '01:44' });
    expect(second.frames).not.toContain('frames/frame_00-28.jpg');
    expect(second.frames).toContain('frames/frame_01-44.jpg');
    expect((await readdir(path('frames'))).map(name => 'frames/' + name).sort()).toEqual([...second.frames].sort());
    const third = await prepare(id, dir, { run, timestamps: '01:44' });
    expect(third).toEqual(second);
    expect(run.mock.calls.filter(([, args]) => args.includes('--skip-download'))).toHaveLength(1);
    expect(run.mock.calls.filter(([, args]) => args.includes('--remux-video'))).toHaveLength(1);
    expect((await prepare(id, dir, { run, skipVideo: true })).frames).toEqual([]);
    expect(await readdir(dir)).not.toContain('frames');
    expect(await readFile(path('video.mp4'), 'utf8')).toBe('mock');
  });

  it('手追加ファイルのある frames は置き換えない', async () => {
    await prepare(id, dir, { run: mockTools() });
    const file = path('frames/manual.jpg');
    await writeFile(file, '保護');
    await expect(prepare(id, dir, { run: mockTools() })).rejects.toThrow('管理対象外');
    expect(await readFile(file, 'utf8')).toBe('保護');
  });

  it.each(['手作業.jpg', 'frame_05-01.jpg'])('作成中に追加された %s を失わない', async name => {
    const old = await prepare(id, dir, { run: mockTools() });
    const file = path('frames/' + name);
    const run = mockTools();
    const render = async (...args) => { await writeFile(file, '手入力'); await run(...args); };
    await expect(prepare(id, dir, { run: render })).rejects.toThrow();
    expect(await readFile(file, 'utf8')).toBe('手入力');
    expect(await readFile(path(old.frames[0]), 'utf8')).toBe('frame');
    await expect(enrich(input, dir, lookup)).rejects.toThrow('prepare');
  });

  it('照合中に編集された既存の出力を残し、前回の成果物を無効にする', async () => {
    await enrich(input, dir, lookup);
    const file = path('report.md');
    await expect(enrich(input, dir, async () => {
      await writeFile(file, '人が追記');
      return lookup();
    })).rejects.toThrow('変更');
    expect(await readFile(file, 'utf8')).toBe('人が追記');
    await expect(draft()).rejects.toThrow('未完了');
    await expect(repair()).rejects.toThrow('未完了');
  });

  it('修正のみ→下書きのみ→再実行で前の行や報告が残らない', async () => {
    await enrich({ repairs: input.repairs }, dir, lookup);
    expect((await repair()).count).toBe(1);
    await expect(draft()).rejects.toThrow('空');
    for (let i = 0; i < 2; i++) {
      await enrich({ video, cards: [card] }, dir, lookup);
      expect((await draft()).count).toBe(1);
      const data = JSON.parse(await readFile(path('enriched.json'), 'utf8'));
      expect(data.rows).toHaveLength(1);
      expect(data.repairs).toEqual([]);
      expect(JSON.parse(await readFile(path('repairs.json'), 'utf8'))).toEqual([]);
      expect(await readFile(path('report.md'), 'utf8')).not.toContain('## 修正');
    }
  });

  it('別動画の素材を混在させず、照合通信の前に停止する', async () => {
    await prepare(id, dir, { run: mockTools() });
    const check = vi.fn(lookup);
    await expect(enrich({ ...input, video: { ...video, videoId: secondId } }, dir, check)).rejects.toThrow('動画ID');
    expect(check).not.toHaveBeenCalled();
  });

  it.each(['prepare', 'enrich'])('%s の実行中は別プロセス相当の操作で同じ保存先を共有しない', async kind => {
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const hold = async () => { started.resolve(); await release.promise; };
    const run = mockTools();
    const first = kind === 'prepare'
      ? prepare(id, dir, { run: async (...args) => { await hold(); return run(...args); } })
      : enrich(input, dir, async () => { await hold(); return lookup(); });
    await started.promise;
    try {
      await expect(prepare(id, dir, { run })).rejects.toThrow('処理中');
      await expect(enrich(input, dir, lookup)).rejects.toThrow('処理中');
      await expect(draft()).rejects.toThrow('未完了');
      expect(await readdir(dir)).toContain('.otaku-work.lock');
    } finally {
      release.resolve();
      await first;
    }
    expect(await readdir(dir)).not.toContain('.otaku-work.lock');
    if (kind === 'enrich') expect((await draft()).count).toBe(1);
    else expect(await readdir(dir)).toContain('frames');
  });
});

describe('取得中の編集と書き込みの失敗', () => {
  it.each([1, 8, 11, 15, 17, 18, 26, 28])('同名カードの別動画・手動変更も検出する（列 %i）', col => {
    const source = dbRow({ 画像URL: '' });
    const { gas, db, LockService, UrlFetchApp } = runtime([source]);
    UrlFetchApp._addResponse(200, { object: 'list', data: [printing] });
    UrlFetchApp._addResponse(404, {});
    const expected = [...source];
    expected[col] = col === 1 ? secondId : '手変更';
    LockService.getScriptLock().waitLock = () => { db._data[1][col] = expected[col]; };
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ aborted: 'source-rows-changed', succeeded: 0 });
    expect(db._data[1]).toEqual(expected);
    expect(LockService.calls).toEqual(['release']);
  });

  it('確定結果が不明なら次の行へ進まない', () => {
    const { gas, db, UrlFetchApp, SpreadsheetApp, LockService } = runtime([
      dbRow({ 画像URL: '' }), dbRow({ 紹介順: 2, 画像URL: '' }),
    ]);
    UrlFetchApp._addResponse(200, { object: 'list', data: [printing] });
    UrlFetchApp._addResponse(404, {});
    SpreadsheetApp.flush = () => { throw new Error(testToken); };
    expect(gas.fetchMtgCardDataJa()).toMatchObject({ aborted: 'write-unknown', processed: 1 });
    expect(UrlFetchApp._urls).toHaveLength(2);
    expect(db._data[2][26]).toBe('');
    expect(LockService.calls).toEqual([15000, 'release']);
  });
});
