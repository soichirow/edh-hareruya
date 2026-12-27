import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseCmc } from '../../docs/card-utils.js';
import { contentUrl, HEADERS, httpsUrl, validateId } from './schema.mjs';

export const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1l7GtlvAmCOXRlxjImbWvw';
const API = 'https://script.google.com/macros/s/AKfycbyB4dhlTnD6qjbiEszJ4r75hTHpKUSQ1Mxcqjy0mTZARxMMyzMwkAi5RkmAScV003dY8Q/exec?format=json&limit=3000';

export function jst(date) {
  return new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 19)
    .replaceAll('-', '/').replace('T', ' ');
}

function episodeNumber(title) {
  const match = title.normalize('NFKC').match(/オタクカード(?:紹介)?\s*(?:(SP)\s*[-‐‑–—−]?\s*)?[#第]?\s*(\d+)/i);
  if (!match || !Number.isSafeInteger(Number(match[2]))) return '';
  const number = Number(match[2]);
  return match[1] ? 'SP-' + String(number).padStart(2, '0') : number;
}

export function videoFields(title, id, date) {
  validateId(id);
  if (typeof title !== 'string' || !title.trim() || !Number.isFinite(date?.getTime?.())) {
    throw new Error('動画のタイトルまたは公開日が不正です');
  }
  return {
    title,
    publishedAtUtc: date.toISOString().replace('.000Z', 'Z'),
    publishedAtJst: jst(date),
    url: 'https://www.youtube.com/watch?v=' + id,
    episode: episodeNumber(title),
  };
}

function xmlText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#x[\da-fA-F]+|#\d+);/g,
    (_, key) => {
      if (entities[key]) return entities[key];
      const code = Number(key.slice(1).replace(/^x/, '0x'));
      if (!Number.isInteger(code) || (code < 32 && ![9, 10, 13].includes(code)) ||
          (code >= 0xd800 && code <= 0xdfff) || code === 0xfffe || code === 0xffff || code > 0x10ffff) {
        throw new Error('YouTube RSS の文字参照が不正です');
      }
      return String.fromCodePoint(code);
    });
}

export function parseFeed(xml) {
  if (typeof xml !== 'string' || xml.length > 5000000) throw new Error('YouTube RSS の形式が不正です');
  // Do not interpret example markup in comments or CDATA as an actual entry.
  const source = xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, text) =>
    (text ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;'));
  if (!/^\s*(?:<\?xml[^<>]*\?>\s*)?<feed\b[^<>]*>[\s\S]*<\/feed>\s*$/.test(source) ||
      /<!|<[^<>]*</.test(source)) throw new Error('YouTube RSS の形式が不正です');
  const videos = new Map();
  const entries = source.split(/<entry\b[^>]*>/);
  if (entries.shift().includes('</entry>')) throw new Error('YouTube RSS の形式が不正です');
  for (const part of entries) {
    const [entry, tail, extra] = part.split('</entry>');
    if (tail === undefined || extra !== undefined) throw new Error('YouTube RSS が途中で切れています');
    const rawTitle = entry.match(/<title\b[^>]*>([\s\S]*?)<\/title>/)?.[1]?.trim();
    if (!rawTitle) throw new Error('YouTube RSS のタイトルが不正です');
    const title = xmlText(rawTitle);
    if (/<yt:liveBroadcastContent>\s*(?:live|upcoming)\s*<|<yt:privacyStatus>\s*(?:private|unlisted)\s*</.test(entry)) continue;
    if (!title.normalize('NFKC').includes('オタクカード')) continue;
    const id = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1].trim();
    const date = new Date(entry.match(/<published>([^<]+)<\/published>/)?.[1]);
    if (!id || !Number.isFinite(date.getTime())) throw new Error('RSS の動画IDまたは公開日を確認してください');
    videos.set(id, { id, ...videoFields(title, id, date) });
  }
  return [...videos.values()];
}

const blank = value => !String(value ?? '').trim();
const missingText = value => typeof value !== 'string' || !value.trim();

