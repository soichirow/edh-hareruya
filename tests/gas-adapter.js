import { readFileSync } from 'node:fs';
import { URL } from 'node:url';
import vm from 'node:vm';
import { createMockLockService } from './gas-mocks.js';

const GAS_ROOT = new URL('../gas/', import.meta.url);

function load(file, globals = {}) {
  const context = vm.createContext({ console, ...globals });
  for (const filename of [file].flat()) {
    vm.runInContext(readFileSync(new URL(filename, GAS_ROOT), 'utf8'), context, { filename });
  }
  return context;
}

export const getJoined = (...args) => load('scryfall.js').getJoined(...args);
export const getImageNormal = (...args) => load('scryfall.js').getImageNormal(...args);

export function findImageCardPreferJa(card, fetchOptions, fetchJson, otherPrintings) {
  const context = load('scryfall.js');
  context.fetchJsonWithRetry_ = fetchJson;
  return context.findImageCardPreferJa(card, fetchOptions, otherPrintings);
}

export const convertISO8601ToTime = (...args) => load('youtube.js').convertISO8601ToTime(...args);
export const isOtakuCardVideo = (...args) => load('youtube.js').isOtakuCardVideo_(...args);

export function extractVideoData(item, Utilities) {
  return load(['draft.js', 'youtube.js'], { Utilities }).extractVideoRow_(item);
}

export function createUpdateLatestVideos(globals) {
  const context = load(['draft.js', 'youtube.js'], { LockService: createMockLockService(), ...globals });
  return { updateLatestVideos: context.newUpdate };
}

export function extractEpisodeNumber(title) {
  return load('youtube.js').extractEpisodeNumber_(title);
}

export function createFetchJsonWithRetry(UrlFetchApp, Utilities) {
  return load(['draft.js', 'scryfall.js'], { UrlFetchApp, Utilities }).fetchJsonWithRetry_;
}

export function createFetchMtgCardDataJa({ now, ...globals }) {
  const RuntimeDate = now ? class extends Date { static now() { return now(); } } : Date;
  return load(['draft.js', 'scryfall.js'], { LockService: createMockLockService(), ...globals, Date: RuntimeDate }).fetchMtgCardDataJa;
}

export function createDoGet(globals) {
  const context = load(['app/doGet.js', 'draft.js'], { LockService: createMockLockService(), ...globals });
  return { doGet: context.doGet, fetchDatabaseJson: context.fetchDatabaseJson };
}

export function createGasRuntime(globals) {
  return load(['app/doGet.js', 'draft.js', 'draft-store.js', 'youtube.js', 'scryfall.js', 'app/OnOpen.js'],
    { LockService: createMockLockService(), ...globals });
}
