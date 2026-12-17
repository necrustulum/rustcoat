// Tests for extension/cosmetic_cache.js (fast-path per-host cosmetic cache)
import assert from 'node:assert/strict';
import {
  cosmeticCacheKey,
  buildCosmeticEntry,
  pruneHostIndex,
  COSMETIC_CACHE_INDEX_KEY,
  COSMETIC_CACHE_MAX_HOSTS,
  COSMETIC_CACHE_MAX_SELECTORS,
  COSMETIC_CACHE_MAX_PROCEDURAL,
} from '../extension/cosmetic_cache.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

ok(cosmeticCacheKey('ya.ru') === 'cosmeticCacheV1:ya.ru', 'per-host key');
ok(COSMETIC_CACHE_INDEX_KEY === 'cosmeticCacheV1:index', 'index key');
ok(COSMETIC_CACHE_MAX_HOSTS > 0 && COSMETIC_CACHE_MAX_SELECTORS > 0 && COSMETIC_CACHE_MAX_PROCEDURAL > 0, 'caps positive');

// selectors: dedupe + drop invalid; procedural: JSON strings normalised
{
  const e = buildCosmeticEntry(null, {
    selectors: ['#a', '#a', '', null, 5, '#b'],
    procedural: ['{"selector":[{"type":"css-selector","arg":".p"}]}', { selector: [{ type: 'css-selector', arg: '.q' }] }, 'not json', null],
  }, 111);
  ok(e.ts === 111, 'ts stored');
  ok(JSON.stringify(e.selectors) === '["#a","#b"]', 'selectors dedupe/filter: ' + JSON.stringify(e.selectors));
  ok(e.procedural.length === 2 && e.procedural[0].selector[0].arg === '.p' && e.procedural[1].selector[0].arg === '.q', 'procedural normalised: ' + JSON.stringify(e.procedural));
}
// empty payload: prev kept (or null)
{
  ok(buildCosmeticEntry(null, { selectors: [], procedural: [] }, 1) === null, 'empty -> null without prev');
  const prev = { ts: 5, selectors: ['#x'], procedural: [] };
  ok(buildCosmeticEntry(prev, {}, 9) === prev, 'empty -> prev kept');
}
// caps
{
  const many = Array.from({ length: 10 }, (_, i) => '.c' + i);
  const procs = Array.from({ length: 10 }, (_, i) => ({ selector: [{ type: 'css-selector', arg: '.p' + i }] }));
  const e = buildCosmeticEntry(null, { selectors: many, procedural: procs }, 1, { maxSelectors: 3, maxProcedural: 2 });
  ok(e.selectors.length === 3 && e.procedural.length === 2, 'caps applied');
}
// index: add host, evict oldest
{
  const r1 = pruneHostIndex({}, 'a.test', 10);
  ok(r1.index['a.test'] === 10 && r1.evicted.length === 0, 'host added');
  let idx = { h1: 1, h2: 2, h3: 3 };
  const r2 = pruneHostIndex(idx, 'h4', 4, 3);
  ok(JSON.stringify(Object.keys(r2.index).sort()) === '["h2","h3","h4"]', 'oldest evicted: ' + JSON.stringify(Object.keys(r2.index)));
  ok(JSON.stringify(r2.evicted) === '["h1"]', 'evicted list: ' + JSON.stringify(r2.evicted));
  ok('h1' in idx, 'input index not mutated');
  const r3 = pruneHostIndex(null, 'x', 7);
  ok(r3.index.x === 7, 'null index handled');
  const r4 = pruneHostIndex(['bad'], '', 1);
  ok(Object.keys(r4.index).length === 0, 'bad host ignored, array index replaced');
}

console.log('COSMETIC_CACHE TESTS OK (' + n + ' assertions)');
