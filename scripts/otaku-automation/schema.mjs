import { URL } from 'node:url';

export const HEADERS = [
  '動画タイトル', 'ID', '公開日(UTC)', '公開日(JST)', '動画URL', 'サムネイルURL', '再生時間', '話数',
  '紹介順', '今のうちだぞ', 'プレゼンター', '紹介カード', '関連する統率者', '関連する統率者2',
  '関連カード', 'テーマ', '上位互換？', 'カード名 (日本語)', 'カード名 (英語)', 'マナコスト',
  'カードタイプ', 'オラクルテキスト', 'Power', 'Toughness', 'Colors', 'Color Identity', '画像URL', 'Scryfall', 'CMC',
];
const MANAGEMENT = ['ステータス', '確信度', '根拠・メモ', '更新日時'];
const VIDEO_KEYS = ['title', 'videoId', 'publishedAtUtc', 'publishedAtJst', 'url', 'thumbnailUrl', 'duration', 'episode'];
const CARD_KEYS = ['order', 'imaNoUchi', 'presenter', 'cardNameJa', 'commander', 'commander2', 'relatedCard', 'theme', 'upperCompat'];
const cardHeaders = HEADERS.slice(17);
const draftHeaders = new Set([...HEADERS, ...MANAGEMENT]);
const repairHeaders = new Set(HEADERS.slice(9));
const editHeaders = new Set(HEADERS.slice(9, 17));

export function draftRow(video, card, fields, updated) {
  const values = [...VIDEO_KEYS.map(key => video[key]), ...CARD_KEYS.map(key => card[key])];
  return {
    ...Object.fromEntries(HEADERS.slice(0, 17).map((key, i) => [key, values[i] ?? ''])),
    ...fields,
    ステータス: '下書き', 確信度: card.confidence ?? '', '根拠・メモ': card.evidence ?? '', 更新日時: updated,
  };
}

export function checkEdits(edits = {}) {
  if (!edits || typeof edits !== 'object' || Array.isArray(edits) ||
      Object.keys(edits).some(key => !editHeaders.has(key))) {
    throw new Error('修正入力の fields は J〜Q のみ指定できます');
  }
}

export function repairItem(input, fields) {
  const edits = input.fields;
  checkEdits(edits);
  const expectedCardName = input.expectedCardName ?? input.cardName;
  return { videoId: input.videoId, order: input.order, expectedCardName, fields: { ...edits, ...fields } };
}

export function validateId(id) {
  if (typeof id !== 'string' || !/^[\w-]{11}$/.test(id)) throw new Error('動画IDが不正です');
}

export function httpsUrl(value) {
  if (typeof value !== 'string' || !/^https:\/\/[a-z0-9]/i.test(value) ||
      /[\s\\<>"\p{Cc}]/u.test(value)) throw new Error('HTTPS の URL を指定してください');
  let url;
  try { url = new URL(value); } catch { throw new Error('URL の形式が不正です'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      value.split(/[/?#]/)[2].includes('@')) throw new Error('URL の接続先が不正です');
  return url;
}

// ContentService hands off its response once, to a GET endpoint on a different origin.
export function contentUrl(value) {
  const url = httpsUrl(value);
  if (url.origin !== 'https://script.googleusercontent.com' ||
      url.pathname !== '/macros/echo' || url.hash) throw new Error('GAS の応答先が不正です');
  return url.href;
}

function validateCell(key, value) {
  if (typeof value === 'boolean' || Number.isFinite(value)) return;
  if (typeof value !== 'string' || value.length > 50000) throw new Error('不正なセル値です ' + key);
  if (key === 'ID') return validateId(value);
  if (['Power', 'Toughness'].includes(key) && /^[+-]\d+(?: \/\/ (?:[+-]?\d+|\*)?)?$/.test(value)) return;
  if (key === 'オラクルテキスト' && /^[+-](?:\d+|X)[:：]/.test(value)) return;
  if (/^[\s\u200b-\u200f\u2060]*[=+\-@\p{Cc}]/u.test(value)) throw new Error('不正なセル値です ' + key);
}

// Keep the same canonical decimal representation as GAS cardKey_.
export function orderKey(order) {
  const raw = String(order);
  if (raw.length > 64) throw new Error('紹介順が不正です');
  const canonical = raw.includes('.') ? raw.replace(/0+$/, '').replace(/\.$/, '') : raw;
  if (!['string', 'number'].includes(typeof order) || !/^[1-9]\d*(?:\.\d+)?$/.test(raw) ||
      Number(raw) > Number.MAX_SAFE_INTEGER || String(Number(raw)) !== canonical) {
    throw new Error('紹介順が不正です');
  }
  return canonical;
}

export function validateKey(id, order, seen) {
  validateId(id);
  const key = id + '/' + orderKey(order);
  if (seen.has(key)) throw new Error('動画IDと紹介順が重複しています');
  seen.add(key);
}

function validateCells(data, required, allowed) {
  if (!data || required.some(key => !Object.hasOwn(data, key)) ||
      Object.keys(data).some(key => !allowed.has(key))) throw new Error('29列契約の列不足または未知の列があります');
  for (const [key, value] of Object.entries(data)) validateCell(key, value);
  for (const key of ['画像URL', 'Scryfall', '動画URL', 'サムネイルURL']) {
    if (Object.hasOwn(data, key)) httpsUrl(data[key]);
  }
  for (const key of ['カード名 (日本語)', 'カード名 (英語)', '画像URL', 'Scryfall']) {
    if (typeof data[key] !== 'string' || !data[key].trim()) throw new Error('照合結果が不足しています ' + key);
  }
  if (!Number.isFinite(data.CMC) || data.CMC < 0) throw new Error('CMC が不正です');
  if (Object.hasOwn(data, '紹介カード') && (typeof data.紹介カード !== 'string' || !data.紹介カード.trim())) {
    throw new Error('紹介カードに変更先のカード名が必要です');
  }
}

export function validateRows(rows) {
  if (!Array.isArray(rows) || !rows.length) throw new Error('下書き rows が空です');
  const seen = new Set();
  for (const row of rows) {
    validateCells(row, HEADERS, draftHeaders);
    validateKey(row.ID, row.紹介順, seen);
    for (const key of HEADERS.slice(0, 7)) {
      if (typeof row[key] !== 'string' || !row[key].trim()) throw new Error('下書きの必須項目が空です ' + key);
    }
    if (row.確信度 !== undefined && row.確信度 !== '' &&
        (!Number.isFinite(row.確信度) || row.確信度 < 0 || row.確信度 > 1)) throw new Error('確信度が不正です');
    if (row.ステータス !== undefined && row.ステータス !== '下書き') throw new Error('下書き以外は送信できません');
  }
}

export function validateRepairs(repairs) {
  if (!Array.isArray(repairs) || !repairs.length) throw new Error('修正 repairs が空です');
  const seen = new Set();
  for (const repair of repairs) {
    const { videoId, order, expectedCardName, fields } = repair ?? {};
    if (typeof expectedCardName !== 'string' || !expectedCardName.trim()) {
      throw new Error('修正前の紹介カード名 expectedCardName が必要です');
    }
    validateKey(videoId, order, seen);
    validateCells(fields, cardHeaders, repairHeaders);
  }
}
