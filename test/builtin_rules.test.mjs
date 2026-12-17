// Built-in cosmetic selectors (extension/builtin_rules.js) — unit test.
import { builtinSelectorsFor, builtinHosts } from '../extension/builtin_rules.js';

let n = 0;
function ok(cond, label) { n++; if (!cond) { console.error('FAIL:', label); process.exit(1); } }

ok(builtinHosts().includes('market.yandex.ru'), 'market.yandex.ru is registered');

const sel = builtinSelectorsFor('market.yandex.ru');
ok(Array.isArray(sel) && sel.length >= 2, 'selectors array: ' + sel.length);
ok(sel.some((s) => s.includes('@monetize/HeroShowcase')), 'HeroShowcase rule');
ok(sel.some((s) => s.includes('heroSlideshow')), 'heroSlideshow rule');
ok(sel.some((s) => s.includes('headerPromoStreamer')), 'headerPromoStreamer rule');
ok(sel.some((s) => s.includes('madvHeaderPromo')), 'madvHeaderPromo rule');
ok(sel.every((s) => !/[<>{}]/.test(s) || /^[a-z0-9\[\]="^ *-]+$/i.test(s)), 'plain attribute selectors only');

// subdomain + case-insensitive match, exact host boundary, unknown hosts empty
ok(builtinSelectorsFor('m.market.yandex.ru').length === sel.length, 'subdomain match');
ok(builtinSelectorsFor('MARKET.YANDEX.RU').length === sel.length, 'case-insensitive');
ok(builtinSelectorsFor('notmarket.yandex.ru').length === 0, 'no suffix false positive');
ok(builtinSelectorsFor('yandex.ru').length === 0, 'parent host not matched');
ok(builtinSelectorsFor('example.com').length === 0, 'unknown host empty');
ok(builtinSelectorsFor('').length === 0 && builtinSelectorsFor(null).length === 0, 'empty host');

// returned array is a copy (callers push() into it)
const a = builtinSelectorsFor('market.yandex.ru'); a.push('x');
ok(builtinSelectorsFor('market.yandex.ru').length === sel.length, 'returns a copy');

console.log('BUILTIN_RULES TESTS OK (' + n + ' assertions)');
