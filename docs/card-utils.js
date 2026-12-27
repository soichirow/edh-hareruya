// カード列名定数
export const KEY_IMG = '画像URL';
export const KEY_JA = 'カード名 (日本語)';
export const KEY_EN = 'カード名 (英語)';
export const KEY_PRES = 'プレゼンター';
export const KEY_COLOR_ID = 'Color Identity';
export const KEY_EPISODE = '話数';
export const KEY_CMC = 'CMC';
export const KEY_YT = '動画URL';
export const KEY_SCRY = 'Scryfall';
export const KEY_THEME = 'テーマ';
export const KEY_COMM = '関連する統率者';
export const KEY_TEXT = 'オラクルテキスト';

export const MAIN_PRESENTERS = new Set([
  'トロピ大塚', 'いってつ', 'スギちゃん', 'タイシン',
  'タカノシゲキ', 'ソラノ', 'ブチャラティ', '卍幻日輪廻卍のタイシン',
]);

const COLOR_TOKEN_MAP = {
  W: 'W', WHITE: 'W', '白': 'W',
  U: 'U', BLUE: 'U', '青': 'U',
  B: 'B', BLACK: 'B', '黒': 'B',
  R: 'R', RED: 'R', '赤': 'R',
  G: 'G', GREEN: 'G', '緑': 'G',
  C: 'C', COLORLESS: 'C', COLOURLESS: 'C', '無色': 'C', '無': 'C',
};

// Only expose links to the expected services, from both cached and fresh rows.
const CARD_HOSTS = new Map([
  [KEY_IMG, new Set(['cards.scryfall.io', 'img.scryfall.com'])],
  [KEY_SCRY, new Set(['scryfall.com', 'www.scryfall.com'])],
  [KEY_YT, new Set(['www.youtube.com', 'youtube.com', 'm.youtube.com', 'youtu.be'])],
]);

export function cardUrl(value, column) {
  if (typeof value !== 'string' || !/^https?:\/\/[a-z0-9]/i.test(value) ||
      /[\p{Cc}\s\\<>"']/u.test(value) || value.split(/[/?#]/)[2].includes('@')) return '';
  try {
    const url = new globalThis.URL(value.replace(/^http:/i, 'https:'));
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !CARD_HOSTS.get(column)?.has(url.hostname)) return '';
    if (column === KEY_YT) {
      const id = url.hostname === 'youtu.be' ? url.pathname.slice(1)
        : url.pathname === '/watch' ? url.searchParams.get('v')
        : url.pathname.match(/^\/(?:live|shorts)\/([\w-]{11})$/)?.[1];
      if (!id || !/^[\w-]{11}$/.test(id)) return '';
    }
    return url.href;
  } catch {
    return '';
  }
}

export function isCardData(rows) {
  return Array.isArray(rows) && rows.length <= 3000 && rows.every(row =>
    row && typeof row === 'object' && !Array.isArray(row) && Object.hasOwn(row, KEY_IMG) &&
    (Object.hasOwn(row, KEY_JA) || Object.hasOwn(row, KEY_EN)) &&
    Object.values(row).every(v => v === null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v)));
}

export const FRESH_MS = 24 * 60 * 60 * 1000;
export const MAX_CACHE_AGE_MS = 7 * FRESH_MS;

// Only compare flat rows already accepted by isCardData. Column order is immaterial.
export function sameCardRows(rows, previous) {
  return rows.length === previous.length && rows.every((row, i) => {
    const other = previous[i];
    const keys = Object.keys(row);
    if (keys.length !== Object.keys(other).length) return false;
    return keys.every(key => row[key] === other[key]);
  });
}

// Only an actual successful response can establish freshness. Old arrays have no timestamp.
export function readCardCache(raw, now = Date.now()) {
  try {
    const entry = JSON.parse(raw);
    if (Number.isSafeInteger(entry?.savedAt) && entry.savedAt > 0 &&
        entry.savedAt <= now && now - entry.savedAt < MAX_CACHE_AGE_MS &&
        isCardData(entry.rows) && entry.rows.length) return entry;
  } catch {
    // Malformed storage is a cache miss.
  }
  return null;
}

// Browser settings can prohibit even reading the localStorage property.
export function safeStorage(getStore = () => globalThis.localStorage) {
  return {
    get(key) {
      try { return getStore().getItem(key); } catch { return null; }
    },
    set(key, value) {
      try { getStore().setItem(key, value); return true; } catch { return false; }
    },
    remove(key) {
      try { getStore().removeItem(key); return true; } catch { return false; }
    },
    array(key) {
      try {
        const result = JSON.parse(this.get(key));
        if (Array.isArray(result)) return result;
      } catch {
        // Treat malformed storage as a cache miss.
      }
      return null;
    },
  };
}

// --- ユーティリティ ---

const s = (v) => String(v ?? '').trim();

function nameText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function cardId(row) {
  return nameText(row[KEY_JA]) || nameText(row[KEY_EN]);
}

export function getTitle(row, language = 'ja') {
  if (language === 'en') return nameText(row[KEY_EN]) || nameText(row[KEY_JA]) || 'Card';
  return cardId(row) || 'カード';
}

export function getPresenterRaw(row) {
  return s(row[KEY_PRES]);
}

