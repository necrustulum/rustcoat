// Unit tests for extension/proc_lib.js: procedural cosmetic rule validation
// (untrusted list data -> DOM actions, no code execution).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { isSafeSelector as sanitizeIsSafe } from '../extension/sanitize.js';

const require = createRequire(import.meta.url);
const lib = require('../extension/proc_lib.js');

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

// --- selector whitelist matches sanitize.js on shared vectors ---------------
const GOOD = ['div', '.ad-banner', '#main .ads:not(.keep)', 'p:has(> a[href])', '[data-ad="1"]', 'div[data-apiary-widget-name="@monetize/HeroShowcase"]', 'a[href^="/promo"]'];
const BAD = ['', '.ad}', 'a { background: url(//evil/x) }', '.a; body{color:red}', 'a\\62 c',
  '@import "x"', 'a[href^="javascript:alert(1)"]', '.a{', 'a,b{}', '.x /*', 'a */ b'];
for (const s of GOOD) ok(lib.isSafeSelector(s) === sanitizeIsSafe(s), 'good parity: ' + s);
for (const s of BAD) ok(lib.isSafeSelector(s) === sanitizeIsSafe(s), 'bad parity: ' + s);
ok(lib.isSafeSelector('x'.repeat(1001)) === false, 'overlong selector rejected');

// --- compileRule on engine-shaped procedural actions ------------------------
const r1 = lib.compileRule(JSON.stringify({ selector: [{ type: 'css-selector', arg: 'div' }, { type: 'has-text', arg: 'Sponsored' }] }));
ok(r1 && r1.steps.length === 2 && r1.action.type === 'hide', 'has-text rule compiles to hide');

const r2 = lib.compileRule({ selector: [{ type: 'css-selector', arg: '.ad' }, { type: 'upward', arg: '2' }] });
ok(r2 && r2.steps[1].arg === 2, 'upward arg becomes number');

const r3 = lib.compileRule({ selector: [{ type: 'xpath', arg: '//div[@id="ad"]' }] });
ok(r3 && r3.steps[0].type === 'xpath', 'xpath rule compiles');

const r4 = lib.compileRule({ selector: [{ type: 'css-selector', arg: 'div[style]' }], action: { type: 'remove-attr', arg: 'style' } });
ok(r4 && r4.action.type === 'remove-attr', 'remove-attr compiles');

const r5 = lib.compileRule({ selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'remove-class', arg: 'ad' } });
ok(r5 && r5.action.type === 'remove-class', 'remove-class compiles');

const r6 = lib.compileRule({ selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'style', arg: 'display:none!important' } });
ok(r6 && r6.action.type === 'style' && r6.action.decls[0][0] === 'display', 'style action allowed for safe decl');

// matches-path (uBO :matches-path): plain text or /regex/flags literal
const r7 = lib.compileRule({ selector: [{ type: 'matches-path', arg: '/video' }, { type: 'css-selector', arg: 'div' }] });
ok(r7 && r7.steps[0].type === 'matches-path' && r7.steps[0].arg === '/video', 'matches-path plain compiles');
const r8 = lib.compileRule({ selector: [{ type: 'matches-path', arg: '/^\\/$/' }, { type: 'css-selector', arg: 'div' }] });
ok(r8 && r8.steps[0].type === 'matches-path', 'matches-path regex literal compiles');
const r9 = lib.compileRule({ selector: [{ type: 'matches-path', arg: '/(maps|navi)/' }, { type: 'css-selector', arg: 'div' }] });
ok(r9 && r9.steps.length === 2, 'matches-path alternation regex compiles');

// --- rejected inputs ---------------------------------------------------------
const reject = [
  ['unsupported step', { selector: [{ type: 'css-selector', arg: 'div' }, { type: 'matches-css', arg: 'display: block' }] }],
  ['unsupported step 2', { selector: [{ type: 'css-selector', arg: 'div' }, { type: 'matches-attr', arg: 'x' }] }],
  ['bad selector breakout', { selector: [{ type: 'css-selector', arg: 'div{}body{color:red}' }] }],
  ['selector with url(', { selector: [{ type: 'css-selector', arg: 'div:style(url(//e))' }] }],
  ['style with url()', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'style', arg: 'background:url(//evil/x)' } }],
  ['style with javascript:', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'style', arg: 'background:javascript:alert(1)' } }],
  ['style with comment', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'style', arg: 'display:none;/*x*/' } }],
  ['style non-whitelisted prop', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'style', arg: 'behavior:url(x)' } }],
  ['bad remove-attr name', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'remove-attr', arg: 'x y' } }],
  ['bad remove-class', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'remove-class', arg: 'a b' } }],
  ['upward 0', { selector: [{ type: 'css-selector', arg: 'div' }, { type: 'upward', arg: '0' }] }],
  ['upward 99', { selector: [{ type: 'css-selector', arg: 'div' }, { type: 'upward', arg: '99' }] }],
  ['upward non-int', { selector: [{ type: 'css-selector', arg: 'div' }, { type: 'upward', arg: '2;x' }] }],
  ['control char in xpath', { selector: [{ type: 'xpath', arg: '//div\u0000' }] }],
  ['empty matches-path', { selector: [{ type: 'matches-path', arg: '' }, { type: 'css-selector', arg: 'div' }] }],
  ['bad matches-path regex', { selector: [{ type: 'matches-path', arg: '/(/' }, { type: 'css-selector', arg: 'div' }] }],
  ['control char in matches-path', { selector: [{ type: 'matches-path', arg: '/a\u0000' }, { type: 'css-selector', arg: 'div' }] }],
  ['overlong has-text', { selector: [{ type: 'css-selector', arg: 'div' }, { type: 'has-text', arg: 'a'.repeat(501) }] }],
  ['big xpath', { selector: [{ type: 'xpath', arg: '/' + 'a'.repeat(600) }] }],
  ['empty selector list', { selector: [] }],
  ['unknown action', { selector: [{ type: 'css-selector', arg: 'div' }], action: { type: 'eval', arg: 'x' } }],
  ['json garbage', '{not json'],
  ['null', null],
];
for (const [name, raw] of reject) ok(lib.compileRule(raw) === null, 'rejected: ' + name);

// compileRules filters without throwing and caps count
const many = lib.compileRules(Array(2500).fill(JSON.stringify({ selector: [{ type: 'css-selector', arg: 'div' }] })));
ok(many.length === 2000, 'compileRules cap 2000, got ' + many.length);

// matchesPath: uBO :matches-path semantics (pathname + search)
ok(lib.matchesPath('/video', '/video/123') === true, 'plain text substring matches');
ok(lib.matchesPath('/video', '/') === false, 'plain text does not match root');
ok(lib.matchesPath('/^\\/$/', '/') === true, 'regex literal /^\\/$/ matches root');
ok(lib.matchesPath('/^\\/$/', '/video') === false, 'regex literal /^\\/$/ rejects subpage');
ok(lib.matchesPath('/(maps|navi)/', '/maps/msk') === true, 'regex alternation matches');
ok(lib.matchesPath('a.b', '/x/a.b') === true, 'plain text with dot is literal (matches)');
ok(lib.matchesPath('a.b', '/x/axb') === false, 'plain text with dot is literal (no regex)');
ok(lib.matchesPath('/q', '/search?q=1') === false, 'matches pathname+search only');
ok(lib.matchesPath('/search', '/search?q=1') === true, 'pathname match with query present');
ok(lib.matchesPath('/(/', '/') === false, 'invalid regex returns false');

console.log('PROC TESTS OK (' + n + ' assertions)');
