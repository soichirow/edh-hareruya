import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';

const read = (p) => readFileSync(p, 'utf8');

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
    const html = read('docs/index.html');
    expect(html).toContain('<link rel="canonical" href="https://commander-hareruya.so1ro.com/">');
    expect(html).toContain('<meta property="og:url" content="https://commander-hareruya.so1ro.com/">');
    expect(html).toContain('<meta property="og:image" content="https://commander-hareruya.so1ro.com/og-image.png">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('href="https://9cards.so1ro.com/"');
    expect(html).toContain('href="https://so1ro.com/"');
    expect(html).toContain('href="https://pearon.so1ro.com/"');

    const ldMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(ldMatch).toBeTruthy();
    const ld = JSON.parse(ldMatch[1]);
    expect(ld['@type']).toBe('WebApplication');
    expect(ld.url).toBe('https://commander-hareruya.so1ro.com/');
  });

  it('robots.txt / sitemap.xml / _headers が整合している', () => {
    const robots = read('docs/robots.txt');
    expect(robots).toContain('Sitemap: https://commander-hareruya.so1ro.com/sitemap.xml');

    const sitemap = read('docs/sitemap.xml');
    expect(sitemap).toContain('<loc>https://commander-hareruya.so1ro.com/</loc>');

    const headers = read('docs/_headers');
    expect(headers).toContain('https://cdn.jsdelivr.net');
    expect(headers).toContain('https://script.google.com');
    expect(headers).toContain('https://cards.scryfall.io');
    expect(headers).toContain('https://svgs.scryfall.io');
    expect(headers).toContain('https://www.googletagmanager.com');
  });
});
