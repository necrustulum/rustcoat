// Filter-list cache/refresh logic (pure: no chrome.* here, unit-testable in
// node). A failed download must never break the extension: every list falls
// back to its cached copy, and lists with no cache are skipped while the
// remaining lists still build the engine. Downloads run in parallel (a cold
// refresh of ~15 lists used to be sequential and took seconds).

export const MIN_LIST_BYTES = 500;

// A filter list is plain text with rules; an HTML error page / empty body is
// not a list and must not replace the cached copy.
export function looksLikeList(text) {
  return (
    typeof text === 'string' &&
    text.length >= MIN_LIST_BYTES &&
    (text.includes('||') || text.includes('##') || text.includes('! '))
  );
}

export async function refreshLists({ sources, cache, now, ttlMs, fetchText }) {
  const stored = cache && typeof cache === 'object' ? cache : { ts: 0, lists: {} };
  const storedLists = stored.lists && typeof stored.lists === 'object' ? stored.lists : {};
  const fresh = now - (stored.ts || 0) < ttlMs;
  const lists = {};
  const nextLists = Object.assign({}, storedLists);
  const failed = [];
  const fromCache = [];
  const timings = {};
  let changed = false;

  const toFetch = sources.filter((src) => !(fresh && storedLists[src.url]));
  const fetched = await Promise.all(
    toFetch.map(async (src) => {
      const t0 = Date.now();
      try {
        const text = await fetchText(src.url);
        timings[src.url] = Date.now() - t0;
        if (!looksLikeList(text)) throw new Error('unexpected list content');
        return { url: src.url, text };
      } catch (_) {
        timings[src.url] = Date.now() - t0;
        return { url: src.url, error: true };
      }
    })
  );
  const byUrl = new Map(fetched.map((f) => [f.url, f]));

  for (const src of sources) {
    const cached = storedLists[src.url];
    if (fresh && cached) {
      lists[src.url] = cached;
      continue;
    }
    const f = byUrl.get(src.url);
    if (f && typeof f.text === 'string') {
      lists[src.url] = f.text;
      nextLists[src.url] = f.text;
      changed = true;
      continue;
    }
    if (cached) {
      lists[src.url] = cached;
      fromCache.push(src.url);
    } else {
      failed.push(src.url);
    }
  }

  const urls = Object.keys(lists);
  const joined = urls.map((u) => lists[u]).join('\n');
  return {
    lists,
    urls,
    joined,
    next: { ts: changed ? now : stored.ts || 0, lists: nextLists },
    changed,
    failed,
    fromCache,
    timings,
  };
}
