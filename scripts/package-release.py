#!/usr/bin/env python3
"""Package the built MV3 extension into a deterministic Chrome Web Store / GitHub
Release ZIP.

- manifest.json must be at the ZIP root (Chrome Web Store requirement).
- Chrome-generated _metadata/ and local *.j_ artefacts are excluded.
- Fixed timestamps / permissions / sorted entries make the ZIP byte-reproducible
  for the same extension/ tree.
- LICENSE (GPL-3.0) and LICENSE-MPL-2.0 (engine, MPL-2.0) are added at the root.

Usage: scripts/package-release.py --version 0.7.22 [--extension extension] [--out dist]
"""
import argparse
import hashlib
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FIXED_DATE = (1980, 1, 1, 0, 0, 0)
SKIP_DIRS = {"_metadata", "__pycache__"}
REQUIRED = [
    "manifest.json",
    "sw.js",
    "popup.html",
    "content.js",
    "pkg/oxid.js",
    "pkg/oxid_bg.wasm",
    "rules/rule_resources.json",
    "scriptlets_static.js",
]


def fail(msg: str) -> None:
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def collect(extension: Path) -> list[tuple[str, bytes]]:
    entries: list[tuple[str, bytes]] = []
    for path in sorted(extension.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(extension)
        if any(p in SKIP_DIRS for p in rel.parts):
            continue
        if rel.name == ".DS_Store" or rel.name.endswith(".j_"):
            continue
        entries.append((rel.as_posix(), path.read_bytes()))

    extra = [
        ("LICENSE", ROOT / "LICENSE"),
        ("LICENSE-MPL-2.0", ROOT / "engine" / "LICENSE"),
    ]
    for arcname, path in extra:
        if path.is_file():
            entries.append((arcname, path.read_bytes()))

    entries.sort(key=lambda e: e[0])
    names = [e[0] for e in entries]
    if len(names) != len(set(names)):
        fail("duplicate archive entries")
    return entries


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", required=True, help="expected manifest version, e.g. 0.7.22")
    ap.add_argument("--extension", default=str(ROOT / "extension"))
    ap.add_argument("--out", default=str(ROOT / "dist"))
    args = ap.parse_args()

    extension = Path(args.extension)
    out_dir = Path(args.out)
    manifest_path = extension / "manifest.json"
    if not manifest_path.is_file():
        fail(f"missing {manifest_path} (run ./build.sh first)")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("manifest_version") != 3:
        fail("manifest_version must be 3")
    if manifest.get("version") != args.version:
        fail(f"manifest version {manifest.get('version')!r} != --version {args.version!r}")

    for rel in REQUIRED:
        if not (extension / rel).is_file():
            fail(f"missing {rel} in {extension} (run ./build.sh first)")

    entries = collect(extension)
    out_dir.mkdir(parents=True, exist_ok=True)
    out_path = out_dir / f"rustcoat-v{args.version}-chrome.zip"

    with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for arcname, data in entries:
            info = zipfile.ZipInfo(arcname, date_time=FIXED_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            zf.writestr(info, data)

    # Read back: ZIP must open, manifest must be at root, excluded entries gone.
    with zipfile.ZipFile(out_path) as zf:
        bad = zf.testzip()
        if bad is not None:
            fail(f"corrupt zip entry {bad}")
        names = zf.namelist()
        if "manifest.json" not in names:
            fail("manifest.json is not at ZIP root")
        if any(n.startswith("_metadata/") or n.endswith(".j_") for n in names):
            fail("excluded artefact leaked into the ZIP")
        packed = json.loads(zf.read("manifest.json"))
        if packed.get("version") != args.version:
            fail("packed manifest version mismatch")

    digest = hashlib.sha256(out_path.read_bytes()).hexdigest()
    print(f"packaged {out_path} ({out_path.stat().st_size} bytes, {len(entries)} files)")
    print(f"sha256 {digest}  {out_path.name}")


if __name__ == "__main__":
    main()
