import process from 'node:process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { checkOutputs, complete, fileInfo, guardOutputs, markIncomplete, readJson, withWorkspace } from './local-files.mjs';
import { httpsUrl, validateId } from './schema.mjs';
import { join } from 'node:path';
import { MAIN_PRESENTERS } from '../../docs/card-utils.js';
import { videoFields } from './rss.mjs';

const BIN = join(homedir(), 'Documents/ChatGPT/移行用/.tools/video-env/bin');
const execute = promisify(execFile);
const MAX_FRAMES = 16;
const MIN_FRAME_GAP_SECONDS = 25;
const pad = n => String(n).padStart(2, '0');
const mmss = seconds => pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);

export function metadata(info) {
  validateId(info?.id);
  if ((info.availability !== undefined && info.availability !== null && info.availability !== 'public') ||
      info.is_live || info.is_upcoming || info.is_private ||
      (info.live_status !== undefined && info.live_status !== null && !['not_live', 'was_live'].includes(info.live_status))) {
    throw new Error('公開済みの通常動画または配信終了後の動画を指定してください');
  }
  const seconds = Math.floor(info.duration);
  const timestamp = info.timestamp ?? info.release_timestamp;
  if (typeof info.title !== 'string' || !info.title.trim() || !Number.isFinite(timestamp) ||
      !Number.isFinite(new Date(timestamp * 1000).getTime()) ||
      !Number.isFinite(info.duration) || !Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new Error('動画のタイトル、ID、公開時刻または再生時間が不明です');
  }
  const thumbnail = httpsUrl(info.thumbnail || 'https://i.ytimg.com/vi/' + info.id + '/hqdefault.jpg');
  thumbnail.search = '';
  thumbnail.hash = '';
  return {
    ...videoFields(info.title, info.id, new Date(timestamp * 1000)),
    videoId: info.id,
    thumbnailUrl: thumbnail.href,
    duration: pad(Math.floor(seconds / 3600)) + ':' + mmss(seconds % 3600),
  };
}

export function captions(json, duration = Infinity) {
  if (!Array.isArray(json?.events)) throw new Error('字幕ファイルの形式が不正です');
  const lines = [];
  const seen = new Set();
  for (const event of json.events) {
    const { tStartMs, segs } = event ?? {};
    if (!Number.isSafeInteger(tStartMs) || tStartMs < 0 || tStartMs >= duration * 1000 || !segs?.length) continue;
    if (!Array.isArray(segs) || segs.some(seg => typeof seg?.utf8 !== 'string')) throw new Error('字幕の形式が不正です');
    const text = segs.map(seg => seg.utf8).join('').replace(/[\s\p{Cc}\u200b]+/gu, ' ').trim();
    const key = tStartMs + ':' + text;
    if (!text || seen.has(key)) continue;
    seen.add(key);
    lines.push({ tStartMs, text });
  }
  if (!lines.length) throw new Error('日本語字幕に発話がありません');
  return lines.sort((a, b) => a.tStartMs - b.tStartMs)
    .map(({ tStartMs, text }) => ({ seconds: Math.floor(tStartMs / 1000), text }));
}

export function parseTimes(value) {
  if (value === undefined) return [];
  if (typeof value !== 'string') throw new Error('指定時刻が不正です');
  const times = value.normalize('NFKC').split(',').map(raw => {
    const time = raw.trim();
    if (!/^\d+:[0-5]\d$/.test(time)) throw new Error('--timestamps は 00:52,04:38 の形式で指定してください');
    const [minutes, seconds] = time.split(':').map(Number);
    const total = minutes * 60 + seconds;
    if (!Number.isSafeInteger(total)) throw new Error('指定時刻が不正です');
    return total;
  });
  return [...new Set(times)];
}

