import { describe, expect, it, vi } from 'vitest';
import { buildSearchText, ciSet, filterCards, getCmc, sortCards } from '../docs/card-utils.js';
import { row } from './automation-fixtures.js';
import { loadPage } from './site-harness.js';

const card = {
  ...row, 'カード名 (日本語)': 'きらめくガラス // 裏面', 'カード名 (英語)': 'Glass, Maker // Back',
  オラクルテキスト: '土地・カード１枚を引く。\nDRAW A CARD.', 関連する統率者2: 'もう一人', 関連カード: 'お供',
  'Color Identity': 'Ｕ，Ｒ', Colors: 'G', CMC: '１.５', マナコスト: '{X}{R}',
};
const second = { ...row, 紹介順: 2, 'カード名 (日本語)': '島', 'カード名 (英語)': 'Island' };
const prepared = { ...card, _searchText: buildSearchText(card) };
const DAY = 86400000;
const epoch = Date.parse('2026-01-10T03:00:00Z');
const cache = 'edh-cards-cache';
const stored = age => ({ [cache]: JSON.stringify({ savedAt: epoch - age, rows: [row] }) });
const now = () => epoch;
const click = node => node.events.click({ stopPropagation() {} });
const images = p => p.elements.filter(el => el.className === 'card-img-top');
const star = node => node.children[0].children[1].children[0].children[0];
const shown = p => p.get('grid').children;
const timed = (p, ms) => {
  const task = [...p.timers].find(([, delay]) => delay === ms);
  expect(task).toBeDefined();
  p.timers.delete(task[0]);
  task[0]();
};

describe('検索とソートの境界', () => {
  it.each(['がらす', 'ｷﾗﾒｸ', 'きらめくガラス//裏面', 'ＧＬＡＳＳ，　ｍａＫｅＲ', 'かーど1枚', 'draw   a card',
    'モウ一人', 'お供'])('未加工の行と索引済みの行の双方から %s を検索する', query => {
    expect(filterCards([card, prepared], { query })).toHaveLength(2);
  });

  it('固有色を全半角・無色混在でも正規化し、配列の戻り値を変更しても次回に影響しない', () => {
    ciSet(card).clear();
    expect(ciSet(card)).toEqual(new Set(['U', 'R']));
    expect(ciSet({ 'Color Identity': ['緑白', 'Ｃ', 'b'] })).toEqual(new Set(['W', 'B', 'G']));
    expect(filterCards([card], { colors: ['G', 'C'] })).toEqual([]);
    expect(filterCards([card], { colors: ['U', 'R', 'C'], cmc: '１.５' })).toEqual([card]);
  });

  it.each([NaN, Infinity, -Infinity, 'X', '-1', -2, '0x10', false, [], ' ', null, undefined])(
    '不正または欠損の CMC は数値に変換せず、検索にも一致させない（%j）', CMC => {
      const missing = { CMC };
      expect(getCmc(missing)).toBe(Infinity);
      expect(filterCards([missing], { cmc: 'Infinity' })).toEqual([]);
      expect(sortCards([missing, card, row], 'cmc', 'desc')).toEqual([card, row, missing]);
      expect(sortCards([missing, card, row], 'cmc', 'asc')).toEqual([row, card, missing]);
    });

  it('X を含むマナコストでも数値の CMC を使用し、0 と小数を区別する', () => {
    const zero = { ...card, CMC: 0 };
    expect(filterCards([card, zero], { cmc: 0 })).toEqual([zero]);
    expect(filterCards([card, zero], { cmc: 1.5 })).toEqual([card]);
  });

  it.each([['asc', ['２', '第10話', 'SP-02', 'ＳＰ－０８']], ['desc', ['第10話', '２', 'ＳＰ－０８', 'SP-02']]])(
    '通常回、SP 内で %s に並べ、欠損の相対順を保つ', (dir, expected) => {
      const input = ['', 'SP-02', '第10話', null, '２', 'ＳＰ－０８', '番外編'].map(話数 => ({ 話数 }));
      expect(sortCards(input, 'episode', dir)).toBe(input);
      expect(input.map(r => r.話数)).toEqual([...expected, '', null, '番外編']);
    });
});

