import { URLSearchParams } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const headers = { 'User-Agent': 'OtakuCardSync/1.0 (https://commander-hareruya.so1ro.com/)', Accept: 'application/json' };
const image = card => card?.image_uris?.normal ||
  card?.card_faces?.find(face => face.image_uris?.normal)?.image_uris.normal || '';

const normalizeName = name => String(name ?? '').normalize('NFKC').trim().toLowerCase()
  .replace(/\s+/g, ' ').replace(/ ?\/\/ ?/g, '//');

// Compare full names or one exact face, never a substring of another card.
function nameMatch(card, key, input) {
  const wanted = normalizeName(input);
  const faces = card.card_faces ?? [];
  const parts = faces.map(face => normalizeName(face[key]));
  const title = normalizeName(card[key]);
  if (title === wanted || (parts.length && parts.every(Boolean) && parts.join('//') === wanted)) return 'whole';
  const face = parts.indexOf(wanted);
  const index = face >= 0 ? face : title.split('//').indexOf(wanted);
  return index < 0 ? null : index;
}

function checkPrinting(card) {
  const invalid = () => { throw new Error('Scryfall のカード項目が不正です'); };
  if (!card || (card.cmc !== undefined && (!Number.isFinite(card.cmc) || card.cmc < 0))) invalid();
  const faces = card.card_faces ?? [];
  if (!Array.isArray(faces)) invalid();
  for (const face of [card, ...faces]) {
    if (!face || typeof face !== 'object' || Array.isArray(face)) invalid();
    for (const key of ['name', 'printed_name', 'mana_cost', 'type_line', 'printed_type_line',
      'oracle_text', 'printed_text', 'power', 'toughness', 'scryfall_uri']) {
      if (face[key] !== null && face[key] !== undefined && typeof face[key] !== 'string') invalid();
    }
    for (const colors of [face.colors, face.color_identity]) {
      if (colors !== null && colors !== undefined && (!Array.isArray(colors) ||
          colors.some(c => typeof c !== 'string' || !/^[WUBRG]$/.test(c)))) invalid();
    }
    if (face.image_uris?.normal !== null && face.image_uris?.normal !== undefined && typeof face.image_uris.normal !== 'string') invalid();
  }
}

function hasUsableImage(card) {
  const url = image(card);
  return typeof url === 'string' && url.trim() !== '' &&
    card.image_status !== 'placeholder' && card.image_status !== 'missing';
}

function findJapaneseImage(card, otherPrintings) {
  if (card.lang === 'ja' && hasUsableImage(card)) return card;
  return otherPrintings.find(candidate => {
    if (candidate?.object !== 'card' || candidate.lang !== 'ja' || candidate.name !== card.name) return false;
    try {
      checkPrinting(candidate);
    } catch {
      // A malformed alternate printing must not discard the validated primary card.
      return false;
    }
    return hasUsableImage(candidate);
  });
}

export function cardFields(card, inputJa, imageCard) {
  checkPrinting(card);
  return printingFields(card, inputJa, imageCard);
}

function printingFields(card, inputJa, imageCard) {
  const faces = card.card_faces ?? [];
  const join = (key, printed = key) => {
    const parts = faces.map(face => face[printed] || face[key] || '');
    return parts.some(Boolean) ? parts.join(' // ') : card[printed] || card[key] || '';
  };
  const japanese = faces.length && faces.every(face => face.printed_name)
    ? join('printed_name') : card.printed_name;
  return {
    'カード名 (日本語)': card.lang === 'en' ? inputJa : japanese || inputJa,
    'カード名 (英語)': card.name,
    マナコスト: join('mana_cost'),
    カードタイプ: join('type_line', 'printed_type_line'),
    オラクルテキスト: join('oracle_text', 'printed_text'),
    Power: join('power'),
    Toughness: join('toughness'),
    Colors: (card.colors ?? [...new Set(faces.flatMap(face => face.colors ?? []))]).join(','),
    'Color Identity': (card.color_identity ?? [...new Set(faces.flatMap(face => face.color_identity ?? []))]).join(','),
    画像URL: image(imageCard) || image(card),
    Scryfall: card.scryfall_uri ?? '',
    CMC: card.cmc ?? '',
  };
}

function retryDelay(response, attempt) {
  const fallback = 500 * 2 ** attempt;
  const raw = response.headers?.get('retry-after')?.trim() ?? '';
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 :
    /GMT$/i.test(raw) ? Date.parse(raw) - Date.now() : 0;
  if (ms > 60000) throw Object.assign(new Error('Scryfall の待機指示が長いため停止しました'), { status: 429 });
  return Math.max(fallback, ms || 0);
}

