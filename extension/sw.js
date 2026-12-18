// RustCoat — MV3 service worker (ES module, v0.4).
// - Oxid WASM engine (adblock-rust via wasm-bindgen): cosmetic filtering (hide selectors, generic
//   class/id hiding, per-site user-hide rules) from the same filter lists.
// - network blocking is declarative: static DNR rulesets generated at build
//   time by tools/dnr-builder (MV3 forbids blocking webRequest).
// - per-site allowlist: session allowAllRequests rules + stored list.
// - blocking page link: observes main_frame navigations via read-only
//   webRequest so the blocked.html page knows which URL was blocked.

import init, { Engine, engine_version, adblock_version } from './pkg/oxid.js';
import { isSafeSelector } from './sanitize.js';
import { refreshLists } from './lists.js';
import { dynamicRulesFromLists, buildRemovedAllowRules, LIVE_ID_START, LIVE_ID_END, DELTA_ID_START, DELTA_ID_END, USER_ID_START } from './dnr_live.js';
import { DELTA_STATE_KEY, planDelta, buildDeltaRules, isDeltaRuleId } from './dnr_delta.js';
import { USER_HIDE_TEMP_KEY, USER_TEMP_TTL_MS, normalizeRules, listRules, addRule, removeRule, hostsWithRules } from './user_rules.js';
import { UBO_ASSETS_URL, pickDefaultAssets, sourcesWithExtras, withRequiredExtras, canonicalizeListUrl } from './ubo_defaults.js';
import { parseScriptletRules, selectScriptlets } from './scriptlets.js';
import { runScriptlets } from './scriptlet_runner.js';
import { quorumCheck, quorumVerdict, QUORUM_GRACE_MS } from './quorum.js';
import { COSMETIC_CACHE_INDEX_KEY, cosmeticCacheKey, buildCosmeticEntry, pruneHostIndex } from './cosmetic_cache.js';
import { verifySignedManifest, acceptManifestVersion } from './signed_manifest.js';
import { builtinSelectorsFor } from './builtin_rules.js';

const FALLBACK_LIST_SOURCES = [
  { name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt' },
  { name: 'EasyPrivacy', url: 'https://easylist.to/easylist/easyprivacy.txt' },
  { name: 'AdGuard Russian', url: 'https://filters.adtidy.org/extension/ublock/filters/1.txt' },
  { name: 'uBlock filters', url: 'https://ublockorigin.github.io/uAssets/filters/filters.txt' },
  { name: 'uBlock Badware', url: 'https://ublockorigin.github.io/uAssets/filters/badware.txt' },
  { name: 'uBlock Privacy', url: 'https://ublockorigin.github.io/uAssets/filters/privacy.txt' },
  { name: 'uBlock Quick fixes', url: 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt' },
  { name: 'uBlock Unbreak', url: 'https://ublockorigin.github.io/uAssets/filters/unbreak.txt' },
];
// uBO-default mode: sources resolved at runtime from uBlock's assets.json
// (entries with off !== true); falls back to last stored sources, then to
// FALLBACK_LIST_SOURCES. The resolved list is disclosed in getState.
const LIST_SOURCES_KEY = 'listSourcesV1';
let listSources = null;
let forceListsNext = false;
const LIST_TTL_MS = 24 * 60 * 60 * 1000;
const LIST_CACHE_KEY = 'listCacheV1';
const LIST_META_KEY = 'listMetaV1';
const DIAG_KEY = 'diagLogV1';
const DIAG_MAX = 120;
// Live network layer: security domain lists re-fetched on an alarm and
// converted to dynamic DNR block rules (Chrome 121+: 30k safe dynamic).
// Spam404 was dropped from the live set (uBO-issues#1766, low activity);
// an active list (NoCoin last commit 2026-09) stays. Live rules own dynamic
// ids LIVE_ID_START..LIVE_ID_END only.
const DNR_LIVE_SOURCES = [
  'https://ublockorigin.github.io/uAssets/filters/badware.txt',
  'https://ublockorigin.github.io/uAssets/filters/privacy.txt',
  'https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt',
];
const DNR_FETCH_MAX_BYTES = 12 * 1024 * 1024;
const DNR_LIVE_KEY = 'dnrLiveV1';
const STATIC_SCRIPTLET_ID = 'abrs-static';
const DNR_LIVE_ALARM = 'dnrLive';
const DNR_LIVE_PERIOD_MIN = 360;
const QUORUM_RETRY_ALARM = 'quorumRetry';
const QUORUM_RETRY_MIN = 4;
const DNR_LIVE_CHUNK = 4000;
const ALLOWLIST_KEY = 'allowlist';
const USER_HIDE_KEY = 'userHide';
const ENGINE_DB = 'adblock-rust';
const ENGINE_STORE = 'engines';
const ENGINE_CACHE_KEY = 'engineV1';

let wasmReady = false;
let wasmAdblockVersion = '';
let engine = null;
let enginePromise = null;
let scriptletRules = [];

// Diagnostics ring buffer (shown in popup "Диагностика / логи").
async function diag(msg) {
  try {
    const s = await storageGet(DIAG_KEY);
    const arr = Array.isArray(s[DIAG_KEY]) ? s[DIAG_KEY] : [];
    arr.push({ t: Date.now(), m: String(msg).slice(0, 240) });
    if (arr.length > DIAG_MAX) arr.splice(0, arr.length - DIAG_MAX);
    await storageSet({ [DIAG_KEY]: arr });
  } catch (_) {}
}
let listsMeta = { count: 0, chars: 0, ts: 0 };
let engineMs = 0;
const lastNavByTab = new Map();
const pendingProcedural = new Map();

function storageGet(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, resolve));
}
function storageSet(obj) {
  return new Promise((resolve) => chrome.storage.local.set(obj, resolve));
}

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(ENGINE_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(ENGINE_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  const db = await openDb();
  return new Promise((resolve) => {
    const tx = db.transaction(ENGINE_STORE, 'readonly');
    const r = tx.objectStore(ENGINE_STORE).get(key);
    r.onsuccess = () => resolve(r.result || null);
    r.onerror = () => resolve(null);
  });
}

async function idbPut(key, value) {
  const db = await openDb();
  return new Promise((resolve) => {
    const tx = db.transaction(ENGINE_STORE, 'readwrite');
    tx.objectStore(ENGINE_STORE).put(value, key);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
  });
}

async function listCacheGet() {
  // List cache (~9 MB of filter text) lives in IndexedDB: chrome.storage.local
  // serialises the whole value as JSON on every read, which made each service
  // worker wake re-parse megabytes; IndexedDB uses structured clone and is
  // much faster for large blobs (see mv3-extension.com storage guide).
  try {
    const v = await idbGet(LIST_CACHE_KEY);
    if (v && typeof v === 'object') return v;
  } catch (_) {}
  try {
    const s = (await storageGet(LIST_CACHE_KEY))[LIST_CACHE_KEY];
    if (s && typeof s === 'object') return s; // legacy migration
  } catch (_) {}
  return { ts: 0, lists: {} };
}

async function listCachePut(v) {
  let idbOk = false;
  try {
    idbOk = await idbPut(LIST_CACHE_KEY, v);
  } catch (_) {}
  if (!idbOk) {
    // Keep the only working copy in storage.local; the legacy key must only
    // be removed after a successful IndexedDB write.
    try {
      await storageSet({ [LIST_CACHE_KEY]: v });
    } catch (_) {}
    return;
  }
  try {
    chrome.storage.local.remove(LIST_CACHE_KEY, () => void chrome.runtime.lastError);
  } catch (_) {}
}

async function fetchText(url, maxBytes = DNR_FETCH_MAX_BYTES) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > maxBytes) throw new Error('response too large');
    if (!res.body || typeof res.body.getReader !== 'function') {
      const text = await res.text();
      if (text.length > maxBytes) throw new Error('response too large');
      return text;
    }
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch (_) {}
        throw new Error('response too large');
      }
      chunks.push(value);
    }
    const buf = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      buf.set(c, off);
      off += c.byteLength;
    }
    return new TextDecoder('utf-8').decode(buf);
  } finally {
    clearTimeout(timer);
  }
}