const slotFields = HEADERS.slice(9).filter(key => key !== '紹介カード');
function isEmptySlot(row) {
  return slotFields.every(key => row[key] === undefined || row[key] === null || row[key] === '' || (key === '今のうちだぞ' && row[key] === false));
}

export function compareVideos(videos, rows) {
  if (Array.isArray(rows) && rows.length >= 3000) throw new Error('公開APIが3000行上限に達したため全件の判定ができません');
  if (!Array.isArray(rows)) throw new Error('公開APIの列を確認してください');
  const groups = new Map();
  const incompleteRows = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || !Object.hasOwn(row, 'ID') || !Object.hasOwn(row, '紹介カード')) {
      throw new Error('公開APIの列を確認してください');
    }
    const id = String(row.ID ?? '').trim();
    const empty = blank(row.紹介カード);
    if (!id && empty && blank(row.動画タイトル) && isEmptySlot(row)) continue;
    if (!id) throw new Error('公開APIに動画IDのない行があります');
    if (!groups.has(id)) groups.set(id, { first: row, rowCount: 0, unentered: true });
    const group = groups.get(id);
    group.rowCount++;
    group.unentered &&= empty && isEmptySlot(row);
    if (empty) continue;
    const missingFields = [];
    if (missingText(row.画像URL)) missingFields.push('画像URL');
    if (!Number.isFinite(parseCmc(row.CMC))) missingFields.push('CMC');
    if (missingText(row['カード名 (英語)'])) missingFields.push('カード名 (英語)');
    if (missingFields.length) incompleteRows.push({
      episode: row.話数 ?? '', videoId: id, order: row.紹介順 ?? '',
      presenter: row.プレゼンター ?? '', cardName: row.紹介カード, missingFields,
    });
  }
  const unenteredVideos = [];
  for (const [id, { first, rowCount, unentered }] of groups) {
    if (unentered) unenteredVideos.push({ id, title: first.動画タイトル ?? '', episode: first.話数 ?? '', rowCount });
  }
  return { newVideos: videos.filter(video => !groups.has(video.id)), unenteredVideos, incompleteRows };
}

async function fetchFeed(fetchFn, wait) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetchFn(FEED, { redirect: 'error', signal: globalThis.AbortSignal.timeout(30000) });
      if (response.ok) return await response.text();
    } catch {
      if (attempt === 2) throw new Error('YouTube RSS の取得に失敗しました');
    }
    if (response && !response.ok && (attempt === 2 || response.status < 500)) {
      throw new Error('YouTube RSS HTTP ' + (Number.isInteger(response.status) ? response.status : 'error'));
    }
    await wait(250 * 2 ** attempt);
  }
}

export async function check(fetchFn = fetch, api = process.env.OTAKU_API_URL || API, wait = sleep) {
  const target = httpsUrl(api);
  const videos = parseFeed(await fetchFeed(fetchFn, wait));
  // GAS records GET access. Never send a second request on an ambiguous result.
  const signal = globalThis.AbortSignal.timeout(30000);
  let rows;
  try {
    let database = await fetchFn(api, { signal, redirect: 'manual' });
    if ([302, 303].includes(database.status) && target.origin === 'https://script.google.com') {
      database = await fetchFn(contentUrl(database.headers.get('location')), { signal, redirect: 'error' });
    }
    if (!database.ok) throw new Error();
    rows = await database.json();
  } catch {
    throw new Error('公開APIの取得に失敗しました。応答と取得範囲を確認してください');
  }
  if (Array.isArray(rows) && rows.length >= 3000) throw new Error('公開APIが3000行上限に達したため全件の判定ができません');
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' ||
      Object.keys(row).length !== HEADERS.length || HEADERS.some(key => !Object.hasOwn(row, key)) ||
      Object.values(row).some(value => value !== null && typeof value !== 'string' && typeof value !== 'boolean' && !Number.isFinite(value)))) {
    throw new Error('公開APIの29列を確認してください');
  }
  return compareVideos(videos, rows);
}
