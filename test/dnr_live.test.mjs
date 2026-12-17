// Unit tests for extension/dnr_live.js: runtime dynamic DNR rules can only be
// block + urlFilter '||host^' (+ domainType/priority); rule shapes validated.
import assert from 'node:assert/strict';
import {
  parseRuleLine,
  hostFromLine,
  isValidHost,
  isValidIpv4,
  dynamicRulesFromLists,
  MAX_DYNAMIC_RULES,
  LIVE_ID_START,
  LIVE_ID_END,
  USER_ID_START,
  BLOCKED_PAGE,
  LIVE_ALLOW_ID_START,
  makeAllowRule,
  buildRemovedAllowRules,
} from '../extension/dnr_live.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

// --- host / ip parsing ------------------------------------------------------
ok(hostFromLine('||ads.example.com^') === 'ads.example.com', 'ABP domain rule');
ok(hostFromLine('||ADS.Example.COM^') === 'ads.example.com', 'lowercased');
ok(hostFromLine('0.0.0.0 malware.test') === 'malware.test', 'hosts 0.0.0.0');
ok(hostFromLine('127.0.0.1 tracker.test') === 'tracker.test', 'hosts 127.0.0.1');
ok(hostFromLine('bad.test') === 'bad.test', 'bare domain');
ok(hostFromLine('||1.2.3.4^') === '1.2.3.4', 'IPv4 literal accepted');
ok(hostFromLine('||999.2.3.4^') === null, 'invalid IPv4 octet rejected');
ok(hostFromLine('||1.2.3.4.5^') === null, '5-part IP rejected');
ok(hostFromLine('! comment ||x.test^') === null, 'comment skipped');
ok(hostFromLine('# comment') === null, 'hash comment skipped');
ok(hostFromLine('@@||good.test^') === null, 'exception skipped');
ok(hostFromLine('example.com##.ad') === null, 'cosmetic skipped');
ok(hostFromLine('||example.com/path^') === null, 'path rules not converted here');
ok(hostFromLine('||a_b.test^') === null, 'underscore rejected');
ok(hostFromLine('||-bad.test^') === null, 'leading hyphen rejected');
ok(hostFromLine('||localhost^') === null, 'single label rejected');
ok(hostFromLine('||' + 'a'.repeat(64) + '.test^') === null, 'label >63 rejected');
ok(hostFromLine('||' + 'a.'.repeat(130) + 'test^') === null, 'host >253 rejected');
ok(hostFromLine('||example.com^ extra') === null, 'trailing junk rejected');
ok(hostFromLine('') === null && hostFromLine(null) === null, 'empty/null');
ok(isValidHost('ok.test') && !isValidHost('bad..test') && !isValidHost('x'), 'isValidHost basics');
ok(isValidIpv4('10.0.0.1') && !isValidIpv4('10.0.0.256') && !isValidIpv4('a.b.c.d'), 'isValidIpv4');

// --- options ----------------------------------------------------------------
const tp = parseRuleLine('||23.83.114.131^$third-party');
ok(tp && tp.host === '23.83.114.131' && tp.domainType === 'thirdParty', '$third-party -> domainType');
const fp = parseRuleLine('||x.test^$~third-party');
ok(fp && fp.domainType === 'firstParty', '$~third-party -> firstParty');
const imp = parseRuleLine('||x.test^$third-party,important');
ok(imp && imp.domainType === 'thirdParty' && imp.priority === 3, 'combo options');
ok(parseRuleLine('||x.test^$script') && parseRuleLine('||x.test^$script').types.join() === 'script', '$script -> resourceTypes');
ok(parseRuleLine('||x.test^$doc') && parseRuleLine('||x.test^$doc').types.join() === 'main_frame', '$doc -> main_frame only');
ok(parseRuleLine('||x.test^$document').types.join() === 'main_frame', '$document -> main_frame only');
ok(parseRuleLine('||x.test^$frame').types.join() === 'sub_frame', '$frame -> sub_frame');
ok(parseRuleLine('||x.test^$subdocument').types.join() === 'sub_frame', '$subdocument -> sub_frame');
ok(parseRuleLine('||x.test^$all') && parseRuleLine('||x.test^$all').types.includes('main_frame'), '$all includes main_frame');
ok(parseRuleLine('||пример.рф^') && parseRuleLine('||пример.рф^').host === 'xn--e1afmkfd.xn--p1ai', 'IDN -> punycode');
ok(parseRuleLine('||пример.рф^$third-party').host === 'xn--e1afmkfd.xn--p1ai', 'IDN with options -> punycode');
ok(parseRuleLine('||x.test^$match-case').caseSensitive === true, '$match-case flag');
ok(parseRuleLine('||x.test^$third-party,domain=a.com') === null, '$domain rejected');
ok(parseRuleLine('||x.test^$popup') === null, '$popup rejected');
ok(parseRuleLine('||x.test^$removeparam=x') === null, '$removeparam rejected');
ok(parseRuleLine('||x.test^$redirect=noop.js') === null, '$redirect rejected');
ok(parseRuleLine('||x.test^$ipaddress=1.2.3.4') === null, '$ipaddress rejected');
ok(parseRuleLine('||x.test^$to=a.com') === null, '$to rejected');