async function resolveListSources() {
  if (listSources) return listSources;
  // Stored sources (from the last successful resolve) win over a fresh
  // uBO assets.json fetch: the popup asks getState right after an SW wake
  // (idle timeout / extension reload / a toggle), and reading storage is
  // instant and keeps the same 12-list set; a network fetch there made the
  // popup show the 8-list FALLBACK set until the next page load, and also
  // re-derived the set from uBO assets mid-session.
  try {
    const stored = (await storageGet(LIST_SOURCES_KEY))[LIST_SOURCES_KEY];
    if (stored && Array.isArray(stored.sources) && stored.sources.length) {
      // Stored sources may predate a canonicalizeListUrl rule (e.g. the pgl
      // hosts-format URL) or a newly added STATIC_EXTRAS entry (AdGuard Mobile
      // Ads for Yandex Images) — re-apply both on read so an old cache heals
      // and upgrades pick up new required lists without clearing storage.
      const normalized = stored.sources.map((s) => Object.assign({}, s, { url: canonicalizeListUrl(s.url) }));
      listSources = withRequiredExtras(normalized);
      if (listSources.length !== stored.sources.length) {
        await storageSet({ [LIST_SOURCES_KEY]: { ts: Date.now(), sources: listSources } }).catch(() => {});
      }
      return listSources;
    }
  } catch (_) {}
  try {
    const text = await fetchText(UBO_ASSETS_URL, 512 * 1024);
    const picked = pickDefaultAssets(JSON.parse(text));
    if (picked.length) {
      listSources = sourcesWithExtras(picked);
      await storageSet({ [LIST_SOURCES_KEY]: { ts: Date.now(), sources: listSources } }).catch(() => {});
      return listSources;
    }
  } catch (e) {
    console.warn('uBO assets fetch failed', e && e.message);
  }
  listSources = FALLBACK_LIST_SOURCES;
  return listSources;
}

