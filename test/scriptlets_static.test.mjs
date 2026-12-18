// Tests for tools/build-scriptlets.mjs: generated MAIN-world bundle is valid
// JS, contains the index (generic + byDomain) and the inlined runner, and
// embeds no eval.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { generateStaticScript, pinRawUrl } from '../tools/build-scriptlets.mjs';
import { parseScriptletRules } from '../extension/scriptlets.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

const text = [
  'ex.com##+js(aopr, ads)',
  'ex.com##+js(nowebrtc)',
  '##+js(nowebrtc)',
  'sub.ex.com##+js(set-constant, rwt, noopFunc)',
  'ex.com##+js(unknown-name, x)',
].join('\n');
const rules = parseScriptletRules(text);
ok(rules.length === 4, 'fixture parsed 4 rules, got ' + rules.length);

const out = generateStaticScript(rules);
ok(out.includes('AUTO-GENERATED'), 'header marker');
ok(out.includes('function runScriptlets('), 'runner inlined');
ok(out.includes('runScriptlets(batch)'), 'runner invoked');
ok(!/eval\s*\(|new Function\s*\(/.test(out), 'no eval/new Function');
ok(out.includes('location.hostname'), 'hostname lookup');

const m = /const RULES = (\{.*\});\n/.exec(out);
ok(!!m, 'RULES json present');
const R = JSON.parse(m[1]);
ok(R.generic.length === 1 && R.generic[0][0] === 'nowebrtc', 'generic table');
ok(R.byDomain['ex.com'].length === 2, 'ex.com has 2 rules');
ok(R.byDomain['sub.ex.com'].length === 1, 'sub.ex.com has 1 rule');

// syntax check the generated file with node --check
const tmp = path.join(os.tmpdir(), 'scriptlets_static_test_' + process.pid + '.js');
fs.writeFileSync(tmp, out);
try {
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
  ok(true, 'node --check passes');
} catch (e) {
  ok(false, 'node --check failed: ' + String(e && e.stderr));
} finally {
  fs.unlinkSync(tmp);
}

// empty rules -> still valid JS
const empty = generateStaticScript([]);
ok(empty.includes('RULES = {"generic":[],"byDomain":{},"wild":[]}'), 'empty bundle shape');

// build-time pinning
const SHA = 'a'.repeat(40);
const pins = { 'uBlockOrigin/uAssets': SHA };
ok(pinRawUrl('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt', pins) === 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/' + SHA + '/filters/filters.txt', 'branch replaced by pinned sha');
ok(pinRawUrl('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt', {}) === 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt', 'no pin -> unchanged');
ok(pinRawUrl('https://filters.adtidy.org/extension/ublock/filters/1.txt', pins) === 'https://filters.adtidy.org/extension/ublock/filters/1.txt', 'non-raw host unchanged');
const withPins = generateStaticScript([], { pins });
ok(withPins.includes('// pins: uBlockOrigin/uAssets@' + SHA), 'pins recorded in bundle header');

console.log('SCRIPTLETS_STATIC TESTS OK (' + n + ' assertions)');
