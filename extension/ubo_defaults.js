// "Follow uBlock Origin defaults": pick the filter lists uBO itself enables by
// default from its assets.json (entries with content === 'filters' and
// off !== true), restricted to a whitelist of list hosts so a tampered
// assets.json cannot point the engine at an arbitrary URL (lists are data-only
// anyway — sanitizer / DNR whitelist still apply). Pure module, node-testable.

export const UBO_ASSETS_URL = 'https://raw.githubusercontent.com/gorhill/uBlock/master/assets/assets.json';

// uBO default lists live on these hosts (uAssets, malware-filter URLhaus,
// Peter Lowe, EasyList). Everything else is rejected.
export const ALLOWED_LIST_HOSTS = new Set([
  'ublockorigin.github.io',
  'raw.githubusercontent.com',
  'malware-filter.gitlab.io',
  'curbengh.github.io',
  'pgl.yoyo.org',
  'easylist.to',
  'filters.adtidy.org',
]);

// GitHub Pages uAssets -> canonical GitHub repository (uBlockOrigin/uAssets
// master): same files, served from the project's own repo (commit history,
// transparency) instead of the Pages CDN.
const THIRDPARTIES_RAW = {
  'thirdparties/easylist.txt': 'thirdparties/easylist/easylist.txt',
  'thirdparties/easyprivacy.txt': 'thirdparties/easylist/easyprivacy.txt',
};
const THIRDPARTIES_PAGES = {
  'thirdparties/easylist/easylist.txt': 'thirdparties/easylist.txt',
  'thirdparties/easylist/easyprivacy.txt': 'thirdparties/easyprivacy.txt',
};
const UASSETS_RAW = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/';
const UASSETS_PAGES = 'https://ublockorigin.github.io/uAssets/';

export function canonicalizeListUrl(u) {
  try {
    const x = new URL(u);
    // filters/* live at the same path in the repo, but thirdparties builds
    // live under thirdparties/easylist/ on master while Pages serves them
    // flat (thirdparties/easylist.txt) — verified live: raw flat path 404,
    // raw thirdparties/easylist/easylist.txt 200, Pages flat 200 (content
    // differs only in the "! Last modified:" header).
    if (x.hostname === 'ublockorigin.github.io' && x.pathname.startsWith('/uAssets/')) {
      const rel = x.pathname.slice('/uAssets/'.length);
      if (rel.startsWith('filters/')) return UASSETS_RAW + rel + x.search;
      if (THIRDPARTIES_RAW[rel]) return UASSETS_RAW + THIRDPARTIES_RAW[rel] + x.search;
    }
  } catch (_) {}
  return u;
}

// AdGuard default lists (not part of uBO defaults; kept always). All are
// re-fetched on the same 24h TTL, so they update automatically too.
export const STATIC_EXTRAS = [
  { name: 'AdGuard Russian', url: 'https://filters.adtidy.org/extension/ublock/filters/1.txt' },
  { name: 'AdGuard Base', url: 'https://filters.adtidy.org/extension/ublock/filters/2.txt' },
];
export function isAllowedListUrl(u) {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && ALLOWED_LIST_HOSTS.has(x.hostname);
  } catch (_) {
    return false;
  }
}

export function pickDefaultAssets(assets, { maxLists = 12 } = {}) {
  const out = [];
  if (!assets || typeof assets !== 'object' || Array.isArray(assets)) return out;
  for (const key of Object.keys(assets)) {
    const v = assets[key];
    if (!v || typeof v !== 'object') continue;
    if (v.content !== 'filters') continue;
    if (v.off === true) continue; // off:true = disabled by default in uBO
    const urls = Array.isArray(v.contentURL)
      ? v.contentURL
      : typeof v.contentURL === 'string'
        ? [v.contentURL]
        : [];
    const raw = urls.find((u) => typeof u === 'string' && isAllowedListUrl(u));
    if (!raw) continue;
    const url = canonicalizeListUrl(raw);
    out.push({ key, name: String(v.title || key), url });
    if (out.length >= maxLists) break;
  }
  return out;
}

export function sourcesWithExtras(picked) {
  const seen = new Set();
  const out = [];
  for (const p of Array.isArray(picked) ? picked : []) {
    if (!p || !isAllowedListUrl(p.url) || seen.has(p.url)) continue;
    seen.add(p.url);
    out.push({ name: String(p.name || p.url), url: canonicalizeListUrl(p.url) });
  }
  for (const e of STATIC_EXTRAS) {
    if (!seen.has(e.url)) out.push({ name: e.name, url: e.url });
  }
  return out;
}