async function getLists() {
  const stored = await listCacheGet();
  // A withheld quorum-pending update leaves the cache untouched; while the
  // pending streak is open (persisted in listMeta so a SW restart keeps it)
  // every getLists refetches and re-runs the mirror check instead of waiting
  // out the 24 h TTL.
  const metaBefore = (await storageGet(LIST_META_KEY))[LIST_META_KEY] || null;
  const quorumPending = !!(metaBefore && metaBefore.quorumPendingSince);
  const res = await refreshLists({
    sources: await resolveListSources(),
    cache: stored,
    now: Date.now(),
    ttlMs: quorumPending ? 0 : LIST_TTL_MS,
    fetchText,
  });
  try {
    const tim = res.timings || {};
    const ms = Object.values(tim);
    const slow = Object.entries(tim)
      .filter(([, v]) => v > 1500)
      .map(([u, v]) => hostOf(u) + ' ' + v + 'ms');
    await diag(
      'lists: ' + res.urls.length + ' ok' + (res.failed.length ? ', ' + res.failed.length + ' failed: ' + res.failed.map(hostOf).join(', ') : '') +
        (res.changed ? ', updated' : ', cache') +
        (ms.length ? ', fetch ' + Math.max(...ms) + 'ms max' : '') +
        (slow.length ? '; slow: ' + slow.join(', ') : '')
    );
  } catch (_) {}
  if (res.fromCache.length || res.failed.length) {
    console.warn('list fetch failed', { fromCache: res.fromCache, failed: res.failed });
  }
  // Anomaly gate (fail-closed, level 1): a >50% change of the joined list size
  // against the previous refresh withholds the new lists and keeps the cached
  // ones until the user confirms (popup "Подтвердить" -> confirmUpdates).
  if (res.changed) {
    const bytes = res.joined.length;
    let sha256 = null;
    try {
      const dg = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(res.joined));
      sha256 = Array.from(new Uint8Array(dg))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (_) {}
    // Level 2: for lists with an independent mirror (uAssets raw <-> Pages)
    // fetch the mirror too; a content mismatch marks the update suspicious.
    const quorum = await quorumCheck(
      res.urls.map((u) => ({ url: u, text: res.lists[u] })),
      fetchText
    ).catch(() => null);
    const quorumMismatch = !!(quorum && quorum.mismatched.length > 0);
    const prev = (await storageGet(LIST_META_KEY))[LIST_META_KEY] || null;
    const qv = quorumVerdict(quorumMismatch, prev && prev.quorumPendingSince, Date.now());
    const sizeAnomaly = !!(prev && prev.bytes > 0) && (bytes > prev.bytes * 1.5 || bytes < prev.bytes * 0.5);
    const suspicious = !forceListsNext && (sizeAnomaly || qv.verdict !== 'ok');
    if (suspicious) {
      const pending = qv.verdict === 'pending';
      await storageSet({
        [LIST_META_KEY]: Object.assign({}, prev, {
          anomaly: !pending,
          quorum: quorum || null,
          quorumPendingSince: pending ? qv.pendingSince : null,
          withheld: { ts: Date.now(), bytes, sha256, lists: res.urls.length, quorumMismatch },
        }),
      }).catch(() => {});
      if (pending) {
        scheduleQuorumRetry();
        await diag('lists: quorum mismatch (mirror lag?), retry in ' + QUORUM_RETRY_MIN + ' min');
      } else if (quorumMismatch) {
        await diag('lists: quorum mismatch persisted ' + Math.round(QUORUM_GRACE_MS / 60000) + ' min, update withheld');
      }
      const cachedUrls = Object.keys(stored.lists || {});
      return { joined: cachedUrls.map((u) => stored.lists[u]).join('\n'), urls: cachedUrls };
    }
    try {
      await listCachePut(res.next);
    } catch (e) {
      // storage quota exceeded: keep the in-memory lists, don't fail the
      // engine build because of a cache write error.
      console.warn('list cache write failed', e && e.message);
    }
    forceListsNext = false;
    // Static DNR rulesets are immutable per extension release; the freshly
    // refreshed lists are diffed against the previous snapshot and only the
    // newly appeared hosts are added to the dynamic delta sub-range.
    void updateDeltaRules().catch(() => {});
    await storageSet({
      [LIST_META_KEY]: {
        ts: Date.now(),
        bytes,
        sha256,
        anomaly: false,
        withheld: null,
        quorum: quorum || null,
        quorumPendingSince: null,
        failed: res.failed.length,
        lists: res.urls.length,
      },
    }).catch(() => {});
  } else if (!(await storageGet(LIST_META_KEY))[LIST_META_KEY]) {
    try {
      const bytes = res.joined.length;
      let sha256 = null;
      try {
        const dg = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(res.joined));
        sha256 = Array.from(new Uint8Array(dg))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
      } catch (_) {}
      await storageSet({
        [LIST_META_KEY]: { ts: Date.now(), bytes, sha256, anomaly: false, withheld: null, lists: res.urls.length },
      });
    } catch (_) {}
  }
  return { joined: res.joined, urls: res.urls };
  }

  let engineReadySent = false;
  async function broadcastCosmeticRefresh() {
    // Nudge already-open pages to re-ask cosmetic selectors once the engine is
    // actually up: a document_start content script that raced ahead of the
    // (MV3, restart-on-refresh) service worker answered ok:false and otherwise
    // never re-asks on a static page.
    try {
      const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
      for (const t of tabs || []) {
        if (t.id == null) continue;
        chrome.tabs.sendMessage(t.id, { type: 'cosmeticRefresh' }).catch(() => {});
        void applyCosmeticToTab(t.id, t.url);
      }
    } catch (_) {}
  }

  async function buildEngine() {
  const t0 = Date.now();
  let { joined, urls } = await getLists();
  const listsMs = Date.now() - t0;
  if (!joined) throw new Error('no filter lists available');
  // Local supplement list (data only): currently covers Yandex Images markup
  // that upstream lists have not caught up with yet.
  try {
    const r = await fetch(chrome.runtime.getURL('local_filters.txt'));
    if (r.ok) {
      const t = await r.text();
      if (t && t.trim()) joined += '\n' + t;
    }
  } catch (_) {}
  // adblock-rust 0.13.x bumps its DAT serialized format on minor releases, so
  // the cached engine is keyed by the adblock crate version too: a mismatch
  // rebuilds from list text instead of deserializing incompatible bytes.
  const key = urls.join(',') + ':' + joined.length + ':' + wasmAdblockVersion;
  let eng = null;
  let mode = 'build';
  let idbMs = 0;
  let workMs = 0;
  try {
    const ti = Date.now();
    const cached = await idbGet(ENGINE_CACHE_KEY);
    idbMs = Date.now() - ti;
    if (cached && cached.key === key && cached.bytes) {
      const td = Date.now();
      eng = Engine.deserialize(new Uint8Array(cached.bytes));
      workMs = Date.now() - td;
      mode = 'deserialize';
    }
  } catch (_) {
    eng = null;
  }
  if (!eng) {
    const tb = Date.now();
    // debug=false: we never read original filter text back from the engine;
    // docs.rs FilterSet::new(debug): debug saves raw rule info alongside the
    // compact representation (extra memory/serialized size).
    eng = Engine.from_rules(joined, false);
    workMs = Date.now() - tb;
    try {
      const bytes = eng.serialize();
      await idbPut(ENGINE_CACHE_KEY, { key, bytes: bytes.buffer });
    } catch (_) {}
  }
  engine = eng;
  engineMs = Date.now() - t0;
  listsMeta = { count: urls.length, chars: joined.length, ts: Date.now() };
  const ts = Date.now();
  try {
    scriptletRules = parseScriptletRules(joined);
  } catch (_) {
    scriptletRules = [];
  }
  const parseMs = Date.now() - ts;
  await diag(
    'engine ' + mode + ' ' + engineMs + 'ms (lists ' + listsMs + 'ms, idb ' + idbMs + 'ms, ' + mode + ' ' + workMs + 'ms, scriptlets ' + parseMs + 'ms; ' +
      urls.length + ' lists, ' + joined.length + ' chars, wasm ' + wasmAdblockVersion + ')'
  );
  if (!engineReadySent) {
    engineReadySent = true;
    void broadcastCosmeticRefresh();
    // The delta DNR layer needs a baseline right after an install/upgrade,
    // before the next list TTL refresh: establish it lazily here (one cheap
    // storage read when the snapshot already exists).
    void (async () => {
      try {
        const has = (await storageGet(DELTA_STATE_KEY))[DELTA_STATE_KEY];
        if (!has) await updateDeltaRules();
      } catch (_) {}
    })();
  }
}

async function ensureEngine() {
  if (engine) return engine;
  if (!enginePromise) {
    enginePromise = (async () => {
      if (!wasmReady) {
        await init();
        wasmReady = true;
        try {
          wasmAdblockVersion = adblock_version();
        } catch (_) {}
      }
      await buildEngine();
      return engine;
    })().catch((e) => {
      enginePromise = null;
      void diag('engine error: ' + String((e && e.message) || e));
      throw e;
    });
  }
  return enginePromise;
}

// --- live dynamic DNR rules (auto-updating network layer) -------------------

