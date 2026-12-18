// Validates the MV3 extension package: manifest, DNR rulesets (structure and
// DNR syntax constraints), pkg files.
// Run: node test/validate-extension.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const ext = path.join(root, 'extension');

let errors = 0;
function fail(msg) {
  errors++;
  console.error('FAIL: ' + msg);
}

function mustExist(rel) {
  if (!fs.existsSync(path.join(ext, rel))) fail('missing file ' + rel);
}

// Port of tools/dnr-builder regex_compiled_bytes: Chrome skips DNR rules whose
// compiled regex exceeds the 2KB memory limit; build keeps a 750-byte margin.
function regexMemoryEstimate(pattern) {
  const b = pattern;
  let i = 0;
  const parseAlt = () => {
    let total = parseConcat();
    let branches = 1;
    while (i < b.length && b[i] === '|') {
      i++;
      total += parseConcat();
      branches++;
    }
    return total + 10 * (branches - 1);
  };
  const parseConcat = () => {
    let total = 0;
    while (i < b.length && b[i] !== '|' && b[i] !== ')') {
      const atom = parseAtom();
      total += parseQuant(atom);
    }
    return total;
  };
  const parseQuant = (atom) => {
    if (i >= b.length) return atom;
    const ch = b[i];
    if (ch === '*' || ch === '+' || ch === '?') {
      i++;
      return atom + 10;
    }
    if (ch === '{') {
      const m = /^\{(\d+)(,(\d*))?\}/.exec(b.slice(i));
      if (!m) return atom;
      i += m[0].length;
      const n1 = Number(m[1]);
      let k = n1;
      if (m[2] !== undefined) k = m[3] === '' ? n1 + 1 : Number(m[3]);
      k = Math.min(k, 10000);
      return atom * k + 10;
    }
    return atom;
  };
  const parseAtom = () => {
    const c = b[i];
    if (c === '\\') {
      i = Math.min(i + 2, b.length);
      return 10;
    }
    if (c === '[') {
      i++;
      if (i < b.length && b[i] === '^') i++;
      if (i < b.length && b[i] === ']') i++;
      while (i < b.length && b[i] !== ']') {
        i += b[i] === '\\' ? 2 : 1;
      }
      if (i < b.length) i++;
      return 40;
    }
    if (c === '(') {
      i++;
      if (i + 1 < b.length && b[i] === '?') {
        while (i < b.length && b[i] !== ':' && b[i] !== ')') i++;
        if (i < b.length && b[i] === ':') i++;
      }
      const inner = parseAlt();
      if (i < b.length && b[i] === ')') i++;
      return inner + 10;
    }
    i++;
    return 10;
  };
  return parseAlt();
}

const manifest = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
if (manifest.manifest_version !== 3) fail('manifest_version must be 3');
for (const f of ['sw.js', 'popup.html', 'popup.css', 'popup.js', 'content.js', 'picker.js',
  'blocked.html', 'blocked.js', 'i18n.js', 'builtin_rules.js', 'pkg/oxid.js', 'pkg/oxid_bg.wasm',
  '_locales/en/messages.json', '_locales/ru/messages.json',
  'icons/icon16.png', 'icons/icon32.png', 'icons/icon48.png', 'icons/icon128.png',
  'redirect/noop.js', 'redirect/noop.txt', 'redirect/noop.json', 'redirect/noop.html',
  'redirect/noop.css', 'redirect/1x1.gif']) {
  mustExist(f);
}
const war = manifest.web_accessible_resources || [];
const warResources = war.flatMap((w) => w.resources || []);
for (const need of ['blocked.html', 'redirect/*']) {
  if (!warResources.includes(need)) fail('web_accessible_resources missing ' + need);
}
if (!manifest.permissions.includes('activeTab')) fail('activeTab permission required for getMatchedRules');

const ALLOWED_RESOURCE_TYPES = new Set([
  'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object',
  'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'other',
  'webtransport', 'webbundle',
]);
const ALLOWED_CONDITION_KEYS = new Set([
  'urlFilter', 'regexFilter', 'isUrlFilterCaseSensitive', 'domainType', 'resourceTypes',
  'excludedResourceTypes', 'initiatorDomains', 'excludedInitiatorDomains',
]);
const ALLOWED_ACTION_TYPES = new Set(['block', 'allow', 'redirect', 'modifyHeaders']);

