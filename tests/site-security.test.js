import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { URLSearchParams } from 'node:url';
import vm from 'node:vm';
import { describe, it, expect, vi } from 'vitest';
import * as utils from '../docs/card-utils.js';
import { row, response } from './automation-fixtures.js';

const html = readFileSync('docs/index.html', 'utf8');
const headers = readFileSync('docs/_headers', 'utf8');
const moduleText = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];

function element(tag) {
  return {
    tag, children: [], events: {}, style: {}, dataset: {}, hidden: true, value: '', firstChild: {},
    classList: { add() {}, remove() {}, toggle() {} },
    content: { cloneNode: () => element('template') },
    setAttribute(name, value) { this[name] = value; },
    getAttribute(name) { return this[name]; },
    addEventListener(type, callback) { this.events[type] = callback; },
    append(...items) { this.children.push(...items); },
    appendChild(item) { this.append(item); },
    replaceChildren(...items) { this.children = items; },
  };
}

// Run the shipped module, with its actual utility imports and no external network.
async function page({ saved = {}, data = [row], denied = false, quota = false } = {}) {
  const nodes = new Map();
  const get = key => {
    if (!nodes.has(key)) nodes.set(key, element(key));
    return nodes.get(key);
  };
  const elements = [];
  const document = {
    ...element('document'), documentElement: element('html'), head: element('head'),
    getElementById: get, querySelector: get, querySelectorAll: () => [],
    createDocumentFragment: () => element('fragment'),
    createElement: tag => {
      const node = element(tag);
      elements.push(node);
      return node;
    },
  };
  const context = {
    document, window: {}, utils, bootstrap: { Modal: class { show() {} } },
    location: { search: '?lang=constructor', reload: vi.fn() },
    fetch: vi.fn(async () => response(data)), URLSearchParams, AbortSignal: globalThis.AbortSignal,
    setTimeout: vi.fn(), clearTimeout: vi.fn(),
  };
  const storage = {
    getItem: key => saved[key] ?? null,
    setItem(key, value) {
      if (quota) throw new Error('quota');
      saved[key] = value;
    },
    removeItem(key) { delete saved[key]; },
  };
  // The imported default refers to the outer globalThis. Inject only the storage boundary.
  context.utils = { ...utils, safeStorage: () => utils.safeStorage(() => {
    if (denied) throw new Error('disabled');
    return storage;
  }) };
  const source = moduleText.replace(/import\s*\{([\s\S]*?)\}\s*from\s*'\.\/card-utils\.js[^']*';/,
    (_, names) => 'const {' + names.replace(/\s+as\s+/g, ':') + '} = utils;');
  await vm.runInNewContext('(async () => {' + source + '})()', context, { timeout: 1000 });
  return { ...context, get, elements, scripts: document.head.children };
}