describe('キャッシュと取得状態', () => {
  it('タイマーが停止したタブでも復帰時に24時間と7日の両方を検査する', async () => {
    let time = epoch;
    const p = await loadPage({ data: [row], now: () => time });
    const retry = p.elements.find(el => el.textContent === '再試行');
    expect(retry.hidden).toBe(true);
    time += DAY;
    p.document.events.visibilitychange();
    expect(p.get('updateStatus').textContent).toContain('24時間以上');
    expect(retry.hidden).toBe(false);
    time += 6 * DAY;
    p.window.events.pageshow();
    expect(shown(p)).toHaveLength(0);
    expect(p.get('updateStatus').textContent).toContain('期限');
  });

  it('古い保存内容は取得成功時には描画せず、取得した最新の行だけを表示する', async () => {
    const p = await loadPage({ data: [second], saved: stored(DAY), now });
    expect(images(p).map(el => el.alt)).toEqual(['島']);
    expect(p.get('updateStatus').textContent).not.toContain('24時間以上');
  });

  it('成功時刻を保存し、同じデータでも取得成功時に期限を更新する', async () => {
    const saved = stored(2 * 3600000);
    const p = await loadPage({ saved, data: [row], now });
    expect(JSON.parse(saved[cache])).toEqual({ savedAt: epoch, rows: [row] });
    expect(images(p)).toHaveLength(1);
    expect(p.get('updateStatus').textContent).toContain('2026/01/10 12:00 JST');
  });

  it('同じ行のキー順だけが違うときは再描画せず、値の変更時には表示を更新する', async () => {
    const saved = stored(1000);
    const reversed = Object.fromEntries(Object.entries(row).reverse());
    const p = await loadPage({ saved, data: [reversed], now });
    expect(images(p)).toHaveLength(1);
    const refreshed = await loadPage({ saved, data: [second], now });
    expect(images(refreshed).at(-1).alt).toBe('島');
    expect(JSON.parse(saved[cache]).rows).toEqual([second]);
  });

  it.each([0, DAY - 1, DAY, 7 * DAY - 1])('再取得失敗時も期限内の取得日時とエラー、再試行が残る（%i ms）', async age => {
    const reload = vi.fn();
    const saved = stored(age);
    const p = await loadPage({ saved, now, reload, fetch: async () => { throw new Error(); } });
    expect(images(p)).toHaveLength(1);
    const status = p.get('updateStatus');
    expect(status.textContent).toMatch(/エラー.*JST/);
    expect(status.textContent.includes('24時間以上')).toBe(age >= DAY);
    expect(saved).toEqual(stored(age));
    click(p.get('resetBtn'));
    click(p.get('langToggle'));
    expect(status.textContent).toMatch(/error.*JST/i);
    click(p.elements.find(node => node.textContent === 'Retry'));
    expect(reload).toHaveBeenCalledOnce();
  });

  it.each([stored(7 * DAY), stored(-1), { [cache]: JSON.stringify([row]) },
    { [cache]: JSON.stringify({ savedAt: 'yesterday', rows: [row] }) }])(
    '期限切れ・未来・取得時刻不明のキャッシュを表示しない（%#）', async saved => {
      const p = await loadPage({ saved, now, data: { ok: false } });
      expect(images(p)).toHaveLength(0);
      expect(p.get('updateStatus').textContent).toContain('エラー');
      expect(saved[cache]).toBeUndefined();
      click(p.get('langToggle'));
      expect(p.elements.some(n => n.textContent === 'Retry')).toBe(true);
    });

  it.each([[], [{ ...row, 画像URL: 'https://invalid.example/test' }], [{ ...row, CMC: Infinity }],
    [{ ...row, 'カード名 (日本語)': false, 'カード名 (英語)': '' }]])(
    '異常な全件応答で正常なキャッシュを置換しない（%#）', async (...args) => {
      const saved = stored(DAY);
      const p = await loadPage({ saved, now, data: args });
      expect(saved).toEqual(stored(DAY));
      expect(p.get('updateStatus').textContent).toContain('エラー');
    });

  it('日をまたいで開いたページでも保存期限で表示を終了し、モーダルを閉じる', async () => {
    let time = epoch;
    const p = await loadPage({ saved: stored(7 * DAY - 1000), now: () => time, data: null });
    click(images(p)[0]);
    time += 1001;
    timed(p, 1000);
    expect(shown(p)).toHaveLength(0);
    expect(p.get('cardModal').classList.contains('show')).toBe(false);
    expect(p.get('updateStatus').textContent).toContain('期限');
  });
});

