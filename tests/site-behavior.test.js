import { describe, expect, it, vi } from 'vitest';
import { buildSearchText, ciSet, filterCards, getCmc, sortCards } from '../docs/card-utils.js';
import { row } from './automation-fixtures.js';
import { URLSearchParams } from 'node:url';
import { html, loadPage } from './site-harness.js';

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

  it.each([['ja', '更新中 保存データ（前回取得 2026/01/10 10:00 JST）'],
    ['en', 'Updating… Saved data (last fetched 2026/01/10 10:00 JST)']])(
    '更新中は保存データの前回取得時刻を明記し、成功後は新しい時刻に切り替える（%s）', async (lang, expected) => {
      let during;
      const p = await loadPage({ saved: stored(2 * 3600000), data: [row], now, search: '?lang=' + lang,
        onFetch: get => { during = get('updateStatus').textContent; } });
      expect(during).toBe(expected);
      expect(p.get('updateStatus').textContent).toMatch(/^(取得|Fetched) 2026\/01\/10 12:00 JST$/);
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
  it('先頭の1枚だけ優先し、7枚目以降は領域を確保して遅延読み込みする', async () => {
    const p = await loadPage({ data: Array.from({ length: 61 }, (_, i) => ({ ...row, 紹介順: i + 1 })) });
    click(p.get('loadMoreBtn'));
    const cards = images(p);
    expect(cards).toHaveLength(61);
    expect(cards.filter(img => img.fetchPriority === 'high')).toEqual([cards[0]]);
    for (const [i, img] of cards.entries()) {
      expect(img).toMatchObject({
        width: 488, height: 680, decoding: 'async', loading: i < 6 ? 'eager' : 'lazy', alt: '森',
      });
    }
  });

  it('画像取得失敗時は同じ場所に説明を表示し、カード名のリンクを残す', async () => {
    const p = await loadPage({ data: [row] });
    const img = images(p)[0];
    img.replaceWith = vi.fn();
    img.onerror();
    expect(img.replaceWith).toHaveBeenCalledWith(expect.objectContaining({
      className: 'image-unavailable', textContent: '画像を読み込めません',
    }));
    expect(p.elements.some(el => el.href === row.Scryfall && el.textContent === '森')).toBe(true);
  });

  it('話数と動画がなくても一覧と詳細でマナ総量とプレゼンターを別々の要素にする', async () => {
    const p = await loadPage({ data: [{ ...row, 話数: '', 動画URL: '', プレゼンター: 'トロピ大塚' }] });
    click(images(p)[0]);
    const details = p.elements.filter(el => el.className?.startsWith('meta '));
    expect(details).toHaveLength(2);
    for (const info of details) {
      expect(info.children.slice(1, 3)).toMatchObject([
        { tag: 'span', textContent: 'マナ総量 0' }, { tag: 'span', textContent: 'トロピ大塚' },
      ]);
    }
  });

  it('話数のない特別企画では検証済みの動画URLだけを一覧と詳細に表示する', async () => {
    const p = await loadPage({ data: [{ ...row, 話数: '' }, { ...second, 話数: '', 動画URL: 'https://example.invalid/a' }] });
    click(images(p)[0]);
    const links = p.elements.filter(el => el.tag === 'a' && el.textContent === '動画');
    expect(links.map(link => link.href)).toEqual([row.動画URL, row.動画URL]);
    expect(links.every(link => link.rel === 'noopener noreferrer')).toBe(true);
    expect(p.elements.some(el => el.textContent === '話')).toBe(false);
  });

  it('モーダルの読み上げ名は移動先と表示言語に追従し、代替表示ではダイアログを予告しない', async () => {
    const p = await loadPage({ data: [row, second] });
    const img = images(p)[0];
    expect(img).toMatchObject({ 'aria-haspopup': 'dialog', 'aria-controls': 'cardModal', 'aria-label': '画像を拡大 森' });
    click(img);
    expect(p.get('modalTitle').textContent).toBe('森');
    click(p.get('modalNext'));
    expect(p.get('modalTitle').textContent).toBe('島');
    click(p.get('langToggle'));
    expect(p.get('modalTitle').textContent).toBe('Island');
    expect(p.get('modalNext')['aria-label']).toBe('Next card');
    const offline = await loadPage({ data: [row], withBootstrap: false });
    expect(images(offline)[0]).not.toHaveProperty('aria-haspopup');
  });

  it('検索中のEscはモバイルのパネルだけを閉じ、変換中やデスクトップの標準操作を妨げない', async () => {
    const p = await loadPage({ data: [row] });
    const offcanvas = p.get('filterOffcanvas');
    const query = p.get('q');
    const escape = { key: 'Escape', preventDefault: vi.fn(), stopPropagation: vi.fn() };
    query.events.keydown(escape);
    expect(escape.preventDefault).not.toHaveBeenCalled();
    offcanvas.events['show.bs.offcanvas']();
    query.events.keydown({ ...escape, key: 'Tab' });
    query.events.keydown({ ...escape, isComposing: true });
    expect(escape.preventDefault).not.toHaveBeenCalled();
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
    query.events.keydown(escape);
    expect(escape.preventDefault).toHaveBeenCalledOnce();
    expect(escape.stopPropagation).toHaveBeenCalledOnce();
    offcanvas.events['hidden.bs.offcanvas']();
    query.events.keydown(escape);
    expect(escape.preventDefault).toHaveBeenCalledOnce();
  });

  it('モバイルフィルターの開閉状態とラベルを同期し、検索解除後に入力へ戻す', async () => {
    const p = await loadPage({ data: [row] });
    const offcanvas = p.get('filterOffcanvas');
    offcanvas.events['show.bs.offcanvas']();
    expect(p.get('filterToggleBtn')['aria-expanded']).toBe('true');
    expect(p.get('filterMobileSlot').children).toContain(p.get('filterPanel'));
    p.get('q').value = '森';
    click(p.get('qClear'));
    expect(p.get('q').focused).toBe(true);
    offcanvas.events['hidden.bs.offcanvas']();
    expect(p.get('filterToggleBtn')['aria-expanded']).toBe('false');
    expect(p.get('filterDesktopSlot').children).toContain(p.get('filterPanel'));
    click(p.get('langToggle'));
    expect(p.get('filterClose')['aria-label']).toBe('Close');
    expect(p.get('sortKey')['aria-label']).toBe('Sort by');
    expect(p.get('skipToCards').textContent).toBe('Skip to cards');
  });

  it('解析設定をEscで閉じても同意を変更せず、設定ボタンへ戻す', async () => {
    const saved = { 'edh-analytics-consent': 'denied' };
    const p = await loadPage({ data: [row], saved });
    click(p.get('analyticsSettingsBtn'));
    const choice = p.get('analyticsConsent');
    expect(choice.hidden).toBe(false);
    expect(p.get('analyticsDecline').focused).toBe(true);
    choice.events.keydown({ key: 'Escape', isComposing: true });
    expect(choice.hidden).toBe(false);
    choice.events.keydown({ key: 'Escape' });
    expect(choice.hidden).toBe(true);
    expect(p.get('analyticsSettingsBtn').focused).toBe(true);
    expect(saved['edh-analytics-consent']).toBe('denied');
    expect(p.scripts).toHaveLength(0);
  });

  it('取得成功・利用可能なキャッシュ・データなしの失敗時すべてで読み込み中表示を解除する', async () => {
    for (const options of [{ data: [row] }, { data: null, saved: stored(DAY) }, { data: [] }]) {
      const p = await loadPage({ ...options, now });
      expect(p.get('grid')['aria-busy']).toBe('false');
    }
  });

  it('キーボードで最後のページを追加すると先頭の新着カードへフォーカスする', async () => {
    const p = await loadPage({ data: Array.from({ length: 61 }, (_, i) => ({ ...row, 紹介順: i + 1 })) });
    p.get('loadMoreBtn').events.click({ detail: 0 });
    expect(p.get('loadMoreWrap').classList.contains('d-none')).toBe(true);
    expect(images(p)[60].focused).toBe(true);
  });

  it('長い検索条件にも全文の解除ラベルを残し、最後の条件をキー操作で外すと一覧に戻る', async () => {
    const p = await loadPage({ data: [row] });
    const query = '長い検索条件'.repeat(20);
    p.get('q').value = query;
    p.get('q').events.input({ target: p.get('q') });
    timed(p, 120);
    const clear = p.get('filterSummary').querySelector('button');
    clear.matches = selector => selector === ':focus-visible';
    clear.scrollIntoView = vi.fn();
    clear.events.focus();
    expect(clear.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });
    expect(clear.title).toContain(query);
    expect(clear.children[0].textContent).toBe(query);
    expect(clear['aria-label']).toContain(query);
    clear.events.click({ detail: 0 });
    expect(p.get('filterSummary').children).toHaveLength(0);
    expect(p.get('grid').focused).toBe(true);
    expect(shown(p)).toHaveLength(1);
  });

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

  it.each(['お気に入り', '詳細リンク', 'modalPrev', 'modalNext'])(
    'モーダルの%sから移動した後もフォーカスを保ち Esc で閉じる', async control => {
      const p = await loadPage({ data: [row, second, card] });
      const opener = images(p)[1];
      const modal = p.get('cardModal');
      const meta = p.get('modalMeta');
      click(opener);
      const favorite = meta.querySelector('.fav-btn');
      favorite.focus();
      favorite.events.click({ detail: 0 });
      expect(favorite['aria-pressed']).toBe('true');

      if (control === 'modalPrev' || control === 'modalNext') {
        const button = p.get(control);
        button.focus();
        click(button);
        expect(button.disabled).toBe(true);
      } else {
        if (control === '詳細リンク') meta.querySelector('a').focus();
        p.document.events.keydown({ key: 'ArrowRight', target: p.document.activeElement, preventDefault() {} });
      }
      expect(p.get('modalTitle').textContent).toBe(control === 'modalPrev' ? '森' : card['カード名 (日本語)']);
      const target = p.document.activeElement;
      expect(modal.contains(target)).toBe(true);
      expect(target.disabled).not.toBe(true);
      if (control === 'お気に入り') expect(target).toBe(meta.querySelector('.fav-btn'));
      modal.events.keydown({ key: 'Escape', target });
      expect(modal.classList.contains('show')).toBe(false);
      expect(p.document.activeElement).toBe(opener);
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

  it('お気に入りをキー操作で外すと残った星へ、0件ならお気に入り条件の解除ボタンへ移る', async () => {
    const p = await loadPage({ data: [row, second] });
    for (const col of shown(p)) click(star(col));
    click(p.get('favFilter'));
    star(shown(p)[1]).events.click({ detail: 0 });
    expect(star(shown(p)[0]).focused).toBe(true);
    star(shown(p)[0]).events.click({ detail: 0 });
    expect(shown(p)).toHaveLength(0);
    const reset = p.get('filterSummary').querySelector('button');
    expect(reset['aria-label']).toContain('お気に入りのみ');
    expect(reset.focused).toBe(true);
    reset.events.click({ detail: 0 });
    expect(shown(p)).toHaveLength(2);
    expect(p.get('grid').focused).toBe(true);
  });

  it('モーダルで最後のお気に入りを外した後は消えた画像にフォーカスを戻さない', async () => {
    const p = await loadPage({ data: [row, second] });
    for (const col of shown(p)) click(star(col));
    click(p.get('favFilter'));
    const opener = images(p).at(-2);
    click(opener);
    const modalStar = () => p.get('modalMeta').children[0].children[0];
    modalStar().events.click({ detail: 0 });
    expect(modalStar().focused).toBe(true);
    opener.isConnected = false;
    modalStar().events.click({ detail: 0 });
    expect(p.get('cardModal').classList.contains('show')).toBe(false);
    expect(p.get('filterSummary').querySelector('button').focused).toBe(true);
  });

  it('同名の星とモーダルを同期し、お気に入りのみで解除すると残ったカードへ移る', async () => {
    const saved = {};
    const p = await loadPage({ saved, data: [row, { ...row, 紹介順: 3 }, second] });
    click(star(shown(p)[0]));
    expect(star(shown(p)[1])['aria-pressed']).toBe('true');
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

describe('絞り込みの共有と表示状態', () => {
  it.each([undefined, 'en'])('初回も検索時も保存言語を URL に足さず、切替時だけ保存する（%s）', async preferred => {
    const history = { replaceState: vi.fn() };
    const saved = { 'edh-lang': preferred };
    const p = await loadPage({ data: [row], history, search: '', saved });
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(p.document.documentElement.lang).toBe(preferred || 'ja');
    p.get('q').value = 'forest';
    p.get('q').events.input();
    timed(p, 120);
    expect(history.replaceState.mock.lastCall[2]).toBe('?kw=forest');
    expect(saved['edh-lang']).toBe(preferred);
    click(p.get('langToggle'));
    const next = preferred === 'en' ? 'ja' : 'en';
    expect(history.replaceState.mock.lastCall[2]).toBe('?kw=forest&lang=' + next);
    expect(saved['edh-lang']).toBe(next);
  });

  it('戻る・進むで検索、並べ替え、言語を復元し、履歴も保存言語も上書きしない', async () => {
    const history = { replaceState: vi.fn() };
    const saved = { 'edh-lang': 'en' };
    const p = await loadPage({ data: [row, second], history, search: '?lang=ja&cmc=0', saved });
    expect(p.document.documentElement.lang).toBe('ja');
    expect(saved['edh-lang']).toBe('en');
    p.get('q').value = 'pending';
    p.get('q').events.input();
    p.location.search = '?kw=Island&sort=episode&dir=desc&lang=invalid';
    p.window.events.popstate();
    expect([...p.timers.values()]).not.toContain(120);
    expect(p.get('q').value).toBe('Island');
    expect(p.get('cmcFilter').value).toBe('');
    expect(p.get('sortKey').value).toBe('episode');
    expect(p.get('sortDir').value).toBe('desc');
    expect(shown(p).map(col => col.querySelector('img').alt)).toEqual(['Island']);
    p.location.search = '?lang=ja';
    p.window.events.popstate();
    expect(p.get('sortKey').value).toBe('none');
    expect(shown(p).map(col => col.querySelector('img').alt)).toEqual(['森', '島']);
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(saved['edh-lang']).toBe('en');
  });

  it('履歴の旧 q を kw に移行し、両方ある場合は空でも kw を優先する', async () => {
    const history = { replaceState: vi.fn() };
    const p = await loadPage({ data: [row, second], history, search: '?kw=Forest&q=Island' });
    expect(p.get('q').value).toBe('Forest');
    expect(p.location.search).toBe('?kw=Forest');
    p.location.search = '?from=home&q=Island&q=Forest';
    p.window.events.popstate();
    expect(p.location.search).toBe('?from=home&kw=Island');
    expect(shown(p).map(col => col.querySelector('img').alt)).toEqual(['島']);
    p.location.search = '?kw=&q=Forest';
    p.window.events.popstate();
    expect(p.get('q').value).toBe('');
    expect(shown(p)).toHaveLength(2);
    expect(new URLSearchParams(p.location.search).has('q')).toBe(false);
  });

  it('URLSearchParams.size がなくても検索条件と無関係なパラメーターを保持する', async () => {
    class LegacyParams extends URLSearchParams {
      get size() { return undefined; }
    }
    const history = { replaceState: vi.fn() };
    const p = await loadPage({ data: [row], history, SearchParams: LegacyParams, search: '?from=home&sort=cmc' });
    p.get('q').value = 'Forest';
    p.get('q').events.input();
    timed(p, 120);
    expect(p.location.search).toBe('?from=home&sort=cmc&kw=Forest');
    click(p.get('resetBtn'));
    expect(p.location.search).toBe('?from=home');
  });

  it('検索更新後の #grid への移動と戻る操作で120件表示、フォーカス、不正な入力を維持する', async () => {
    const history = { replaceState: vi.fn() };
    const p = await loadPage({ data: Array(121).fill(row), history, search: '' });
    p.get('q').value = 'Forest';
    p.get('q').events.input();
    timed(p, 120);
    expect(p.location.search).toBe('?kw=Forest');
    p.get('loadMoreBtn').events.click({ detail: 0 });
    const focused = shown(p)[60].querySelector('img');
    expect(focused.focused).toBe(true);
    for (const hash of ['#grid', '']) {
      p.location.hash = hash;
      p.window.events.popstate();
      expect(shown(p)).toHaveLength(120);
      expect(shown(p)[60].querySelector('img')).toBe(focused);
    }

    p.get('cmcFilter').value = '-1';
    p.get('cmcFilter').events.input();
    timed(p, 120);
    p.location.hash = '#grid';
    p.window.events.popstate();
    expect(p.get('cmcFilter').value).toBe('-1');
    expect(shown(p)).toHaveLength(0);
  });

  it('負のマナ総量は URL から除外し、最後の条件を消しても ? を残さない', async () => {
    const history = { replaceState: vi.fn() };
    const p = await loadPage({ data: [row], history, search: '?cmc=0', hash: '#grid' });
    p.get('cmcFilter').value = '-1';
    p.get('cmcFilter').events.input();
    timed(p, 120);
    expect(history.replaceState.mock.lastCall[2]).toBe('/cards/#grid');
  });

  it('検索・プレゼンター・小数・複数色・並べ替え・お気に入り・言語を共有し、他のパラメーターとアンカーを残す', async () => {
    const history = { state: { current: 1 }, replaceState: vi.fn() };
    const data = [card, second];
    const p = await loadPage({ data, history, search: '?from=home', hash: '#grid' });
    click(star(shown(p)[0]));
    p.get('q').value = 'がらす';
    p.get('presenter').value = 'その他';
    p.get('cmcFilter').value = '1.5';
    for (const id of ['cU', 'cR']) p.get(id).checked = true;
    p.get('sortKey').value = 'cmc';
    p.get('sortDir').value = 'desc';
    click(p.get('favFilter'));
    click(p.get('langToggle'));
    const [state, , url] = history.replaceState.mock.lastCall;
    expect(state).toBe(history.state);
    const [search, hash] = url.split('#');
    expect(hash).toBe('grid');
    expect(Object.fromEntries(new URLSearchParams(search))).toEqual({
      from: 'home', lang: 'en', kw: 'がらす', presenter: 'その他', cmc: '1.5',
      colors: 'UR', sort: 'cmc', dir: 'desc', fav: '1',
    });

    const saved = { 'edh-lang': 'ja', 'edh-favorites': JSON.stringify([card['カード名 (日本語)']]) };
    const restored = await loadPage({ data, saved, search, history });
    expect(images(restored).map(img => img.alt)).toEqual(['Glass, Maker // Back']);
    expect(restored.get('qClear').hidden).toBe(false);
    expect(restored.get('presenter').value).toBe('その他');
    expect(restored.get('cmcFilter').value).toBe('1.5');
    expect(restored.get('sortKey').value).toBe('cmc');
    expect(restored.get('sortDir').value).toBe('desc');
    expect(restored.get('favFilter')['aria-pressed']).toBe('true');
    for (const id of ['cU', 'cR']) expect(restored.get(id).checked).toBe(true);
    click(restored.get('resetBtn'));
    expect(history.replaceState.mock.lastCall[2]).toBe('?from=home&lang=en');
    expect(shown(restored)).toHaveLength(2);
  });

  it('0と無色を復元し、特殊文字を含む検索語も他の条件に混ぜない', async () => {
    const history = { replaceState: vi.fn() };
    const p = await loadPage({ data: [card, { ...second, 'Color Identity': '', CMC: 0 }], history,
      search: '?cmc=0&colors=C' });
    expect(images(p).map(img => img.alt)).toEqual(['島']);
    const query = '森 & <img> + #?fav=1';
    p.get('q').value = query;
    p.get('q').events.input();
    timed(p, 120);
    expect(Object.fromEntries(new URLSearchParams(history.replaceState.mock.lastCall[2]))).toEqual({
      kw: query, colors: 'C', cmc: '0',
    });
  });

  it('履歴の更新が拒否されても不正な条件を除外して一覧を表示する', async () => {
    const history = { replaceState() { throw new Error('disabled'); } };
    const p = await loadPage({ data: [card, second], history,
      search: '?cmc=-1&colors=WRONG&sort=constructor&dir=up&presenter=bad&fav=true&lang=xx' });
    expect(shown(p)).toHaveLength(2);
    expect(p.get('sortKey').value).toBe('none');
    expect(p.get('sortDir').value).toBe('asc');
    expect(p.get('filterSummary').children).toHaveLength(0);
  });

  it('取得中は保存済みの検索結果が空でも案内を出さず、成功後に絞り込みだけを解除できる', async () => {
    for (const saved of [{}, stored(100)]) {
      let during;
      const p = await loadPage({ data: [row], now, saved, search: '?q=島&sort=episode&dir=desc',
        onFetch: get => { during = [get('clearFilters').hidden, get('stat').textContent, get('grid').children.length]; } });
      expect(during[0]).toBe(true);
      expect(during[1] || '').toBe('');
      expect(during[2]).toBe(12);
      expect(p.get('clearFilters').hidden).toBe(false);
      expect(p.get('stat').textContent).toContain('条件に合う');
      click(p.get('clearFilters'));
      expect(p.get('clearFilters').hidden).toBe(true);
      expect(p.get('sortKey').value).toBe('episode');
      expect(p.get('sortDir').value).toBe('desc');
      expect(p.get('grid').focused).toBe(true);
      expect(shown(p)).toHaveLength(1);
    }
  });

  it('取得失敗とお気に入り未登録を区別し、取得失敗時に絞り込み解除を案内しない', async () => {
    const failed = await loadPage({ data: [], search: '?fav=1' });
    expect(failed.get('clearFilters').hidden).toBe(true);
    expect(failed.get('updateStatus').textContent).toContain('エラー');
    const p = await loadPage({ data: [row], search: '?fav=1' });
    expect(p.get('stat').textContent).toContain('お気に入り');
    expect(p.get('clearFilters').hidden).toBe(false);
    click(p.get('clearFilters'));
    expect(p.get('stat').textContent).toBe('1件');
  });

  it('絞り込んだ件数を分母にして60件ずつ表示する', async () => {
    const data = [...Array(61).fill(row), second];
    const p = await loadPage({ data, search: '?q=森' });
    expect(p.get('stat').textContent).toBe('61件中60件');
    click(p.get('loadMoreBtn'));
    expect(p.get('stat').textContent).toBe('61件');
  });

  it('ダークテーマで影のない条件解除ボタンと一覧のフォーカス枠を明るい青にする', () => {
    const css = html.match(/<style>([\s\S]+?)<\/style>/)[1];
    for (const target of ['#filterSummary button:focus-visible', '#grid:focus-visible']) {
      const rule = css.split('}').find(block =>
        block.split('{')[0].split(',').some(selector => selector.trim() === '[data-bs-theme="dark"] ' + target));
      expect(rule).toMatch(/outline-color:\s*#78b8ff/i);
    }
  });

  it('装飾や遅延アニメーションを使わず、解除操作を文字で示す', async () => {
    expect(html).not.toMatch(/linear-gradient|fadeInUp|animationDelay|translateY|scale\(|\bbadge\b|[☀🌙🔍🗑★☆]/u);
    const p = await loadPage({ data: [row] });
    expect(p.get('resetBtn').textContent).toBe('条件をリセット');
    expect(p.get('clearFilters').textContent).toBe('絞り込みを解除');
  });

  it('初期 HTML と日本語の案内を揃え、並べ替えと入力のラベルを区別する', async () => {
    const p = await loadPage({ data: [row] });
    expect(p.get('colorBox')['aria-label']).toBe('固有色');
    expect(p.get('cmcFilter').placeholder).toBe('マナ総量');
    const labels = {
      fanNotice: '非公式ファンサイト', presAll: 'すべてのプレゼンター', offcanvasFilterTitle: '検索と絞り込み',
      sortNone: '初期順', sortColor: '固有色順', sortEp: '話数順', sortCmc: 'マナ総量順',
    };
    for (const [id, label] of Object.entries(labels)) {
      expect(html).toContain('id="' + id + '">' + label + '<');
      expect(p.get(id).textContent).toBe(label);
    }
    expect(html).toMatch(/for="cC">.*<span>無色<\/span>/);
  });

  it('日英とも言語ボタンの表示名を読み上げ名に含め、見出しと全員対象の案内を翻訳する', async () => {
    const p = await loadPage({ data: [row] });
    const toggle = p.get('langToggle');
    expect(toggle.textContent).toBe('English');
    expect(toggle['aria-label']).toContain(toggle.textContent);
    click(toggle);
    expect(toggle.textContent).toBe('日本語');
    expect(toggle['aria-label']).toContain(toggle.textContent);
    expect(p.get('fanNotice').textContent).toBe('Unofficial fan site');
    expect(p.get('presAll').textContent).toBe('All presenters');
  });
});
