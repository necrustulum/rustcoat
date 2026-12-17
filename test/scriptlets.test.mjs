// Unit tests for extension/scriptlets.js (parser/selector) and the runner's
// whitelist sync: untrusted list lines -> data-only scriptlet descriptors.
import assert from 'node:assert/strict';
import {
  parseScriptletRule,
  parseScriptletRules,
  selectScriptlets,
  SCRIPTLET_NAMES,
  MAX_ARG_LEN,
} from '../extension/scriptlets.js';
import fs from 'node:fs';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

// --- parsing ----------------------------------------------------------------
let r = parseScriptletRule('example.com##+js(aopr, adsbygoogle)');
ok(r && r.name === 'aopr' && r.args[0] === 'adsbygoogle' && r.domains[0] === 'example.com' && !r.generic, 'domain scriptlet');
r = parseScriptletRule('##+js(nowebrtc)');
ok(r && r.generic && r.name === 'nowebrtc' && r.domains.length === 0, 'generic scriptlet');
r = parseScriptletRule('a.com,b.com##+js(set-constant, rwt, noopFunc)');
ok(r && r.domains.join() === 'a.com,b.com' && r.name === 'set-constant' && r.args.join() === 'rwt,noopFunc', 'multi-domain + args');
r = parseScriptletRule('EX.com##+js(SET, x, 1)');
ok(r && r.domains[0] === 'ex.com' && r.name === 'set-constant', 'aliases lowercased');
r = parseScriptletRule('ex.com##+js("abort-on-property-read", "foo.bar")');
ok(r && r.name === 'aopr' && r.args[0] === 'foo.bar', 'quoted alias');
r = parseScriptletRule('ex.com##+js(remove-cookie, session_id, /x/)');
ok(r && r.args.length === 2 && r.args[1] === '/x/', 'extra args kept as data');
ok(parseScriptletRule('ex.com#@#+js(aopr, x)') === null, 'exception skipped');
ok(parseScriptletRule('~sub.ex.com##+js(aopr, x)') === null, 'negated domain skipped');
ok(parseScriptletRule('*.ex.com##+js(aopr, x)') === null, 'wildcard domain skipped');
ok(parseScriptletRule('ex.com##+js(evil-eval, x)') === null, 'unknown name skipped');
ok(parseScriptletRule('ex.com##+js(aopr)') === null, 'aopr without arg skipped');
ok(parseScriptletRule('ex.com##+js(aopr, ' + 'a'.repeat(MAX_ARG_LEN + 1) + ')') === null, 'overlong arg skipped');
ok(parseScriptletRule('ex.com##+js(aopr, a\x01b)') === null, 'control char arg skipped');
ok(parseScriptletRule('ex.com##+js(aopr, __proto__.x)') === null, '__proto__ path rejected');
ok(parseScriptletRule('ex.com##+js(aopr, constructor.prototype.x)') === null, 'constructor.prototype path rejected');
ok(parseScriptletRule('ex.com##+js(set-constant, a.prototype.b, 1)') === null, 'prototype segment rejected');
ok(parseScriptletRule('ex.com##+js(aopr, foo.__proto__)') === null, 'trailing __proto__ rejected');
ok(parseScriptletRule('ex.com##+js(aopr, proto.foo)') !== null, 'normal segment named proto allowed');
ok(parseScriptletRule('ex.com##+js(aeld, div.prototype)') !== null, 'non-path arg may contain prototype');
ok(parseScriptletRule('ex.com##+js(aeld, adb.updated)').name === 'addeventlistener-defuser', 'aeld -> addEventListener-defuser (uBO alias)');
ok(parseScriptletRule('ex.com##+js(aeld, , preventDefault)').name === 'addeventlistener-defuser', 'aeld with empty first arg');
ok(parseScriptletRule('ex.com##+js(abort-element-load, div)') === null, 'abort-element-load not a uBO scriptlet');
ok(parseScriptletRule('ex.com##+js(acis, showAds)').name === 'acs', 'acis deprecated alias');
ok(parseScriptletRule('ex.com##+js(acs, showAds)') && parseScriptletRule('ex.com##+js(acs, showAds)').name === 'acs', 'acs parsed');
ok(parseScriptletRule('ex.com##+js(acs, __proto__.x)') === null, 'acs path guard');
ok(parseScriptletRule('ex.com##+js(prevent-fetch, ads)') && parseScriptletRule('ex.com##+js(prevent-fetch, ads)').name === 'no-fetch-if', 'prevent-fetch alias');
ok(parseScriptletRule('ex.com##+js(set-local-storage-item, k, v)').name === 'set-local-storage-item', 'set-local-storage-item parsed');
ok(parseScriptletRule('ex.com##+js(json-prune, a.b)').name === 'json-prune', 'json-prune parsed');
ok(parseScriptletRule('ex.com##+js(rmnt, script, ads)').name === 'remove-node-text', 'rmnt alias');
ok(parseScriptletRule('ex.com##+js(addeventlistener-defuser, click)').name === 'addeventlistener-defuser', 'addeventlistener-defuser parsed');
ok(parseScriptletRule('ex.com##.ad') === null && parseScriptletRule(null) === null, 'non-scriptlet lines ignored');

// --- batch parsing & selection ----------------------------------------------
const text = [
  '! title',
  'ex.com##+js(aopr, ads)',
  'ex.com##+js(aopr, ads)', // dup
  'ex.com##+js(nowebrtc)',
  '##+js(nowebrtc)',
  'other.org##+js(aopw, foo)',
  'ex.com##+js(doesnotexist, x)',
  'ex.com#@#+js(aopr, ads)',
].join('\n');
const rules = parseScriptletRules(text);
ok(rules.length === 4, 'parsed 4 unique rules, got ' + rules.length);
const forEx = selectScriptlets(rules, 'ex.com');
ok(forEx.length === 3, 'ex.com: 2 own + 1 generic, got ' + forEx.length);
ok(forEx.some((x) => x[0] === 'aopr') && forEx.some((x) => x[0] === 'nowebrtc'), 'expected names');
const forSub = selectScriptlets(rules, 'www.ex.com');
ok(forSub.length === 3, 'subdomain inherits domain rules');
const forOther = selectScriptlets(rules, 'other.org');
ok(forOther.length === 2, 'other.org: own aopw + generic nowebrtc, got ' + forOther.length);
ok(selectScriptlets(rules, 'notex.com').length === 1, 'suffix is not a domain match');
ok(selectScriptlets(null, 'ex.com').length === 0 && selectScriptlets(rules, '').length === 0, 'bad inputs');

// --- runner ↔ parser sync ---------------------------------------------------
const runnerSrc = fs.readFileSync(new URL('../extension/scriptlet_runner.js', import.meta.url), 'utf8');
for (const name of SCRIPTLET_NAMES) {
  const key = name.includes('-') ? `'${name}'` : `${name}(`;
  ok(runnerSrc.includes(key), 'runner implements ' + name);
}
ok(!/eval\s*\(|new Function\s*\(/.test(runnerSrc), 'runner has no eval/new Function');

console.log('SCRIPTLETS TESTS OK (' + n + ' assertions)');