export function frameTimes(lines, duration, extra = []) {
  if (!Number.isSafeInteger(duration) || duration < 1) throw new Error('動画の再生時間が不正です');
  if (extra.some(t => !Number.isSafeInteger(t) || t < 0 || t >= duration)) throw new Error('指定時刻が動画の範囲外です');
  const candidates = [];
  const presenters = [...MAIN_PRESENTERS];
  for (const { seconds, text } of lines) {
    if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds >= duration) continue;
    const normalized = text.normalize('NFKC');
    if (/紹介するのは|こちら|続いて|[1-4一二三四]枚目/.test(normalized) ||
        presenters.some(name => normalized.includes(name))) {
      candidates.push(Math.min(seconds + 2, duration - 1));
    }
  }
  // Reserve coverage across the video even when cues cluster near the start.
  const selected = [];
  function add(time) {
    if (selected.length < MAX_FRAMES && selected.every(t => Math.abs(t - time) > MIN_FRAME_GAP_SECONDS)) selected.push(time);
  }
  const samples = Array.from({ length: MAX_FRAMES }, (_, i) => Math.floor((i + 0.5) * duration / MAX_FRAMES));
  for (let quarter = 0; quarter < 4; quarter++) {
    const start = duration * quarter / 4;
    const end = duration * (quarter + 1) / 4;
    const before = selected.length;
    for (const time of candidates) {
      if (time >= start && time < end) add(time);
      if (selected.length - before === 3) break;
    }
    add(samples[quarter * 4 + 1]);
  }
  candidates.forEach(add);
  samples.forEach(add);
  return [...new Set([...selected, ...extra])].sort((a, b) => a - b);
}

function toolPath(value, name) {
  const path = value || join(BIN, name);
  if ((!path.startsWith('/') && !/^[\w][\w.-]*$/.test(path)) ||
      path.split('/').includes('..') || /[\p{Cc}]/u.test(path)) {
    throw new Error('外部ツールは実行ファイル名または絶対パスで指定してください');
  }
  return path;
}

