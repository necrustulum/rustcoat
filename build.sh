#!/usr/bin/env bash
# Rebuild everything: wasm engine -> extension/pkg, DNR rulesets -> extension/rules.
set -euo pipefail
cd "$(dirname "$0")"

WASM_CRATE=oxid
ENGINE_WASM=target/wasm32-unknown-unknown/release/oxid.wasm
LISTS=(
  "https://easylist.to/easylist/easylist.txt"
  "https://easylist.to/easylist/easyprivacy.txt"
  "https://filters.adtidy.org/extension/ublock/filters/1.txt"
  "https://ublockorigin.github.io/uAssets/filters/filters.txt"
  "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/light.txt"
  "https://ublockorigin.github.io/uAssets/filters/badware.txt"
  "https://ublockorigin.github.io/uAssets/filters/privacy.txt"
  "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/tif.mini.txt"
  "https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt"
  "https://ublockorigin.github.io/uAssets/filters/unbreak.txt"
  "https://pgl.yoyo.org/adservers/serverlist.php?hostformat=adblockplus&showintro=0&mimetype=plaintext"
  "https://raw.githubusercontent.com/Spam404/lists/master/main-blacklist.txt"
  "https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt"
)

echo "== 1/3 build wasm engine"
cargo build --locked --release --target wasm32-unknown-unknown -p "$WASM_CRATE"
wasm-bindgen "$ENGINE_WASM" --target web --out-dir extension/pkg --out-name oxid
wasm-bindgen "$ENGINE_WASM" --target nodejs --out-dir engine/pkg-node --out-name oxid

echo "== 2/4 build static scriptlet bundle"
node tools/build-scriptlets.mjs

echo "== 3/4 build DNR rulesets"
rm -rf extension/rules
ARGS=(--out extension/rules --max-per-file 25000)
for u in "${LISTS[@]}"; do ARGS+=(--list "$u"); done
cargo run --locked --release -p dnr-builder -- "${ARGS[@]}"

echo "== 4/4 tests"
node test/validate-extension.mjs
node test/lists.test.mjs
node test/proc.test.mjs
node test/cosmetic_cache.test.mjs
node test/user_rules.test.mjs
node test/builtin_rules.test.mjs
node test/dnr_live.test.mjs
node test/dnr_delta.test.mjs
node test/ubo_defaults.test.mjs
node test/scriptlets.test.mjs
node test/scriptlets_static.test.mjs
node test/quorum.test.mjs
node test/signed_manifest.test.mjs
node test/smoke.mjs

echo "== done: extension/ is ready to load unpacked"
