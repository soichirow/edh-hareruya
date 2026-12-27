// Script properties are shared with non-card settings. Count both keys and values,
// keep headroom below the platform limits, and never expire a live edit guard.
const DRAFT_STAMP = 'otaku.draft.';
const REPAIR_STAMP = 'otaku.repair.';
const STAMP_PRUNE_BYTES = 400000;
const STAMP_BUDGET_BYTES = 480000;
const MAX_STAMP_BYTES = 8000;
const MAX_PRUNE_COUNT = 100;

function utf8Bytes_(value) {
  if (/^\p{ASCII}*$/u.test(value)) return value.length;
  let bytes = 0;
  for (const char of value) {
    const code = char.codePointAt(0);
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return bytes;
}

function readDraftStamp_(stamp) {
  if (!stamp) return {};
  if (stamp[0] === '=') return { saved: stamp.slice(1) };
  const [request, saved] = stamp.split(':'); // Phase 1 recorded both digests.
  return { request, saved };
}

function removableStamps_(ss, current, planned) {
  const removable = [];
  for (const [prefix, name, headers] of [
    [DRAFT_STAMP, DRAFT_SHEET_NAME, DRAFT_HEADERS],
    [REPAIR_STAMP, DB_SHEET_NAME, DB_HEADERS],
  ]) {
    const names = Object.keys(current).filter(key => key.startsWith(prefix) &&
      !Object.hasOwn(planned, key) && /^[\w-]{1,64}:[1-9]\d*(?:\.\d+)?$/.test(key.slice(prefix.length)) &&
      (prefix === DRAFT_STAMP ? /^(?:pending|(?:=|[\w-]{43}=?:)[\w-]{43}=?)$/ : /^[\w-]{43}=?$/).test(current[key]));
    if (!names.length) continue;
    const sheet = ss.getSheetByName(name);
    if (!sheet) continue;
    // A missing, invalid, or ambiguous sheet is not evidence that a key is obsolete.
    const live = new Set();
    try {
      for (const row of readRowsChecked_(sheet, headers)) {
        if (prefix === DRAFT_STAMP && row[29] === '反映済み') continue;
        const id = String(row[1] ?? '').trim();
        if (id) live.add(prefix + cardKey_(id, row[8]));
      }
    } catch {
      continue;
    }
    for (const key of names) {
      if (!live.has(key)) removable.push(key);
      if (removable.length >= MAX_PRUNE_COUNT) return removable;
    }
  }
  return removable;
}

// Reserve the largest possible value before the first sheet mutation. Do not
// delete properties wholesale: unrelated keys and pending/held rows must survive.
function reserveStamps_(ss, store, current, planned) {
  let bytes = 0;
  for (const [key, value] of Object.entries(current)) {
    if (!Object.hasOwn(planned, key)) bytes += utf8Bytes_(key) + utf8Bytes_(value);
  }
  for (const [key, value] of Object.entries(planned)) {
    const size = utf8Bytes_(key) + utf8Bytes_(value);
    if (size > MAX_STAMP_BYTES) throw new DraftError_('property_limit');
    bytes += size;
  }
  if (bytes < STAMP_PRUNE_BYTES) return;
  const stale = removableStamps_(ss, current, planned);
  for (const key of stale) bytes -= utf8Bytes_(key) + utf8Bytes_(current[key]);
  if (bytes > STAMP_BUDGET_BYTES) throw new DraftError_('property_limit');
  for (const key of stale) store.deleteProperty(key);
}
