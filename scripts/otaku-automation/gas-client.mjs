import process from 'node:process';
import { URL } from 'node:url';
import { validateId, validateRows, validateRepairs } from './schema.mjs';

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
  operation_failed: '処理結果が不明です。再送せずシートを照合してください',
};

function validateExpectedKeys(keys, videoId) {
  if (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length) {
    throw new Error('--expected-keys に重複のない対象キーを指定してください');
  }
  for (const key of keys) {
    const match = typeof key === 'string' && /^([a-zA-Z0-9_-]+):([1-9]\d*)$/.exec(key);
    if (!match || !Number.isSafeInteger(Number(match[2])) || (videoId && videoId !== match[1])) {
      throw new Error('--expected-keys は対象の動画ID:紹介順をカンマで区切って指定してください');
    }
  }
}

function payloadFor(command, data, { confirm, dryRun, videoId, all, expectedKeys }) {
  if (command === 'push-draft') {
    validateRows(data.rows);
    return { action: 'upsert_draft', rows: data.rows };
  }
  if (command === 'publish-draft') {
    if (!confirm && !dryRun) throw new Error('公開には --confirm が必要です');
    if ((videoId !== undefined) === (all === true)) throw new Error('--video-id または --all のどちらか一方が必要です');
    if (videoId !== undefined) validateId(videoId);
    if (expectedKeys !== undefined) validateExpectedKeys(expectedKeys, videoId);
    return { action: 'publish_draft', approved: true, videoId, all, expectedKeys };
  }
  if (command === 'repair-cards') {
    if (!confirm) throw new Error('修正にはドライランでも --confirm が必要です');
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
  const location = new URL(response.headers.get('location'));
  if (location.origin !== 'https://script.googleusercontent.com') throw new Error();
  return fetchFn(location.href, { signal, redirect: 'error' });
}

export async function send(command, data, options, { env = process.env, fetchFn = fetch } = {}) {
  const payload = payloadFor(command, data, options);
  const summary = summarize(payload);
  if (options.dryRun) return { dryRun: true, ...summary };
  const url = env.OTAKU_GAS_WEBHOOK_URL;
  const token = env.OTAKU_GAS_TOKEN;
  if (!url?.trim() || !token?.trim()) throw new Error('OTAKU_GAS_WEBHOOK_URL と OTAKU_GAS_TOKEN を設定してください');
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[a-zA-Z0-9_-]+\/exec$/.test(url)) {
    throw new Error('GAS 送信先は https://script.google.com/macros/s/デプロイID/exec に限定されます');
  }
  let response, json;
  try {
    response = await post(url, token, payload, fetchFn);
    json = await response.json();
  } catch {
    throw new Error('GAS の送信結果が不明です。再送せずシートを照合してください');
  }
  if (!response.ok || json?.ok !== true) {
    const code = json?.error;
    if (typeof code === 'string' && Object.hasOwn(GAS_ERRORS, code)) {
      throw new Error(GAS_ERRORS[code] + ' (' + code + ')');
    }
    throw new Error('GAS の成功を確認できません（HTTP ' + response.status + '）。再送せずシートを照合してください');
  }
  const result = {};
  for (const key of ['inserted', 'updated', 'skipped', 'total']) {
    if (Number.isInteger(json.result?.[key])) result[key] = json.result[key];
  }
  for (const key of ['notFound', 'conflicts']) {
    if (Array.isArray(json.result?.[key])) result[key] = json.result[key].length;
  }
  return { ok: true, ...summary, result };
}