// --- conversion -------------------------------------------------------------
const text = [
  '! Title: test list',
  '||a.test^',
  '||b.test^',
  '||a.test^', // duplicate
  '0.0.0.0 c.test',
  'd.test',
  '||45.15.156.210^$third-party',
  '||a.test^$third-party', // different condition -> kept
  '||doc.test^$doc',
  'example.com##.ad',
  '@@||ok.test^',
  '||e.test^$popup',
].join('\n');
const { rules, hosts } = dynamicRulesFromLists([text], 100);
// doc.test ($doc = main_frame only) emits ONE redirect rule to blocked.html;
// sub_frame rules come from $frame/$subdocument or $all only.
const docRedirect = rules.find((r) => r.condition.urlFilter === '||doc.test^');
ok(hosts === 7 && rules.length === 7, 'converted 7 rules, got ' + rules.length);
ok(docRedirect && docRedirect.condition.resourceTypes?.join() === 'main_frame' && docRedirect.action.type === 'redirect' && docRedirect.action.redirect.extensionPath === '/blocked.html', '$doc main_frame -> redirect blocked.html');
ok(!rules.some((r) => r.condition.urlFilter === '||doc.test^' && (r.condition.resourceTypes || []).includes('sub_frame')), '$doc does not touch sub_frame');
// $all splits into redirect(main_frame) + block(rest)
const allRules = dynamicRulesFromLists(['||all.test^$all'], 10).rules;
ok(allRules.length === 2, '$all emits redirect+block pair, got ' + allRules.length);
ok(allRules.find((r) => r.action.type === 'redirect').condition.resourceTypes.join() === 'main_frame', '$all main_frame -> redirect');
ok(!allRules.find((r) => r.action.type === 'block').condition.resourceTypes.includes('main_frame'), '$all block rule excludes main_frame');
ok(dynamicRulesFromLists(['||f.test^$frame'], 10).rules[0].condition.resourceTypes.join() === 'sub_frame', '$frame -> block sub_frame');
ok(rules.every((r, i) => r.id === LIVE_ID_START + i), 'sequential ids from LIVE_ID_START');
ok(rules.every((r) => r.action.type === 'block' || r.action.type === 'redirect'), 'only block/redirect actions');
ok(rules.every((r) => r.action.type !== 'redirect' || r.action.redirect.extensionPath === BLOCKED_PAGE), 'redirect only to local blocked page');
ok(rules.some((r) => r.condition.urlFilter === '||45.15.156.210^' && r.condition.domainType === 'thirdParty'), 'ip+thirdParty rule emitted');
ok(rules.every((r) => Object.keys(r.condition).every((k) => ['urlFilter', 'domainType', 'resourceTypes', 'isUrlFilterCaseSensitive'].includes(k))), 'condition keys whitelist');
ok(rules[0].condition.urlFilter === '||a.test^', 'first host converted');

const serialized = JSON.stringify(rules);
ok(!/regexFilter|modifyHeaders|responseHeaders|requestHeaders|"allow"/.test(serialized), 'no dangerous fields');

// cap respected, ids stay in the live range
const big = Array.from({ length: 50 }, (_, i) => '||h' + i + '.test^').join('\n');
const capped = dynamicRulesFromLists([big], 10);
ok(capped.rules.length === 10 && capped.skipped === 40, 'cap applied: ' + capped.rules.length);
ok(capped.rules[capped.rules.length - 1].id <= LIVE_ID_END, 'ids within live range');

const over = dynamicRulesFromLists([big], 10 ** 6);
ok(over.rules.length === 50, 'small list unaffected by cap clamp');

// id ranges
ok(LIVE_ID_START === 1 && LIVE_ID_END === 29999 && USER_ID_START === 30000, 'id ranges');
// removed-domain allow rules (dynamic allow overrides static block at prio 6)
const allowR = buildRemovedAllowRules(['gone.test', 'gone.test', 'bad host', 'old-ip.test']);
ok(allowR.length === 2, 'allow rules for removed hosts, got ' + allowR.length);
ok(allowR[0].id === LIVE_ALLOW_ID_START && allowR[1].id === LIVE_ALLOW_ID_START + 1, 'allow ids in reserved sub-range');
ok(allowR.every((r) => r.action.type === 'allow' && r.priority === 6), 'allow action priority 6');
ok(allowR.every((r) => r.condition.urlFilter.startsWith('||') && r.condition.resourceTypes.includes('main_frame')), 'allow covers main_frame');
ok(makeAllowRule('x.test', 5) === null, 'allow id below range rejected');
ok(makeAllowRule('bad..host', LIVE_ALLOW_ID_START) === null, 'invalid host rejected');
ok(buildRemovedAllowRules(Array.from({ length: 600 }, (_, i) => 'h' + i + '.test')).length === 500, 'allow cap 500');
ok(dynamicRulesFromLists(null, 10).rules.length === 0, 'null texts');
ok(dynamicRulesFromLists(['', null, 42], 10).rules.length === 0, 'garbage texts');
ok(MAX_DYNAMIC_RULES === 30000, 'documented Chrome safe dynamic limit');

console.log('DNR_LIVE TESTS OK (' + n + ' assertions)');
