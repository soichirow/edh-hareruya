import process from 'node:process';
import { contentUrl, orderKey, validateId, validateRows, validateRepairs } from './schema.mjs';

const GAS_ERRORS = {
  invalid_json: '送信したJSONの形式が不正です',
  token_not_configured: 'GAS側の認証トークンが未設定です',
  token_too_short: 'GAS側の認証トークンは32文字以上必要です',
  unauthorized: 'GASの認証に失敗しました',
  approval_required: '反映には承認が必要です',
  unknown_action: 'GASが対応していない操作です',
  header_mismatch: 'シートの存在と列構成を確認してください',
  duplicate_key: '動画IDと紹介順が重複しています',
  invalid_input: '送信項目と対象の指定を確認してください',
  draft_changed: '下書きの対象が変わりました。再確認してください',
  lock_timeout: 'シートの更新ロックを取得できませんでした',
  row_limit: '公開APIの3000行上限に達するため停止しました',
  property_limit: 'GASの保存容量が不足しています。管理ハッシュと空き容量を確認してください',
  operation_failed: '処理結果が不明です。再送せずシートを照合してください',
};

function validateExpectedKeys(keys, videoId) {
  if (!Array.isArray(keys) || !keys.length) {
    throw new Error('--expected-keys に重複のない対象キーを指定してください');
  }
  const canonical = new Set();
  for (const key of keys) {
    // --all can include existing non-YouTube keys for special episodes.
    const match = typeof key === 'string' && /^(\w[\w-]{0,63}|-[\w-]{10}):([1-9]\d*(?:\.\d+)?)$/.exec(key);
    if (!match || (videoId && videoId !== match[1])) {
      throw new Error('--expected-keys は対象の動画ID:紹介順をカンマで区切って指定してください');
    }
    canonical.add(match[1] + ':' + orderKey(match[2]));
  }
  if (canonical.size !== keys.length) throw new Error('--expected-keys に重複のない対象キーを指定してください');
  return [...canonical];
}

function payloadFor(command, data, { confirm, dryRun, videoId, all, expectedKeys }) {
  if (command === 'push-draft') {
    validateRows(data.rows);
    return { action: 'upsert_draft', rows: data.rows };
  }
  if (command === 'publish-draft') {
    if (confirm !== true && dryRun !== true) throw new Error('公開には --confirm が必要です');
    if ((videoId !== undefined) === (all === true)) throw new Error('--video-id または --all のどちらか一方が必要です');
    if (videoId !== undefined) validateId(videoId);
    if (expectedKeys !== undefined) expectedKeys = validateExpectedKeys(expectedKeys, videoId);
    return { action: 'publish_draft', approved: true, videoId, all, expectedKeys };
  }
  if (command === 'repair-cards') {
    if (confirm !== true) throw new Error('修正にはドライランでも --confirm が必要です');
    const repairs = Array.isArray(data) ? data : data.repairs;
    validateRepairs(repairs);
    return { action: 'repair_cards', approved: true, repairs };
  }
  throw new Error('未対応の操作です');
}

function summarize(payload) {
  const targets = payload.rows?.map(row => [row.ID, row.紹介順]) ??
    payload.repairs?.map(item => [item.videoId, item.order]);
  if (targets) return { action: payload.action, count: targets.length, targets };
  const summary = { action: payload.action, videoId: payload.videoId ?? '全動画' };
  if (payload.expectedKeys) summary.expectedKeys = payload.expectedKeys;
  return summary;
}

async function post(url, token, payload, fetchFn) {
  const signal = globalThis.AbortSignal.timeout(90000);
  const response = await fetchFn(url, {
    method: 'POST', signal, redirect: 'manual',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, ...payload }),
  });
  // Apps Script ContentService returns a redirect to a single-use GET URL.
  if (response.status !== 302 && response.status !== 303) return response;
  const location = contentUrl(response.headers.get('location'));
  if (location.includes(token) || location.includes(encodeURIComponent(token))) throw new Error('転送先が不正です');
  return fetchFn(location, { method: 'GET', signal, redirect: 'error' });
}

