// Tests for extension/signed_manifest.js with a real Ed25519 keypair (node:crypto)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  verifySignedManifest,
  acceptManifestVersion,
  SIGNED_MANIFEST_SCHEMA,
} from '../extension/signed_manifest.js';

// node's atob for b64ToBytes
if (typeof globalThis.atob !== 'function') {
  globalThis.atob = (s) => Buffer.from(s, 'base64').toString('binary');
}

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const rawPub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
const pubB64 = rawPub.toString('base64');

const manifest = {
  schema: SIGNED_MANIFEST_SCHEMA,
  version: 5,
  expires: new Date(Date.now() + 7 * 864e5).toISOString(),
  lists: [
    { name: 'uBlock filters', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt', sha256: 'a'.repeat(64) },
    { name: 'EasyList', url: 'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist.txt', sha256: 'b'.repeat(64) },
  ],
};
const text = JSON.stringify(manifest);
const sig = crypto.sign(null, Buffer.from(text, 'utf8'), privateKey).toString('base64');

const good = await verifySignedManifest(text, sig, pubB64);
ok(good.ok && good.manifest.version === 5, 'valid signature accepted: ' + JSON.stringify(good.error || ''));

const tampered = JSON.stringify({ ...manifest, version: 6 });
const bad = await verifySignedManifest(tampered, sig, pubB64);
ok(!bad.ok && /signature/.test(bad.error), 'tampered manifest rejected');

const wrongKey = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64');
const badKey = await verifySignedManifest(text, sig, wrongKey);
ok(!badKey.ok, 'wrong public key rejected');

// structural checks on a validly signed bad manifest
const mk = (obj) => {
  const t = JSON.stringify(obj);
  return [t, crypto.sign(null, Buffer.from(t, 'utf8'), privateKey).toString('base64')];
};
let [t, s] = mk({ ...manifest, schema: 99 });
ok(!(await verifySignedManifest(t, s, pubB64)).ok, 'wrong schema rejected');
[t, s] = mk({ ...manifest, lists: [{ url: 'http://x', sha256: 'a'.repeat(64) }] });
ok(!(await verifySignedManifest(t, s, pubB64)).ok, 'http list url rejected');
[t, s] = mk({ ...manifest, lists: [{ url: 'https://x.test/l.txt', sha256: 'zz' }] });
ok(!(await verifySignedManifest(t, s, pubB64)).ok, 'bad sha256 rejected');
[t, s] = mk({ ...manifest, version: 0 });
ok(!(await verifySignedManifest(t, s, pubB64)).ok, 'version 0 rejected');

// monotonic + expiry
ok(acceptManifestVersion(4, manifest).accept === true, 'newer version accepted');
ok(acceptManifestVersion(5, manifest).accept === false, 'same version = rollback');
ok(acceptManifestVersion(6, manifest).accept === false, 'older version = rollback');
ok(acceptManifestVersion(0, { ...manifest, expires: new Date(Date.now() - 1000).toISOString() }).reason === 'expired', 'expired rejected');

console.log('SIGNED_MANIFEST TESTS OK (' + n + ' assertions)');