async function refreshDynamicRules(force = false) {
  // Network toggle off: dynamic rules are managed via updateDynamicRules, NOT
  // updateEnabledRulesets (Chrome docs: static rulesets only), so they must be
  // gated/cleared explicitly. Alarms/onStartup/onInstalled also call this fn.
  if ((await storageGet('networkEnabled')).networkEnabled === false) {
    return { ok: false, error: 'network disabled' };
  }
  const tLive = Date.now();
  const prevMeta = (await storageGet(DNR_LIVE_KEY))[DNR_LIVE_KEY] || { ts: 0, count: 0 };
  let metaDomains = null;
  let metaAllowCount = 0;
  const texts = [];
  const entries = [];
  const failed = [];
  // Parallel fetch: 3 lists over the network, sequential was needlessly slow.
  const fetched = await Promise.all(
    DNR_LIVE_SOURCES.map(async (url) => {
      try {
        return { url, text: await fetchText(url) };
      } catch (_) {
        return { url, error: true };
      }
    })
  );
  for (const f of fetched) {
    if (typeof f.text === 'string') {
      texts.push(f.text);
      entries.push({ url: f.url, text: f.text });
    } else {
      failed.push(f.url);
    }
  }
  if (!texts.length) {
    await diag('live DNR: all ' + DNR_LIVE_SOURCES.length + ' sources failed');
    await storageSet({
      [DNR_LIVE_KEY]: Object.assign({}, prevMeta, { failed, lastAttempt: Date.now(), error: 'all sources failed' }),
    });
    return { ok: false, error: 'all sources failed', failed };
  }
  let built;
  try {
    built = dynamicRulesFromLists(texts, 29000);
  } catch (e) {
    await storageSet({
      [DNR_LIVE_KEY]: Object.assign({}, prevMeta, { failed, lastAttempt: Date.now(), error: String(e && e.message) }),
    });
    return { ok: false, error: String(e && e.message), failed };
  }
  const liveBytes = texts.reduce((a, t) => a + t.length, 0);
  // Outage (some source failed) is NOT tampering: skip the anomaly gate and
  // mark the update partial instead; gate only on complete fetches.
  const quorum = failed.length === 0 ? await quorumCheck(entries, fetchText).catch(() => null) : null;
  const quorumMismatch = !!(quorum && quorum.mismatched.length > 0);
  const qv = quorumVerdict(quorumMismatch, prevMeta && prevMeta.quorumPendingSince, Date.now());
  const sizeAnomaly =
    !!(prevMeta && prevMeta.count > 0) &&
    (built.rules.length > prevMeta.count * 1.3 ||
      built.rules.length < prevMeta.count * 0.7 ||
      (prevMeta.bytes > 0 && (liveBytes > prevMeta.bytes * 1.5 || liveBytes < prevMeta.bytes * 0.5)));
  const suspicious = !force && failed.length === 0 && (sizeAnomaly || qv.verdict !== 'ok');
  if (suspicious) {
    let withheldSha = null;
    try {
      const dg = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\n')));
      withheldSha = Array.from(new Uint8Array(dg))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch (_) {}
    const pending = qv.verdict === 'pending';
    if (pending) scheduleQuorumRetry();
    await diag(
      pending
        ? 'live DNR: quorum mismatch (mirror lag?), retry in ' + QUORUM_RETRY_MIN + ' min (mismatched ' + (quorum ? quorum.mismatched.length : 0) + ')'
        : 'live DNR: suspicious update withheld (mismatch=' + quorumMismatch + ', failed=' + failed.length + ')'
    );
    await storageSet({
      [DNR_LIVE_KEY]: Object.assign({}, prevMeta, {
        anomaly: !pending,
        quorum: quorum || null,
        quorumPendingSince: pending ? qv.pendingSince : null,
        withheld: { ts: Date.now(), count: built.rules.length, bytes: liveBytes, sha256: withheldSha, quorumMismatch },
        lastAttempt: Date.now(),
      }),
    }).catch(() => {});
    return { ok: false, error: pending ? 'quorum mismatch, retry scheduled' : 'suspicious update withheld', withheld: true };
  }
  try {
    // Re-check right before mutating DNR: user may have toggled network off
    // while the three lists were being fetched.
    if ((await storageGet('networkEnabled')).networkEnabled === false) {
      return { ok: false, error: 'network disabled' };
    }
    const newDomains = built.rules.map((r) => r.condition.urlFilter.slice(2, -1));
    const newSet = new Set(newDomains);
    const prevDomains = Array.isArray(prevMeta.domains) ? prevMeta.domains : [];
    const removed = prevDomains.filter((h) => !newSet.has(h));
    const allowRules = buildRemovedAllowRules(removed, 500);
    const allRules = built.rules.concat(allowRules);
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    // Delete only live-owned rules (id range), never user/$tag rules >= USER_ID_START,
    // and keep the delta sub-range (DELTA_ID_START..DELTA_ID_END, dnr_delta.js).
    const removeRuleIds = existing
      .map((r) => r.id)
      .filter((id) => id >= LIVE_ID_START && id <= LIVE_ID_END && !isDeltaRuleId(id));
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    for (let i = 0; i < allRules.length; i += DNR_LIVE_CHUNK) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        addRules: allRules.slice(i, i + DNR_LIVE_CHUNK),
      });
    }
    await diag(
      'live DNR: ' + built.rules.length + ' block + ' + allowRules.length + ' allow in ' + (Date.now() - tLive) + 'ms' +
        (failed.length ? ', failed ' + failed.length : '') +
        (quorum ? ', quorum v' + quorum.verified + '/m' + quorum.mismatched.length + '/u' + quorum.unavailable.length : '')
    );
    metaDomains = newDomains;
    metaAllowCount = allowRules.length;
  } catch (e) {
    await storageSet({
      [DNR_LIVE_KEY]: Object.assign({}, prevMeta, { failed, lastAttempt: Date.now(), error: String(e && e.message) }),
    });
    return { ok: false, error: String(e && e.message), failed };
  }
  let sha256 = null;
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts.join('\n')));
    sha256 = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch (_) {}
  const bytes = texts.reduce((a, t) => a + t.length, 0);
  // Anomaly hint (journal, not protection): a 10x jump/drop of the rule count
  // or the first appearance of a list after partial download flags the update.
  const anomaly =
    !!(prevMeta && prevMeta.sha256 && prevMeta.sha256 !== sha256 && prevMeta.count > 0) &&
    (built.rules.length > prevMeta.count * 10 || built.rules.length * 10 < prevMeta.count);
  const meta = {
    ts: Date.now(),
    count: built.rules.length,
    skipped: built.skipped,
    failed,
    sha256,
    bytes,
    anomaly: false,
    withheld: null,
    quorum: quorum || null,
    quorumPendingSince: null,
    partial: failed.length > 0,
    domains: metaDomains || prevMeta.domains || [],
    allowCount: metaAllowCount,
    error: null,
  };
  await storageSet({ [DNR_LIVE_KEY]: meta });
  return { ok: true, meta };
}

// --- delta DNR layer (dnr_delta.js): fresh list hosts -> dynamic rules ------
// Static rulesets are immutable for an installed extension; a daily list
// refresh diffs the convertable host rules against the previous snapshot and
// adds the new hosts as dynamic block rules in DELTA_ID_START..DELTA_ID_END.
let deltaRunning = false;
async function updateDeltaRules() {
  if (deltaRunning) return;
  deltaRunning = true;
  try {
    if ((await storageGet('networkEnabled')).networkEnabled === false) return;
    const cache = await listCacheGet();
    const texts = Object.values(cache.lists || {}).filter((t) => typeof t === 'string' && t);
    if (!texts.length) return;
    const t0 = Date.now();
    const prev = (await storageGet(DELTA_STATE_KEY))[DELTA_STATE_KEY] || null;
    // Baseline = host set at the first run; legacy v0.7.13 state stored it as
    // `hosts`. New hosts accumulate against this baseline across refreshes.
    const base = prev ? (Array.isArray(prev.base) ? prev.base : Array.isArray(prev.hosts) ? prev.hosts : []) : [];
    const plan = planDelta(base, texts, Date.now());
    if (plan.firstRun) {
      await storageSet({ [DELTA_STATE_KEY]: Object.assign({}, plan.state, { rules: 0 }) }).catch(() => {});
      await diag('delta DNR: baseline ' + plan.newCount + ' hosts (no rules yet)');
      return;
    }
    const rules = buildDeltaRules(plan.addedHosts);
    if ((await storageGet('networkEnabled')).networkEnabled === false) return;
    const existing = await chrome.declarativeNetRequest.getDynamicRules();
    const removeRuleIds = existing.map((r) => r.id).filter(isDeltaRuleId);
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
    for (let i = 0; i < rules.length; i += DNR_LIVE_CHUNK) {
      await chrome.declarativeNetRequest.updateDynamicRules({ addRules: rules.slice(i, i + DNR_LIVE_CHUNK) });
    }
    await storageSet({ [DELTA_STATE_KEY]: Object.assign({}, plan.state, { rules: rules.length }) }).catch(() => {});
    await diag(
      'delta DNR: +' + plan.addedHosts.length + ' hosts -> ' + rules.length + ' rules in ' + (Date.now() - t0) + 'ms' +
        ' (removed from lists: ' + plan.removed + ', total hosts ' + plan.newCount + ')'
    );
  } catch (e) {
    await diag('delta DNR error: ' + String((e && e.message) || e)).catch(() => {});
  } finally {
    deltaRunning = false;
  }
}

