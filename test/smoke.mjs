// Smoke test for the adblock-wasm engine (nodejs target build).
// Run: node test/smoke.mjs
// Uses the real EasyList from easylist.to (cached under test/.cache).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const wasm = require(path.join(here, '..', 'engine', 'pkg-node', 'adblock_wasm.js'));

const cacheDir = path.join(here, '.cache');
fs.mkdirSync(cacheDir, { recursive: true });

async function getList(url, name) {
  const file = path.join(cacheDir, name);
  if (fs.existsSync(file) && fs.statSync(file).size > 10000) {
    return fs.readFileSync(file, 'utf8');
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error('fetch ' + url + ' -> ' + res.status);
  const text = await res.text();
  fs.writeFileSync(file, text);
  return text;
}

const easylist = await getList('https://easylist.to/easylist/easylist.txt', 'easylist.txt');
const easyprivacy = await getList('https://easylist.to/easylist/easyprivacy.txt', 'easyprivacy.txt');

console.log('list sizes:', easylist.length, easyprivacy.length);

let t = Date.now();
const rules = easylist + '\n' + easyprivacy;
const engine = wasm.Engine.from_rules(rules, true);
console.log('engine built in', Date.now() - t, 'ms');

const cases = [
  // [url, source, type, expectedBlocked, label]
  // Engine is built with RuleTypes::CosmeticOnly: network rules are NOT loaded
  // (network blocking lives in the DNR rulesets), so check() is false for all.
  ['https://www.example.com/', 'https://www.example.com/', 'document', false, 'top page never blocked'],
  ['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'https://example.com/', 'script', false, 'cosmetic-only: network rule not loaded'],
  ['https://www.google-analytics.com/analytics.js', 'https://example.com/', 'script', false, 'cosmetic-only: network rule not loaded'],
  ['https://example.com/app.js', 'https://example.com/', 'script', false, 'first-party script'],
];

let failed = 0;
for (const [url, source, type, expected, label] of cases) {
  t = Date.now();
  const blocked = engine.check(url, source, type, 'get');
  const detail = JSON.parse(engine.check_json(url, source, type, 'get'));
  const ms = ((Date.now() - t) / 2).toFixed(1);
  const ok = blocked === expected;
  if (!ok) failed++;
  console.log(
    (ok ? 'PASS' : 'FAIL') + ' | ' + label + ' | blocked=' + blocked +
    ' | ' + ms + ' us/check | filter=' + JSON.stringify((detail.filter || {}).filter || null)
  );
}

const cosmetic = JSON.parse(engine.url_cosmetic_resources('https://example.com/'));
console.log('cosmetic hide_selectors on example.com:', (cosmetic.hide_selectors || []).length);
console.log('generichide:', cosmetic.generichide);

const generic = JSON.parse(
  engine.hidden_class_id_selectors(JSON.stringify(['ad', 'ad-banner', 'content']), JSON.stringify([]), '[]')
);
console.log('generic selectors for class "ad":', JSON.stringify(generic.slice(0, 5)));

// serialize / deserialize roundtrip (cosmetic output comparison)
t = Date.now();
const bytes = engine.serialize();
const restored = wasm.Engine.deserialize(bytes);
const restoredCosmetic = JSON.parse(restored.url_cosmetic_resources('https://example.com/'));
const restoredCount = (restoredCosmetic.hide_selectors || []).length;
const sameCosmetic = restoredCount === (cosmetic.hide_selectors || []).length;
if (!sameCosmetic) failed++;
console.log('serialize ->', (bytes.length / 1024 / 1024).toFixed(2), 'MB in', Date.now() - t, 'ms; deserialize cosmetic identical =', sameCosmetic, '(' + restoredCount + ')');

console.log('version:', wasm.engine_version());
console.log(failed === 0 ? 'SMOKE OK' : 'SMOKE FAILED ' + failed);
process.exit(failed === 0 ? 0 : 1);