describe('配信モジュールの操作', () => {
  it('空白キーで画像を開き、キーリピートや入力欄・変換中の矢印を奪わない', async () => {
    const p = await loadPage({ data: [row, second] });
    const img = images(p)[0];
    const preventDefault = vi.fn();
    img.events.keydown({ key: ' ', repeat: true, preventDefault });
    expect(p.get('cardModal').classList.contains('show')).toBe(false);
    img.events.keydown({ key: ' ', preventDefault });
    expect(p.get('cardModal').classList.contains('show')).toBe(true);
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'SELECT' }, { isContentEditable: true }]) {
      p.document.events.keydown({ key: 'ArrowRight', target, preventDefault });
    }
    p.document.events.keydown({ key: 'ArrowRight', isComposing: true, preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(p.get('modalImg').alt).toBe('森');
  });

  it('横スワイプだけで前後移動し、縦スクロールやキャンセルを無視する', async () => {
    const p = await loadPage({ data: [row, second] });
    click(images(p)[0]);
    const body = p.get('#cardModal .modal-body').events;
    const start = () => body.touchstart({ touches: [{ clientX: 100, clientY: 0 }] });
    const end = (clientX, clientY) => body.touchend({ changedTouches: [{ clientX, clientY }] });
    start(); end(0, 130);
    start(); body.touchcancel(); end(0, 0);
    expect(p.get('modalImg').alt).toBe('森');
    start(); end(0, 10);
    expect(p.get('modalImg').alt).toBe('島');
    start(); end(200, 0);
    expect(p.get('modalImg').alt).toBe('森');
  });

  it('Bootstrap のスクリプトが読めない場合も検索と検証済みの画像を開く操作を残す', async () => {
    const p = await loadPage({ data: [row], withBootstrap: false });
    expect(p.get('filterToggleBtn').hidden).toBe(true);
    expect(p.get('filterDesktopSlot').classList.contains('d-none')).toBe(false);
    expect(shown(p)).toHaveLength(1);
    p.window.open = vi.fn();
    click(images(p)[0]);
    expect(p.window.open).toHaveBeenCalledWith(row.画像URL, '_blank', 'noopener,noreferrer');
  });

  it('再描画で元の画像が外れた場合には表示中の画像にフォーカスを戻す', async () => {
    const p = await loadPage({ data: [row, second] });
    const initial = images(p)[0];
    click(initial);
    initial.isConnected = false;
    click(p.get('langToggle'));
    new p.bootstrap.Modal().hide();
    expect(images(p)[2].focused).toBe(true);
  });

  it('追加表示時は既存要素を維持し、各画像は一度だけ作る', async () => {
    const p = await loadPage({ data: Array.from({ length: 121 }, (_, i) => ({ ...row, 紹介順: i + 1 })) });
    const first = shown(p)[0];
    for (const count of [60, 120, 121]) {
      if (count > 60) click(p.get('loadMoreBtn'));
      expect(shown(p)).toHaveLength(count);
      expect(shown(p)[0]).toBe(first);
      expect(images(p)).toHaveLength(count);
    }
    expect(p.get('loadMoreWrap').classList.contains('d-none')).toBe(true);
  });

  it('同名の星とモーダルを同期し、お気に入りのみで解除すると残ったカードへ移る', async () => {
    const saved = {};
    const p = await loadPage({ saved, data: [row, { ...row, 紹介順: 3 }, second] });
    click(star(shown(p)[0]));
    expect(star(shown(p)[1]).textContent).toBe('★');
    click(star(shown(p)[2]));
    click(p.get('favFilter'));
    click(images(p).at(-3));
    const modalStar = () => p.get('modalMeta').children[0].children[0];
    click(modalStar());
    expect(JSON.parse(saved['edh-favorites'])).toEqual(['島']);
    expect(shown(p)).toHaveLength(1);
    expect(p.get('modalImg').alt).toBe('島');
    click(modalStar());
    expect(shown(p)).toHaveLength(0);
    expect(p.get('cardModal').classList.contains('show')).toBe(false);
  });

  it('検索、色、CMC、リセット、言語・テーマの保存が独立して動く', async () => {
    const saved = { 'edh-lang': 'ja', 'edh-theme': 'dark' };
    const p = await loadPage({ saved, search: '?lang=en', data: [card, second] });
    expect(p.document.documentElement.lang).toBe('en');
    expect(p.get('themeToggle')['aria-label']).toMatch(/light/i);
    click(p.get('themeToggle'));
    expect(saved['edh-theme']).toBe('light');
    for (const id of ['cU', 'cR']) p.get(id).checked = true;
    p.get('cmcFilter').value = '1.5';
    p.get('q').value = 'がらす';
    p.get('q').events.input({ target: p.get('q') });
    timed(p, 120);
    expect(shown(p)).toHaveLength(1);
    expect(images(p).at(-1).alt).toContain('Glass');
    click(p.get('langToggle'));
    expect(saved['edh-lang']).toBe('ja');
    expect(p.get('themeToggle')['aria-label']).toContain('ダーク');
    click(p.get('resetBtn'));
    expect(shown(p)).toHaveLength(2);
    expect(p.get('cR').checked).toBe(false);
  });

  it('キーボードで詳細を開き、端・修飾キー・閉じた後の矢印を正しく扱う', async () => {
    const p = await loadPage({ data: [row, second] });
    const img = images(p)[0];
    const prev = p.get('modalPrev'), next = p.get('modalNext');
    const preventDefault = vi.fn();
    img.events.keydown({ key: 'Enter', preventDefault });
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    const keydown = p.document.events.keydown;
    keydown({ key: 'ArrowRight', altKey: true, preventDefault });
    expect(p.get('modalImg').alt).toBe('森');
    keydown({ key: 'ArrowRight', preventDefault });
    expect(p.get('modalImg').alt).toBe('島');
    expect(next.disabled).toBe(true);
    click(p.get('langToggle'));
    expect(p.get('modalImg').alt).toBe('Island');
    click(prev);
    expect(p.get('modalImg').alt).toBe('Forest');
    new p.bootstrap.Modal().hide();
    preventDefault.mockClear();
    keydown({ key: 'ArrowRight', preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    expect(img.focused).toBe(true);
  });
});
