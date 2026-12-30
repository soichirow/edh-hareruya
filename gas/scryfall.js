/**
 * Scryfall APIからカードデータを取得
 * スプレッドシートの「データベース」シートに書き込む
 */

/**
 * スプレッドシートのカード名からScryfall APIでデータ取得・書き込み
 * L列（12列目）のカード名を読み、R列以降（18列目〜）にデータを書き込む
 * 日英いずれかの名前が一致し、英名・画像URL・CMCが揃ったカードはスキップ（中断後の再実行でレジューム可能）
 *
 * 中断ガード:
 * - 連続3カード失敗で中断（consecutive-failures）
 * - 開始から5分超過で中断（time-budget）
 * 中断しても、取得済みの行はスキップされるため再実行すれば続きから処理される
 *
 * @return {{processed: number, succeeded: number, skipped: number, failed: number, aborted: (string|null)}} 実行サマリ
 */
function fetchMtgCardDataJa() {
  const TIME_BUDGET_MS = 5 * 60 * 1000;
  const MAX_CONSECUTIVE_FAILURES = 3;

  const summary = { processed: 0, succeeded: 0, skipped: 0, failed: 0, aborted: null };
  const deadline = Date.now() + TIME_BUDGET_MS;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName('データベース');
  checkHeaders_(sheet, DB_HEADERS);
  checkCapacity_(sheet);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return summary;

  const sourceRows = sheet.getRange(2, 1, lastRow - 1, DB_HEADERS.length).getValues();

  const fetchOptions = {
    deadline,
    pacing: { sent: false },
    muteHttpExceptions: true,
    followRedirects: false,
    headers: {
      'User-Agent': 'MtgSheetFetcher/1.0 (https://commander-hareruya.so1ro.com/)',
      'Accept': 'application/json',
    },
  };

  let consecutiveFailures = 0;
  const sheetText = value => typeof value === 'string' ? value.trim() : '';

  for (let i = 0; i < sourceRows.length; i++) {
    // 時間予算ガード: 5分超過で中断（GASの6分実行制限到達前に安全に止める）
    if (Date.now() >= deadline) {
      summary.aborted = 'time-budget';
      console.log('時間予算（5分）を超過したため中断します。再実行すれば続きから処理されます。');
      break;
    }

    const row = i + 2;
    const source = sourceRows[i];
    const cardNameRaw = sheetText(source[11]);
    if (!cardNameRaw) {
      summary.skipped++;
      continue;
    }

    // 紹介カード名と取得済みの日英名が一致する行だけスキップする。
    const currentJa = sheetText(source[17]);
    const currentEn = sheetText(source[18]);
    const already = matchesCardName_(currentJa, cardNameRaw) || matchesCardName_(currentEn, cardNameRaw);
    if (already && currentEn && sheetText(source[26]) && validCmc_(source[28])) {
      summary.skipped++;
      continue;
    }

    summary.processed++;
    let writeStarted = false;
    try {
      const englishHint = !currentJa || matchesCardName_(currentJa, cardNameRaw) ? currentEn : '';
      let printings;
      let usedHint = false;
      try {
        printings = findCardPreferJa(cardNameRaw, fetchOptions);
      } catch (error) {
        if (!englishHint || error.status !== 404) throw error;
        printings = [findCardPreferEnOrExact_(englishHint, fetchOptions)];
        usedHint = true;
      }
      const [card, ...otherPrintings] = printings;
      checkPrinting_(card, usedHint ? englishHint : cardNameRaw);
      const imageCard = usedHint ? card : findImageCardPreferJa(card, fetchOptions, otherPrintings);
      if (!hasUsableImage_(imageCard)) throw new Error('invalid_image');
      const faces = card.card_faces ?? [];
      const nameJa = usedHint ? cardNameRaw : faces.length && faces.every(face => face.printed_name)
        ? getJoined(card, 'printed_name', 'printed_name') : card.printed_name || '';
      const nameEn = card.name || '';

      const manaCost = getJoined(card, 'mana_cost', 'mana_cost');
      const typeLine = getJoined(card, 'type_line', 'printed_type_line');
      const oracleText = getJoined(card, 'oracle_text', 'printed_text');

      const power = getJoined(card, 'power', 'power');
      const toughness = getJoined(card, 'toughness', 'toughness');

      const colors = (card.colors ?? [...new Set(faces.flatMap(face => face.colors ?? []))]).join(',');
      const colorIdentity = (card.color_identity ?? [...new Set(faces.flatMap(face => face.color_identity ?? []))]).join(',');
      const imageUri = getImageNormal(imageCard);
      const scryfallUri = card.scryfall_uri || '';
      const cmc = (card.cmc !== null && card.cmc !== undefined) ? card.cmc : '';

      const fields = [
        nameJa, nameEn, manaCost, typeLine, oracleText,
        power, toughness, colors, colorIdentity, imageUri, scryfallUri, cmc,
      ];
      if (!nameEn || !imageUri || !Number.isFinite(cmc) || cmc < 0 ||
          fields.slice(0, 11).some(value => typeof value !== 'string')) throw new Error('invalid_card');
      const values = sheetValues_(fields, 17);

      // Compare the full source and destination under the lock. A different video
      // can have the same card name, and a concurrent run can finish the same row.
      checkBudget_(deadline);
      const written = withDraftLock_(() => {
        checkBudget_(deadline);
        if (sheet.getLastRow() !== lastRow || sheet.getLastColumn() !== DB_HEADERS.length ||
            sheet.getRange(1, 1, 1, DB_HEADERS.length).getValues()[0].some((v, j) => v !== DB_HEADERS[j])) return false;
        const current = sheet.getRange(row, 1, 1, DB_HEADERS.length).getValues()[0];
        if (JSON.stringify(current) !== JSON.stringify(source)) return false;
        const target = sheet.getRange(row, 18, 1, fields.length);
        if (target.getFormulas()[0].some(Boolean)) return false;
        checkBudget_(deadline);
        writeStarted = true;
        target.setValues([values]);
        return true;
      });
      if (!written) {
        summary.aborted = 'source-rows-changed';
        console.error('紹介カードの行が処理中に変更されたため中断します。再実行してください。');
        break;
      }

      summary.succeeded++;
      consecutiveFailures = 0;

    } catch (e) {
      if (writeStarted) {
        summary.aborted = 'write-unknown';
        console.error('書き込み結果を確認できません。再実行せず照合してください。');
        break;
      }
      if (e?.code === 'time-budget' || e?.code === 'lock_timeout') {
        summary.aborted = e.code;
        break;
      }
      if (e?.status === 429) {
        summary.failed++;
        summary.aborted = 'rate-limited';
        break;
      }
      console.error('カード取得失敗（行 ' + row + '）');
      summary.failed++;
      consecutiveFailures++;
      // 連続失敗ブレーカー: 3カード連続失敗で中断（レート制限・障害時のカスケード防止）
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        summary.aborted = 'consecutive-failures';
        console.error('3カード連続で失敗したため中断します。時間をおいて再実行してください（処理済み行はスキップされます）。');
        break;
      }
      if (Date.now() + 1000 >= deadline) { summary.aborted = 'time-budget'; break; }
      Utilities.sleep(1000);
    }
  }

  console.log(
    '完了サマリ: 処理 ' + summary.processed +
    ' / 成功 ' + summary.succeeded +
    ' / スキップ ' + summary.skipped +
    ' / 失敗 ' + summary.failed +
    (summary.aborted ? ' / 中断理由: ' + summary.aborted : '')
  );
  return summary;
}

