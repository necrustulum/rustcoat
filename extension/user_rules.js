// User hide rules: per-host selectors chosen with the element picker.
// Two kinds:
//   perm — chrome.storage.local `userHide` = {host: [selector]} (legacy shape
//          kept): hidden until the user deletes the rule;
//   temp — `userHideTempV1` = {host: [{selector, until}]} (epoch ms expiry;
//          auto-removed after `until`): "временно".
// Pure module (node-testable). The SW owns writes; the content script reads
// the same two keys directly and renders its own <style data-abrs-userhide>
// (so a deleted rule un-hides the element without a reload), the picker panel
// and the popup list rules through SW messages.
export const USER_HIDE_KEY = 'userHide';
export const USER_HIDE_TEMP_KEY = 'userHideTempV1';
export const USER_RULES_MAX_PER_HOST = 300;
export const USER_TEMP_TTL_MS = 60 * 60 * 1000; // «Скрыть временно» = 1 час

function cleanSel(s) {
  return typeof s === 'string' ? s.trim() : '';
}

function cloneState(state) {
  const perm = {};
  const temp = {};
  for (const [h, l] of Object.entries(state.perm || {})) perm[h] = l.slice();
  for (const [h, l] of Object.entries(state.temp || {})) temp[h] = l.map((e) => ({ selector: e.selector, until: e.until }));
  return { perm, temp };
}

// Normalize raw storage values into {perm, temp}; drops expired temp entries,
// invalid entries and temp duplicates of perm rules.
export function normalizeRules(permRaw, tempRaw, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const perm = {};
  const temp = {};
  if (permRaw && typeof permRaw === 'object' && !Array.isArray(permRaw)) {
    for (const [host, list] of Object.entries(permRaw)) {
      if (!host || !Array.isArray(list)) continue;
      const out = [];
      for (const s of list) {
        const c = cleanSel(s);
        if (c && !out.includes(c)) out.push(c);
      }
      if (out.length) perm[host] = out;
    }
  }
  if (tempRaw && typeof tempRaw === 'object' && !Array.isArray(tempRaw)) {
    for (const [host, list] of Object.entries(tempRaw)) {
      if (!host || !Array.isArray(list)) continue;
      const out = [];
      const seen = new Set();
      for (const e of list) {
        const s = cleanSel(e && e.selector);
        const until = Number(e && e.until);
        if (!s || !Number.isFinite(until) || until <= t || seen.has(s)) continue;
        if (perm[host] && perm[host].includes(s)) continue;
        seen.add(s);
        out.push({ selector: s, until });
      }
      if (out.length) temp[host] = out;
    }
  }
  return { perm, temp };
}

// Rows for the UI: perm first (until null), then temp by expiry.
export function listRules(state, host, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const rows = [];
  const perm = state && state.perm && Array.isArray(state.perm[host]) ? state.perm[host] : [];
  for (const s of perm) rows.push({ selector: s, kind: 'perm', until: null });
  const temp = state && state.temp && Array.isArray(state.temp[host]) ? state.temp[host] : [];
  const live = temp.filter((e) => e && e.until > t).slice().sort((a, b) => a.until - b.until);
  for (const e of live) rows.push({ selector: e.selector, kind: 'temp', until: e.until });
  return rows;
}

// Selectors that must be hidden right now (perm + active temp).
export function effectiveSelectors(state, host, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const out = [];
  const seen = new Set();
  const perm = state && state.perm && Array.isArray(state.perm[host]) ? state.perm[host] : [];
  for (const s of perm) if (!seen.has(s)) { seen.add(s); out.push(s); }
  const temp = state && state.temp && Array.isArray(state.temp[host]) ? state.temp[host] : [];
  for (const e of temp) {
    if (e && e.until > t && !seen.has(e.selector)) { seen.add(e.selector); out.push(e.selector); }
  }
  return out;
}

export function addRule(state, host, selector, kind, now, ttlMs) {
  const t = typeof now === 'number' ? now : Date.now();
  const sel = cleanSel(selector);
  const base = cloneState(state || { perm: {}, temp: {} });
  if (!host || !sel) return { state: base, added: false };
  const perm = base.perm[host] || [];
  const temp = base.temp[host] || [];
  if (kind === 'temp') {
    if (perm.includes(sel)) return { state: base, added: false };
    const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : USER_TEMP_TTL_MS;
    const next = temp.filter((e) => e.selector !== sel);
    if (perm.length + next.length >= USER_RULES_MAX_PER_HOST) return { state: base, added: false, full: true };
    next.push({ selector: sel, until: t + ttl });
    base.temp[host] = next;
    return { state: base, added: true, kind: 'temp' };
  }
  // kind === 'perm' (default)
  if (perm.includes(sel)) return { state: base, added: false };
  const nextTemp = temp.filter((e) => e.selector !== sel);
  if (perm.length + nextTemp.length >= USER_RULES_MAX_PER_HOST) return { state: base, added: false, full: true };
  base.perm[host] = perm.concat([sel]);
  if (nextTemp.length) base.temp[host] = nextTemp;
  else delete base.temp[host];
  return { state: base, added: true, kind: 'perm' };
}

// Remove one rule; kind optional (removes from both lists when omitted).
export function removeRule(state, host, selector, kind) {
  const sel = cleanSel(selector);
  const base = cloneState(state || { perm: {}, temp: {} });
  let removed = false;
  if (!host || !sel) return { state: base, removed };
  if (!kind || kind === 'perm') {
    const perm = base.perm[host] || [];
    const next = perm.filter((s) => s !== sel);
    if (next.length !== perm.length) {
      removed = true;
      if (next.length) base.perm[host] = next;
      else delete base.perm[host];
    }
  }
  if (!kind || kind === 'temp') {
    const temp = base.temp[host] || [];
    const next = temp.filter((e) => e.selector !== sel);
    if (next.length !== temp.length) {
      removed = true;
      if (next.length) base.temp[host] = next;
      else delete base.temp[host];
    }
  }
  return { state: base, removed };
}

export function totalCount(state, host) {
  if (!state) return 0;
  const hosts = host ? [host] : Array.from(new Set(Object.keys(state.perm || {}).concat(Object.keys(state.temp || {}))));
  let n = 0;
  for (const h of hosts) n += listRules(state, h, Date.now()).length;
  return n;
}

export function hostsWithRules(state, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const hosts = Array.from(new Set(Object.keys((state && state.perm) || {}).concat(Object.keys((state && state.temp) || {}))));
  return hosts
    .map((h) => ({ host: h, rules: listRules(state, h, t) }))
    .filter((x) => x.rules.length)
    .sort((a, b) => a.host.localeCompare(b.host));
}
