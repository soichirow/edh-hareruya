import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { backupCommand, compare, restoreCopy, snapshot } from '../scripts/otaku-automation/backup.mjs';
import { HEADERS } from '../scripts/otaku-automation/schema.mjs';
import { dbRow, emptyRow, runtime, secondId, testToken } from './automation-fixtures.js';

function original() {
  return [[...HEADERS], dbRow({ テーマ: '改行\nと記号, "引用"', 今のうちだぞ: true }), emptyRow(2),
    dbRow({ 紹介順: 3, CMC: 1.5, '上位互換？': false }), emptyRow(4),
    dbRow({ ID: secondId, 話数: 'SP-02', 紹介順: 1, Power: '0', テーマ: testToken })];
}

const failures = [
  ['列ずれ', table => { for (const row of table) [row[1], row[11]] = [row[11], row[1]]; }, false],
  ['旧28列', table => { for (const row of table) { row.pop(); [row[26], row[27]] = [row[27], row[26]]; } }, false],
  ['1行欠損', table => table.splice(3, 1), true],
  ['一部セル上書き', table => { table[1][11] = '別カード'; table[5][15] = '変更済み'; }, true],
  ['空枠破壊', table => { table[2][9] = true; table[2][11] = '誤入力'; table[4][8] = 1; }, true],
  ['0・false の型違い', table => { table[1][28] = '0'; table[2][9] = 'false'; }, true],
  ['行末の欠損', table => table.at(-1).pop(), false],
  ['余分な列', table => { for (const row of table) row.push(''); }, false],
  ['複合障害', table => { for (const i of [3, 4, 0, 1, 2]) failures[i][1](table); }, false],
];

describe('データベースの復旧訓練', () => {
  it.each(failures)('%sを検知し、コピーで29列・全セル・型を完全復元する', (_, damage, valid) => {
    const expected = original();
    const { db } = runtime(expected.slice(1).map(row => [...row]));
    const before = db.getDataRange().getValues();
    const backup = snapshot(before);
    const stored = JSON.parse(JSON.stringify(backup));
    damage(db._data);
    const broken = db.getDataRange().getValues();
    expect(broken).not.toEqual(expected);
    const diff = compare(stored, broken);
    expect(diff.valid).toBe(valid);
    expect(diff.matches).toBe(false);
    expect(diff.changedCells).toBeGreaterThan(0);
    expect(diff.locations.length).toBeGreaterThan(0);
    expect(JSON.stringify(diff)).not.toContain(testToken);
    expect(stored.values).toEqual(expected);
    if (!valid) expect(() => snapshot(broken)).toThrow('29列');

    const restored = restoreCopy(stored);
    db.clearContents();
    db.getRange(1, 1, restored.length, HEADERS.length).setValues(restored);
    const actual = db.getDataRange().getValues();
    expect(actual).toStrictEqual(expected);
    expect(actual.every(row => row.length === 29)).toBe(true);
    expect(actual.flat()).toHaveLength(174);
    expect(compare(stored, actual)).toEqual({
      matches: true, valid: true, expectedRows: 5, actualRows: 5, changedCells: 0, locations: [],
    });
    actual[1][11] = '独立したコピー';
    expect(stored.values).toEqual(expected);
  });

  it.each(['セル', 'ハッシュ', '行数', '列数', '形式'])('スナップショット自体の破損を拒否する（%s）', field => {
    const backup = snapshot(original());
    if (field === 'セル') backup.values[2][11] = '上書き';
    if (field === 'ハッシュ') backup.sha256 = 'invalid';
    if (field === '行数') backup.rows--;
    if (field === '列数') backup.columns--;
    if (field === '形式') backup.format = 'legacy';
    expect(() => restoreCopy(backup)).toThrow('スナップショット');
    expect(() => compare(backup, original())).toThrow('スナップショット');
  });

  it('保存済みの API 用 JSON を29列に戻せるが、列順の変更や上限到達は拒否する', () => {
    const table = original();
    const { gas } = runtime(table.slice(1));
    const data = JSON.parse(gas.fetchDatabaseJson(3000));
    expect(snapshot(data).values).toEqual(table);
    expect(() => snapshot(Array(3000).fill(data[0]))).toThrow('3000');
    expect(() => snapshot([Object.fromEntries(Object.entries(data[0]).reverse())])).toThrow('29列');
    expect(() => snapshot([])).toThrow();
    table[1][24] = ['G'];
    expect(() => snapshot(table)).toThrow();
  });
});

describe('復旧コマンドのローカル実行', () => {
  let dir, source, saved, output;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'otaku-drill-'));
    source = join(dir, 'copy.json');
    saved = join(dir, '.otaku-backups', 'before.json');
    output = join(dir, '.otaku-backups', 'restored.json');
    await writeFile(source, JSON.stringify(original()));
  });
  afterEach(async () => rm(dir, { recursive: true, force: true }));

  it('取得→複合破壊→差分検出→別名復元→検証を実コマンドで行い、元のコピーを保存する', async () => {
    const run = (...args) => JSON.parse(execFileSync(process.execPath,
      ['scripts/otaku-automation/backup.mjs', ...args], { encoding: 'utf8', stdio: 'pipe', timeout: 10000 }));
    expect(run('snapshot', source, saved).matches).toBe(true);
    expect((await stat(saved)).mode & 0o777).toBe(0o600);
    const damaged = original();
    failures.at(-1)[1](damaged);
    await writeFile(source, JSON.stringify(damaged));
    let result;
    try { run('verify', saved, source); } catch (error) {
      expect(error.status).toBe(1);
      expect(error.stdout).not.toContain(testToken);
      result = JSON.parse(error.stdout);
    }
    expect(result).toMatchObject({ matches: false, valid: false, expectedRows: 5, actualRows: 4 });
    expect(run('restore-copy', saved, output).matches).toBe(true);
    expect(run('verify', saved, output).changedCells).toBe(0);
    expect(JSON.parse(await readFile(output, 'utf8'))).toEqual(original());
    expect(JSON.parse(await readFile(source, 'utf8'))).toEqual(damaged);
  });

  it('同名ファイルを上書きせず、公開場所への復元や破損コピーの昇格を拒否する', async () => {
    await backupCommand(['snapshot', source, saved]);
    const before = await readFile(saved, 'utf8');
    await expect(backupCommand(['snapshot', source, saved])).rejects.toThrow('新規保存');
    await expect(backupCommand(['restore-copy', saved, saved])).rejects.toThrow('新規保存');
    await expect(backupCommand(['restore-copy', saved, source])).rejects.toThrow('.otaku-backups');
    expect(await readFile(saved, 'utf8')).toBe(before);
    await writeFile(saved, before.replace(testToken, '破損'));
    await expect(backupCommand(['restore-copy', saved, output])).rejects.toThrow('チェックサム');
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
  });
});
