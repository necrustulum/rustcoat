// Tests for extension/quorum.js (mirror quorum, level 2)
import assert from 'node:assert/strict';
import { mirrorUrlFor, normalizeListText, quorumCheck, quorumVerdict, QUORUM_GRACE_MS } from '../extension/quorum.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

const RAW = 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt';
const PAGES = 'https://ublockorigin.github.io/uAssets/filters/filters.txt';

ok(mirrorUrlFor(RAW) === PAGES, 'raw -> pages mirror');
ok(mirrorUrlFor(PAGES) === RAW, 'pages -> raw mirror');
ok(
  mirrorUrlFor('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easylist.txt') ===
    'https://ublockorigin.github.io/uAssets/thirdparties/easylist.txt',
  'thirdparties raw (nested path) -> pages flat mirror'
);
ok(
  mirrorUrlFor('https://ublockorigin.github.io/uAssets/thirdparties/easyprivacy.txt') ===
    'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist/easyprivacy.txt',
  'thirdparties pages flat -> raw nested mirror'
);
ok(mirrorUrlFor('https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/pgl.yoyo.org/x.txt') === null, 'unmapped thirdparties has no mirror');
ok(mirrorUrlFor('https://filters.adtidy.org/extension/ublock/filters/1.txt') === null, 'adguard has no mirror');
ok(mirrorUrlFor('https://not-a-url') === null, 'garbage url');
ok(normalizeListText('a\r\nb  \r\n') === 'a\nb', 'crlf/trailing normalization');
// live uAssets: raw keeps "! Last modified: %timestamp%", Pages renders a date
ok(
  normalizeListText('! Title: x\n! Last modified: %timestamp%\n||a^\n') ===
    normalizeListText('! Title: x\n! Last modified: Mon, 14 Dec 2026 01:03:37 +0000\n||a^\n'),
  'last-modified header normalized (raw vs GitHub Pages)'
);

const body = '! Title: x\n||ads.test^\n' + '||b.test^\n'.repeat(200);

// identical mirror -> verified
{
  const q = await quorumCheck([{ url: RAW, text: body }], async () => body.replace(/\n/g, '\r\n'));
  ok(q.verified === 1 && q.mismatched.length === 0 && q.unavailable.length === 0, 'identical mirror verified (crlf tolerant)');
}
// tampered mirror -> mismatch
{
  const q = await quorumCheck([{ url: RAW, text: body }], async () => body + '||evil.test^\n');
  ok(q.mismatched.length === 1 && q.mismatched[0] === RAW, 'divergent mirror flagged');
}
// mirror down -> unavailable, not mismatch
{
  const q = await quorumCheck([{ url: RAW, text: body }], async () => {
    throw new Error('HTTP 503');
  });
  ok(q.unavailable.length === 1 && q.mismatched.length === 0, 'down mirror = unavailable');
}
// tiny/HTML mirror body -> unavailable
{
  const q = await quorumCheck([{ url: RAW, text: body }], async () => '<html>oops</html>');
  ok(q.unavailable.length === 1, 'html mirror body rejected');
}
// no mirror -> skipped
{
  const q = await quorumCheck([{ url: 'https://filters.adtidy.org/extension/ublock/filters/1.txt', text: body }], async () => {
    throw new Error('must not fetch');
  });
  ok(q.verified === 0 && q.mismatched.length === 0 && q.unavailable.length === 0, 'no-mirror list skipped');
}
ok((await quorumCheck(null, async () => '')).verified === 0, 'null input');

// quorumVerdict: a mismatch within the replication-lag grace window is
// "pending" (withhold this pass + retry soon); only a mismatch that persists
// past QUORUM_GRACE_MS is "withhold" (tampering).
{
  const v = quorumVerdict(false, 12345, 999999);
  ok(v.verdict === 'ok' && v.pendingSince === null, 'no mismatch = ok, pending cleared');
  const t0 = 1000000;
  const v1 = quorumVerdict(true, null, t0);
  ok(v1.verdict === 'pending' && v1.pendingSince === t0, 'first mismatch starts a pending streak');
  const v2 = quorumVerdict(true, v1.pendingSince, t0 + QUORUM_GRACE_MS - 1);
  ok(v2.verdict === 'pending' && v2.pendingSince === t0, 'mismatch within grace stays pending, same streak start');
  const v3 = quorumVerdict(true, v1.pendingSince, t0 + QUORUM_GRACE_MS);
  ok(v3.verdict === 'withhold' && v3.pendingSince === t0, 'mismatch past grace is withheld');
  ok(QUORUM_GRACE_MS > 10 * 60 * 1000, 'grace exceeds GitHub Pages Cache-Control max-age=600');
  ok(quorumVerdict(true, 0, t0).pendingSince === t0, 'zero/absent pendingSince starts a new streak');
  ok(quorumVerdict(true, null, t0, 0).verdict === 'withhold', 'custom graceMs=0 withholds immediately');
}

console.log('QUORUM TESTS OK (' + n + ' assertions)');