async function runTool(bin, args, cwd) {
  const env = Object.fromEntries(['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR']
    .filter(key => process.env[key]).map(key => [key, process.env[key]]));
  try {
    await execute(bin, args, { cwd, env, shell: false, timeout: 900000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    // eslint-disable-next-line preserve-caught-error -- child errors include arguments, stdout and stderr
    throw new Error(error.killed ? '外部ツールがタイムアウトしました' : '外部ツールの実行に失敗しました');
  }
}

async function requireOutput(path) {
  const info = await fileInfo(path);
  if (!info?.isFile() || !info.size) throw new Error('動画または画像ファイルがありません');
}

async function checkFrames(dir) {
  const frames = join(dir, 'frames');
  const info = await fileInfo(frames);
  if (!info) return false;
  if (!info.isDirectory()) throw new Error('frames の保存先が不正です');
  const names = (await readdir(frames)).sort();
  if (names.some(name => !/^frame_\d{2,}-[0-5]\d\.jpg$/.test(name))) {
    throw new Error('frames 内に管理対象外のファイルがあります');
  }
  return { names, version: await checkOutputs(frames, names) };
}

async function replaceFrames(dir, stage, previous, skipVideo) {
  const frames = join(dir, 'frames');
  const saved = join(dir, '.otaku-previous-frames');
  if (await fileInfo(saved)) throw new Error('前回の画像の退避先を確認してください');
  if (previous) await rename(frames, saved);
  try {
    if (!skipVideo) await rename(join(stage, 'frames'), frames);
  } catch (error) {
    if (previous && !await fileInfo(frames)) await rename(saved, frames);
    throw error;
  }
  if (previous) {
    // The old directory is outside the disposable stage. Never remove unknown files.
    if (await checkOutputs(saved, previous.names) !== previous.version) throw new Error('画像が変更されました');
    for (const name of previous.names) await unlink(join(saved, name));
    await rmdir(saved);
  }
}

export async function prepare(videoId, out, { timestamps, skipVideo = false, run = runTool } = {}) {
  validateId(videoId);
  const extra = parseTimes(timestamps);
  if (skipVideo && extra.length) throw new Error('--skip-video と --timestamps は併用できません');
  const ytdlp = toolPath(process.env.OTAKU_YTDLP_BIN, 'yt-dlp');
  const ffmpeg = toolPath(process.env.OTAKU_FFMPEG_BIN, 'ffmpeg');
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  const args = ['--ignore-config', '--no-playlist', '--no-progress', '--no-cache-dir', '-o', 'video.%(ext)s'];
  return withWorkspace(out, async (dir, stage) => {
    const existing = await readdir(dir);
    const cached = existing.includes('info.json');
    const managed = cached || existing.includes('meta.json');
    if (!managed && existing.some(name => !['.otaku-work.lock', '.otaku-prepare-incomplete'].includes(name))) {
      throw new Error('空の保存先を指定してください');
    }
    // A damaged cache must invalidate any deliverables from the previous run.
    await markIncomplete(dir, 'prepare');
    if (existing.some(name => ['enriched.json', 'repairs.json'].includes(name))) await markIncomplete(dir, 'enrich');
    if (!cached && managed) throw new Error('取得済みの情報がありません。別の空の保存先を指定してください');
    const verify = await guardOutputs(dir, ['info.json', 'ja.json3', 'meta.json', 'transcript.txt', 'video.mp4']);
    const previousFrames = await checkFrames(dir);
    let info;
    if (cached) {
      info = await readJson(join(dir, 'info.json'));
      if (info.id !== videoId) throw new Error('別の動画の保存先です');
    }
    const refresh = !cached || !existing.includes('ja.json3');
    if (refresh) {
      await run(ytdlp, [...args, '--skip-download', '--write-info-json', '--write-auto-subs',
        '--sub-langs', 'ja', '--sub-format', 'json3', '--', url], stage);
      info = await readJson(join(stage, 'video.info.json'));
      if (info.id !== videoId) throw new Error('取得した動画IDが一致しません');
      if (!(await fileInfo(join(stage, 'video.ja.json3')))?.isFile()) throw new Error('日本語自動字幕が取得できません');
    }
    const meta = metadata(info);
    const subtitlePath = refresh ? join(stage, 'video.ja.json3') : join(dir, 'ja.json3');
    const lines = captions(await readJson(subtitlePath), info.duration);
    const times = skipVideo ? [] : frameTimes(lines, Math.floor(info.duration), extra);
    const save = (file, text) => writeFile(join(stage, file), text, { flag: 'wx', mode: 0o600 });
    if (refresh) {
      // Raw yt-dlp info may contain signed download URLs. Never publish it as info.json.
      const summary = {
        id: info.id, title: info.title, duration: info.duration, thumbnail: meta.thumbnailUrl,
        timestamp: info.timestamp ?? info.release_timestamp, live_status: info.live_status, availability: info.availability,
      };
      await save('info.json', JSON.stringify(summary) + '\n');
    }
    await save('meta.json', JSON.stringify(meta, null, 2) + '\n');
    await save('transcript.txt', lines.map(line => '[' + mmss(line.seconds) + '] ' + line.text + '\n').join(''));
    const frames = [];
    const download = !skipVideo && !existing.includes('video.mp4');
    if (!skipVideo) {
      if (download) {
        await run(ytdlp, [...args, '-f', '18/best[height<=360]/worst[ext=mp4]',
          '--ffmpeg-location', ffmpeg, '--remux-video', 'mp4', '--', url], stage);
      }
      const video = download ? 'video.mp4' : join(dir, 'video.mp4');
      await requireOutput(download ? join(stage, video) : video);
      await mkdir(join(stage, 'frames'), { mode: 0o700 });
      for (const time of times) {
        const file = 'frames/frame_' + mmss(time).replace(':', '-') + '.jpg';
        await run(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', '-ss', String(time),
          '-protocol_whitelist', 'file', '-f', 'mov', '-i', video,
          '-frames:v', '1', '-q:v', '2', '-abort_on', 'empty_output', file], stage);
        await requireOutput(join(stage, file));
        frames.push(file);
      }
    }
    await verify();
    if ((await checkFrames(dir))?.version !== previousFrames?.version) throw new Error('作業中に画像が変更されました');
    const publish = (name, target = name) => rename(join(stage, name), join(dir, target));
    if (refresh) {
      await publish('info.json');
      await publish('video.ja.json3', 'ja.json3');
    }
    if (download) await publish('video.mp4');
    await publish('meta.json');
    await publish('transcript.txt');
    await replaceFrames(dir, stage, previousFrames, skipVideo);
    await complete(dir, 'prepare');
    return { out, meta, transcriptLines: lines.length, frames };
  });
}
