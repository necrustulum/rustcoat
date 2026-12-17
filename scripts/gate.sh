#!/usr/bin/env bash
# Local quality + supply-chain gate. Run from repo root: scripts/gate.sh
# Heavy tools (cargo-audit/cargo-deny/cargo-vet) are used when installed and
# reported as SKIP otherwise; nightly-only steps (cargo fuzz / miri) are printed.
set -uo pipefail
cd "$(dirname "$0")/.."

fail=0
step() { echo "== $*"; }
run() { echo "\$ $*"; "$@" || fail=1; }

step "rust fmt"; cargo fmt --all --check
[ $? -ne 0 ] && fail=1

step "rust check (host)"; cargo check --workspace --all-targets || fail=1
step "rust clippy (host, -D warnings)"; cargo clippy --workspace --all-targets -- -D warnings || fail=1
step "rust tests"; cargo test --workspace || fail=1
step "wasm clippy"; cargo clippy --release --target wasm32-unknown-unknown -p oxid -- -D warnings || fail=1

step "cargo audit (RustSec)"; if command -v cargo-audit >/dev/null 2>&1; then cargo audit || fail=1; else echo "SKIP: cargo-audit not installed (cargo install cargo-audit --locked)"; fi
step "cargo deny"; if command -v cargo-deny >/dev/null 2>&1; then cargo deny check || fail=1; else echo "SKIP: cargo-deny not installed (cargo install cargo-deny --locked)"; fi
step "cargo vet"; if command -v cargo-vet >/dev/null 2>&1; then cargo vet || fail=1; else echo "SKIP: cargo-vet not installed (cargo install cargo-vet --locked)"; fi

step "js tests"
for t in validate-extension lists proc cosmetic_cache user_rules builtin_rules dnr_live dnr_delta ubo_defaults scriptlets scriptlets_static quorum signed_manifest smoke; do
  f="test/$t.test.mjs"; [ -f "$f" ] || f="test/$t.mjs"
  node "$f" || fail=1
done

step "nightly-only checks (not run here)"
echo "  fuzz:  cargo +nightly fuzz run parse_rules -- -max_total_time=60   (needs nightly + cargo-fuzz, Unix only)"
echo "  miri:  cargo +nightly miri test -p dnr-builder                     (needs nightly + miri component)"

exit $fail
