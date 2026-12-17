// Emits ADBLOCK_VERSION from Cargo.lock so the wasm wrapper never carries a
// stale hand-written version: bumping `adblock` in Cargo.toml automatically
// changes adblock_version(), which is part of the engine cache key.
use std::path::PathBuf;

fn main() {
    let manifest_dir = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_string());
    let lock_path = PathBuf::from(&manifest_dir).join("..").join("Cargo.lock");
    println!("cargo:rerun-if-changed=Cargo.toml");
    println!("cargo:rerun-if-changed={}", lock_path.display());
    let lock = std::fs::read_to_string(&lock_path).unwrap_or_default();
    let mut version = None;
    let mut in_pkg = false;
    for line in lock.lines() {
        let t = line.trim();
        if t == "[[package]]" {
            in_pkg = false;
        } else if t == "name = \"adblock\"" {
            in_pkg = true;
        } else if in_pkg && t.starts_with("version = \"") {
            version = Some(
                t.trim_start_matches("version = \"")
                    .trim_end_matches('"')
                    .to_string(),
            );
            break;
        }
    }
    println!(
        "cargo:rustc-env=ADBLOCK_VERSION={}",
        version.unwrap_or_else(|| "unknown".to_string())
    );
}