// --- level-4 signed manifest (dormant until a hosted manifest exists) -------
// Set SIGNED_MANIFEST_URL to a hosted manifest JSON and embed the raw 32-byte
// Ed25519 public key (base64) to enable. The manifest lists {url, sha256} and
// is checked against storage for monotonic version + expiry.
const SIGNED_MANIFEST_URL = '';
const SIGNED_MANIFEST_PUBKEY_B64 = '';
const SIGNED_MANIFEST_KEY = 'signedManifestV1';

async function refreshSignedManifest() {
  if (!SIGNED_MANIFEST_URL || !SIGNED_MANIFEST_PUBKEY_B64) return { ok: false, disabled: true };
  const prev = (await storageGet(SIGNED_MANIFEST_KEY))[SIGNED_MANIFEST_KEY] || null;
  try {
    const res = await fetch(SIGNED_MANIFEST_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const sigRes = await fetch(SIGNED_MANIFEST_URL + '.sig', { cache: 'no-store' });
    if (!sigRes.ok) throw new Error('sig HTTP ' + sigRes.status);
    const sigB64 = (await sigRes.text()).trim();
    const v = await verifySignedManifest(text, sigB64, SIGNED_MANIFEST_PUBKEY_B64);
    if (!v.ok) throw new Error('verify: ' + v.error);
    const acc = acceptManifestVersion(prev && prev.version, v.manifest);
    if (!acc.accept) throw new Error('rejected: ' + acc.reason);
    await storageSet({
      [SIGNED_MANIFEST_KEY]: { version: v.manifest.version, ts: Date.now(), lists: v.manifest.lists, lastError: null },
    });
    return { ok: true, version: v.manifest.version };
  } catch (e) {
    const err = String((e && e.message) || e);
    await storageSet({
      [SIGNED_MANIFEST_KEY]: Object.assign({}, prev || {}, { lastError: err, lastAttempt: Date.now() }),
    }).catch(() => {});
    return { ok: false, error: err };
  }
}

function ensureDnrAlarm() {
  try {
    chrome.alarms.create(DNR_LIVE_ALARM, {
      delayInMinutes: 1,
      periodInMinutes: DNR_LIVE_PERIOD_MIN,
    });
  } catch (_) {}
}

// One-shot retry after a quorum mismatch that looks like mirror replication
// lag (GitHub Pages deploys after a commit and caches for 10 min): re-check
// the mirror in a few minutes instead of withholding the update for the 6 h
// live-DNR period (or the 24 h list TTL).
function scheduleQuorumRetry() {
  try {
    chrome.alarms.create(QUORUM_RETRY_ALARM, { delayInMinutes: QUORUM_RETRY_MIN });
  } catch (_) {}
}

async function cosmeticResources(url) {
  const eng = await ensureEngine();
  return JSON.parse(eng.url_cosmetic_resources(url));
}

function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch (_) {
    return '';
  }
}

async function cosmeticEnabled() {
  return gating.cosmeticEnabled;
}

// --- per-site allowlist (session allowAllRequests rules) ---------------------

async function getAllowlist() {
  const s = await storageGet(ALLOWLIST_KEY);
  return Array.isArray(s[ALLOWLIST_KEY]) ? s[ALLOWLIST_KEY] : [];
}

async function syncAllowSessionRules() {
  const allowlist = await getAllowlist();
  let existing = [];
  try {
    existing = await chrome.declarativeNetRequest.getSessionRules();
  } catch (_) {}
  const removeRuleIds = existing.map((r) => r.id);
  const addRules = allowlist.slice(0, 1000).map((host, i) => ({
    id: i + 1,
    priority: 1000,
    action: { type: 'allowAllRequests' },
    condition: { requestDomains: [host], resourceTypes: ['main_frame'] },
  }));
  await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules });
}

async function setSiteAllowed(host, allowed) {
  if (!host) return;
  let allowlist = await getAllowlist();
  if (allowed) {
    if (!allowlist.includes(host)) allowlist.push(host);
  } else {
    allowlist = allowlist.filter((h) => h !== host);
  }
  await storageSet({ [ALLOWLIST_KEY]: allowlist });
  await syncAllowSessionRules();
}

async function isSiteAllowed(host) {
  if (!host) return false;
  return gating.allowlist.some((h) => host === h || host.endsWith('.' + h));
}

// In-memory gating cache (cosmeticEnabled + networkEnabled + allowlist) so
// the document_start paths do not wait on chrome.storage round-trips. Kept in
// sync by storage.onChanged and reloaded on startup.
const gating = { cosmeticEnabled: true, networkEnabled: true, allowlist: [] };
async function loadGating() {
  try {
    const s = await storageGet(['cosmeticEnabled', 'networkEnabled', ALLOWLIST_KEY]);
    gating.cosmeticEnabled = s.cosmeticEnabled !== false;
    gating.networkEnabled = s.networkEnabled !== false;
    gating.allowlist = Array.isArray(s[ALLOWLIST_KEY]) ? s[ALLOWLIST_KEY] : [];
  } catch (_) {}
}
void loadGating().then(() => syncScriptletRegistration()).then(() => reconcileNetworkEnabled()).catch(() => {});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.cosmeticEnabled) gating.cosmeticEnabled = changes.cosmeticEnabled.newValue !== false;
  if (changes.networkEnabled) gating.networkEnabled = changes.networkEnabled.newValue !== false;
  if (changes[ALLOWLIST_KEY]) {
    const v = changes[ALLOWLIST_KEY].newValue;
    gating.allowlist = Array.isArray(v) ? v : [];
  }
  if (changes.cosmeticEnabled || changes[ALLOWLIST_KEY]) void syncScriptletRegistration();
});

// Static MAIN-world scriptlet bundle (extension/scriptlets_static.js, built by
// tools/build-scriptlets.mjs from the build-time lists) is injected by the
// browser itself at document_start — no service-worker wake-up per navigation.
// cosmeticEnabled toggles the registration; the per-site allowlist becomes
// excludeMatches. Rules from lists updated after the build still go through
// the runtime executeScript fallback.
// Serialized + upsert (no unregister-then-register). onInstalled, onStartup,
// module-eval and storage.onChanged all call this within milliseconds of each
// other; check-then-act raced and Chrome rejects the WHOLE register call with
// "Duplicate script ID" (leaving nothing registered -> scriptlets never run).
let scriptletSyncQueue = Promise.resolve();
function syncScriptletRegistration() {
  scriptletSyncQueue = scriptletSyncQueue.then(syncScriptletRegistrationNow);
  return scriptletSyncQueue;
}