/**
 * 日本語印刷を新しい順に取得。先頭をカード情報に使い、他の印刷は画像だけを参照する。
 * @param {string} cardName - カード名
 * @param {Object} fetchOptions - UrlFetchAppのオプション
 * @return {Object[]} 日本語印刷の一覧、または曖昧検索で取得した1枚の配列
 */
function findCardPreferJa(cardName, fetchOptions) {
  const escaped = cardName.replace(/"/g, '\\"');
  const qJa = '!"' + escaped + '" lang:ja';
  const urlJa = 'https://api.scryfall.com/cards/search?q=' + encodeURIComponent(qJa) + '&unique=prints&order=released&dir=desc';
  let ja;
  try {
    ja = fetchJsonWithRetry_(urlJa, fetchOptions);
  } catch (error) {
    // 検索結果なしの場合だけ次の検索へ進み、通信障害・レート制限は伝播する。
    if (error.status !== 404) throw error;
  }

  if (ja !== undefined) {
    if (ja?.object !== 'list' || !Array.isArray(ja.data)) throw new Error('invalid_list');
    if (ja.data.length) {
      if (ja.data[0]?.object !== 'card') throw new Error('invalid_card');
      return ja.data;
    }
  }

  const urlFuzzy = 'https://api.scryfall.com/cards/named?fuzzy=' + encodeURIComponent(cardName);
  const fuzzy = fetchJsonWithRetry_(urlFuzzy, fetchOptions);

  if (fuzzy && fuzzy.object === 'card') return [fuzzy];

  throw new Error('invalid_card');
}

function findCardPreferEnOrExact_(nameEn, fetchOptions) {
  const url = 'https://api.scryfall.com/cards/named?exact=' + encodeURIComponent(nameEn);
  const card = fetchJsonWithRetry_(url, fetchOptions);
  if (!card || card.object !== 'card') throw new Error('英語名に一致するカードがありません');
  return card;
}

function normalizeCardName_(name) {
  return String(name ?? '').normalize('NFKC').trim().toLowerCase()
    .replace(/\s+/g, ' ').replace(/ ?\/\/ ?/g, '//');
}

function matchesCardName_(name, requestedName) {
  const wanted = normalizeCardName_(requestedName);
  const title = normalizeCardName_(name);
  return wanted && (title === wanted || title.split('//').includes(wanted));
}

function checkPrinting_(card, requestedName) {
  const faces = card.card_faces ?? [];
  const invalid = () => { throw new Error('Scryfall のカード項目が不正です'); };
  if (card.cmc !== undefined && (!Number.isFinite(card.cmc) || card.cmc < 0)) invalid();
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
  if (!card.name?.trim() || !['name', 'printed_name'].some(key =>
    matchesCardName_(card[key], requestedName) ||
    faces.some(face => matchesCardName_(face[key], requestedName)) ||
    (faces.length && faces.every(face => face[key]) &&
      matchesCardName_(faces.map(face => face[key]).join(' // '), requestedName)))) invalid();
}

function checkBudget_(deadline, wait = 0) {
  if (Date.now() + wait >= deadline) throw new DraftError_('time-budget');
}

const SCRYFALL_INTERVAL_MS = 150;

function retryDelay_(response, attempt) {
  const headers = response.getAllHeaders?.() || {};
  const key = Object.keys(headers).find(name => name.toLowerCase() === 'retry-after');
  const raw = String(headers[key] ?? '').trim();
  let delay;
  if (/^\d+$/.test(raw)) delay = Number(raw) * 1000;
  else if (/GMT$/i.test(raw)) delay = Date.parse(raw) - Date.now();
  if (delay > 60000) throw Object.assign(new Error('rate limited'), { status: 429 });
  return delay >= 0 ? Math.max(SCRYFALL_INTERVAL_MS, delay) : Math.min(30000, 1000 * 2 ** attempt);
}

function fetchJsonWithRetry_(url, fetchOptions = {}, maxRetries = 5) {
  const { deadline = Infinity, pacing, ...options } = fetchOptions;
  // Pace consecutive searches as well as image lookups. Retries have their own backoff.
  if (pacing?.sent) {
    checkBudget_(deadline, SCRYFALL_INTERVAL_MS);
    Utilities.sleep(SCRYFALL_INTERVAL_MS);
  }
  if (pacing) pacing.sent = true;
  const retries = maxRetries ?? 5;
  for (let attempt = 0; attempt <= retries; attempt++) {
    checkBudget_(deadline);
    let res;
    try {
      res = UrlFetchApp.fetch(url, options);
    } catch {
      if (attempt === retries) throw new Error('network_error');
    }
    checkBudget_(deadline);
    const code = res?.getResponseCode();
    if (code >= 200 && code < 300) {
      try {
        const result = JSON.parse(res.getContentText());
        if (result && typeof result === 'object' && !Array.isArray(result)) return result;
      } catch {
        // Never include a response body in an exception.
      }
      throw new Error('invalid_json');
    }
    if (attempt >= retries || (res && code !== 429 && !(code >= 500 && code < 600))) {
      const msg = code === 404 ? 'not found' : code === 429 ? 'rate limited' : 'Scryfall HTTP error';
      throw Object.assign(new Error(msg), { status: code });
    }
    const wait = code === 429 ? retryDelay_(res, attempt) : Math.min(8000, 500 * 2 ** attempt);
    checkBudget_(deadline, wait);
    Utilities.sleep(wait);
  }
  throw new Error('retry exceeded');
}

/**
 * 多面カードは face ごとに結合して返す（日本語優先、なければ英語）
 * @param {Object} card - Scryfallカードオブジェクト
 * @param {string} baseKey - 英語フィールド名
 * @param {string} printedKey - 日本語フィールド名
 * @return {string}
 */
function getJoined(card, baseKey, printedKey) {
  if (Array.isArray(card.card_faces) && card.card_faces.length > 0) {
    const parts = card.card_faces.map(function(f) { return (f[printedKey] || f[baseKey] || '').toString(); });
    if (parts.some(Boolean)) return parts.join(' // ');
  }
  return (card[printedKey] || card[baseKey] || '').toString();
}

/**
 * カード画像URL取得（normal サイズ）
 * @param {Object} card - Scryfallカードオブジェクト
 * @return {string} 画像URL
 */
function getImageNormal(card) {
  if (card?.image_uris?.normal) return card.image_uris.normal;
  if (!Array.isArray(card?.card_faces)) return '';
  return card.card_faces.find(face => face?.image_uris?.normal)?.image_uris.normal || '';
}

function hasUsableImage_(card) {
  const url = getImageNormal(card);
  return typeof url === 'string' && url.trim() !== '' &&
    card.image_status !== 'placeholder' && card.image_status !== 'missing';
}

function findImageCardPreferJa(card, fetchOptions, otherPrintings = []) {
  if (card.lang === 'ja' && hasUsableImage_(card)) return card;
  for (const candidate of otherPrintings) {
    if (candidate?.object !== 'card' || candidate.lang !== 'ja' || candidate.name !== card.name) continue;
    try {
      checkPrinting_(candidate, card.name);
    } catch {
      // Skip malformed alternates without discarding the validated primary card.
      continue;
    }
    if (hasUsableImage_(candidate)) return candidate;
  }
  if (card.lang === 'en') return card;
  try {
    const en = findCardPreferEnOrExact_(card.name, fetchOptions);
    if (en.lang === 'en' && en.name === card.name) {
      checkPrinting_(en, card.name);
      if (hasUsableImage_(en)) return en;
    }
  } catch (e) {
    if (e?.status !== 404) throw e;
  }
  return card;
}
