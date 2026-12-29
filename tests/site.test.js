import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { URL } from 'node:url';

const read = (p) => readFileSync(p, 'utf8');
const html = read('docs/index.html');
const headers = read('docs/_headers');
const sitemap = read('docs/sitemap.xml');
const root = 'https://commander-hareruya.so1ro.com/';
const tags = pattern => [...html.matchAll(pattern)].map(([tag]) =>
  Object.fromEntries([...tag.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [key, value])));
const meta = Object.fromEntries(tags(/<meta [^>]+>/g).map(tag => [tag.property ?? tag.name, tag.content]));
const structured = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);

describe('Cloudflare / SEO / 公開設定', () => {
  it('公開に必要なファイルが揃っている', () => {
    for (const file of [
      'wrangler.jsonc',
      'docs/index.html',
      'docs/card-utils.js',
      'docs/_headers',
      'docs/robots.txt',
      'docs/sitemap.xml',
      'docs/og-image.png',
    ]) {
      expect(existsSync(file), `${file} is missing`).toBe(true);
    }
  });

  it('公開する運用文書のリンクは配信対象内の資産だけを参照する', () => {
    const markdown = read('docs/site-governance.md');
    const base = new URL('site-governance.md', root);
    const links = [...markdown.matchAll(/\]\(\s*<?([^\s)>]+)|^\s*\[[^\]]+\]:\s*<?([^\s>]+)/gm)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, inline, reference] of links) {
      const href = inline ?? reference;
      const url = new URL(href, base);
      if (url.origin !== base.origin) continue;
      expect(decodeURIComponent(href)).not.toMatch(/(?:^|\/)\.\.(?:\/|$)/);
      const path = decodeURIComponent(url.pathname);
      expect(path).not.toMatch(/\/(?:_headers|_redirects|\.\.?)(?:\/|$)/);
      expect(existsSync('docs' + path), href).toBe(true);
    }
  });

  it('wrangler.jsonc が commander-hareruya.so1ro.com を指し docs を配信する', () => {
    const cfg = JSON.parse(read('wrangler.jsonc'));
    expect(cfg.name).toBe('commander-hareruya');
    expect(cfg.workers_dev).toBe(false);
    expect(cfg.assets.directory).toBe('./docs');
    expect(cfg.routes[0]).toEqual({
      pattern: 'commander-hareruya.so1ro.com',
      custom_domain: true,
    });
  });

  it('docs/index.html の SEO / OGP / JSON-LD / 相互リンクが正しい', () => {
    expect(html).toContain('<link rel="canonical" href="https://commander-hareruya.so1ro.com/">');
    expect(html).toContain('<meta property="og:url" content="https://commander-hareruya.so1ro.com/">');
    expect(html).toContain('<meta property="og:image" content="https://commander-hareruya.so1ro.com/og-image.png">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('href="https://9cards.so1ro.com/"');
    expect(html).toContain('href="https://so1ro.com/"');
    expect(html).toContain('href="https://pearon.so1ro.com/"');

    expect(structured['@type']).toBe('WebApplication');
    expect(structured.url).toBe(root);
  });

  it('robots.txt / sitemap.xml / _headers が整合している', () => {
    const robots = read('docs/robots.txt');
    expect(robots).toContain('Sitemap: https://commander-hareruya.so1ro.com/sitemap.xml');

    expect(sitemap).toContain('<loc>https://commander-hareruya.so1ro.com/</loc>');

    expect(headers).toContain('https://cdn.jsdelivr.net');
    expect(headers).toContain('https://script.google.com');
    expect(headers).toContain('https://cards.scryfall.io');
    expect(headers).toContain('https://svgs.scryfall.io');
    expect(headers).toContain('https://www.googletagmanager.com');
  });

  it('正規URLとサイト名を検索用の構造化データと両方の共有カードで揃える', () => {
    const name = html.match(/<title>([^<]+)<\/title>/)[1];
    const canonical = tags(/<link [^>]+>/g).filter(tag => tag.rel === 'canonical');
    expect(canonical.map(tag => tag.href)).toEqual([root]);
    expect(meta['og:url']).toBe(root);
    expect(meta['og:site_name']).toBe(name);
    expect(meta.description).toContain('非公式');
    for (const prefix of ['og:', 'twitter:']) {
      expect(meta[prefix + 'title']).toBe(name);
      expect(meta[prefix + 'description']).toBe(meta.description);
    }
    expect(structured).toMatchObject({
      '@context': 'https://schema.org', name, url: root, description: meta.description,
      isPartOf: { '@type': 'WebSite', name, url: root },
      inLanguage: ['ja', 'en'], isAccessibleForFree: true, offers: { '@type': 'Offer', price: '0' },
    });
    expect(structured['@id']).not.toBe(structured.isPartOf['@id']);
  });

  it('共有画像の宣言を実際のPNGの形式・寸法と照合し、両サービスに代替テキストを渡す', () => {
    const png = readFileSync('docs/og-image.png');
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(png.subarray(12, 16).toString()).toBe('IHDR');
    expect(meta['og:image:type']).toBe('image/png');
    expect(png.readUInt32BE(16)).toBe(Number(meta['og:image:width']));
    expect(png.readUInt32BE(20)).toBe(Number(meta['og:image:height']));
    expect(structured.image).toBe(root + 'og-image.png');
    for (const prefix of ['og:image', 'twitter:image']) {
      expect(meta[prefix]).toBe(structured.image);
      expect(meta[prefix + ':alt']).toMatch(/\S/);
    }
  });

  it('サイトマップの最終更新日は実在する日付で、構造化データとも一致する', () => {
    const dates = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map(m => m[1]);
    expect(dates).toEqual([structured.dateModified]);
    expect(dates[0]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(new Date(dates[0]).toISOString().slice(0, 10)).toBe(dates[0]);
    expect(read('docs/robots.txt')).not.toMatch(/^Disallow:\s*\/\s*$/mi);
  });

  it('画面の動画出典とREADMEが確認済みの晴れる屋公式ハンドルを参照する', () => {
    const channel = 'https://www.youtube.com/@hareruya_mtg';
    const link = tags(/<a [^>]+>/g).find(tag => tag.id === 'videoSource');
    expect(link).toMatchObject({ href: channel, target: '_blank', rel: 'noopener noreferrer' });
    expect(read('README.md').match(/https:\/\/www\.youtube\.com\/@[\w-]+/g)).toEqual([channel]);
  });

  it('モジュールの事前読み込みと実際のURLが一致し、同意前の通信準備に解析先を含めない', () => {
    const links = tags(/<link [^>]+>/g);
    const moduleUrl = html.match(/from '(\.\/card-utils\.js[^']*)'/)[1];
    expect(links.filter(l => l.rel === 'modulepreload').map(l => l.href)).toEqual([moduleUrl]);
    const hints = links.filter(l => ['preconnect', 'dns-prefetch'].includes(l.rel));
    expect(hints.map(l => new URL(l.href).hostname).sort()).toEqual([
      'cards.scryfall.io', 'script.google.com', 'script.googleusercontent.com', 'svgs.scryfall.io',
    ]);
    expect(html).toMatch(/<script (?=[^>]*\bdefer\b)[^>]*src="[^"]*bootstrap\.bundle\.min\.js"/);
  });

  it('外部リソースの許可先はHTTPSに限定し、Bootstrapの版とCSPのパスを揃える', () => {
    const csp = headers.split('\n').find(line => line.includes('Content-Security-Policy:'));
    expect(csp.length).toBeLessThanOrEqual(2000);
    const sources = csp.slice(csp.indexOf(':') + 1).split(';')
      .flatMap(part => part.trim().split(/\s+/).slice(1))
      .filter(value => !value.startsWith("'") && value !== 'data:');
    for (const source of sources) expect(source).toMatch(/^https:\/\//);
    const resources = tags(/<(?:script|link) [^>]*cdn\.jsdelivr\.net[^>]*>/g);
    const allowed = sources.filter(source => new URL(source).hostname === 'cdn.jsdelivr.net');
    expect(allowed.sort()).toEqual(resources.map(r => r.src ?? r.href).sort());
  });

  it('見出し・スキップ先・支援技術から参照する要素が一意に存在する', () => {
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(html).toContain('<html lang="ja">');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toMatch(/<h2 [^>]*id="cardsTitle"/);
    expect(html).toMatch(/<a [^>]*href="#grid"/);
    for (const [, list] of html.matchAll(/(?:aria-(?:controls|labelledby|describedby)|for)="([^"]+)"/g)) {
      for (const id of list.split(/\s+/)) expect(ids).toContain(id);
    }
    for (const tag of tags(/<img [^>]+>/g)) {
      expect(tag).toHaveProperty('alt');
      expect(Number(tag.width)).toBeGreaterThan(0);
      expect(Number(tag.height)).toBeGreaterThan(0);
    }
    const css = html.match(/<style>([\s\S]+?)<\/style>/)[1];
    const coarseIdx = css.indexOf('@media (pointer: coarse)');
    expect(coarseIdx).toBeGreaterThan(-1);
    const coarseMatch = css.slice(coarseIdx).match(/^@media\s*\(pointer:\s*coarse\)[^{]*\{((?:[^{}]|\{[^{}]*\})*)\}/);
    expect(coarseMatch).not.toBeNull();
    const coarseRule = coarseMatch[1].match(/#filterPanel\s*:is\(\.form-control,\s*\.form-select\)\s*\{\s*font-size:\s*1rem;\s*\}/);
    expect(coarseRule).not.toBeNull();
    const afterCoarse = coarseMatch[1].slice(coarseRule.index + coarseRule[0].length) + css.slice(coarseIdx + coarseMatch[0].length);
    expect(afterCoarse).not.toMatch(/(?:\.form-control\b|\.form-select\b|\.filter-fields\b|#q\b|#presenter\b|#cmcFilter\b|#sortKey\b|#sortDir\b)[^{}]*\{[^}]*\bfont(?:-size)?\s*:/);
    const desktopBlock = css.match(/@media\s*\(min-width:\s*992px\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/)[1];
    const cols = desktopBlock.match(/\.filter-fields\s*\{\s*grid-template-columns:\s*minmax\([^)]+\)\s+minmax\(([\d.]+)rem,\s*[^)]+\)\s+[\d.]+rem\s+([\d.]+)rem\s+[\d.]+rem;\s*\}/);
    expect(cols).not.toBeNull();
    expect(Number(cols[1])).toBeGreaterThanOrEqual(14.25);
    expect(Number(cols[2])).toBeGreaterThanOrEqual(10);
  });
});