async function syncScriptletRegistrationNow() {
  try {
    const existing = await chrome.scripting.getRegisteredContentScripts({
      ids: [STATIC_SCRIPTLET_ID],
    });
    if (!gating.cosmeticEnabled) {
      if (existing.length) {
        await chrome.scripting.unregisterContentScripts({ ids: [STATIC_SCRIPTLET_ID] });
      }
      return;
    }
    const excludeMatches = [];
    for (const h of gating.allowlist) {
      excludeMatches.push('*://' + h + '/*', '*://*.' + h + '/*');
    }
    const script = {
      id: STATIC_SCRIPTLET_ID,
      js: ['scriptlets_static.js'],
      matches: ['<all_urls>'],
      excludeMatches,
      runAt: 'document_start',
      world: 'MAIN',
      allFrames: true,
      persistAcrossSessions: true,
    };
    if (existing.length) {
      await chrome.scripting.updateContentScripts([script]);
    } else {
      try {
        await chrome.scripting.registerContentScripts([script]);
      } catch (e) {
        if (String((e && e.message) || e).includes('Duplicate script ID')) {
          await chrome.scripting.updateContentScripts([script]);
        } else {
          throw e;
        }
      }
    }
  } catch (e) {
    console.warn('scriptlet registration failed', e && e.message);
    void diag('scriptlets: registration failed: ' + String((e && e.message) || e));
  }
}

// Picker rules: perm (`userHide`) + temp (`userHideTempV1`, expires at until).
// Expired temp entries are pruned on every read (write-back only if changed).
async function getUserRules(now = Date.now()) {
  const s = await storageGet([USER_HIDE_KEY, USER_HIDE_TEMP_KEY]);
  const rawPerm = s[USER_HIDE_KEY] && typeof s[USER_HIDE_KEY] === 'object' ? s[USER_HIDE_KEY] : {};
  const rawTemp = s[USER_HIDE_TEMP_KEY] && typeof s[USER_HIDE_TEMP_KEY] === 'object' ? s[USER_HIDE_TEMP_KEY] : {};
  const state = normalizeRules(rawPerm, rawTemp, now);
  if (JSON.stringify(state.temp) !== JSON.stringify(rawTemp)) {
    await storageSet({ [USER_HIDE_TEMP_KEY]: state.temp }).catch(() => {});
  }
  return state;
}

async function saveUserRules(state) {
  await storageSet({ [USER_HIDE_KEY]: state.perm, [USER_HIDE_TEMP_KEY]: state.temp });
}

// --- cosmetic: per-document CSS injection on navigation ---------------------

async function applyCosmeticToTab(tabId, url) {
  try {
    if (!url || !/^https?:/i.test(url)) return;
    if (!(await cosmeticEnabled())) return;
    const host = hostOf(url);
    if (await isSiteAllowed(host)) return;
    const scBatch = selectScriptlets(scriptletRules, host);
    if (scBatch.length) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          func: runScriptlets,
          args: [scBatch],
          world: 'MAIN',
          injectImmediately: true,
        });
      } catch (_) {}
    }
    // Hide CSS is owned by the content script (<style data-abrs-engine> /
    // data-abrs-cache / data-abrs-userhide): scripting.insertCSS would leave
    // stylesheets in the page that cannot be removed when the user flips the
    // cosmetic toggle off without a reload. Here only procedural actions and
    // scriptlets are dispatched.
    let procedural = [];
    try {
      const res = await cosmeticResources(url);
      if (Array.isArray(res.procedural_actions)) procedural = res.procedural_actions;
    } catch (_) {}
    if (procedural.length) {
      pendingProcedural.set(tabId, procedural);
      try {
        await chrome.tabs.sendMessage(tabId, { type: 'procedural', rules: procedural });
        pendingProcedural.delete(tabId);
      } catch (_) {
        // content script not ready yet at document_start: resent on 'complete'.
      }
    }
  } catch (_) {}
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && pendingProcedural.has(tabId)) {
    const rules = pendingProcedural.get(tabId);
    pendingProcedural.delete(tabId);
    if (rules.length && tab.url && /^https?:/i.test(tab.url)) {
      chrome.tabs.sendMessage(tabId, { type: 'procedural', rules }).catch(() => {});
    }
    return;
  }
  if (changeInfo.status !== 'loading' || !tab.url || !/^https?:/i.test(tab.url)) return;
  void applyCosmeticToTab(tabId, tab.url);
});

// --- read-only navigation observer (for the blocking page) ------------------

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.type === 'main_frame') {
      lastNavByTab.set(details.tabId, details.url);
      if (lastNavByTab.size > 500) lastNavByTab.clear();
    }
  },
  { urls: ['<all_urls>'], types: ['main_frame'] }
);

// --- network toggle ----------------------------------------------------------
// Chrome has three separate ruleset kinds (dynamic / session / static): 
// updateEnabledRulesets() only turns static rulesets on/off, while the live
// layer (~4.5k Badware/Privacy/NoCoin rules) and delta layer live in dynamic
// rules managed by updateDynamicRules(). Turning network off must therefore
// also remove dynamic rules (ids < USER_ID_START; future user rules are kept)
// and the refresh/delta/alarm writers must skip while networkEnabled === false.

function rulesetIds() {
  const m = chrome.runtime.getManifest();
  const rr = (m.declarative_net_request && m.declarative_net_request.rule_resources) || [];
  return rr.map((r) => r.id);
}

async function clearDynamicNetworkRules() {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((r) => r.id).filter((id) => id < USER_ID_START);
  if (removeRuleIds.length) {
    await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds });
  }
  return removeRuleIds.length;
}

// Static ruleset enablement is NOT persisted across extension updates (Chrome
// docs), while networkEnabled lives in storage.local: re-apply «off» on
// startup/update so the switch cannot silently flip back on.
async function reconcileNetworkEnabled() {
  try {
    const s = await storageGet('networkEnabled');
    if (s.networkEnabled !== false) return;
    const ids = rulesetIds();
    const enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
    if (enabled.length) {
      await chrome.declarativeNetRequest.updateEnabledRulesets({ disableRulesetIds: ids });
    }
    await clearDynamicNetworkRules();
  } catch (_) {}
}

async function setNetworkEnabled(on) {
  gating.networkEnabled = !!on;
  const ids = rulesetIds();
  await chrome.declarativeNetRequest.updateEnabledRulesets(
    on ? { enableRulesetIds: ids } : { disableRulesetIds: ids }
  );
  await storageSet({ networkEnabled: !!on });
  if (!on) {
    let removed = await clearDynamicNetworkRules();
    // A concurrent refresh could have added a chunk between the two steps.
    const left = (await chrome.declarativeNetRequest.getDynamicRules()).filter((r) => r.id < USER_ID_START);
    if (left.length) removed += await clearDynamicNetworkRules();
    await diag('network: disabled (static rulesets off, ' + removed + ' dynamic rules removed)');
  } else {
    // Static rulesets are already back on (313k rules); restore the dynamic
    // live/delta layers in the background so the popup switch is not blocked
    // on three list downloads.
    void refreshDynamicRules().catch(() => {});
    void updateDeltaRules().catch(() => {});
    await diag('network: enabled');
  }
}