describe('公開画面のセキュリティ', () => {
  it('全インラインコードのハッシュが CSP と一致し、外部 JS/CSS と外部リンクを制約する', () => {
    const digest = createHash('sha256').update(moduleText).digest('base64');
    const scripts = headers.match(/script-src ([^;]+)/)[1];
    expect(scripts).toContain("'sha256-" + digest + "'");
    expect(scripts).not.toMatch(/unsafe-inline|unsafe-eval/);
    for (const directive of ["script-src-attr 'none'", "object-src 'none'", "base-uri 'none'",
      "frame-ancestors 'none'", 'X-Content-Type-Options: nosniff', 'X-Frame-Options: DENY']) {
      expect(headers).toContain(directive);
    }
    expect(html).not.toMatch(/\binnerHTML\b|\bonclick=|<script[^>]+src="[^"]*googletagmanager/i);
    for (const [tag] of html.matchAll(/<a [^>]*target="_blank"[^>]*>/g)) expect(tag).toContain('rel="noopener noreferrer"');
    const bootstrap = [...html.matchAll(/<(?:script|link)[^>]*cdn\.jsdelivr\.net[^>]+>/g)];
    expect(bootstrap).toHaveLength(2);
    for (const [tag] of bootstrap) expect(tag).toMatch(/integrity="sha384-[^"]+" crossorigin="anonymous"/);
  });

  it.each(['javascript:bad', 'data:text/html,x', '//scryfall.com/card', 'https://scryfall.com.host.invalid/x',
    'https://host.invalid@scryfall.com/a', 'https://scryfall.com:8443/x', 'https://scryfall.com\\@other',
    'https://scr\nyfall.com/x', 'https://www.youtube.com/redirect?q=test', {}])(
    '危険・対象外のリンクを許可しない %j', value => {
      for (const key of [utils.KEY_IMG, utils.KEY_YT, utils.KEY_SCRY]) expect(utils.cardUrl(value, key)).toBe('');
    });

  it('過去の HTTP 画像を HTTPS に変換し、正しい短縮動画 URL を保持する', () => {
    expect(utils.cardUrl('http://cards.scryfall.io/a', utils.KEY_IMG)).toBe('https://cards.scryfall.io/a');
    const short = 'https://youtu.be/' + row.ID;
    expect(utils.cardUrl(short, utils.KEY_YT)).toBe(short);
  });

  it('一覧と詳細で未検証のリンクやタグを作らず、危険な画像の行を除く', async () => {
    const title = '<b>森</b>';
    const { elements } = await page({ data: [
      { ...row, Scryfall: 'javascript:bad', 動画URL: 'data:text/html,x', 'カード名 (日本語)': title },
      { ...row, 画像URL: 'data:image/svg+xml,text' },
    ] });
    const images = elements.filter(el => el.className === 'card-img-top');
    expect(images).toHaveLength(1);
    images[0].events.click();
    expect(elements.some(el => el.tag === 'span' && el.textContent === title)).toBe(true);
    const links = elements.filter(el => el.tag === 'a');
    expect(links).toHaveLength(2);
    for (const link of links) {
      expect(link.href).toMatch(/^https:\/\/www\.hareruyamtg\.com\//);
      expect(link.rel).toBe('noopener noreferrer');
    }
  });

  it.each([null, 'denied', 'true', 'GRANTED', 'constructor'])('明示的な同意前には GA4 を読まない %s', async choice => {
    const { scripts, window, get } = await page({ saved: { 'edh-analytics-consent': choice } });
    expect(scripts).toHaveLength(0);
    expect(window.dataLayer).toBeUndefined();
    expect(get('analyticsConsent').hidden).toBe(choice === 'denied');
    get('analyticsDecline').events.click();
    expect(scripts).toHaveLength(0);
    get('analyticsAccept').events.click();
    get('analyticsAccept').events.click();
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toMatch(/^https:\/\/www\.googletagmanager\.com\/gtag\/js\?id=/);
    expect(window.dataLayer[0][2].analytics_storage).toBe('denied');
    expect(window.dataLayer[1][2].analytics_storage).toBe('granted');
  });

  it('同意を取り消したら保存失敗時にも過去の許可を除去する', async () => {
    const saved = { 'edh-analytics-consent': 'granted' };
    const { get, scripts, location } = await page({ saved, quota: true });
    expect(scripts).toHaveLength(1);
    get('analyticsDecline').events.click();
    expect(saved['edh-analytics-consent']).toBeUndefined();
    expect(location.reload).toHaveBeenCalledOnce();
    expect((await page({ saved })).scripts).toHaveLength(0);
  });

  it.each([{ denied: true }, { quota: true }, { saved: { 'edh-favorites': '{', 'edh-cards-cache': '[null]' } },
    { saved: { 'edh-favorites': '{}', 'edh-cards-cache': 'bad', 'edh-lang': '__proto__', 'edh-theme': 'unknown' } }])(
    'ストレージ障害でも新しいカードを描画する %j', async options => {
      const { scripts, get, document } = await page(options);
      expect(scripts).toHaveLength(0);
      expect(document.documentElement.lang).toBe('ja');
      expect(document.documentElement['data-bs-theme']).toBe('light');
      expect(get('stat').textContent).toContain('1 / 全1');
      expect(get('favCount').textContent).toBe(0);
    });

  it('API 破損時は正常なキャッシュを維持し、キャッシュも破損していれば再試行を表示する', async () => {
    const saved = { 'edh-cards-cache': JSON.stringify([row]) };
    const cached = await page({ saved, data: { ok: false } });
    expect(cached.get('stat').textContent).toContain('1 / 全1');
    expect(cached.get('updateStatus').textContent).toContain('エラー');
    expect(saved['edh-cards-cache']).toBe(JSON.stringify([row]));
    const noCache = await page({ saved: { 'edh-cards-cache': 'bad' }, data: [null] });
    const retry = noCache.elements.find(el => el.textContent === '再試行');
    retry.events.click();
    expect(noCache.location.reload).toHaveBeenCalledOnce();
  });
});
