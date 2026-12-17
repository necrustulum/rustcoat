// Unit tests for extension/lists.js: a list download failure must never break
// the engine build (cached copy used, uncached list skipped, other lists ok).
import assert from 'node:assert/strict';
import { refreshLists, looksLikeList, MIN_LIST_BYTES } from '../extension/lists.js';

const SRC = [
  { name: 'A', url: 'https://a.test/l.txt' },
  { name: 'B', url: 'https://b.test/l.txt' },
];
const good = (tag) => '! Title: ' + tag + '\n' + '||ads-' + tag + '.example^\n'.repeat(100);
const HTML_ERR = '<html><body>502 Bad Gateway</body></html>' + ' '.repeat(1000);
const now = 1_000_000;
const TTL = 1000;

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

// 1. all fresh from cache -> no fetch
{
  const cache = {
    ts: now - 10,
    lists: { [SRC[0].url]: good('A'), [SRC[1].url]: good('B') },
  };
  let calls = 0;
  const r = await refreshLists({
    sources: SRC,
    cache,
    now,
    ttlMs: TTL,
    fetchText: async () => {
      calls++;
      return good('X');
    },
  });
  ok(calls === 0, 'fresh cache must not refetch');
  ok(r.urls.length === 2 && !r.changed, 'fresh cache: both lists, unchanged');
  ok(r.failed.length === 0 && r.fromCache.length === 0, 'fresh cache: no failures');
}

// 2. one list fails (HTTP error), cached copy exists -> cached used, no throw
{
  const cache = { ts: 0, lists: { [SRC[0].url]: good('A'), [SRC[1].url]: good('B') } };
  const r = await refreshLists({
    sources: SRC,
    cache,
    now,
    ttlMs: TTL,
    fetchText: async (url) => {
      if (url === SRC[1].url) throw new Error('HTTP 502');
      return good('A2');
    },
  });
  ok(r.urls.length === 2, 'fallback: both lists present');
  ok(r.fromCache.length === 1 && r.fromCache[0] === SRC[1].url, 'fallback list recorded');
  ok(r.failed.length === 0, 'fallback: not counted as failed');
  ok(r.lists[SRC[1].url] === good('B'), 'fallback: cached copy used verbatim');
  ok(r.joined.includes('ads-A2'), 'fresh list text present');
  ok(r.changed && r.next.ts === now, 'cache ts updated');
}

// 3. one list fails, no cache -> skipped, the other list still builds
{
  const r = await refreshLists({
    sources: SRC,
    cache: null,
    now,
    ttlMs: TTL,
    fetchText: async (url) => {
      if (url === SRC[0].url) throw new Error('timeout');
      return good('B3');
    },
  });
  ok(r.urls.length === 1 && r.urls[0] === SRC[1].url, 'failed list skipped');
  ok(r.failed.length === 1 && r.failed[0] === SRC[0].url, 'failed url recorded');
  ok(r.joined.includes('ads-B3'), 'other list still usable');
}

// 4. all fail, no cache -> empty joined (caller throws "no filter lists")
{
  const r = await refreshLists({
    sources: SRC,
    cache: null,
    now,
    ttlMs: TTL,
    fetchText: async () => {
      throw new Error('offline');
    },
  });
  ok(r.urls.length === 0 && r.joined === '', 'all failed: empty joined');
  ok(r.failed.length === 2, 'all failed recorded');
}

// 5. HTML error page with HTTP 200 must not poison the cache
{
  const cache = { ts: 0, lists: { [SRC[0].url]: good('A'), [SRC[1].url]: good('B') } };
  const r = await refreshLists({
    sources: SRC,
    cache,
    now,
    ttlMs: TTL,
    fetchText: async () => HTML_ERR,
  });
  ok(r.urls.length === 2, 'html garbage rejected, cache kept');
  ok(r.changed === false, 'html garbage must not mark cache changed');
  ok(r.lists[SRC[0].url] === good('A'), 'cached list kept');
}

// 6. looksLikeList sanity
{
  ok(looksLikeList(good('Z')), 'real list accepted');
  ok(!looksLikeList(''), 'empty rejected');
  ok(!looksLikeList('x'.repeat(MIN_LIST_BYTES)), 'plain text rejected');
  ok(!looksLikeList(HTML_ERR), 'html rejected');
  ok(!looksLikeList(null), 'null rejected');
}

console.log('LISTS TESTS OK (' + n + ' assertions)');