async function getState() {
  const s = await storageGet(['networkEnabled', 'cosmeticEnabled', DNR_LIVE_KEY, LIST_META_KEY, SIGNED_MANIFEST_KEY, DIAG_KEY]);
  const enabled = await chrome.declarativeNetRequest.getEnabledRulesets();
  let dynamicCount = 0;
  try {
    dynamicCount = (await chrome.declarativeNetRequest.getDynamicRules()).length;
  } catch (_) {}
  const manifest = chrome.runtime.getManifest();
  const rr = (manifest.declarative_net_request && manifest.declarative_net_request.rule_resources) || [];
  // Popup opens right after an SW wake: use the persisted source list (and
  // the last built lists meta) so "Списки" shows the real 12 sources, not the
  // 8-entry FALLBACK set, before any page load wakes the engine.
  const meta = s[LIST_META_KEY] || null;
  let srcs = listSources;
  if (!srcs) {
    try { srcs = await resolveListSources(); } catch (_) { srcs = null; }
  }
  return {
    ready: !!engine,
    wasmVersion: wasmReady ? engine_version() : null,
    adblockVersion: wasmAdblockVersion || null,
    engineMs,
    lists: {
      count: listsMeta.count || (meta && meta.lists) || 0,
      chars: listsMeta.chars || (meta && meta.bytes) || 0,
      sources: (srcs || FALLBACK_LIST_SOURCES).map((l) => l.name),
      scriptlets: scriptletRules.length,
      meta,
    },
    networkEnabled: enabled.length > 0,
    cosmeticEnabled: s.cosmeticEnabled !== false,
    rulesets: { enabled: enabled.length, total: rr.length },
    dnrLive: Object.assign({ dynamicCount }, s[DNR_LIVE_KEY] || {}),
    signedManifest: SIGNED_MANIFEST_URL ? s[SIGNED_MANIFEST_KEY] || null : null,
    logs: Array.isArray(s[DIAG_KEY]) ? s[DIAG_KEY] : [],
    allowlist: await getAllowlist(),
  };
}

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    const s = await storageGet(['networkEnabled', 'cosmeticEnabled']);
    const init = {};
    if (s.networkEnabled === undefined) init.networkEnabled = true;
    if (s.cosmeticEnabled === undefined) init.cosmeticEnabled = true;
    if (Object.keys(init).length) await storageSet(init);
    await syncAllowSessionRules();
    ensureDnrAlarm();
    await reconcileNetworkEnabled();
    if (gating.networkEnabled) void refreshDynamicRules().catch(() => {});
    void syncScriptletRegistration();
    try {
      await chrome.declarativeNetRequest.setExtensionActionOptions({
        displayActionCountAsBadgeText: true,
      });
    } catch (_) {}
  })();
});

chrome.runtime.onStartup.addListener(() => {
  void syncAllowSessionRules().catch(() => {});
  ensureDnrAlarm();
  void reconcileNetworkEnabled().then(() => refreshDynamicRules()).catch(() => {});
  void syncScriptletRegistration();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === DNR_LIVE_ALARM) {
    void refreshDynamicRules().catch(() => {});
    void refreshSignedManifest();
  }
  if (alarm && alarm.name === QUORUM_RETRY_ALARM) {
    void refreshDynamicRules().catch(() => {});
    engine = null;
    enginePromise = null;
    void ensureEngine().catch(() => {});
  }
});

