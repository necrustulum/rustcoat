// Level-4 update channel: Ed25519-signed list manifest verification.
// The public key is a 32-byte raw Ed25519 key embedded in the extension package
// (never downloaded). Ciphertext: crypto.subtle Ed25519 — Baseline 2025-05-29
// (Chrome/Edge 137+, Firefox 129+, Safari 17+). Manifest is signed as UTF-8
// bytes; signature is a base64-encoded 64-byte Ed25519 signature.
// Pure module (no chrome.*), node-testable.

export const SIGNED_MANIFEST_SCHEMA = 1;

export function b64ToBytes(b64) {
  const s = String(b64 || '').trim();
  if (typeof atob === 'function') {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  // node fallback without Buffer import (Browser-compatible surface only)
  throw new Error('atob is not available');
}

export async function verifySignedManifest(manifestText, sigB64, pubkeyB64) {
  try {
    if (typeof manifestText !== 'string' || !manifestText) return { ok: false, error: 'empty manifest' };
    const key = await crypto.subtle.importKey('raw', b64ToBytes(pubkeyB64), { name: 'Ed25519' }, false, [
      'verify',
    ]);
    const sig = b64ToBytes(sigB64);
    const data = new TextEncoder().encode(manifestText);
    const good = await crypto.subtle.verify({ name: 'Ed25519' }, key, sig, data);
    if (!good) return { ok: false, error: 'bad signature' };
    const m = JSON.parse(manifestText);
    if (!m || typeof m !== 'object') return { ok: false, error: 'bad manifest' };
    if (m.schema !== SIGNED_MANIFEST_SCHEMA) return { ok: false, error: 'unsupported schema' };
    if (!Number.isInteger(m.version) || m.version < 1) return { ok: false, error: 'bad version' };
    if (!Array.isArray(m.lists) || !m.lists.length) return { ok: false, error: 'bad lists' };
    for (const l of m.lists) {
      if (!l || typeof l.url !== 'string' || !/^https:\/\//.test(l.url)) return { ok: false, error: 'bad list url' };
      if (typeof l.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(l.sha256)) return { ok: false, error: 'bad sha256' };
    }
    return { ok: true, manifest: m };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
}

// Monotonic version + expiry (TUF-style rollback/freeze protection).
export function acceptManifestVersion(prevVersion, manifest, now = Date.now()) {
  if (!manifest || typeof manifest !== 'object') return { accept: false, reason: 'no manifest' };
  if (manifest.expires) {
    const t = Date.parse(manifest.expires);
    if (!Number.isFinite(t) || t < now) return { accept: false, reason: 'expired' };
  }
  if (!(manifest.version > (Number(prevVersion) || 0))) return { accept: false, reason: 'rollback' };
  return { accept: true, version: manifest.version };
}
