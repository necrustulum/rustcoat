// Fast-path cache of the last applied cosmetic payload per host.
// Stored in chrome.storage.local under ONE KEY PER HOST:
//   cosmeticCacheV1:<host> -> {ts, selectors: string[], procedural: object[]}
// plus an index key  cosmeticCacheV1:index -> {host: ts} used for pruning.
// One key per host matters: at document_start the content script reads only
// its own host, so chrome.storage.local does not have to JSON-parse the
// payloads of every other host while the page is about to paint. The SW
// writes the entry after each cosmetic computation (site selectors + generic +
// userHide + procedural actions); the content script injects the CSS and
// applies the procedural rules itself without waiting for the MV3 worker to
// wake and deserialize the engine. Pure module, node-testable.

export const COSMETIC_CACHE_PREFIX = 'cosmeticCacheV1:';
export const COSMETIC_CACHE_INDEX_KEY = COSMETIC_CACHE_PREFIX + 'index';
export const COSMETIC_CACHE_MAX_HOSTS = 150;
export const COSMETIC_CACHE_MAX_SELECTORS = 600;
export const COSMETIC_CACHE_MAX_PROCEDURAL = 200;

export function cosmeticCacheKey(host) {
  return COSMETIC_CACHE_PREFIX + String(host || '');
}

// Build the per-host entry. selectors: strings; procedural: engine
// procedural_actions (objects or JSON strings — normalised to objects).
export function buildCosmeticEntry(
  prev,
  { selectors, procedural } = {},
  now,
  { maxSelectors = COSMETIC_CACHE_MAX_SELECTORS, maxProcedural = COSMETIC_CACHE_MAX_PROCEDURAL } = {}
) {
  const sel = [];
  const seen = new Set();
  for (const s of Array.isArray(selectors) ? selectors : []) {
    if (typeof s !== 'string' || !s || seen.has(s)) continue;
    seen.add(s);
    sel.push(s);
    if (sel.length >= maxSelectors) break;
  }
  const proc = [];
  for (const raw of Array.isArray(procedural) ? procedural : []) {
    let p = raw;
    if (typeof raw === 'string') {
      try {
        p = JSON.parse(raw);
      } catch (_) {
        continue;
      }
    }
    if (!p || typeof p !== 'object') continue;
    proc.push(p);
    if (proc.length >= maxProcedural) break;
  }
  if (!sel.length && !proc.length) return prev && typeof prev === 'object' ? prev : null;
  return { ts: typeof now === 'number' ? now : 0, selectors: sel, procedural: proc };
}

// Index is {host: ts}; keeps at most maxHosts newest hosts. Returns
// { index, evicted: [hosts removed] }.
export function pruneHostIndex(index, host, now, maxHosts = COSMETIC_CACHE_MAX_HOSTS) {
  const out = index && typeof index === 'object' && !Array.isArray(index) ? Object.assign({}, index) : {};
  if (typeof host !== 'string' || !host) return { index: out, evicted: [] };
  out[host] = typeof now === 'number' ? now : 0;
  const hosts = Object.keys(out);
  const evicted = [];
  if (hosts.length > maxHosts) {
    hosts.sort((a, b) => (out[a] || 0) - (out[b] || 0));
    for (const h of hosts.slice(0, hosts.length - maxHosts)) {
      delete out[h];
      evicted.push(h);
    }
  }
  return { index: out, evicted };
}
