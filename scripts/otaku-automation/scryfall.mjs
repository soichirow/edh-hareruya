import { URLSearchParams } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const headers = { 'User-Agent': 'OtakuCardSync/1.0 (https://commander-hareruya.so1ro.com/)', Accept: 'application/json' };
const image = card => card?.image_uris?.normal || card?.card_faces?.[0]?.image_uris?.normal || '';

function checkPrinting(card) {
  const faces = card.card_faces ?? [];
  const invalid = () => { throw new Error('Scryfall のカード項目が不正です'); };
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

export function cardFields(card, inputJa, imageCard) {
  checkPrinting(card);
  const faces = card.card_faces?.length ? card.card_faces : [card];
  const join = (key, printed) => faces.map(face => face[printed] || face[key] || '').join(' // ');
  return {
    'カード名 (日本語)': card.lang === 'en' ? inputJa : card.printed_name || inputJa,
    'カード名 (英語)': card.name,
    マナコスト: join('mana_cost'),
    カードタイプ: join('type_line', 'printed_type_line'),
    オラクルテキスト: join('oracle_text', 'printed_text'),
    Power: join('power'),
    Toughness: join('toughness'),
    Colors: (card.colors ?? [...new Set(faces.flatMap(face => face.colors ?? []))]).join(','),
    'Color Identity': (card.color_identity ?? []).join(','),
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
      if (response.status === 404) return null;
      if (response.ok) {
        let result;
        try { result = await response.json(); } catch { throw new Error('Scryfall の JSON が不正です'); }
        if (path === 'search' && Array.isArray(result?.data) &&
            (result.object === undefined || result.object === 'list')) {
          if (result.data.length === 0) return null;
          if (result.data[0]?.object === 'card') return result.data[0];
        }
        if (path === 'named' && result?.object === 'card') return result;
        throw new Error('Scryfall の応答形式が不正です');
      }
      if (attempt === 3 || (response.status !== 429 && response.status < 500)) {
        throw Object.assign(new Error('Scryfall HTTP ' + response.status), { status: response.status });
      }
      delay = retryDelay(response, attempt);
    }
  }

  return async function lookup({ cardNameJa, cardNameEn }) {
    if (typeof cardNameJa !== 'string' || (cardNameEn !== null && cardNameEn !== undefined && typeof cardNameEn !== 'string')) {
      throw new Error('カード名を文字列で指定してください');
    }
    const ja = cardNameJa.trim();
    const en = cardNameEn?.trim();
    if (!ja) throw new Error('cardNameJa が必要です');
    const attempts = [
      ['日本語完全一致', 'search', {
        q: '!"' + ja.replaceAll('"', '\\"') + '" lang:ja', unique: 'prints', order: 'released', dir: 'desc',
      }],
      ...(en ? [['英語完全一致', 'named', { exact: en }], ['英語あいまい検索', 'named', { fuzzy: en }]] : []),
      ['日本語あいまい検索', 'named', { fuzzy: ja }],
    ];
    for (const [method, path, params] of attempts) {
      const card = await request(path, params);
      if (!card) continue;
      if (card.object !== 'card' || typeof card.name !== 'string' || !card.name.trim()) throw new Error('Scryfall のカード名が不明です');
      let english;
      if (card.lang !== 'en') {
        try {
          const candidate = await request('named', { exact: card.name });
          if (candidate?.lang === 'en' && candidate.name === card.name) english = candidate;
        } catch (error) {
          if (error.status === 429) throw error;
          // Keep the verified printing if only the optional image lookup failed.
        }
      }
      const fields = cardFields(card, ja, english);
      const warnings = [];
      if (params.fuzzy) warnings.push('あいまい一致を目視確認');
      if (fields['カード名 (日本語)'] !== ja) warnings.push('入力和名と不一致');
      if (en && en.toLowerCase() !== card.name.toLowerCase()) warnings.push('入力英名と不一致');
      if (card.lang !== 'en' && !image(english)) warnings.push('英語画像なし');
      return { fields, method, warnings };
    }
    throw new Error('Scryfall に該当カードがありません');
  };
}