export function validateLookupNames({ cardNameJa, cardNameEn }) {
  if (typeof cardNameJa !== 'string' || (cardNameEn !== null && cardNameEn !== undefined && typeof cardNameEn !== 'string')) {
    throw new Error('カード名を文字列で指定してください');
  }
  if (!cardNameJa.trim()) throw new Error('cardNameJa が必要です');
}

export function createLookup(fetchFn = fetch, wait = sleep) {
  async function request(path, params) {
    const url = 'https://api.scryfall.com/cards/' + path + '?' + new URLSearchParams(params);
    let delay = 150;
    for (let attempt = 0; attempt < 4; attempt++) {
      await wait(delay);
      let response;
      try {
        response = await fetchFn(url, { headers, redirect: 'error', signal: globalThis.AbortSignal.timeout(20000) });
      } catch {
        if (attempt === 3) throw new Error('Scryfall に接続できません');
        delay = 500 * 2 ** attempt;
        continue;
      }
      if (response.status === 404) return [];
      if (response.ok) {
        let result;
        try { result = await response.json(); } catch { throw new Error('Scryfall の JSON が不正です'); }
        if (path === 'search' && Array.isArray(result?.data) &&
            (result.object === undefined || result.object === 'list')) {
          if (!result.data.length || result.data[0]?.object === 'card') return result.data;
        }
        if (path === 'named' && result?.object === 'card') return [result];
        throw new Error('Scryfall の応答形式が不正です');
      }
      if (attempt === 3 || (response.status !== 429 && response.status < 500)) {
        throw Object.assign(new Error('Scryfall HTTP ' + response.status), { status: response.status });
      }
      delay = retryDelay(response, attempt);
    }
  }

  return async function lookup({ cardNameJa, cardNameEn }) {
    validateLookupNames({ cardNameJa, cardNameEn });
    const ja = cardNameJa.trim();
    const en = cardNameEn?.trim();
    const attempts = [
      ['日本語完全一致', 'search', {
        q: '!"' + ja.replaceAll('"', '\\"') + '" lang:ja', unique: 'prints', order: 'released', dir: 'desc',
      }],
      ...(en ? [['英語完全一致', 'named', { exact: en }], ['英語あいまい検索', 'named', { fuzzy: en }]] : []),
      ['日本語あいまい検索', 'named', { fuzzy: ja }],
    ];
    for (const [method, path, params] of attempts) {
      const [card, ...otherPrintings] = await request(path, params);
      if (!card) continue;
      if (card.object !== 'card' || typeof card.name !== 'string' || !card.name.trim()) throw new Error('Scryfall のカード名が不明です');
      checkPrinting(card);
      const jaMatch = nameMatch(card, 'printed_name', ja);
      const enMatch = en ? nameMatch(card, 'name', en) : null;
      if ((params.exact && enMatch === null) ||
          (path === 'search' && jaMatch === null && !(card.lang === 'en' && enMatch !== null))) {
        throw new Error('Scryfall の完全一致検索で入力と異なるカードが返されました');
      }
      let imageCard = findJapaneseImage(card, otherPrintings);
      if (!imageCard && card.lang !== 'en') {
        try {
          const [candidate] = await request('named', { exact: card.name });
          if (candidate?.lang === 'en' && candidate.name === card.name) {
            checkPrinting(candidate);
            if (hasUsableImage(candidate)) imageCard = candidate;
          }
        } catch (error) {
          if (error.status === 429) throw error;
          // Keep the verified printing if only the optional image lookup failed.
        }
      }
      imageCard ??= card;
      const fields = printingFields(card, ja, imageCard);
      const warnings = [];
      if (params.fuzzy) warnings.push('あいまい一致を目視確認');
      if (jaMatch === null && (path === 'search' || card.lang !== 'en')) warnings.push('入力和名と不一致');
      if (en && enMatch === null) warnings.push('入力英名と不一致');
      if (Number.isInteger(jaMatch) && Number.isInteger(enMatch) && jaMatch !== enMatch) warnings.push('入力日英名の面が不一致');
      if (!hasUsableImage(imageCard)) warnings.push('有効な画像なし（要確認）');
      else if (imageCard.lang !== 'ja') {
        warnings.push(imageCard.lang === 'en' ? '日本語画像なし（英語画像を使用）' : '日本語画像なし（他言語画像を使用）');
      }
      return { fields, method, warnings };
    }
    throw new Error('Scryfall に該当カードがありません');
  };
}