function checkedResult(result, payload) {
  const uncertain = () => { throw new Error('GAS の処理件数が不明です。再送せずシートを照合してください'); };
  const count = key => {
    const value = result?.[key];
    if (!Number.isSafeInteger(value) || value < 0) uncertain();
    return value;
  };
  const updated = count('updated');
  if (payload.repairs) {
    const keys = new Set(payload.repairs.map(item => item.videoId + ':' + orderKey(item.order)));
    for (const name of ['notFound', 'conflicts']) {
      if (!Array.isArray(result[name])) uncertain();
      for (const item of result[name]) {
        let key;
        try { key = orderKey(item?.order); } catch { uncertain(); }
        if (typeof item?.videoId !== 'string' || !keys.delete(item.videoId + ':' + key)) uncertain();
      }
    }
    const skipped = result.skipped === undefined ? 0 : count('skipped');
    if (updated + skipped !== keys.size) uncertain();
    return { updated, ...(skipped ? { skipped } : {}), notFound: result.notFound.length, conflicts: result.conflicts.length };
  }
  const inserted = count('inserted');
  const skipped = count('skipped');
  const total = inserted + updated + skipped;
  if (!Number.isSafeInteger(total)) uncertain();
  if (payload.rows) {
    if (total !== payload.rows.length || total !== count('total')) uncertain();
    return { inserted, updated, skipped, total };
  }
  const ids = result.videoIds;
  const allowedIds = payload.expectedKeys && new Set(payload.expectedKeys.map(key => key.split(':')[0]));
  if ((payload.expectedKeys && total !== payload.expectedKeys.length) || !Array.isArray(ids) ||
      new Set(ids).size !== ids.length || ids.length > inserted + updated ||
      (inserted + updated > 0 && !ids.length) ||
      ids.some(id => typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) ||
        (payload.videoId && id !== payload.videoId) ||
        (allowedIds && !allowedIds.has(id)))) uncertain();
  return { inserted, updated, skipped };
}

export async function send(command, data, options, { env = process.env, fetchFn = fetch } = {}) {
  const payload = payloadFor(command, data, options);
  const summary = summarize(payload);
  if (options.dryRun) return { dryRun: true, ...summary };
  const url = env.OTAKU_GAS_WEBHOOK_URL;
  const token = env.OTAKU_GAS_TOKEN;
  if (typeof url !== 'string' || typeof token !== 'string' || !url.trim() || !token.trim()) throw new Error('OTAKU_GAS_WEBHOOK_URL と OTAKU_GAS_TOKEN を設定してください');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(url)) {
    throw new Error('GAS 送信先は https://script.google.com/macros/s/デプロイID/exec に限定されます');
  }
  if (token.length < 32 || token.length > 256 || /[\s\p{Cc}]/u.test(token)) throw new Error('認証トークンは空白なしの32〜256文字で設定してください');
  if (url.includes(token) || JSON.stringify(payload).includes(JSON.stringify(token).slice(1, -1))) {
    throw new Error('認証情報と一致する送信項目があります');
  }
  let response, json;
  try {
    response = await post(url, token, payload, fetchFn);
    json = await response.json();
  } catch {
    throw new Error('GAS の送信結果が不明です。再送せずシートを照合してください');
  }
  if (response.ok !== true || response.status !== 200) {
    throw new Error('GAS の応答を確認できません。再送せずシートを照合してください');
  }
  if (json?.ok !== true) {
    const code = json?.error;
    if (json?.ok === false && typeof code === 'string' && Object.hasOwn(GAS_ERRORS, code)) {
      throw new Error(GAS_ERRORS[code] + ' (' + code + ')');
    }
    throw new Error('GAS の成功を確認できません（HTTP ' + response.status + '）。再送せずシートを照合してください');
  }
  const result = checkedResult(json.result, payload);
  return { ok: true, ...summary, result };
}
