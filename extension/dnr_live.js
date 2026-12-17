// Live ("auto-updating") dynamic DNR layer: converts simple domain blocklists
// (hosts / ABP `||host^` / bare domain lines) into declarativeNetRequest
// dynamic block rules at runtime. Pure module (no chrome.*), unit-testable.
//
// Security: a dynamic rule can ONLY be {type:'block', urlFilter:'||host^'}
// (plus domainType thirdParty/firstParty when the source rule carries
// $third-party / $~third-party, optional priority 3 for $important). No
// regexFilter, no redirect, no modifyHeaders, no other options. Hostnames are
// syntax-validated here (IPv4 literals allowed: malware/C2/miner
// infrastructure often lives on bare IPs). A compromised list can at most
// change which domains are blocked.
//
// Chrome limits (developer.chrome.com/docs/extensions/reference/api/
// declarativeNetRequest): MAX_NUMBER_OF_DYNAMIC_RULES = 30000 (safe dynamic
// rules, Chrome 121+), MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES = 5000. We emit
// only "safe" rules (no regexFilter / modifyHeaders).
//
// ID space: live rules own ids 1..LIVE_ID_END; future user/$tag rules must
// start at USER_ID_START so a live refresh never deletes them.

export const MAX_DYNAMIC_RULES = 30000;
export const DEFAULT_CAP = 29000;
export const LIVE_ID_START = 1;
export const LIVE_ID_END = 29999;
// Block rules use ids 1..LIVE_ALLOW_ID_START-1; allow rules for domains that
// left the live lists use the upper sub-range (both are re-created on refresh).
export const LIVE_ALLOW_ID_START = 28000;
export const LIVE_ALLOW_ID_END = LIVE_ID_END;
// Delta layer (dnr_delta.js): hosts that appeared in the lists after the
// current static rulesets were built. Sub-range of the live range; the live
// refresh removes only ids 1..DELTA_ID_START-1 and LIVE_ALLOW_ID_START..END,
// so delta rules survive the 6h live refresh.
export const DELTA_ID_START = 22000;
export const DELTA_ID_END = 27999;
export const LIVE_BLOCK_ID_END = DELTA_ID_START - 1;
export const USER_ID_START = 30000;

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isValidIpv4(s) {
  const m = IPV4_RE.exec(s);
  if (!m) return false;
  for (let i = 1; i <= 4; i++) if (Number(m[i]) > 255) return false;
  return true;
}

export function isValidHost(h) {
  if (typeof h !== 'string' || !h || h.length > 253) return false;
  if (IPV4_RE.test(h)) return isValidIpv4(h);
  if (/^[\d.]+$/.test(h)) return false; // numeric-only, not a valid IPv4
  return HOST_RE.test(h);
}

const TYPE_MAP = {
  script: 'script',
  image: 'image',
  stylesheet: 'stylesheet',
  css: 'stylesheet',
  xmlhttprequest: 'xmlhttprequest',
  xhr: 'xmlhttprequest',
  subdocument: 'sub_frame',
  frame: 'sub_frame',
  font: 'font',
  media: 'media',
  object: 'object',
  ping: 'ping',
  websocket: 'websocket',
  other: 'other',
};
const OPTION_DOC_TYPES = ['main_frame'];
// $all and $doc/$document need explicit resourceTypes (DNR default excludes
// main_frame: "If neither of them is specified, all resource types except
// main_frame are blocked" — developer.chrome.com declarativeNetRequest).
// uBO wiki: `document`/`doc` = type option for the MAIN FRAME (root document);
// sub-frames are `frame`/`subdocument` (sub_frame).
const ALL_TYPES = [
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport',
  'webbundle', 'other',
];

export const BLOCKED_PAGE = '/blocked.html';

// Allow rule for a domain that disappeared from the live lists: overrides the
// static base-layer block (priority 1..4) at priority 6 for all resource types
// including main_frame, so removals unblock within the TTL cycle without a
// rebuild. Shape is fixed: {type:'allow'} + urlFilter '||host^' only.
export function makeAllowRule(host, id) {
  const h = typeof host === 'string' ? host.toLowerCase() : '';
  if (!isValidHost(h)) return null;
  if (!Number.isInteger(id) || id < LIVE_ALLOW_ID_START || id > LIVE_ALLOW_ID_END) return null;
  return {
    id,
    priority: 6,
    action: { type: 'allow' },
    condition: { urlFilter: '||' + h + '^', resourceTypes: ALL_TYPES.slice() },
  };
}

export function buildRemovedAllowRules(removedHosts, cap = 500) {
  const out = [];
  const seen = new Set();
  for (const h of Array.isArray(removedHosts) ? removedHosts : []) {
    if (out.length >= cap) break;
    const host = String(h || '').toLowerCase();
    if (seen.has(host)) continue;
    const rule = makeAllowRule(host, LIVE_ALLOW_ID_START + out.length);
    if (!rule) continue;
    seen.add(host);
    out.push(rule);
  }
  return out;
}

