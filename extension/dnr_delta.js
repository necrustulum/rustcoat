// Delta DNR layer: static declarativeNetRequest rulesets are immutable for an
// installed extension (Chrome indexes them and ships them with the release;
// updateStaticRules() can only toggle individual static rule ids, which the
// API does not enumerate). To keep the network layer fresh between releases,
// the extension diffs the list texts it already refreshes daily
// (listCacheV1) against the previous snapshot of convertable host rules and
// adds only the newly appeared hosts as dynamic block rules in a dedicated id
// sub-range: DELTA_ID_START..DELTA_ID_END (22000..27999, inside the live
// range, kept across live refreshes).
//
// Only additions are applied here: hosts removed from the lists stay blocked
// by the old static rulesets (can't be removed without a release; Chrome's
// updateStaticRules would need static rule ids that the API does not list).
// Rules are plain {block, urlFilter:'||host^'} — the same fail-safe shape as
// dnr_live.js (hostnames syntax-validated, no regex/redirect/modifyHeaders).
// Pure module, node-testable.
import { parseRuleLine, isValidHost, DELTA_ID_START, DELTA_ID_END } from './dnr_live.js';

export const DELTA_STATE_KEY = 'dnrDeltaV1';
export const DELTA_MAX_RULES = DELTA_ID_END - DELTA_ID_START + 1; // 6000
export const DELTA_MAX_ADDED = 4000;

// Extract the host set from list texts using the same parser as the live
// layer (||host^ / 0.0.0.0 host / bare domain lines; options whitelist).
export function extractHosts(texts) {
  const hosts = new Set();
  for (const text of Array.isArray(texts) ? texts : []) {
    if (typeof text !== 'string') continue;
    for (const rawLine of text.split(/\r?\n/)) {
      const r = parseRuleLine(rawLine);
      if (r) hosts.add(r.host);
    }
  }
  return hosts;
}

// Plan a delta against the BASELINE snapshot (the host set at the first run /
// after an upgrade), not against the previous refresh: hosts that appeared in
// one refresh must stay in the delta layer on later refreshes until the next
// release ships a newer static base. Returns { firstRun, addedHosts, removed,
// newCount, state } where state = {ts, base, added, addedTotal, removed}.
// firstRun = true when there is no baseline yet (baseline only, no rules).
export function planDelta(prevBase, texts, now, { maxAdded = DELTA_MAX_ADDED } = {}) {
  const newHosts = extractHosts(texts);
  const prev = prevBase instanceof Set ? prevBase : new Set(Array.isArray(prevBase) ? prevBase : []);
  const firstRun = prev.size === 0;
  const added = [];
  for (const h of newHosts) if (!prev.has(h)) added.push(h);
  added.sort();
  let removed = 0;
  for (const h of prev) if (!newHosts.has(h)) removed++;
  // First run (no baseline): establish it only — every host would look "new",
  // so nothing is added to the delta layer.
  const addedHosts = firstRun ? [] : added.slice(0, Math.max(0, maxAdded));
  const base = firstRun ? Array.from(newHosts).sort() : Array.from(prev).sort();
  return {
    firstRun,
    addedHosts,
    removed,
    newCount: newHosts.size,
    state: {
      ts: typeof now === 'number' ? now : 0,
      base,
      added: addedHosts.length,
      addedTotal: firstRun ? 0 : added.length,
      removed,
    },
  };
}

// Build dynamic DNR block rules for added hosts in the delta id sub-range.
export function buildDeltaRules(addedHosts, { idStart = DELTA_ID_START, idEnd = DELTA_ID_END } = {}) {
  const rules = [];
  const seen = new Set();
  const max = Math.max(0, idEnd - idStart + 1);
  for (const h of Array.isArray(addedHosts) ? addedHosts : []) {
    if (rules.length >= max) break;
    if (typeof h !== 'string' || !isValidHost(h) || seen.has(h)) continue;
    seen.add(h);
    rules.push({
      id: idStart + rules.length,
      priority: 1,
      action: { type: 'block' },
      condition: { urlFilter: '||' + h + '^' },
    });
  }
  return rules;
}

// True for dynamic rule ids owned by the delta layer.
export function isDeltaRuleId(id) {
  return typeof id === 'number' && id >= DELTA_ID_START && id <= DELTA_ID_END;
}
