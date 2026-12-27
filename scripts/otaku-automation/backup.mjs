import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { HEADERS } from './schema.mjs';
import { checkedPath, outputDirectory, readJson } from './local-files.mjs';

const FORMAT = 'otaku-db-values-v1';
const invalid = () => new Error('29列のヘッダー順、行幅、セルの型を確認してください');
const digest = table => createHash('sha256').update(JSON.stringify(table)).digest('hex');
const validCell = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);

function tableFrom(source) {
  if (!Array.isArray(source) || source.length === 0) throw invalid();
  if (Array.isArray(source[0])) return source;
  // A saved public response may be truncated. Never treat it as a complete backup at the cap.
  if (source.length >= 3000) throw new Error('公開APIの3000行上限のため全件性を確認できません');
  const rows = source.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
    const keys = Object.keys(row);
    if (keys.length !== HEADERS.length || keys.some((key, i) => key !== HEADERS[i])) throw invalid();
    return HEADERS.map(key => row[key]);
  });
  return [[...HEADERS], ...rows];
}

function validTable(table) {
  if (!Array.isArray(table) || !table.length) return false;
  // Array.every skips holes. A missing cell must never become null on export.
  for (const row of table) {
    if (!Array.isArray(row) || row.length !== HEADERS.length) return false;
    for (let i = 0; i < row.length; i++) if (!validCell(row[i])) return false;
  }
  return HEADERS.every((header, i) => header === table[0][i]);
}

export function snapshot(source) {
  const table = tableFrom(source);
  if (!validTable(table)) throw invalid();
  const values = table.map(row => [...row]);
  return {
    format: FORMAT, createdAt: new Date().toISOString(), rows: values.length - 1,
    columns: HEADERS.length, sha256: digest(values), values,
  };
}

function verifiedValues(backup) {
  if (backup?.format !== FORMAT || typeof backup.createdAt !== 'string' ||
      !Number.isFinite(Date.parse(backup.createdAt)) || new Date(backup.createdAt).toISOString() !== backup.createdAt ||
      !validTable(backup.values) ||
      backup.columns !== HEADERS.length || backup.rows !== backup.values.length - 1 ||
      backup.sha256 !== digest(backup.values)) {
    throw new Error('スナップショットの形式、行数、列数またはチェックサムが一致しません');
  }
  return backup.values;
}

export function restoreCopy(backup) {
  return verifiedValues(backup).map(row => [...row]);
}

// Coordinates are positional: after a missing row, later cells may also differ.
// Neither an old nor a new cell value is included in the report.
export function compare(backup, source) {
  const expected = verifiedValues(backup);
  const actual = tableFrom(source);
  const locations = [];
  let changedCells = 0;
  for (let r = 0; r < Math.max(expected.length, actual.length); r++) {
    const left = expected[r] ?? [];
    const right = actual[r] ?? [];
    if (!Array.isArray(right)) throw invalid();
    for (let c = 0; c < Math.max(left.length, right.length); c++) {
      if (left[c] === right[c]) continue;
      changedCells++;
      if (locations.length < 20) locations.push({ row: r + 1, column: c + 1 });
    }
  }
  const valid = validTable(actual);
  return {
    matches: valid && changedCells === 0, valid, expectedRows: backup.rows,
    actualRows: actual.length - 1, changedCells, locations,
  };
}

async function saveCopy(output, data) {
  const target = checkedPath(output);
  if (basename(dirname(target)) !== '.otaku-backups' || !target.endsWith('.json')) {
    throw new Error('保存先は .otaku-backups 内の新規 JSON ファイルを指定してください');
  }
  const dir = await outputDirectory(dirname(target));
  const path = join(dir, basename(target));
  try {
    await writeFile(path, JSON.stringify(data) + '\n', { flag: 'wx', mode: 0o600 });
  } catch {
    throw new Error('新規保存に失敗しました。空き容量、権限、同名ファイルを確認してください');
  }
  return readJson(path);
}

export async function backupCommand([action, source, target, ...extra]) {
  if (!['snapshot', 'verify', 'restore-copy'].includes(action) || !source || !target || extra.length) {
    throw new Error('snapshot、verify、restore-copy のいずれかと2つのファイルを指定してください');
  }
  const input = await readJson(source);
  if (action === 'verify') return compare(input, await readJson(target));
  if (action === 'snapshot') {
    const saved = await saveCopy(target, snapshot(input));
    return compare(saved, input);
  }
  const restored = await saveCopy(target, restoreCopy(input));
  return compare(input, restored);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await backupCommand(process.argv.slice(2));
    console.log(JSON.stringify(report));
    if (!report.matches) process.exitCode = 1;
  } catch (error) {
    console.error(error.constructor === Error && !error.code ? error.message : 'ローカル検証に失敗しました');
    process.exitCode = 1;
  }
}