// Returns { host, domainType?, priority?, caseSensitive?, types? } or null.
// Accepts only:
//   ||host^[ $option[,option...] ]  with options from the whitelist below
//   0.0.0.0 host       (hosts format)
//   127.0.0.1 host     (hosts format)
//   host               (bare domain / IP line)
export function parseRuleLine(rawLine) {
  if (typeof rawLine !== 'string') return null;
  const line = rawLine.trim();
  if (!line || line[0] === '!' || line[0] === '[' || line[0] === '#' || line.startsWith('@@')) return null;

  let hostRaw = null;
  let optionsPart = '';
  let m = /^\|\|([^/^$*|?# ]+)\^(\$[a-z0-9,~-]+)?$/i.exec(line);
  if (m) {
    hostRaw = m[1];
    optionsPart = (m[2] || '').slice(1).toLowerCase();
  } else {
    m = /^(?:0\.0\.0\.0|127\.0\.0\.1)[ \t]+([a-z0-9.-]+)$/i.exec(line);
    if (m) hostRaw = m[1];
    else if (/^[a-z0-9.-]+$/i.test(line)) hostRaw = line;
  }
  if (!hostRaw) return null;
  let host = hostRaw.toLowerCase();
  if (/[^\x00-\x7f]/.test(host)) {
    // IDN: DNR urlFilter matches the punycode host, so convert via URL (UTS46).
    try {
      host = new URL('http://' + host).hostname;
    } catch (_) {
      return null;
    }
  }
  if (!isValidHost(host)) return null;

  const parsed = { host };
  if (optionsPart) {
    let types = null; // null = DNR default (all except main_frame)
    let allTypes = false;
    for (const tok of optionsPart.split(',').filter(Boolean)) {
      if (tok === 'important') parsed.priority = 3;
      else if (tok === '3p' || tok === 'third-party') parsed.domainType = 'thirdParty';
      else if (tok === '1p' || tok === '~third-party') parsed.domainType = 'firstParty';
      else if (tok === 'match-case') parsed.caseSensitive = true;
      else if (tok === 'doc' || tok === 'document') {
        types = types || [];
        for (const t of OPTION_DOC_TYPES) if (!types.includes(t)) types.push(t);
      } else if (tok === 'all') allTypes = true;
      else if (Object.prototype.hasOwnProperty.call(TYPE_MAP, tok)) {
        types = types || [];
        const t = TYPE_MAP[tok];
        if (!types.includes(t)) types.push(t);
      } else return null; // unknown/unsupported option -> skip the rule
    }
    if (allTypes) parsed.types = ALL_TYPES.slice();
    else if (types && types.length) parsed.types = types;
  }
  return parsed;
}

// Back-compat helper: hostname or null.
export function hostFromLine(rawLine) {
  const r = parseRuleLine(rawLine);
  return r ? r.host : null;
}

function pushRule(rules, r, types, action, priority) {
  const condition = { urlFilter: '||' + r.host + '^' };
  if (r.domainType) condition.domainType = r.domainType;
  if (r.caseSensitive) condition.isUrlFilterCaseSensitive = true;
  if (types && types.length) condition.resourceTypes = types.slice();
  rules.push({ id: LIVE_ID_START + rules.length, priority, action, condition });
}

export function dynamicRulesFromLists(texts, cap = DEFAULT_CAP) {
  const limit = Math.max(0, Math.min(Number.isFinite(cap) ? cap : DEFAULT_CAP, MAX_DYNAMIC_RULES, LIVE_BLOCK_ID_END));
  const seen = new Set();
  const rules = [];
  let skipped = 0;
  const list = Array.isArray(texts) ? texts : [];
  for (const text of list) {
    if (typeof text !== 'string') continue;
    for (const rawLine of text.split(/\r?\n/)) {
      const r = parseRuleLine(rawLine);
      if (!r) {
        const t = rawLine.trim();
        if (t && t[0] !== '!') skipped++;
        continue;
      }
      const key = JSON.stringify([r.host, r.domainType || '', r.priority || 1, r.caseSensitive ? 1 : 0, r.types || null]);
      if (seen.has(key)) continue;
      if (rules.length >= limit) {
        skipped++;
        continue;
      }
      seen.add(key);
      const types = r.types || null;
      const basePriority = r.priority || 1;
      if (types && types.includes('main_frame')) {
        // main_frame requests are navigations: redirect to the local blocking
        // page instead of a bare network error; everything else is blocked.
        if (rules.length >= limit) {
          skipped++;
          continue;
        }
        pushRule(
          rules,
          r,
          ['main_frame'],
          { type: 'redirect', redirect: { extensionPath: BLOCKED_PAGE } },
          r.priority || 2
        );
        const rest = types.filter((t) => t !== 'main_frame');
        if (rest.length) {
          if (rules.length >= limit) skipped++;
          else pushRule(rules, r, rest, { type: 'block' }, basePriority);
        }
      } else {
        pushRule(rules, r, types, { type: 'block' }, basePriority);
      }
    }
  }
  return { rules, hosts: rules.length, skipped };
}