export function getPresenterBucket(row) {
  const raw = getPresenterRaw(row);
  if (!raw) return '';
  const parts = raw.split(/[,\u3001/／・\s]+/).map(x => x.trim()).filter(Boolean);
  for (const p of parts) {
    if (MAIN_PRESENTERS.has(p)) return p;
  }
  return 'その他';
}

const COLOR_ORDER = 'WUBRG';
const identityCache = new Map();

function colorSequence(row) {
  const value = row[KEY_COLOR_ID];
  if (identityCache.has(value)) return identityCache.get(value);
  const tokens = (Array.isArray(value) ? value.join(',') : String(value ?? ''))
    .normalize('NFKC').toUpperCase().replace(/[[\]{}'"]/g, '').split(/[\s,;/|、・]+/);
  const colors = new Set();
  for (const token of tokens) {
    if (/^[WUBRGC白青黒赤緑]+$/.test(token)) {
      for (const letter of token) colors.add(COLOR_TOKEN_MAP[letter]);
    } else if (Object.hasOwn(COLOR_TOKEN_MAP, token)) colors.add(COLOR_TOKEN_MAP[token]);
  }
  const sequence = [...COLOR_ORDER].filter(c => colors.has(c)).join('');
  // Cache repeated sheet strings only. Never expose a mutable, shared Set.
  if (typeof value === 'string' && identityCache.size < 128) identityCache.set(value, sequence);
  return sequence;
}

export function ciSet(row) {
  return new Set(colorSequence(row));
}

function matchesIdentity(row, selected) {
  if (!selected.size) return true;
  const colors = colorSequence(row);
  if (!colors) return selected.has('C');
  for (const color of colors) if (!selected.has(color)) return false;
  return true;
}

export function matchColorsCommander(row, checked) {
  return matchesIdentity(row, new Set(checked));
}

export function colorSortKey(row, language = 'ja') {
  const colors = colorSequence(row);
  const rank = colors ? COLOR_ORDER.indexOf(colors[0]) + 1 : 0;
  return [rank, colors.length, getTitle(row, language).toLowerCase()];
}

export function parseCmc(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? raw : Infinity;
  if (typeof raw !== 'string') return Infinity;
  const value = raw.normalize('NFKC').trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value)) return Infinity;
  return Number(value);
}

export function getCmc(row) {
  return parseCmc(row?.[KEY_CMC]);
}

function normalizeSearchText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/[\s,、・]+/g, ' ').replace(/ ?\/\/ ?/g, '//').trim();
}

function foldKana(text) {
  return text.replace(/[ぁ-ゖゝゞ]/g, ch => String.fromCharCode(ch.charCodeAt(0) + 0x60));
}

export function buildSearchText(row) {
  const text = normalizeSearchText([row[KEY_JA], row[KEY_EN], row[KEY_COMM], row['関連する統率者2'],
    row['関連カード'], row[KEY_THEME], row[KEY_TEXT]].join(' '));
  const folded = foldKana(text);
  return folded === text ? text : text + '\n' + folded;
}

export function filterCards(cards, { query = '', presenter = '', colors = [], cmc = '' } = {}) {
  const q = foldKana(normalizeSearchText(query));
  const cmcValue = s(cmc) === '' ? null : parseCmc(cmc);
  if (cmcValue === Infinity) return [];
  const selected = new Set(colors);
  if (!q && !presenter && !selected.size && cmcValue === null) return cards.slice();

  return cards.filter(row => {
    if (cmcValue !== null && getCmc(row) !== cmcValue) return false;
    if (!matchesIdentity(row, selected)) return false;
    if (presenter && presenter !== getPresenterBucket(row)) return false;
    return !q || (row._searchText ?? buildSearchText(row)).includes(q);
  });
}

// Regular episodes first, then specials. Missing and unknown labels stay last in both directions.
function episodeKey(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return [0, value];
  const label = s(value).normalize('NFKC');
  const match = /^(?:(SP)\s*[-#]?\s*|[第#]?\s*)(\d+(?:\.\d+)?)話?$/i.exec(label);
  if (!match || !Number.isFinite(Number(match[2]))) return [2, 0];
  return [match[1] ? 1 : 0, Number(match[2])];
}

function compareColor(a, b) {
  return a[0] - b[0] || a[1] - b[1] || (a[2] === b[2] ? 0 : a[2] < b[2] ? -1 : 1);
}

export function sortCards(cards, sortKey, sortDir, language = 'ja') {
  const mul = sortDir === 'desc' ? -1 : 1;
  if (!['episode', 'cmc', 'color'].includes(sortKey)) return cards;

  // Compute keys once per row, outside the comparator. Preserve the in-place public API.
  const entries = cards.map(row => {
    if (sortKey === 'episode') return { row, key: episodeKey(row[KEY_EPISODE]) };
    return { row, key: colorSortKey(row, language), cmc: sortKey === 'cmc' ? getCmc(row) : 0 };
  });
  entries.sort((a, b) => {
    if (sortKey === 'episode') return a.key[0] - b.key[0] || (a.key[1] - b.key[1]) * mul;
    if (a.cmc === Infinity) return b.cmc === Infinity ? 0 : 1;
    if (b.cmc === Infinity) return -1;
    return (a.cmc - b.cmc || compareColor(a.key, b.key)) * mul;
  });
  entries.forEach(({ row }, index) => { cards[index] = row; });
  return cards;
}