const rr = manifest.declarative_net_request?.rule_resources || [];
let ruleCount = 0;
let regexCount = 0;
let redirectCount = 0;
let cspCount = 0;
let nonDocumentScopeViolations = 0;
let yandexClckMainFrameExcluded = 0;

// Hosts/domain-only filter (`||host^`): uBO implies $document; all other
// blocking filters without resource types must exclude main_frame (uBO/ABP
// semantics), otherwise top-level navigation through tracker/click URLs breaks
// pages on every site.
function isDomainOnlyUrlFilter(uf) {
  if (typeof uf !== 'string' || !uf.startsWith('||')) return false;
  const host = uf.endsWith('^') ? uf.slice(2, -1) : uf.slice(2);
  return host.length > 0 && !/[/?*]/.test(host) && /^[A-Za-z0-9._-]+$/.test(host);
}

for (const entry of rr) {
  const file = path.join(ext, entry.path);
  if (!fs.existsSync(file)) {
    fail('ruleset file missing: ' + entry.path);
    continue;
  }
  let rules;
  try {
    rules = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    fail('ruleset not valid JSON: ' + entry.path + ' ' + e.message);
    continue;
  }
  if (!Array.isArray(rules)) {
    fail('ruleset is not an array: ' + entry.path);
    continue;
  }
  if (rules.length > 30000) fail(entry.path + ' has >30000 rules: ' + rules.length);
  const ids = new Set();
  for (const r of rules) {
    const c0 = r.condition || {};
    const type = r.action && r.action.type;
    const ex0 = Array.isArray(c0.excludedResourceTypes) ? c0.excludedResourceTypes : [];
    if ((type === 'block' || type === 'redirect') && !Array.isArray(c0.resourceTypes) &&
        !ex0.includes('main_frame') && !isDomainOnlyUrlFilter(c0.urlFilter)) {
      nonDocumentScopeViolations++;
    }
    if (type === 'block' && c0.urlFilter === '||yandex.*/clck/' && ex0.includes('main_frame')) {
      yandexClckMainFrameExcluded++;
    }
    if (typeof r.id !== 'number' || r.id < 1) {
      fail(entry.path + ': bad rule id ' + JSON.stringify(r.id));
      break;
    }
    if (ids.has(r.id)) {
      fail(entry.path + ': duplicate rule id ' + r.id);
      break;
    }
    ids.add(r.id);
    if (r.priority < 1) {
      fail(entry.path + ': rule ' + r.id + ' bad priority');
      break;
    }
    if (!r.action || !ALLOWED_ACTION_TYPES.has(r.action.type)) {
      fail(entry.path + ': rule ' + r.id + ' bad action ' + JSON.stringify(r.action));
      break;
    }
    if (r.action.type === 'redirect') {
      redirectCount++;
      const p = r.action.redirect && r.action.redirect.extensionPath;
      if (!p || !/^\/(blocked\.html|redirect\/[A-Za-z0-9._-]+)$/.test(p) || !fs.existsSync(path.join(ext, p.replace(/^\//, '')))) {
        fail(entry.path + ': rule ' + r.id + ' redirect target invalid: ' + JSON.stringify(r.action.redirect));
        break;
      }
    }
    if (r.action.type === 'block' || r.action.type === 'allow') {
      if (r.action.redirect) fail(entry.path + ': rule ' + r.id + ' block/allow with redirect');
    }
    if (r.action.type === 'modifyHeaders') {
      cspCount++;
      const rh = r.action.responseHeaders;
      if (r.action.redirect || r.action.requestHeaders) {
        fail(entry.path + ': rule ' + r.id + ' modifyHeaders may only carry responseHeaders');
      }
      if (!Array.isArray(rh) || rh.length < 1) {
        fail(entry.path + ': rule ' + r.id + ' modifyHeaders without responseHeaders');
      } else {
        for (const h of rh) {
          if (!h || h.header !== 'Content-Security-Policy' || h.operation !== 'append' ||
              typeof h.value !== 'string' || !h.value.length || !/^[\x20-\x7e]+$/.test(h.value)) {
            fail(entry.path + ': rule ' + r.id + ' bad modifyHeaders op: ' + JSON.stringify(h));
          }
        }
      }
    }
    const c = r.condition || {};
    for (const k of Object.keys(c)) {
      if (!ALLOWED_CONDITION_KEYS.has(k)) fail(entry.path + ': rule ' + r.id + ' unknown condition key ' + k);
    }
    const hasUrl = typeof c.urlFilter === 'string' && c.urlFilter.length > 0;
    const hasRegex = typeof c.regexFilter === 'string' && c.regexFilter.length > 0;
    if (hasUrl === hasRegex) {
      fail(entry.path + ': rule ' + r.id + ' must have exactly one of urlFilter/regexFilter');
      break;
    }
    if (hasRegex) {
      regexCount++;
      if (!/^[\x21-\x7e]+$/.test(c.regexFilter)) {
        fail(entry.path + ': rule ' + r.id + ' non-ASCII regexFilter');
        break;
      }
      if (regexMemoryEstimate(c.regexFilter) > 750) {
        fail(entry.path + ': rule ' + r.id + ' regexFilter over compiled-memory budget (Chrome 2KB limit)');
        break;
      }
    }
    if (hasUrl) {
      let body = c.urlFilter;
      if (body.startsWith('||')) body = body.slice(2);
      else if (body.startsWith('|')) body = body.slice(1);
      if (body.endsWith('|')) body = body.slice(0, -1);
      if (body.includes('|')) {
        fail(entry.path + ': rule ' + r.id + ' internal pipe: ' + c.urlFilter);
        break;
      }
      if (!/^[\x21-\x7e]+$/.test(c.urlFilter)) {
        fail(entry.path + ': rule ' + r.id + ' non-ASCII-urlFilter');
        break;
      }
    }
    for (const t of c.resourceTypes || []) {
      if (!ALLOWED_RESOURCE_TYPES.has(t)) fail(entry.path + ': rule ' + r.id + ' bad resourceType ' + t);
    }
    for (const t of c.excludedResourceTypes || []) {
      if (!ALLOWED_RESOURCE_TYPES.has(t)) fail(entry.path + ': rule ' + r.id + ' bad excludedResourceType ' + t);
    }
    if (c.domainType !== undefined && !['firstParty', 'thirdParty'].includes(c.domainType)) {
      fail(entry.path + ': rule ' + r.id + ' bad domainType ' + c.domainType);
    }
  }
  ruleCount += rules.length;
  console.log(entry.id + ': ' + rules.length + ' rules (' + entry.path + ')');
}

if (rr.length > 50) fail('more than 50 enabled static rulesets: ' + rr.length);
if (ruleCount > 330000) fail('total rules exceed 330000: ' + ruleCount);
if (regexCount > 1000) fail('regex rules exceed DNR limit 1000: ' + regexCount);

// uBO/ABP semantics: generic path/regex block rules must not match main_frame
// unless $document/$all was requested; only domain-only filters imply document.
// This fixes navigation breakage on ALL sites (e.g. Yandex Images clck/jsredir)
// without per-site exceptions.
if (nonDocumentScopeViolations > 0) {
  fail(nonDocumentScopeViolations + ' generic block/redirect rules without main_frame exclusion');
}
if (!yandexClckMainFrameExcluded) {
  fail('expected ||yandex.*/clck/ block rule to exclude main_frame (generic path rule)');
}

// rule_resources.json written by dnr-builder must list exactly manifest ids.
const fragment = JSON.parse(fs.readFileSync(path.join(ext, 'rules/rule_resources.json'), 'utf8'));
if (fragment.length !== rr.length) fail('rule_resources.json count mismatch');

// Selector sanitizer tests: filter lists / picker are untrusted input.
const sanitize = await import(pathToFileURL(path.join(ext, 'sanitize.js')).href);
const good = ['##.ad', '.ad-banner', 'div > a[href^="x"]', '#main .ads:not(.keep)', 'a:has(> img)', "[data-ad='1']",
  'div[data-apiary-widget-name="@monetize/HeroShowcase"]', 'a[href^="/promo"]',
  // picker selectorFor now emits only bare idents + :nth-of-type (no CSS.escape
  // backslashes: isSafeSelector rejects '\' — Reddit banner h-[calc(...)] bug)
  'div.flex.flex-col:nth-of-type(2) > div.flex.flex-col'];
const bad = ['', '.ad}', 'a { background: url(//evil/x) }', '.a; body{color:red}', 'a\\62 c', '@import "x"',
  'a[href^="javascript:alert(1)"]', 'x'.repeat(1001), '.a{', 'a,b{}', '.x /*', 'a */ b'];
for (const s of good) {
  if (!sanitize.isSafeSelector(s)) fail('sanitizer rejected good selector: ' + s);
}
for (const s of bad) {
  if (sanitize.isSafeSelector(s)) fail('sanitizer accepted unsafe selector: ' + s);
}
// picker.js must not use CSS.escape: its backslashes (Tailwind arbitrary
// classes like h-[calc(...)]) are rejected by isSafeSelector, so pickerResult
// returned ok:false and the Hide buttons did nothing.
const pickerSrc = fs.readFileSync(path.join(ext, 'picker.js'), 'utf8');
if (/CSS\.escape/.test(pickerSrc)) fail('picker.js uses CSS.escape (backslash selectors rejected by sanitizer)');

// Toggle contracts: updateEnabledRulesets() only controls STATIC rulesets
// (Chrome docs), so network-off must also clear dynamic rules and all dynamic
// writers must be gated; cosmetic CSS must be content-owned so turning the
// switch off removes it without a reload (no scripting.insertCSS stylesheets).
const swSrc = fs.readFileSync(path.join(ext, 'sw.js'), 'utf8');
const contentSrc = fs.readFileSync(path.join(ext, 'content.js'), 'utf8');
if (/chrome\.scripting\.insertCSS/.test(swSrc)) fail('sw.js must not inject cosmetic CSS via scripting.insertCSS');
if (!/function clearDynamicNetworkRules/.test(swSrc) || !/id < USER_ID_START/.test(swSrc)) {
  fail('network toggle must clear dynamic rules (ids < USER_ID_START)');
}
if (!/function reconcileNetworkEnabled/.test(swSrc)) fail('static ruleset state must be reconciled from networkEnabled');
const refreshIdx = swSrc.indexOf('async function refreshDynamicRules');
const refreshHead = swSrc.slice(refreshIdx, refreshIdx + 700);
if (!/networkEnabled/.test(refreshHead)) fail('refreshDynamicRules must be gated by networkEnabled');
if (!/networkEnabled/.test(contentSrc) && !/cosmeticEnabled === false/.test(contentSrc)) {
  fail('content.js must gate cosmetic CSS on cosmeticEnabled');
}
if (!/data-abrs-engine/.test(contentSrc) || !/function onCosmeticEnabled/.test(contentSrc)) {
  fail('content.js must own engine CSS + react to cosmeticEnabled toggle');
}
if (!/changes\.cosmeticEnabled/.test(contentSrc)) fail('content.js must listen to cosmeticEnabled changes');
if (!/selectors: safeSelectors/.test(swSrc)) fail('genericHide must return selectors to content script');

const css = sanitize.cssFromSelectors(['.ad', '.x} body { background: url(//evil)', '.ok']);
if (css !== '.ad { display: none !important; }\n.ok { display: none !important; }') {
  fail('cssFromSelectors did not filter unsafe selectors: ' + JSON.stringify(css));
}

console.log('total rules: ' + ruleCount + ' in ' + rr.length + ' rulesets (regex: ' + regexCount + ', redirect: ' + redirectCount + ', csp: ' + cspCount + ')');
console.log(errors === 0 ? 'VALIDATION OK' : 'VALIDATION FAILED: ' + errors);
process.exit(errors === 0 ? 0 : 1);
