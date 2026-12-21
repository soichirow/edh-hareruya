import process from 'node:process';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MAIN_PRESENTERS } from '../../docs/card-utils.js';
import { videoFields } from './rss.mjs';

const BIN = '/Users/cardm/Documents/ChatGPT/移行用/.tools/video-env/bin/';
const execute = promisify(execFile);
const pad = n => String(n).padStart(2, '0');
const mmss = seconds => pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60);

export function metadata(info) {
  const seconds = Math.floor(info.duration);
  const timestamp = info.timestamp ?? info.release_timestamp;
  if (!info.title || !info.id || !Number.isFinite(timestamp) || !(seconds > 0 && Number.isFinite(seconds))) {
    throw new Error('動画のタイトル、ID、公開時刻または再生時間が不明です');
  }
  return {
    ...videoFields(info.title, info.id, new Date(timestamp * 1000)),
    videoId: info.id,
    thumbnailUrl: info.thumbnail || 'https://i.ytimg.com/vi/' + info.id + '/hqdefault.jpg',
    duration: pad(Math.floor(seconds / 3600)) + ':' + mmss(seconds % 3600),
  };
}

export function captions(json) {
  const lines = [];
  for (const { tStartMs, segs } of json.events ?? []) {
    if (!Number.isFinite(tStartMs) || tStartMs < 0 || !segs?.length) continue;
    const text = segs.map(seg => seg.utf8 ?? '').join('').replace(/\s+/g, ' ').trim();
    if (text) lines.push({ seconds: Math.floor(tStartMs / 1000), text });
  }
  if (!lines.length) throw new Error('日本語字幕に発話がありません');
  return lines;
}

export function parseTimes(value) {
  if (value === undefined) return [];
  return value.split(',').map(time => {
    if (!/^\d+:[0-5]\d$/.test(time)) throw new Error('--timestamps は 00:52,04:38 の形式で指定してください');
    const [minutes, seconds] = time.split(':').map(Number);
    return minutes * 60 + seconds;
  });
}

export function frameTimes(lines, duration, extra = []) {
  if (extra.some(t => t >= duration)) throw new Error('指定時刻が動画の範囲外です');
  const candidates = [];
  const presenters = [...MAIN_PRESENTERS];
  for (const { seconds, text } of lines) {
    const normalized = text.normalize('NFKC');
    if (/紹介するのは|こちら|続いて|[1-4一二三四]枚目/.test(normalized) ||
        presenters.some(name => normalized.includes(name))) {
      if (seconds < duration) candidates.push(Math.min(seconds + 2, duration - 1));
    }
  }
  // Reserve coverage across the video even when cues cluster near the start.
  const selected = [];
  function add(time) {
    if (selected.length < 16 && selected.every(t => Math.abs(t - time) > 25)) selected.push(time);
  }
  const samples = Array.from({ length: 16 }, (_, i) => Math.floor((i + 0.5) * duration / 16));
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

async function runTool(bin, args, cwd) {
  try {
    await execute(bin, args, { cwd, timeout: 900000, maxBuffer: 4 * 1024 * 1024 });
  } catch (error) {
    throw new Error('外部ツールの実行に失敗しました ' + bin + ' (' + error.code + ')', { cause: error });
  }
}

export async function prepare(videoId, out, { timestamps, skipVideo = false, run = runTool } = {}) {
  if (!/^[\w-]{11}$/.test(videoId)) throw new Error('YouTube 動画IDを指定してください');
  const extra = parseTimes(timestamps);
  if (skipVideo && extra.length) throw new Error('--skip-video と --timestamps は併用できません');
  const ytdlp = process.env.OTAKU_YTDLP_BIN || BIN + 'yt-dlp';
  const ffmpeg = process.env.OTAKU_FFMPEG_BIN || BIN + 'ffmpeg';
  await mkdir(out, { recursive: true });
  const existing = await readdir(out);
  const read = async name => JSON.parse(await readFile(join(out, name), 'utf8'));
  const url = 'https://www.youtube.com/watch?v=' + videoId;
  const args = ['--ignore-config', '--no-playlist', '--no-progress', '-o', 'video.%(ext)s'];
  if (existing.includes('info.json')) {
    if ((await read('info.json')).id !== videoId) throw new Error('別の動画の保存先です');
  } else {
    if (existing.length) throw new Error('空の保存先を指定してください');
    await run(ytdlp, [...args, '--skip-download', '--write-info-json', '--write-auto-subs',
      '--sub-langs', 'ja', '--sub-format', 'json3', url], out);
    if (!(await readdir(out)).includes('video.ja.json3')) throw new Error('日本語自動字幕が取得できません');
    await rename(join(out, 'video.ja.json3'), join(out, 'ja.json3'));
    await rename(join(out, 'video.info.json'), join(out, 'info.json'));
  }
  const info = await read('info.json');
  if (info.id !== videoId) throw new Error('取得した動画IDが一致しません');
  const meta = metadata(info);
  const lines = captions(await read('ja.json3'));
  const times = skipVideo ? [] : frameTimes(lines, Math.floor(info.duration), extra);
  await writeFile(join(out, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  await writeFile(join(out, 'transcript.txt'), lines.map(line => '[' + mmss(line.seconds) + '] ' + line.text + '\n').join(''));
  const frames = [];
  if (!skipVideo) {
    if (!existing.includes('video.mp4')) {
      await run(ytdlp, [...args, '-f', '18/best[height<=360]/worst[ext=mp4]',
        '--ffmpeg-location', ffmpeg, '--remux-video', 'mp4', url], out);
    }
    if (!(await stat(join(out, 'video.mp4'))).size) throw new Error('動画ファイルが空です');
    await mkdir(join(out, 'frames'), { recursive: true });
    for (const time of times) {
      const file = 'frames/frame_' + mmss(time).replace(':', '-') + '.jpg';
      await run(ffmpeg, ['-nostdin', '-loglevel', 'error', '-y', '-ss', String(time), '-i', 'video.mp4',
        '-frames:v', '1', '-q:v', '2', '-abort_on', 'empty_output', file], out);
      if (!(await stat(join(out, file))).size) throw new Error('画像を取得できません ' + file);
      frames.push(file);
    }
  }
  return { out, meta, transcriptLines: lines.length, frames };
}
