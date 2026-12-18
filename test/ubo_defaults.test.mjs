// Unit tests for extension/ubo_defaults.js: uBO assets.json -> default filter
// list sources, host whitelist enforced, off:true entries excluded.
import assert from 'node:assert/strict';
import {
  pickDefaultAssets,
  sourcesWithExtras,
  withRequiredExtras,
  isAllowedListUrl,
  canonicalizeListUrl,
  STATIC_EXTRAS,
  UBO_ASSETS_URL,
} from '../extension/ubo_defaults.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

// structure mirrors gorhill/uBlock assets/assets.json
const assets = {
  'assets.json': { content: 'internal', contentURL: ['https://raw.githubusercontent.com/gorhill/uBlock/master/assets/assets.json'] },
  'public_suffix_list.dat': { content: 'internal', contentURL: 'https://publicsuffix.org/list/public_suffix_list.dat' },
  'ublock-filters': { content: 'filters', group: 'default', title: 'uBlock filters – Ads', contentURL: ['https://ublockorigin.github.io/uAssets/filters/filters.txt', 'assets/ublock/filters.min.txt'] },
  'ublock-badware': { content: 'filters', group: 'default', title: 'uBlock filters – Badware risks', contentURL: ['https://ublockorigin.github.io/uAssets/filters/badware.txt'] },
  'ublock-privacy': { content: 'filters', group: 'default', title: 'uBlock filters – Privacy', contentURL: ['https://ublockorigin.github.io/uAssets/filters/privacy.txt'] },
  'ublock-quick-fixes': { content: 'filters', group: 'default', title: 'uBlock filters – Quick fixes', contentURL: 'https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt' },
  'ublock-unbreak': { content: 'filters', group: 'default', title: 'uBlock filters – Unbreak', contentURL: ['https://ublockorigin.github.io/uAssets/filters/unbreak.txt'] },
  'ublock-experimental': { content: 'filters', group: 'default', off: true, title: 'uBlock filters – Experimental', contentURL: ['https://ublockorigin.github.io/uAssets/filters/experimental.txt'] },
  easylist: { content: 'filters', group: 'ads', title: 'EasyList', contentURL: ['https://ublockorigin.github.io/uAssets/thirdparties/easylist.txt'] },
  easyprivacy: { content: 'filters', group: 'privacy', title: 'EasyPrivacy', contentURL: ['https://ublockorigin.github.io/uAssets/thirdparties/easyprivacy.txt'] },
  'urlhaus-1': { content: 'filters', group: 'malware', title: 'Online Malicious URL Blocklist', contentURL: ['https://malware-filter.gitlab.io/urlhaus-filter/urlhaus-filter-agh-online.txt'] },
  'plowe-0': { content: 'filters', group: 'multipurpose', title: 'Peter Lowe’s Ad and tracking server list', contentURL: ['https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=1&mimetype=plaintext'] },
  'evil-1': { content: 'filters', group: 'ads', title: 'Eve', contentURL: ['https://evil.example/list.txt'] },
  'evil-2': { content: 'filters', title: 'HTTP list', contentURL: 'http://ublockorigin.github.io/uAssets/filters/x.txt' },
  'adguard-generic': { content: 'filters', group: 'ads', off: true, title: 'AdGuard – Ads', contentURL: ['https://filters.adtidy.org/extension/ublock/filters/2.txt'] },
};

