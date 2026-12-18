// Scriptlet rules (`##+js(name, args...)`): parser + selector. Pure ESM module
// (node-testable). The lists are untrusted DATA: only scriptlet names from the
// built-in whitelist survive, args are plain strings (len <= 300, no control
// chars) and are never concatenated into code — scriptlet_runner.js switches
// on the name and receives args as values.

export const SCRIPTLET_ALIASES = {
  aopr: 'aopr',
  'abort-on-property-read': 'aopr',
  aopw: 'aopw',
  'abort-on-property-write': 'aopw',
  acs: 'acs',
  'abort-current-script': 'acs',
  'abort-current-inline-script': 'acs',
  acis: 'acs',
  set: 'set-constant',
  'set-constant': 'set-constant',
  // uBO: aeld is an alias of addEventListener-defuser (there is no
  // abort-element-load scriptlet in uBO's Resources Library).
  aeld: 'addeventlistener-defuser',
  'remove-cookie': 'remove-cookie',
  nowoif: 'nowoif',
  'no-window-open-if': 'nowoif',
  nostif: 'nostif',
  'no-settimeout-if': 'nostif',
  'no-setTimeout-if': 'nostif',
  nowebrtc: 'nowebrtc',
  'no-fetch-if': 'no-fetch-if',
  'prevent-fetch': 'no-fetch-if',
  'no-xhr-if': 'no-xhr-if',
  'json-prune': 'json-prune',
  'set-local-storage-item': 'set-local-storage-item',
  'set-session-storage-item': 'set-session-storage-item',
  'set-cookie': 'set-cookie',
  'remove-node-text': 'remove-node-text',
  rmnt: 'remove-node-text',
  'remove-attr': 'remove-attr',
  'remove-class': 'remove-class',
  'addeventlistener-defuser': 'addeventlistener-defuser',
  'prevent-addeventlistener': 'addeventlistener-defuser',
};

export const SCRIPTLET_NAMES = new Set(Object.values(SCRIPTLET_ALIASES));
export const MAX_RULES = 5000;
export const MAX_ARGS = 3;
export const MAX_ARG_LEN = 300;

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

function cleanArg(a) {
  let s = String(a).trim();
  if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
    s = s.slice(1, -1);
  }
  if (s.length > MAX_ARG_LEN || /[\x00-\x1f]/.test(s)) return null;
  return s;
}

// Returns { domains: string[], generic: boolean, name: string, args: string[] } or null.
export function parseScriptletRule(line) {
  if (typeof line !== 'string') return null;
  let t = line.trim();
  // AdGuard path scoping prefix `[$path=/images]`: our scriptlets parser has no
  // path filter yet; strip the prefix and keep the domain-scoped rule (it is
  // applied to that whole host, which is safe for json-prune on Yandex).
  t = t.replace(/^\[\$path=[^\]]+\]/, '').trim();
  const uboIdx = t.indexOf('##+js(');
  const adgIdx = t.indexOf('#%#//scriptlet(');
  const idx = uboIdx >= 0 ? uboIdx : adgIdx;
  if (idx < 0 || !t.endsWith(')')) return null;
  if (t.slice(0, idx).includes('#@#')) return null;
  const domPart = t.slice(0, idx).trim().toLowerCase();
  const inner = uboIdx >= 0 ? t.slice(idx + 6, -1) : t.slice(idx + '#%#//scriptlet('.length, -1);
  const parts = inner.split(',');
  let rawName = (parts[0] || '').trim().toLowerCase();
  if (rawName.length >= 2 && ((rawName[0] === '"' && rawName[rawName.length - 1] === '"') || (rawName[0] === "'" && rawName[rawName.length - 1] === "'"))) {
    rawName = rawName.slice(1, -1);
  }
  const name = SCRIPTLET_ALIASES[rawName];
  if (!name) return null;
  const args = [];
  for (const p of parts.slice(1, 1 + MAX_ARGS)) {
    const a = cleanArg(p);
    if (a === null) return null;
    args.push(a);
  }
  if (!args.length && ['aopr', 'aopw', 'acs'].includes(name)) return null;
  // Prototype-pollution guard: property chains must not touch prototype
  // internals. Only path-taking scriptlets (aopr/aopw/set-constant) take a
  // property path as args[0]; other args (e.g. an aeld selector) are data.
  const DANGEROUS = /^(__proto__|prototype|constructor)$/i;
  if (['aopr', 'aopw', 'acs', 'set-constant'].includes(name) && args.length) {
    if (args[0].split('.').some((seg) => DANGEROUS.test(seg.trim()))) return null;
  }
  let domains = [];
  let generic = false;
  if (!domPart || domPart === '*') {
    generic = true;
  } else {
    for (const d of domPart.split(',')) {
      const dd = d.trim();
      if (!dd) continue;
      if (dd[0] === '~' || dd.includes('|')) return null; // unsupported syntax -> skip
      if (dd.includes('*')) {
        // Only a trailing TLD wildcard (`yandex.*`) is supported; leading or
        // mid-label wildcards stay unsupported.
        if (!/^[a-z0-9.-]+\.\*$/.test(dd)) return null;
      } else if (!DOMAIN_RE.test(dd)) return null;
      domains.push(dd);
    }
    if (!domains.length) return null;
  }
  return { domains, generic, name, args };
}

export function parseScriptletRules(text, cap = MAX_RULES) {
  const out = [];
  const seen = new Set();
  if (typeof text !== 'string') return out;
  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('##+js(') && !line.includes('#%#//scriptlet(')) continue;
    const r = parseScriptletRule(line);
    if (!r) continue;
    const key = r.name + '|' + r.args.join(',') + '|' + (r.generic ? '*' : r.domains.join(','));
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r);
    if (out.length >= cap) break;
  }
  return out;
}

export function selectScriptlets(rules, host) {
  const h = String(host || '').toLowerCase();
  const out = [];
  if (!Array.isArray(rules) || !h) return out;
  for (const r of rules) {
    let match = r.generic;
    if (!match) {
      for (const d of r.domains) {
        const pat = d.includes('*')
          ? new RegExp('^' + d.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
          : null;
        if (h === d || h.endsWith('.' + d) || (pat && pat.test(h))) {
          match = true;
          break;
        }
      }
    }
    if (match) out.push([r.name, r.args]);
  }
  return out;
}
