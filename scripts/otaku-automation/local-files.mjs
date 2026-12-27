import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { tmpdir } from 'node:os';
import process from 'node:process';

const invalidPath = () => new Error('安全な作業用パスを指定してください');
const reserved = /^(?:\.git|\.env(?:\..*)?|\.dev\.vars(?:\..*)?|\.clasp(?:rc)?\.json|\.npmrc|\.netrc|\.ssh|\.config|token(?:\..*)?|(?:credentials?|client_secret|cookies?|service[-_]account).*|.*\.(?:pem|key|p12|pfx))$/i;

export function checkedPath(value) {
  if (typeof value !== 'string' || !value.trim() || /[\p{Cc}\\]/u.test(value) ||
      value.split('/').some(part => part === '..' || reserved.test(part))) throw invalidPath();
  return resolve(value);
}

export async function fileInfo(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || (!info.isDirectory() && (!info.isFile() || info.nlink !== 1))) throw invalidPath();
    return info;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw invalidPath();
  }
}

// Check each component before creating a directory, including user-supplied absolute paths.
export async function directory(value, create = true) {
  const path = checkedPath(value);
  const temp = resolve(tmpdir());
  const root = path.startsWith(temp + sep) ? temp : parse(path).root;
  let current = await realpath(root);
  for (const part of relative(root, path).split(sep).filter(Boolean)) {
    current = join(current, part);
    let info = await fileInfo(current);
    if (!info && create) {
      try { await mkdir(current, { mode: 0o700 }); } catch (error) {
        if (error.code !== 'EEXIST') throw invalidPath();
      }
      info = await fileInfo(current);
    }
    if (!info?.isDirectory()) throw invalidPath();
  }
  return current;
}

const lockName = '.otaku-work.lock';
const inStage = path => path.toLowerCase().split(sep).includes(lockName);
const project = fileURLToPath(new URL('../../', import.meta.url));

export async function outputDirectory(value) {
  const path = checkedPath(value);
  if (path === parse(path).root || inStage(path)) throw invalidPath();
  // The default macOS filesystem is case-insensitive and may normalize kana.
  const canonical = p => p.normalize('NFC').toLowerCase();
  const bases = [process.cwd(), project];
  const resolvedBases = [];
  for (const base of bases) {
    const resolvedBase = await realpath(base).catch(() => base);
    resolvedBases.push(resolvedBase);
    for (const root of new Set([base, resolvedBase])) {
      const local = relative(canonical(root), canonical(path));
      if (!local || /^(?:docs|gas)(?:\/|$)/.test(local)) throw invalidPath();
    }
  }
  const realDir = await directory(path);
  for (const resolvedBase of resolvedBases) {
    const local = relative(canonical(resolvedBase), canonical(realDir));
    if (!local || /^(?:docs|gas)(?:\/|$)/.test(local)) throw invalidPath();
  }
  return realDir;
}

const marker = (dir, kind) => join(dir, '.otaku-' + kind + '-incomplete');

// A process killed while writing leaves the private work directory in place.
// Never steal another process's lock or accept old output after an interrupted run.
export async function withWorkspace(out, operation) {
  const dir = await outputDirectory(out);
  const stage = join(dir, lockName);
  try {
    await mkdir(stage, { mode: 0o700 });
  } catch {
    throw new Error('同じ保存先で処理中か、中断した作業が残っています');
  }
  try {
    return await operation(dir, stage);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function markIncomplete(dir, kind) {
  const path = marker(dir, kind);
  const info = await fileInfo(path);
  if (info && !info.isFile()) throw invalidPath();
  if (!info) await writeFile(path, '', { flag: 'wx', mode: 0o600 });
}

export async function complete(dir, kind) {
  await unlink(marker(dir, kind));
}

export async function checkPrepared(dir) {
  if (await fileInfo(marker(dir, 'prepare'))) throw new Error('prepare が未完了です。素材を再確認してください');
}

export async function readArtifact(value) {
  const dir = dirname(checkedPath(value));
  if (inStage(dir)) throw new Error('作業が未完了です');
  await directory(dir, false);
  const verify = async () => {
    if (await fileInfo(join(dir, lockName)) || await fileInfo(marker(dir, 'enrich'))) {
      throw new Error('作業が未完了です。enrich の完了後に確認してください');
    }
    await checkPrepared(dir);
  };
  await verify();
  const unmodified = await guardOutputs(dir, [basename(value)]);
  const data = await readJson(value);
  await unmodified();
  await verify();
  return data;
}

export async function readJson(value) {
  const path = checkedPath(value);
  await directory(dirname(path), false);
  if (!(await fileInfo(path))?.isFile()) throw new Error('入力ファイルがありません');
  let file;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const info = await file.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size > 64 * 1024 * 1024) throw invalidPath();
    const data = JSON.parse((await file.readFile('utf8')).replace(/^\uFEFF/, ''));
    if (!data || typeof data !== 'object') throw invalidPath();
    return data;
  } catch {
    throw new Error('入力ファイルの種類、サイズ、JSON 形式を確認してください');
  } finally {
    await file?.close();
  }
}

export async function checkOutputs(out, names) {
  const versions = [];
  for (const name of names) {
    const info = await fileInfo(join(out, name));
    if (info && !info.isFile()) throw invalidPath();
    versions.push(info && [name, info.dev, info.ino, info.size, info.ctimeMs, info.mtimeMs]);
  }
  return JSON.stringify(versions);
}

export async function guardOutputs(out, names) {
  const before = await checkOutputs(out, names);
  return async () => {
    if (await checkOutputs(out, names) !== before) throw new Error('作業中に保存先のファイルが変更されました');
  };
}
