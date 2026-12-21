import process from 'node:process';

export const FEED = 'https://www.youtube.com/feeds/videos.xml?channel_id=UC1l7GtlvAmCOXRlxjImbWvw';
const API = 'https://script.google.com/macros/s/AKfycbyB4dhlTnD6qjbiEszJ4r75hTHpKUSQ1Mxcqjy0mTZARxMMyzMwkAi5RkmAScV003dY8Q/exec?format=json&limit=3000';

export function jst(date) {
  return new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 19)
    .replaceAll('-', '/').replace('T', ' ');
}

export function videoFields(title, id, date) {
  const episode = title.normalize('NFKC').match(/オタクカード(?:紹介)?\s*(\d+)/);
  return {
    title,
    publishedAtUtc: date.toISOString().replace('.000Z', 'Z'),
    publishedAtJst: jst(date),
    url: 'https://www.youtube.com/watch?v=' + id,
    episode: episode ? Number(episode[1]) : '',
  };
}

function xmlText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(amp|lt|gt|quot|apos|#x[\da-fA-F]+|#\d+);/g,
    (_, literal, key) => literal ?? entities[key] ?? String.fromCodePoint(Number(key.slice(1).replace(/^x/, '0x'))));
}

export function parseFeed(xml) {
  if (!/<feed\b/.test(xml) || !xml.includes('</feed>')) throw new Error('YouTube RSS の形式が不正です');
  const videos = new Map();
  const entries = xml.split(/<entry\b[^>]*>/).slice(1);
  for (const entry of entries) {
    if (!entry.includes('</entry>')) throw new Error('YouTube RSS が途中で切れています');
    const title = xmlText(entry.match(/<title\b[^>]*>([\s\S]*?)<\/title>/)?.[1]?.trim() ?? '');
    if (!title.includes('オタクカード')) continue;
    const id = entry.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1].trim();
    const date = new Date(entry.match(/<published>([^<]+)<\/published>/)?.[1]);
    if (!id || !Number.isFinite(date.getTime())) throw new Error('RSS の動画IDまたは公開日を確認してください');
    videos.set(id, { id, ...videoFields(title, id, date) });
  }
  return [...videos.values()];
}

const blank = value => !String(value ?? '').trim();

export function compareVideos(videos, rows) {
  if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' ||
    !('ID' in row) || !('紹介カード' in row))) throw new Error('公開APIの列を確認してください');
  if (rows.length >= 3000) throw new Error('公開APIが3000行上限に達したため全件の判定ができません');
  const groups = new Map();
  const incompleteRows = [];
  for (const row of rows) {
    const id = String(row.ID ?? '').trim();
    if (!id && blank(row.紹介カード) && blank(row.動画タイトル)) continue;
    if (!id) throw new Error('公開APIに動画IDのない行があります');
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(row);
    if (blank(row.紹介カード)) continue;
    const missingFields = ['画像URL', 'CMC', 'カード名 (英語)'].filter(field => blank(row[field]));
    if (missingFields.length) incompleteRows.push({
      episode: row.話数 ?? '', videoId: id, order: row.紹介順 ?? '',
      presenter: row.プレゼンター ?? '', cardName: row.紹介カード, missingFields,
    });
  }
  const unenteredVideos = [];
  for (const [id, group] of groups) {
    if (group.every(row => blank(row.紹介カード))) {
      const first = group[0];
      unenteredVideos.push({ id, title: first.動画タイトル ?? '', episode: first.話数 ?? '', rowCount: group.length });
    }
  }
  return { newVideos: videos.filter(video => !groups.has(video.id)), unenteredVideos, incompleteRows };
}

export async function check(fetchFn = fetch, api = process.env.OTAKU_API_URL || API) {
  const feed = await fetchFn(FEED, { signal: globalThis.AbortSignal.timeout(30000) });
  if (!feed.ok) throw new Error('YouTube RSS HTTP ' + feed.status);
  const videos = parseFeed(await feed.text());
  const database = await fetchFn(api, { signal: globalThis.AbortSignal.timeout(30000) });
  if (!database.ok) throw new Error('公開API HTTP ' + database.status);
  return compareVideos(videos, await database.json());
}