const picked = pickDefaultAssets(assets);
const keys = picked.map((p) => p.key);
ok(keys.includes('ublock-filters') && keys.includes('ublock-badware') && keys.includes('ublock-privacy'), 'defaults picked');
ok(keys.includes('ublock-quick-fixes') && keys.includes('ublock-unbreak'), 'quick-fixes & unbreak picked');
ok(keys.includes('easylist') && keys.includes('easyprivacy'), 'easylist/easyprivacy picked');
ok(keys.includes('urlhaus-1') && keys.includes('plowe-0'), 'urlhaus & peter lowe picked');
ok(!keys.includes('ublock-experimental'), 'off:true excluded');
ok(!keys.includes('adguard-generic'), 'off:true (adguard) excluded');
ok(!keys.includes('evil-1'), 'non-whitelisted host excluded');
ok(!keys.includes('evil-2'), 'http URL excluded');
ok(!keys.includes('assets.json') && !keys.includes('public_suffix_list.dat'), 'non-filter content excluded');
ok(picked.length === 9, 'picked count = 9, got ' + picked.length);
ok(picked.find((p) => p.key === 'ublock-quick-fixes').url === 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt', 'string contentURL accepted + canonicalized to GitHub raw');
ok(picked.find((p) => p.key === 'ublock-filters').url === 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt', 'uAssets Pages URL -> canonical repo raw');
ok(canonicalizeListUrl('https://easylist.to/easylist/easylist.txt') === 'https://easylist.to/easylist/easylist.txt', 'non-uAssets URL unchanged');
ok(canonicalizeListUrl('https://ublockorigin.github.io/uAssets/thirdparties/easylist.txt') === 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easylist.txt', 'thirdparties easylist canonicalized to nested raw path (Pages flat path has no raw twin)');
ok(canonicalizeListUrl('https://ublockorigin.github.io/uAssets/thirdparties/other.txt') === 'https://ublockorigin.github.io/uAssets/thirdparties/other.txt', 'unmapped thirdparties stays on Pages');
ok(canonicalizeListUrl('https://ublockorigin.github.io/uAssets/filters/x.txt?y=1') === 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/x.txt?y=1', 'query preserved');
ok(
  canonicalizeListUrl('https://pgl.yoyo.org/adservers/serverlist.php?hostformat=hosts&showintro=1&mimetype=plaintext') ===
    'https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext',
  'pgl hosts-format URL -> ABP-format URL (hosts text has no || / ## / "! " and is rejected by looksLikeList)'
);
ok(picked.find((p) => p.key === 'plowe-0').url.includes('hostformat=adblockplus'), 'picked pgl entry is the ABP-format URL');
ok(isAllowedListUrl('https://filters.adtidy.org/extension/ublock/filters/1.txt') && isAllowedListUrl('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt'), 'AdGuard CDN + GitHub raw allowed');

// extras & dedupe
const src = sourcesWithExtras(picked);
ok(src.length === picked.length + STATIC_EXTRAS.length, 'picked + adguard extras, got ' + src.length);
ok(src[src.length - 1].url === STATIC_EXTRAS[STATIC_EXTRAS.length - 1].url, 'extras appended at the end');
ok(STATIC_EXTRAS.some((e) => e.url.includes('/filters/1.txt')) && STATIC_EXTRAS.some((e) => e.url.includes('/filters/2.txt')), 'AdGuard Russian + Base present');
ok(STATIC_EXTRAS.some((e) => e.url.includes('/filters/19.txt')), 'AdGuard Popups (Yandex anti-adblock rules) present');
ok(STATIC_EXTRAS.some((e) => e.url.includes('/filters/11.txt')), 'AdGuard Mobile Ads (Yandex Images Direct ad rules) present');
const oldStored = [
  { name: 'EasyList', url: 'https://easylist.to/easylist/easylist.txt' },
  { name: 'AdGuard Russian', url: 'https://filters.adtidy.org/extension/ublock/filters/1.txt' },
];
const healed = withRequiredExtras(oldStored);
ok(healed.length === 2 + STATIC_EXTRAS.length - 1, 'withRequiredExtras heals old 12-list cache: got ' + healed.length);
ok(healed.some((e) => e.url.includes('/filters/11.txt')), 'healed stored list includes AdGuard Mobile Ads');
ok(healed.filter((e) => e.url.includes('/filters/1.txt')).length === 1, 'healed list dedupes existing extra');
const withDup = sourcesWithExtras([{ name: 'x', url: STATIC_EXTRAS[0].url }]);
ok(withDup.length === STATIC_EXTRAS.length, 'extras deduped against picked');

// bad inputs
ok(pickDefaultAssets(null).length === 0, 'null assets');
ok(pickDefaultAssets([]).length === 0, 'array assets');
ok(pickDefaultAssets([]) && pickDefaultAssets({ 'bad-entry': null, 'bad-2': 'str' }).length === 0, 'garbage entries');
ok(pickDefaultAssets(assets, { maxLists: 3 }).length === 3, 'maxLists cap');
ok(isAllowedListUrl('https://ublockorigin.github.io/x.txt') && !isAllowedListUrl('javascript:alert(1)') && !isAllowedListUrl('not a url'), 'isAllowedListUrl');
ok(UBO_ASSETS_URL.startsWith('https://raw.githubusercontent.com/gorhill/uBlock/'), 'assets url anchor');

console.log('UBO_DEFAULTS TESTS OK (' + n + ' assertions)');