// --- messaging ----------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return undefined;

  if (msg.type === 'genericHide') {
    void (async () => {
      try {
        if (!sender.tab || !(await cosmeticEnabled())) {
          // ok:true + disabled stops the content script's document_start retry
          // loop; selectors:[] makes it clear any previously applied CSS.
          sendResponse({ ok: true, count: 0, procedural: [], selectors: [], disabled: true });
          return;
        }
        const frameUrl = msg.url || '';
        const host = hostOf(frameUrl);
        if (await isSiteAllowed(host)) {
          sendResponse({ ok: true, count: 0, procedural: [], selectors: [] });
          return;
        }
        const res = await cosmeticResources(frameUrl);
        // Site-specific hide selectors + procedural actions for THIS frame's
        // URL. The CSS is injected by the content script itself (returned as
        // `selectors`) so it can be removed instantly when cosmeticEnabled is
        // turned off — no scripting.insertCSS stylesheet left behind.
        const selectors = Array.from(res.hide_selectors || []);
        selectors.push(...builtinSelectorsFor(host));
        const procedural = Array.isArray(res.procedural_actions) ? res.procedural_actions : [];
        if (!res.generichide && Array.isArray(msg.classes) && Array.isArray(msg.ids)) {
          try {
            const generic = JSON.parse(
              engine.hidden_class_id_selectors(
                JSON.stringify(msg.classes),
                JSON.stringify(msg.ids),
                JSON.stringify(Array.from(res.exceptions || []))
              )
            );
            if (Array.isArray(generic)) selectors.push(...generic);
          } catch (_) {}
        }
        const safeSelectors = selectors.filter((s) => typeof s === 'string' && s && isSafeSelector(s));
        // User hide rules are applied by the content script's own
        // <style data-abrs-userhide> (storage-driven), not merged here — so the
        // fast-path cache entry below holds engine selectors only.
        if (safeSelectors.length) {
          // Fast-path cache for the content script (document_start apply
          // before first paint without waiting for this SW to wake again).
          // One storage key per host: see cosmetic_cache.js.
          if (typeof sender.frameId !== 'number' || sender.frameId === 0) {
            try {
              const k = cosmeticCacheKey(host);
              const now = Date.now();
              const prevEntry = (await storageGet(k))[k] || null;
              const entry = buildCosmeticEntry(prevEntry, { selectors: safeSelectors, procedural }, now);
              if (entry) {
                await storageSet({ [k]: entry });
                const idx = (await storageGet(COSMETIC_CACHE_INDEX_KEY))[COSMETIC_CACHE_INDEX_KEY] || {};
                const { index, evicted } = pruneHostIndex(idx, host, now);
                await storageSet({ [COSMETIC_CACHE_INDEX_KEY]: index });
                for (const h of evicted) {
                  try { chrome.storage.local.remove(cosmeticCacheKey(h)); } catch (_) {}
                }
              }
            } catch (_) {}
          }
        }
        sendResponse({ ok: true, count: safeSelectors.length, procedural, selectors: safeSelectors });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message) });
      }
    })();
    return true;
  }

  if (msg.type === 'toneSample') {
    // Adaptive picker lens over photos / gradients / video: the content script
    // cannot read pixels of a cross-origin image, so it asks here; the SW grabs
    // the visible tab once (captureVisibleTab is allowed by <all_urls>) and
    // averages a small grid of the hovered element's rect, skipping cells that
    // are covered by the lens itself (msg.avoid = lens rect in CSS px).
    void (async () => {
      try {
        if (!sender.tab || sender.tab.windowId == null) {
          sendResponse({ ok: false });
          return;
        }
        // JPEG q55: the sample is a 16x16 average, PNG encoding cost (~40 ms
        // for a 1200x800 viewport) is wasted here; JPEG capture is several
        // times cheaper and the data URL is ~3x smaller.
        const dataUrl = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'jpeg', quality: 55 });
        const blob = await (await fetch(dataUrl)).blob();
        const bmp = await createImageBitmap(blob);
        const dpr = Number.isFinite(msg.dpr) && msg.dpr > 0 ? msg.dpr : 1;
        const r = msg.rect || {};
        const sx = Math.max(0, Math.round((r.x || 0) * dpr));
        const sy = Math.max(0, Math.round((r.y || 0) * dpr));
        const sw = Math.min(bmp.width - sx, Math.max(1, Math.round((r.w || 1) * dpr)));
        const sh = Math.min(bmp.height - sy, Math.max(1, Math.round((r.h || 1) * dpr)));
        if (sw < 2 || sh < 2) {
          sendResponse({ ok: false });
          return;
        }
        const N = 16;
        const c = new OffscreenCanvas(N, N);
        const ctx = c.getContext('2d');
        ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, N, N);
        const d = ctx.getImageData(0, 0, N, N).data;
        try { if (bmp && bmp.close) bmp.close(); } catch (_) {}
        const av = msg.avoid || null;
        const ax0 = av ? ((av.x || 0) * dpr - sx) / sw * N : -1;
        const ay0 = av ? ((av.y || 0) * dpr - sy) / sh * N : -1;
        const ax1 = av ? ((av.x + av.w) * dpr - sx) / sw * N : -1;
        const ay1 = av ? ((av.y + av.h) * dpr - sy) / sh * N : -1;
        let R = 0, G = 0, B = 0, n = 0;
        for (let j = 0; j < N; j++) {
          for (let i = 0; i < N; i++) {
            if (av && i >= ax0 - 0.5 && i <= ax1 + 0.5 && j >= ay0 - 0.5 && j <= ay1 + 0.5 && (ay1 - ay0) * (ax1 - ax0) < 0.75 * N * N) continue;
            const k = (j * N + i) * 4;
            R += d[k]; G += d[k + 1]; B += d[k + 2]; n++;
          }
        }
        if (!n) {
          sendResponse({ ok: false });
          return;
        }
        R /= n; G /= n; B /= n;
        const lum = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
        sendResponse({ ok: true, lum, rgb: [Math.round(R), Math.round(G), Math.round(B)] });
      } catch (e) {
        sendResponse({ ok: false, error: String((e && e.message) || e) });
      }
    })();
    return true;
  }

  if (msg.type === 'getState') {
    // Попап, открытый после засыпания SW, приходит сюда первым: без этого
    // вызова движок никто не строил, `ready` навсегда оставался false и в
    // шапке висело «Загрузка…». Стартуем сборку в фоне (ensureEngine
    // дедуплицирует по enginePromise), а попап опрашивает getState до ready.
    void ensureEngine().catch(() => {});
    getState().then(sendResponse).catch((e) => sendResponse({ error: String(e && e.message) }));
    return true;
  }

  if (msg.type === 'setNetwork') {
    setNetworkEnabled(!!msg.value)
      .then(() => getState())
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e && e.message) }));
    return true;
  }

  if (msg.type === 'setCosmetic') {
    storageSet({ cosmeticEnabled: !!msg.value })
      .then(() => getState())
      .then(sendResponse);
    return true;
  }

  if (msg.type === 'allowSite' || msg.type === 'disallowSite') {
    setSiteAllowed(String(msg.host || ''), msg.type === 'allowSite')
      .then(() => getState())
      .then(sendResponse)
      .catch((e) => sendResponse({ error: String(e && e.message) }));
    return true;
  }

  if (msg.type === 'blockedInfo') {
    sendResponse({
      url: lastNavByTab.get(msg.tabId) || '',
    });
    return true;
  }

  if (msg.type === 'pickElement') {
    void (async () => {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: msg.tabId },
          files: ['picker.js'],
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message) });
      }
    })();
    return true;
  }

  if (msg.type === 'pickerResult') {
    void (async () => {
      try {
        const tab = sender.tab;
        const host = hostOf((tab && tab.url) || '');
        const selector = String(msg.selector || '').trim();
        if (!host || !selector || !isSafeSelector(selector)) {
          sendResponse({ ok: false });
          return;
        }
        const kind = msg.mode === 'temp' ? 'temp' : 'perm';
        const ttlMs = Number.isFinite(msg.ttlMs) && msg.ttlMs > 0 ? msg.ttlMs : USER_TEMP_TTL_MS;
        const now = Date.now();
        const st = await getUserRules(now);
        const res = addRule(st, host, selector, kind, now, ttlMs);
        if (res.added) {
          await saveUserRules(res.state);
          await diag('user hide: ' + kind + ' ' + host + ' ' + selector.slice(0, 80));
        }
        // The page itself updates via chrome.storage.onChanged in the content
        // script (no insertCSS here: the content owns the user-hide style).
        sendResponse({ ok: true, added: !!res.added, full: !!res.full, kind, rules: listRules(res.state, host, now) });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message) });
      }
    })();
    return true;
  }

  if (msg.type === 'pickerRules' || msg.type === 'userRules') {
    void (async () => {
      try {
        const now = Date.now();
        const st = await getUserRules(now);
        const host = String(msg.host || '');
        sendResponse({ ok: true, rules: listRules(st, host, now), count: listRules(st, host, now).length });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message), rules: [] });
      }
    })();
    return true;
  }

  if (msg.type === 'pickerDelete' || msg.type === 'userRulesDelete') {
    void (async () => {
      try {
        const now = Date.now();
        const host = String(msg.host || '');
        const st = await getUserRules(now);
        const res = removeRule(st, host, String(msg.selector || ''), msg.kind);
        if (res.removed) {
          await saveUserRules(res.state);
          await diag('user hide: removed ' + (msg.kind || 'any') + ' ' + host + ' ' + String(msg.selector || '').slice(0, 80));
        }
        sendResponse({ ok: true, removed: !!res.removed, rules: listRules(res.state, host, now) });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message), rules: [] });
      }
    })();
    return true;
  }

  if (msg.type === 'userRulesAll') {
    void (async () => {
      try {
        const now = Date.now();
        const st = await getUserRules(now);
        const hosts = hostsWithRules(st, now);
        sendResponse({ ok: true, hosts, total: hosts.reduce((a, x) => a + x.rules.length, 0) });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message), hosts: [], total: 0 });
      }
    })();
    return true;
  }

  if (msg.type === 'confirmUpdates') {
    void (async () => {
      try {
        // Fail-closed order: keep the cached lists, only mark them stale
        // (ts=0) so the next refresh refetches; if the network is down the
        // cached lists remain and the engine is rebuilt from them.
        forceListsNext = true;
        const cur = await listCacheGet();
        await listCachePut({ ts: 0, lists: cur.lists || {} });
        engine = null;
        enginePromise = null;
        await ensureEngine();
        await refreshDynamicRules(true).catch(() => {});
        sendResponse(await getState());
      } catch (e) {
        sendResponse({ error: String(e && e.message) });
      }
    })();
    return true;
  }

  if (msg.type === 'reload') {
    void (async () => {
      try {
        await listCachePut({ ts: 0, lists: {} });
        await idbPut(ENGINE_CACHE_KEY, null);
        engine = null;
        enginePromise = null;
        listSources = null; // re-resolve uBO defaults
        await ensureEngine();
        ensureDnrAlarm();
        await refreshDynamicRules().catch(() => {});
        void syncScriptletRegistration();
        sendResponse(await getState());
      } catch (e) {
        sendResponse({ error: String(e && e.message) });
      }
    })();
    return true;
  }

  return undefined;
});
