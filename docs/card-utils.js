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
    Object.values(row).every(v => v === null || ['string', 'number', 'boolean'].includes(typeof v)));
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

export function getTitle(row, language = 'ja') {
  if (language === 'en') return s(row[KEY_EN]) || s(row[KEY_JA]) || 'Card';
  return s(row[KEY_JA]) || s(row[KEY_EN]) || 'カード';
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

export function ciSet(row) {
  const v = row[KEY_COLOR_ID];
  const rawTokens = Array.isArray(v)
    ? v
    : String(v ?? '')
      .replace(/[[\]{}'"]/g, '')
      .split(/[\s,;/|、，・]+/)
      .flatMap(token => /^[WUBRGC]+$/i.test(token) ? token.toUpperCase().split('') : [token]);

  const colors = rawTokens
    .map(token => COLOR_TOKEN_MAP[String(token ?? '').trim().toUpperCase()] || '')
    .filter(color => color && color !== 'C');
  return new Set(colors);
}

export function matchColorsCommander(row, checked) {
  const set = new Set(checked);
  const have = ciSet(row);

  if (set.size === 0) return true;
  if (have.size === 0) return set.has('C');
  set.delete('C');
  if (set.size === 0) return false;

  for (const c of have) {
    if (!set.has(c)) return false;
  }
  return true;
}

const COLOR_ORDER = { 'W': 1, 'U': 2, 'B': 3, 'R': 4, 'G': 5 };

export function colorSortKey(row, language = 'ja') {
  const have = ciSet(row);
  if (have.size === 0) return [0, 0, getTitle(row, language).toLowerCase()];
  const seq = ['W', 'U', 'B', 'R', 'G'].filter(c => have.has(c));
  const minRank = COLOR_ORDER[seq[0]];
  return [minRank, seq.length, getTitle(row, language).toLowerCase()];
}

function toNum(v) {
  if (typeof v === 'number') return v;
  const n = Number(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : Number.NEGATIVE_INFINITY;
}

export function getCmc(row) {
  const raw = row?.[KEY_CMC];
  const str = String(raw ?? '').trim();
  if (str === '') return Number.POSITIVE_INFINITY;
  const n = Number(str);
  return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
}

function normalizeSearchText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function buildSearchText(row) {
  const fields = [
    row[KEY_JA],
    row[KEY_EN],
    row[KEY_COMM],
    row[KEY_THEME],
  ];
  const metadata = fields
    .flatMap(v => {
      const str = String(v ?? '');
      return str.split(/[\s,、，/／・]+/).filter(Boolean);
    })
    .join(' ');
  return normalizeSearchText(metadata + ' ' + String(row[KEY_TEXT] ?? ''));
}

// --- フィルタ・ソート ---

export function filterCards(cards, { query = '', presenter = '', colors = [], cmc = '' } = {}) {
  const q = normalizeSearchText(query);
  const cmcValue = s(cmc) === '' ? null : Number(cmc);

  return cards.filter(row => {
    if (q && !String(row._searchText || '').includes(q)) return false;
    if (presenter) {
      const bucket = getPresenterBucket(row);
      if (presenter !== bucket) return false;
    }
    if (!matchColorsCommander(row, colors)) return false;
    if (cmcValue !== null && getCmc(row) !== cmcValue) return false;
    return true;
  });
}

export function sortCards(cards, sortKey, sortDir, language = 'ja') {
  const mul = sortDir === 'desc' ? -1 : 1;

  if (sortKey === 'color') {
    cards.sort((a, b) => {
      const aa = colorSortKey(a, language);
      const bb = colorSortKey(b, language);
      for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
        if (aa[i] === bb[i]) continue;
        return (aa[i] < bb[i] ? -1 : 1) * mul;
      }
      return 0;
    });
  } else if (sortKey === 'episode') {
    cards.sort((a, b) => (toNum(a[KEY_EPISODE]) - toNum(b[KEY_EPISODE])) * mul);
  } else if (sortKey === 'cmc') {
    cards.sort((a, b) => {
      const aCmc = getCmc(a);
      const bCmc = getCmc(b);
      if (!Number.isFinite(aCmc)) return Number.isFinite(bCmc) ? 1 : 0;
      if (!Number.isFinite(bCmc)) return -1;
      const d = aCmc - bCmc;
      if (d !== 0) return d * mul;
      const aa = colorSortKey(a, language);
      const bb = colorSortKey(b, language);
      for (let i = 0; i < Math.max(aa.length, bb.length); i++) {
        if (aa[i] === bb[i]) continue;
        return (aa[i] < bb[i] ? -1 : 1) * mul;
      }
      return 0;
    });
  }

  return cards;
}
