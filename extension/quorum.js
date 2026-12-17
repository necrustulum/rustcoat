// Mirror quorum (update-channel level 2): for lists served by two independent
// endpoints of the same upstream repository (GitHub raw vs GitHub Pages), the
// mirror is fetched too; a content mismatch marks the update as suspicious
// (fail-closed in the callers), an unavailable mirror is recorded but does not
// block the primary copy. Pure module, node-testable.

export const UASSETS_RAW = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/';
export const UASSETS_PAGES = 'https://ublockorigin.github.io/uAssets/';
const THIRDPARTIES_RAW = {
  'thirdparties/easylist.txt': 'thirdparties/easylist/easylist.txt',
  'thirdparties/easyprivacy.txt': 'thirdparties/easylist/easyprivacy.txt',
};
const THIRDPARTIES_PAGES = {
  'thirdparties/easylist/easylist.txt': 'thirdparties/easylist.txt',
  'thirdparties/easylist/easyprivacy.txt': 'thirdparties/easyprivacy.txt',
};

export function mirrorUrlFor(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'raw.githubusercontent.com') {
      const p = u.pathname.split('/').filter(Boolean);
      if (p[0] === 'uBlockOrigin' && p[1] === 'uAssets' && p.length > 3) {
        const rel = p.slice(3).join('/');
        if (THIRDPARTIES_PAGES[rel]) {
          return UASSETS_PAGES + THIRDPARTIES_PAGES[rel] + u.search;
        }
        if (rel.startsWith('thirdparties/')) return null; // no flat Pages twin
        return UASSETS_PAGES + rel + u.search;
      }
    } else if (u.hostname === 'ublockorigin.github.io' && u.pathname.startsWith('/uAssets/')) {
      const rel = u.pathname.slice('/uAssets/'.length);
      const rawRel = THIRDPARTIES_RAW[rel] || rel;
      return UASSETS_RAW + rawRel + u.search;
    }
  } catch (_) {}
  return null;
}

// Pages and raw may differ in CRLF, trailing whitespace and the rendered
// "! Last modified:" header (raw keeps the %timestamp% placeholder while
// GitHub Pages substitutes the commit date), so those are normalized away.
export function normalizeListText(t) {
  const lines = String(t == null ? '' : t)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((l) => l.replace(/\s+$/, ''))
    .filter((l) => !/^!\s*last modified:/i.test(l));
  return lines.join('\n').replace(/\n+$/, '');
}

// A mirror can lag the primary: the uAssets Pages copy is deployed by a
// workflow after the commit (~1 min) and is served with Cache-Control:
// max-age=600, so an edge can hand out the previous copy for up to ~10 min
// after an upstream edit. During that window a mismatch is replication lag,
// not tampering. So a mismatch is first treated as "pending": the update is
// withheld for this pass, a retry alarm is scheduled, and only a mismatch
// that persists past QUORUM_GRACE_MS (well over the 10-min CDN TTL) is
// treated as suspicious.
export const QUORUM_GRACE_MS = 20 * 60 * 1000;

// pendingSince: timestamp of the first mismatch of the current streak (null
// when the last check matched). Returns the verdict and the streak start to
// persist.
export function quorumVerdict(mismatch, pendingSince, now, graceMs = QUORUM_GRACE_MS) {
  if (!mismatch) return { verdict: 'ok', pendingSince: null };
  const since = Number.isFinite(pendingSince) && pendingSince > 0 ? pendingSince : now;
  if (now - since < graceMs) return { verdict: 'pending', pendingSince: since };
  return { verdict: 'withhold', pendingSince: since };
}

// primary: [{url, text}] (already fetched). fetchText(url) -> string.
export async function quorumCheck(primary, fetchText) {
  let verified = 0;
  const mismatched = [];
  const unavailable = [];
  for (const item of Array.isArray(primary) ? primary : []) {
    if (!item || typeof item.url !== 'string') continue;
    const mirror = mirrorUrlFor(item.url);
    if (!mirror) continue;
    try {
      const mt = await fetchText(mirror);
      if (typeof mt !== 'string' || mt.length < 500) throw new Error('bad mirror body');
      if (normalizeListText(mt) === normalizeListText(item.text)) verified++;
      else mismatched.push(item.url);
    } catch (_) {
      unavailable.push(item.url);
    }
  }
  return { verified, mismatched, unavailable };
}
