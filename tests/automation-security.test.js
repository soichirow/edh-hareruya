import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { HEADERS, validateRows, validateRepairs } from '../scripts/otaku-automation/schema.mjs';
import { main, runCli } from '../scripts/otaku-automation/cli.mjs';
import { send } from '../scripts/otaku-automation/gas-client.mjs';
import { enrich } from '../scripts/otaku-automation/enrich.mjs';
import { prepare } from '../scripts/otaku-automation/media.mjs';
import { check } from '../scripts/otaku-automation/rss.mjs';
import {
  card, captions, dbRow, env, fields, id, info, lookup, printing, row, runtime, testToken, video, videoItem, youtube,
} from './automation-fixtures.js';

describe('シートとウェブアプリの境界', () => {
  it.each(['=1', '+5', '-7', '@field', '\ttext', '\rtext', '\ntext', '  =1', ' \t@name', '\u200b+3'])(
    '下書き・修正・動画・外部カードの先頭記号を全経路で拒否する %j', prefix => {
      const input = { ...row, テーマ: prefix };
      const item = { videoId: id, order: 1, expectedCardName: '森', fields: { ...fields, テーマ: prefix } };
      expect(() => validateRows([input])).toThrow();
      expect(() => validateRepairs([item])).toThrow();
      const { post, sheets, db, gas, UrlFetchApp, videos } = runtime([dbRow({ 画像URL: '' })], {
        YouTube: youtube([{ ...videoItem, snippet: { ...videoItem.snippet, title: prefix + 'オタクカード' } }]),
      });
      const before = globalThis.structuredClone(db._data);
      expect(post({ action: 'upsert_draft', rows: [input] }).error).toBe('invalid_input');
      expect(post({ action: 'repair_cards', approved: true, repairs: [item] }).error).toBe('invalid_input');
      expect(sheets.自動抽出下書き).toBeUndefined();
      expect(() => gas.newUpdate()).toThrow();
      expect(videos._data).toHaveLength(1);
      UrlFetchApp._addResponse(200, { object: 'list', data: [{ ...printing, printed_text: prefix }] });
      UrlFetchApp._addResponse(404, {});
      expect(gas.fetchMtgCardDataJa().failed).toBe(1);
      expect(db._data).toEqual(before);
    });

  it('正規のハイフン始まりの動画ID、符号付き能力と負のパワーは文字列として書く', () => {
    const { gas } = runtime();
    const values = { ...row, ID: '-0123456789', オラクルテキスト: '+1: カードを引く', Power: '-1' };
    expect(() => validateRows([values])).not.toThrow();
    const output = gas.sheetValues_(dbRow(values));
    expect(output[1]).toBe("'-0123456789");
    expect(output[21]).toBe("'+1: カードを引く");
    expect(output[22]).toBe("'-1");
    for (const loyalty of ['-X: 対象を破壊する', '+X：カードを引く']) {
      const pw = { ...row, オラクルテキスト: loyalty };
      expect(() => validateRows([pw])).not.toThrow();
      expect(gas.draftCell_(loyalty, 'オラクルテキスト')).toBe(loyalty);
      expect(gas.sheetValues_(dbRow(pw))[21]).toBe("'" + loyalty);
    }
  });

  it.each([{ ステータス: '承認済み' }, { ステータス: '反映済み' }, { 動画URL: 'http://example.org/a' },
    { 画像URL: 'javascript:bad' }, { Scryfall: 'https://user@example.org' }, { 確信度: 2 },
    { 紹介カード: {} }, { 紹介順: '1e0' }, { 紹介順: '+1' }, { ID: '../bad' }, { テーマ: ['a'] }, { 未知: 0 }])(
    '不正な型・列・URL・ステータスを一括書き込みの前に拒否する %j', patch => {
      const { post, sheets } = runtime();
      const bad = { ...row, 紹介順: 2, ...patch };
      expect(() => validateRows([bad])).toThrow();
      expect(post({ action: 'upsert_draft', rows: [row, bad] }).ok).toBe(false);
      expect(sheets.自動抽出下書き).toBeUndefined();
    });

  it('読み出し上限をシート側でも適用し、追加列や不正な上限値を公開しない', () => {
    const { db, gas } = runtime([dbRow(), dbRow({ 紹介順: 2 })]);
    const range = vi.spyOn(db, 'getRange');
    const get = limit => JSON.parse(gas.doGet({ parameter: { limit } })._text);
    expect(get('1')).toHaveLength(1);
    expect(range).toHaveBeenCalledWith(2, 1, 1, 29);
    for (const limit of ['a', '1.2', '1e3', true, ['2']]) expect(get(limit).error).toBe('invalid_input');
    db._data[0].push('内部情報');
    db._data[1].push(testToken);
    expect(get(1)).toEqual({ ok: false, error: 'header_mismatch' });
    db.getLastColumn = () => { throw new Error(testToken); };
    expect(get(1)).toEqual({ ok: false, error: 'operation_failed' });
  });

  it('アクセス記録のロック競合で読み込みを妨げず、他人のロックを解放しない', () => {
    const { gas, LockService, sheets } = runtime([dbRow()]);
    const lock = LockService.getScriptLock();
    lock.tryLock = () => false;
    const release = vi.spyOn(lock, 'releaseLock');
    expect(Object.keys(JSON.parse(gas.doGet()._text)[0])).toEqual(HEADERS);
    expect(sheets.アクセスログ).toBeUndefined();
    expect(release).not.toHaveBeenCalled();
  });

  it('外部 API の応答本文や例外をエラー・ログに出さない', () => {
    const service = runtime([dbRow({ 画像URL: '' })]);
    const { gas, UrlFetchApp } = service;
    for (const [code, value] of [[400, { details: testToken }], [200, testToken]]) {
      UrlFetchApp._addResponse(code, value);
      expect(() => gas.fetchJsonWithRetry_('https://example.org', {}, 0)).toThrow();
    }
    UrlFetchApp._addResponse(400, { details: testToken });
    expect(gas.fetchMtgCardDataJa().failed).toBe(1);
    expect(JSON.stringify(service.console.error.mock.calls)).not.toContain(testToken);
  });
});

