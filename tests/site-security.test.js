import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import * as utils from '../docs/card-utils.js';
import { row, response } from './automation-fixtures.js';

import { html, loadPage, moduleText } from './site-harness.js';

const headers = readFileSync('docs/_headers', 'utf8');
const page = ({ data = [row], ...options } = {}) =>
  loadPage({ ...options, reload: vi.fn(), fetch: vi.fn(async () => response(data)) });

describe('公開画面のセキュリティ', () => {
  it('全インラインコードのハッシュが CSP と一致し、外部 JS/CSS と外部リンクを制約する', () => {
    const digest = createHash('sha256').update(moduleText).digest('base64');
    const scripts = headers.match(/script-src ([^;]+)/)[1];
    expect(scripts).toContain("'sha256-" + digest + "'");
    const css = html.match(/<style>([\s\S]+?)<\/style>/)[1];
    const styleHash = createHash('sha256').update(css).digest('base64');
    expect(headers.match(/style-src ([^;]+)/)[1]).toContain("'sha256-" + styleHash + "'");
    expect(headers).not.toMatch(/unsafe-inline|unsafe-eval/);
    expect(html).not.toMatch(/\sstyle=/);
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

  it('保存済みの同意で GA4 を読み込む前に旧 q を kw に置換する', async () => {
    const saved = { 'edh-analytics-consent': 'granted' };
    const history = { replaceState: vi.fn() };
    const onScript = vi.fn();
    const p = await page({ saved, history, search: '?q=Forest&from=home', hash: '#grid', onScript });
    expect(onScript).toHaveBeenCalledWith('?from=home&kw=Forest');
    expect(history.replaceState).toHaveBeenCalledWith(history.state, '', '?from=home&kw=Forest#grid');
    expect(p.get('q').value).toBe('Forest');
  });

  it('履歴の更新を拒否され旧 q が残る場合は検索だけ復元し GA4 を読み込まない', async () => {
    const history = { replaceState() { throw new Error('disabled'); } };
    const saved = { 'edh-analytics-consent': 'granted' };
    const p = await page({ saved, history, search: '?q=Forest' });
    expect(p.get('q').value).toBe('Forest');
    expect(p.scripts).toHaveLength(0);
    expect(p.window.dataLayer).toBeUndefined();
  });

  it.each([true, false])('GA4 の送信先ページ URL には検索条件もフラグメントも含めない（同意済み %s）', async granted => {
    const saved = granted ? { 'edh-analytics-consent': 'granted' } : {};
    const { window, get } = await page({ saved, search: '?kw=private&lang=en&cmc=1', hash: '#grid' });
    if (!granted) get('analyticsAccept').events.click();
    const configs = window.dataLayer.filter(args => args[0] === 'config');
    expect(configs).toHaveLength(1);
    expect(configs[0][2]).toEqual({ page_location: 'https://example.invalid/cards/' });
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
      expect(get('stat').textContent).toBe('1件');
      expect(get('favCount').textContent).toBe(0);
    });

  it('API 破損時は正常なキャッシュを維持し、キャッシュも破損していれば再試行を表示する', async () => {
    const raw = JSON.stringify({ savedAt: Date.now(), rows: [row] });
    const saved = { 'edh-cards-cache': raw };
    const cached = await page({ saved, data: { ok: false } });
    expect(cached.get('stat').textContent).toBe('1件');
    expect(cached.get('updateStatus').textContent).toContain('エラー');
    expect(saved['edh-cards-cache']).toBe(raw);
    const noCache = await page({ saved: { 'edh-cards-cache': 'bad' }, data: [null] });
    const retry = noCache.elements.find(el => el.textContent === '再試行');
    retry.events.click();
    expect(noCache.location.reload).toHaveBeenCalledOnce();
  });
});
