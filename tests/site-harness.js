import { readFileSync } from 'node:fs';
import { URL, URLSearchParams } from 'node:url';
import vm from 'node:vm';
import * as utils from '../docs/card-utils.js';

export const html = readFileSync('docs/index.html', 'utf8');
const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
export const moduleText = html.match(/<script type="module">([\s\S]+?)<\/script>/)[1];
const source = moduleText.replace(/import\s*\{([\s\S]*?)\}\s*from\s*'\.\/card-utils\.js[^']*';/,
  (_, names) => 'const {' + names.replace(/\s+as\s+/g, ':') + '} = utils;');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.events = {};
    this.style = {};
    this.dataset = {};
    this.children = [];
    this.value = '';
    this.hidden = true;
  }

  get content() { return { cloneNode: () => new Element('template') }; }
  get classList() {
    const classes = this.classes ??= new Set();
    return {
      add: name => classes.add(name), remove: name => classes.delete(name),
      toggle: (name, selected) => selected ? classes.add(name) : classes.delete(name),
      contains: name => classes.has(name),
    };
  }
  setAttribute(name, value) { this[name] = String(value); }
  getAttribute(name) { return this[name]; }
  addEventListener(type, callback) { this.events[type] = callback; }
  append(...items) { this.children.push(...items); }
  appendChild(item) {
    if (item.tag === 'fragment') this.append(...item.children);
    else this.append(item);
  }
  replaceChildren(...items) { this.children = items; }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.tag === selector || '.' + child.className === selector) return child;
      const match = child.querySelector?.(selector);
      if (match) return match;
    }
    return null;
  }
  getClientRects() { return [{}]; }
  focus() { this.focused = true; }
}

// Run the shipped module without a browser, a real storage area, or a network connection.
export async function loadPage({
  data, saved = {}, denied = false, quota = false, search = '?lang=constructor',
  fetch = async () => ({ ok: true, json: async () => data }), reload = () => {},
  history, hash = '', onFetch, onScript, SearchParams = URLSearchParams,
  now = Date.now, retainElements = true, withBootstrap = true,
} = {}) {
  const nodes = new Map();
  const get = key => {
    if (!nodes.has(key)) nodes.set(key, new Element(key));
    return nodes.get(key);
  };
  get('footerDisclaimer').firstChild = {};
  get('filterToggleBtn').hidden = false;
  get('filterDesktopSlot').classList.add('d-none');
  const colors = [...'WUBRGC'].map(value => Object.assign(get('c' + value), { value }));
  const elements = [];
  const counters = { elements: 0, images: 0 };
  const document = Object.assign(new Element('document'), {
    documentElement: new Element('html'), head: new Element('head'),
    getElementById: id => ids.has(id) ? get(id) : null, querySelector: get,
    querySelectorAll: selector => selector.startsWith('#colorBox')
      ? colors.filter(el => !selector.endsWith(':checked') || el.checked) : [],
    createDocumentFragment: () => new Element('fragment'),
    createElement: tag => {
      if (tag === 'script') onScript?.(context.location.search);
      const node = new Element(tag);
      if (retainElements) elements.push(node);
      counters.elements++;
      if (tag === 'img') counters.images++;
      return node;
    },
  });
  class Modal {
    show() { get('cardModal').classList.add('show'); }
    hide() {
      get('cardModal').classList.remove('show');
      get('cardModal').events['hidden.bs.modal']?.();
    }
  }
  const timers = new Map();
  const context = {
    document, window: new Element('window'), bootstrap: withBootstrap ? { Modal } : undefined,
    location: { origin: 'https://example.invalid', pathname: '/cards/', search, hash, reload }, history,
    fetch(...args) {
      onFetch?.(get);
      return fetch(...args);
    },
    URLSearchParams: SearchParams, AbortSignal: globalThis.AbortSignal,
    Date: class extends Date { static now() { return now(); } },
    setTimeout(callback, ms) { timers.set(callback, ms); return callback; },
    clearTimeout(callback) { timers.delete(callback); },
  };
  if (history?.replaceState) {
    context.history = {
      ...history,
      replaceState(state, title, url) {
        history.replaceState(state, title, url);
        const next = new URL(url, context.location.origin + context.location.pathname);
        Object.assign(context.location, { search: next.search, hash: next.hash });
      },
    };
  }
  const storage = {
    getItem: key => saved[key] ?? null,
    setItem(key, value) {
      if (quota) throw new Error('quota');
      saved[key] = value;
    },
    removeItem(key) { delete saved[key]; },
  };
  context.utils = { ...utils, safeStorage: () => utils.safeStorage(() => {
    if (denied) throw new Error('disabled');
    return storage;
  }) };
  await vm.runInNewContext('(async () => {' + source + '})()', context, { timeout: 1000 });
  return { ...context, get, elements, counters, timers, scripts: document.head.children };
}