describe('ローカル境界', () => {
  let root, out;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'otaku-safety-'));
    out = join(root, 'work');
    await mkdir(out);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it.each(['../video123', '--bad=12345', 'abcdefghij;', '一二三四五六七八九十零', 'abcdefghijk\n', 'short'])(
    '動画IDが不正ならツールも送信処理も呼ばない %j', async bad => {
      const run = vi.fn();
      await expect(prepare(bad, out, { run })).rejects.toThrow('動画ID');
      await expect(send('publish-draft', {}, { videoId: bad, confirm: true }, { fetchFn: run, env })).rejects.toThrow();
      expect(run).not.toHaveBeenCalled();
    });

  it('入力引数と外部応答に認証値が紛れても標準出力・エラーに残さない', async () => {
    vi.stubEnv('OTAKU_GAS_TOKEN', testToken);
    const feed = '<feed><entry><yt:videoId>' + id + '</yt:videoId><title>オタクカード ' + testToken +
      '</title><published>2024-01-01T00:00:00Z</published></entry></feed>';
    const fetchFn = vi.fn().mockResolvedValueOnce(new globalThis.Response(feed))
      .mockResolvedValueOnce(new globalThis.Response('[]'));
    vi.stubGlobal('fetch', fetchFn);
    const output = { log: vi.fn(), error: vi.fn() };
    try {
      expect(await runCli(['check', '--token=' + testToken], output)).toBe(1);
      expect(fetchFn).not.toHaveBeenCalled();
      expect(await runCli(['check', '--json'], output)).toBe(1);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(output.log).not.toHaveBeenCalled();
      expect(output.error).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(output.error.mock.calls)).not.toContain(testToken);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('認証値と一致する転送先・セルを外部へ渡さない', async () => {
    const fetchFn = vi.fn(async () => ({ status: 302, headers: {
      get: () => 'https://script.googleusercontent.com/macros/echo?value=' + testToken,
    } }));
    await expect(send('push-draft', { rows: [{ ...row, テーマ: testToken }] }, {}, { fetchFn, env }))
      .rejects.toThrow('送信項目');
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(send('push-draft', { rows: [row] }, {}, { fetchFn, env })).rejects.toThrow('再送せず');
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it('不正な引数、ファイルの JSON パースエラーで値を表示しない', async () => {
    const path = join(out, 'input.json');
    await writeFile(path, testToken);
    for (const args of [['push-draft', path, '--dry-run'], ['check', '--token=' + testToken]]) {
      const error = await main(args).catch(e => e);
      expect(error).toBeInstanceOf(Error);
      expect(error.message).not.toContain(testToken);
    }
  });

  it('親ディレクトリ参照、入力・出力のシンボリックリンクを拒否する', async () => {
    const outside = join(root, 'outside.json');
    await writeFile(outside, 'untouched');
    const input = join(out, 'input.json');
    await symlink(outside, input);
    await symlink(root, join(out, 'link'));
    await symlink(outside, join(out, 'report.md'));
    const run = vi.fn();
    await expect(prepare(id, out + '/../outside', { run })).rejects.toThrow();
    await expect(prepare(id, join(out, 'link', 'new'), { run })).rejects.toThrow();
    await expect(main(['push-draft', input, '--dry-run'])).rejects.toThrow();
    await expect(enrich({ video, cards: [card] }, out, lookup)).rejects.toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(await readFile(outside, 'utf8')).toBe('untouched');
  });

  it('確認レポートの手入力をリンクや埋め込み画像にしない', async () => {
    const evidence = '![外部](https://example.org/x) [偽](javascript:bad)';
    await enrich({ video, cards: [{ ...card, evidence }] }, out, lookup);
    const report = await readFile(join(out, 'report.md'), 'utf8');
    expect(report).not.toContain('![外部]');
    expect(report).not.toContain('[偽]');
    expect(report).toContain('[画像](' + fields.画像URL + ')');
  });

  it('ロックディレクトリ内の途中ファイルを明示しても送信できない', async () => {
    const stage = join(out, '.otaku-work.lock');
    await mkdir(stage);
    const staged = join(stage, 'enriched.json');
    await writeFile(staged, JSON.stringify({ rows: [row] }));
    await expect(main(['push-draft', staged, '--dry-run'])).rejects.toThrow('未完了');
    await expect(enrich({ video, cards: [card] }, stage, lookup)).rejects.toThrow();
  });

  it('引数終端と環境を分離し、取得時の署名付き URL を保存しない', async () => {
    const bin = join(root, 'test-tool.cjs');
    const source = [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      "if (process.env.OTAKU_GAS_TOKEN || process.argv.at(-2) !== '--' || !process.argv.includes('--ignore-config')) process.exit(2);",
      "fs.writeFileSync('video.info.json', JSON.stringify(" + JSON.stringify({
        ...info, url: 'unused', formats: [{ url: 'unused' }], thumbnail: info.thumbnail + '?sig=unused',
      }) + '));',
      "fs.writeFileSync('video.ja.json3', JSON.stringify(" + JSON.stringify(captions) + '));',
    ];
    await writeFile(bin, source.join('\n'), { mode: 0o700 });
    vi.stubEnv('OTAKU_YTDLP_BIN', bin);
    vi.stubEnv('OTAKU_GAS_TOKEN', testToken);
    await prepare(id, out, { skipVideo: true });
    const saved = await readFile(join(out, 'info.json'), 'utf8');
    expect(saved).not.toContain('unused');
    expect(JSON.parse(saved).id).toBe(id);
  });

  it('ツールのパスとエラー出力を呼び出し側に転送しない', async () => {
    vi.stubEnv('OTAKU_YTDLP_BIN', '../bin/ytdlp');
    await expect(prepare(id, out)).rejects.toThrow('絶対パス');
    const bin = join(root, 'bad-tool');
    await writeFile(bin, '#!/bin/sh\necho ' + testToken + ' >&2\nexit 1\n', { mode: 0o700 });
    vi.stubEnv('OTAKU_YTDLP_BIN', bin);
    const error = await prepare(id, out).catch(e => e);
    expect(error.message).toContain('外部ツール');
    expect(error.message).not.toContain(bin);
    expect(error.cause).toBeUndefined();
  });

  it.each(['file:///a', 'http://example.org', 'https://user@example.org', 'https://example.org\\@host', 'https://a\nb/'])(
    '不正な公開API指定で通信しない %j', async url => {
      const fetchFn = vi.fn();
      await expect(check(fetchFn, url)).rejects.toThrow();
      expect(fetchFn).not.toHaveBeenCalled();
    });

  it('シンボリックリンク経由の cwd でも docs/ や gas/ への出力を拒否する', async () => {
    const { outputDirectory } = await import('../scripts/otaku-automation/local-files.mjs');
    const target = join(root, 'repo-real');
    const link = join(root, 'repo-link');
    await mkdir(join(target, 'docs'), { recursive: true });
    await symlink(target, link);
    const prev = process.cwd();
    process.chdir(link);
    try {
      await expect(outputDirectory(join(target, 'docs', 'sub'))).rejects.toThrow('安全な作業用パス');
    } finally {
      process.chdir(prev);
    }
  });
});
