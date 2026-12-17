#!/usr/bin/env bash
# Hard release gate: a release tag must be exactly v<extension/manifest.json version>
# and the manifest version must satisfy Chrome's manifest "version" rules
# (https://developer.chrome.com/docs/extensions/reference/manifest/version):
# one to four dot-separated integers 0..65535, no leading zeros, not all zero.
#
# Usage: scripts/check-release-tag.sh [vX.Y.Z]
#        (defaults to $GITHUB_REF_NAME, which is the pushed tag in Actions)
set -euo pipefail
cd "$(dirname "$0")/.."

tag="${1:-${GITHUB_REF_NAME:-}}"
if [ -z "$tag" ]; then
  echo "ERROR: no tag given (pass vX.Y.Z or set GITHUB_REF_NAME)" >&2
  exit 1
fi

version="$(node -p "JSON.parse(require('node:fs').readFileSync('extension/manifest.json','utf8')).version")"

node -e '
const v = process.argv[1];
const parts = String(v).split(".");
const ints = parts.every((p) => /^(0|[1-9][0-9]*)$/.test(p) && Number(p) <= 65535);
const ok = parts.length >= 1 && parts.length <= 4 && ints && parts.some((p) => Number(p) !== 0);
if (!ok) {
  console.error("ERROR: manifest version " + JSON.stringify(v) + " violates Chrome version rules (1-4 dot-separated integers 0..65535, no leading zeros, not all zero)");
  process.exit(1);
}
' "$version"

if [ "$tag" != "v$version" ]; then
  echo "ERROR: tag '$tag' does not match extension/manifest.json version 'v$version'" >&2
  exit 1
fi

echo "release tag $tag matches extension/manifest.json version $version"
