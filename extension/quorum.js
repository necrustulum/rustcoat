// Mirror quorum (update-channel level 2): for lists served by two independent
// endpoints of the same upstream repository (GitHub raw vs GitHub Pages), the
// mirror is fetched too; a content mismatch marks the update as suspicious
// (fail-closed in the callers), an unavailable mirror is recorded but does not
// block the primary copy. Pure module, node-testable.

export function mirrorUrlFor(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'raw.githubusercontent.com') {
      const p = u.pathname.split('/').filter(Boolean);
      if (p[0] === 'uBlockOrigin' && p[1] === 'uAssets' && p.length > 3) {
        return 'https://ublockorigin.github.io/uAssets/' + p.slice(3).join('/') + u.search;
      }
    } else if (u.hostname === 'ublockorigin.github.io' && u.pathname.startsWith('/uAssets/')) {
      return (
        'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/' +
        u.pathname.slice('/uAssets/'.length) +
        u.search
      );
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
