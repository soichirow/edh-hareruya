import { URLSearchParams } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const headers = { 'User-Agent': 'OtakuCardSync/1.0 (https://commander-hareruya.so1ro.com/)', Accept: 'application/json' };
const image = card => card?.image_uris?.normal || card?.card_faces?.[0]?.image_uris?.normal || '';

export function cardFields(card, inputJa, imageCard) {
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

export function createLookup(fetchFn = fetch, wait = sleep) {
  async function request(path, params) {
    const url = 'https://api.scryfall.com/cards/' + path + '?' + new URLSearchParams(params);
    let delay = 150;
    for (let attempt = 0; attempt < 4; attempt++) {
      await wait(delay);
      let response;
      try {
        response = await fetchFn(url, { headers, signal: globalThis.AbortSignal.timeout(20000) });
      } catch {
        if (attempt === 3) throw new Error('Scryfall に接続できません');
        delay = 500 * 2 ** attempt;
        continue;
      }
      if (response.status === 404) return null;
      if (response.ok) {
        const result = await response.json();
        if (path === 'search' && Array.isArray(result?.data)) return result.data[0] ?? null;
        if (path === 'named' && result?.object === 'card') return result;
        throw new Error('Scryfall の応答形式が不正です');
      }
      if (attempt === 3 || (response.status !== 429 && response.status < 500)) {
        throw new Error('Scryfall HTTP ' + response.status);
      }
      const retryAfter = Number(response.headers?.get('retry-after'));
      delay = Math.max(500 * 2 ** attempt, Math.min(60000, retryAfter * 1000) || 0);
    }
  }

  return async function lookup({ cardNameJa, cardNameEn }) {
    const ja = cardNameJa?.trim();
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
      if (!card.name) throw new Error('Scryfall のカード名が不明です');
      let english;
      if (card.lang !== 'en') {
        try {
          const candidate = await request('named', { exact: card.name });
          if (candidate?.lang === 'en' && candidate.name === card.name) english = candidate;
        } catch {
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
    throw new Error('Scryfall に該当カードがありません ' + ja);
  };
}
