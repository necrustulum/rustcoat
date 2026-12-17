# CI/CD, QA-гейты и релизы RustCoat

Добавлено в репозиторий (GitHub: `necrustulum/rustcoat`):

| файл | назначение |
|---|---|
| `.github/workflows/ci.yml` | QA: fmt, clippy host+wasm (`-D warnings`), cargo test, `node --check`, полная сборка `build.sh` (wasm → `extension/pkg`, `scriptlets_static.js`, DNR-рулсеты, 14 node-тестов включая `validate-extension` и `smoke`) |
| `.github/workflows/security.yml` | gitleaks (полная история), `cargo audit --deny warnings`, `cargo deny check`, OSV-Scanner по `Cargo.lock`, actionlint + `zizmor --pedantic`, CodeQL (`actions`, `javascript-typescript`, `rust`), dependency-review на PR |
| `.github/workflows/release.yml` | релиз по тегу `v*`: version-gate → все QA/security-проверки → `build.sh` → детерминированный ZIP → CycloneDX SBOM → `SHA256SUMS` → build provenance attestation → GitHub Release → опционально Chrome Web Store |
| `.github/dependabot.yml` | еженедельные PR для `github-actions` (обновляет SHA-пины) и `cargo`, cooldown 7 дней |
| `deny.toml` | политика cargo-deny: advisories (`yanked`/`unmaintained`/`unsound` = fail), duplicates/wildcards = deny, allow-list SPDX-лицензий, sources = только crates.io |
| `scripts/check-release-tag.sh` | жёсткий version-gate: тег обязан быть ровно `v<version из extension/manifest.json>`; версия проверяется по правилам Chrome (1–4 числа 0..65535, без ведущих нулей, не все нули) |
| `scripts/package-release.py` | детерминированный ZIP для Chrome Web Store / GitHub Release: `manifest.json` в корне, без `_metadata/` и `*.j_`, фиксированные дата/права/порядок, `LICENSE` и `LICENSE-MPL-2.0` в корне; читает ZIP обратно и проверяет инварианты |
| `scripts/publish-cws.sh` | опциональная загрузка/публикация в Chrome Web Store через API v2 (OAuth refresh token → upload → poll fetchStatus → publish при `CWS_PUBLISH=true`) |
| `build.sh` | cargo-вызовы теперь `--locked` (CI не может молча переписать `Cargo.lock`) |

## Как сделать релиз

1. Поднять `version` в `extension/manifest.json` (сейчас `0.7.23`), закоммитить.
2. Поставить тег ровно `v<version>` и запушить его:

   ```bash
   git tag v0.7.23
   git push origin v0.7.23
   ```

3. Workflow `Release` на `push tags: v*`:
   - `verify`: `check-release-tag.sh` (несовпадение тега и manifest = падение до сборки), затем `cargo fmt --check`, clippy host/wasm `-D warnings`, `cargo test`, `cargo audit --deny warnings`, `cargo deny check`, `osv-scanner`, `node --check`, `./build.sh` (все node-тесты). Артефакт `extension-build` собирается из этого же прогона.
   - `package`: `cargo cyclonedx` (SBOM движка Oxid), `package-release.py`, `SHA256SUMS`, `actions/attest-build-provenance` (SLSA provenance, Sigstore OIDC).
   - `publish`: `gh release create "$TAG" dist/* --verify-tag --title "RustCoat $TAG" --generate-notes`; при повторном запуске — `gh release upload --clobber`. Затем `gh release view` проверяет состав ассетов.
   - `publish-cws` (опционально): запускается только если заданы repository variables `CWS_PUBLISHER_ID` и `CWS_EXTENSION_ID`.

Ассеты релиза: `rustcoat-v<version>-chrome.zip`, `rustcoat-v<version>-sbom.cdx.json`, `SHA256SUMS`.

### Настройка Chrome Web Store (опционально)

Repository → Settings → Variables: `CWS_PUBLISHER_ID`, `CWS_EXTENSION_ID`, `CWS_PUBLISH=true` (если нужно автоматически отправлять на ревью; иначе только загрузка). Secrets (лучше в environment `chrome-web-store`, который запрашивает workflow): `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN` (OAuth scope `https://www.googleapis.com/auth/chromewebstore`). Требования из документации Chrome: 2FA у Google-аккаунта; API не создаёт новый item — первая версия и листинг оформляются в Developer Dashboard; `upload` падает, если версия в `manifest.json` не выше загруженной.

### Права и безопасность workflow

- В каждом workflow `permissions: {}` на верхнем уровне, права выдаются только job'ам, которым они нужны (`contents: read`; `contents: write` — только `publish`; `id-token: write`/`attestations: write`/`artifact-metadata: write` — только `package`; `security-events: write`/`actions: read` — только CodeQL). Обоснование в комментариях к каждой строке.
- Все сторонние actions прибиты к полному 40-символьному SHA с комментарием версии (проверено: `git ls-remote` по тегам официальных репозиториев + `action.yml` по этому SHA отвечает 200).
- `actions/checkout` везде с `persist-credentials: false`.
- Тулчейн Rust ставится `rustup` (есть на runner'ах) с пином `1.100.1`, а не отдельным action'ом; в release-сборке нет кэша cargo (чистая сборка, нет cache-poisoning), у `setup-node` отключён `package-manager-cache`.
- gitleaks-action: `GITLEAKS_LICENSE` нужен только организациям; репозиторий личный (`necrustulum`), поэтому ключ не требуется (README gitleaks-action). Комментарии в PR и загрузка SARIF-артефакта отключены (`GITLEAKS_ENABLE_COMMENTS=false`, `GITLEAKS_ENABLE_UPLOAD_ARTIFACT=false`), чтобы хватало `contents: read`.
- `zizmor --pedantic --format=github .` падает на любом finding (exit 11–14) и аннотирует строки; с `GH_TOKEN` включаются online-аудиты (impostor-commit, known-vulnerable-actions).
- CodeQL: `rust` идёт в `build-mode: none` (официально поддержано для Rust, нужны только `rustup`/`cargo` на runner'е), `javascript-typescript` и `actions` — тоже `none`.
- `dependency-review-action` на PR: `fail-on-severity: low`, `fail-on-scopes: runtime, development, unknown`, allow-licenses совпадает с `deny.toml` (12 SPDX-идентификаторов).
- Инструменты ставятся через `taiki-e/install-action` с `fallback: none` (только проверенные манифесты релизов, checksum/attestation-верификация включена по умолчанию): `cargo-audit@0.23.0`, `cargo-deny@0.22.3`, `wasm-bindgen@0.2.130` (CLI обязан совпадать с крейтом `wasm-bindgen` из `Cargo.lock`), `cargo-cyclonedx@0.5.10`, `zizmor@1.33.1`. actionlint 1.7.12 и OSV-Scanner 2.8.0 скачиваются с sha256-проверкой (`8aca8d…` и `8ef2f864…`). OSV-Scanner ставится отдельным шагом: `taiki-e/install-action@v2.91.3` падает с `osv-scanner is supported but version 2.8.0 for 'x86_64_linux' is not supported` (видно в CI run); официальная инструкция OSV — prebuilt-бинарник с релиза (`osv-scanner_linux_amd64`) и `osv-scanner_SHA256SUMS`, sha256 `8ef2f8645e489d8801cfa658c6e7baca2a51e8972170a09e80bedd4ccb768494` (локально скачанный linux_amd64 62 714 016 Б дал тот же хэш; windows_amd64 — `ab2fb619…`, тоже совпал).

## Локальная проверка (выполнено на этом хосте)

- `node test/<14 файлов>.mjs` — все `rc=0`: `VALIDATION OK`, `LISTS TESTS OK (22)`, `PROC TESTS OK (62)`, `COSMETIC_CACHE (15)`, `USER_RULES (26)`, `BUILTIN_RULES (14)`, `DNR_LIVE (68)`, `DNR_DELTA (28)`, `UBO_DEFAULTS (30)`, `SCRIPTLETS (57)`, `SCRIPTLETS_STATIC (16)`, `QUORUM (22)`, `SIGNED_MANIFEST (11)`, `SMOKE OK`.
- `node --check` по 36 файлам (`extension/*.js`, `extension/redirect/*.js`, `tools/*.mjs`, `test/*.mjs`) — 0 ошибок.
- `cargo fmt --all --check` — rc 0.
- `cargo clippy --locked --workspace --all-targets -- -D warnings` — rc 0 (0 предупреждений).
- `cargo test --locked --workspace` — rc 0 (dnr-builder 15 passed, oxid 0 tests).
- `cargo deny check` (cargo-deny 0.22.3, `deny.toml`) — `advisories ok, bans ok, licenses ok, sources ok`, rc 0.
- `cargo-audit audit --deny warnings` (0.23.0, база RustSec 1659 записей, 133 зависимости) — rc 0.
- `osv-scanner scan source --lockfile Cargo.lock` (2.8.0) — `No issues found`, rc 0.
- `gitleaks git` (8.30.1, 24 коммита) — `no leaks found`, rc 0.
- `actionlint` 1.7.12 — rc 0; `zizmor --pedantic --no-config .` 1.33.1 (offline) — `No findings to report. Good job!`, rc 0; обычный persona — тоже 0.
- `scripts/check-release-tag.sh`: `v0.7.22` → OK; `v0.7.21` → ошибка несовпадения; `0.7.22` → ошибка; режим `GITHUB_REF_NAME=v0.7.22` → OK.
- `scripts/package-release.py --version 0.7.22`: два прогона дали одинаковый sha256 `7646a564…c844` (4 757 368 Б, 57 файлов), `manifest.json` в корне, `_metadata/` и `*.j_` отсутствуют, `LICENSE` и `LICENSE-MPL-2.0` присутствуют.
- `bash -n scripts/check-release-tag.sh scripts/publish-cws.sh` — синтаксис OK; `publish-cws.sh` без env падает с внятным сообщением до сетевых вызовов.
- `cargo cyclonedx --format json --manifest-path engine/Cargo.toml --override-filename rustcoat-sbom` — создаёт `engine/rustcoat-sbom.json` (CycloneDX 1.3, 103 КБ на момент проверки).
- `rustup toolchain install 1.100.1 --profile minimal --no-self-update --component rustfmt,clippy --target wasm32-unknown-unknown` — команда из workflow проверена локально, rc 0.

Границы проверки (честно): на момент написания этого раздела workflow на GitHub не запускались; позже релиз `v0.7.22` прошёл полностью (verify/package/GitHub Release — success, опубликованы ZIP, SBOM, `SHA256SUMS`), затем `v0.7.23` — аналогично. Локальные теги `v0.7.10`–`v0.7.12` — старые; актуальные релизы начинаются с `v0.7.22`. Расширение сейчас `0.7.23` в `extension/manifest.json`; workflow отклонит тег, не равный `v<manifest.version>`.

## Источники (официальные, получены в этой сессии)

- GitHub Actions: синтаксис workflow и `permissions` — https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax ; события `push tags`/`release` — https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows ; artifact attestations (`id-token: write`, `attestations: write`, `attest@v4`) — https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/use-artifact-attestations ; `actions/attest-build-provenance` README (v4.2.2, `artifact-metadata: write`) — https://github.com/actions/attest-build-provenance .
- wasm-bindgen CLI/установка — https://wasm-bindgen.github.io/wasm-bindgen/reference/cli.html ; необходимость совпадения версий CLI и крейта — https://github.com/wasm-bindgen/wasm-bindgen/issues/1587 .
- RustSec `cargo audit` (в т.ч. `--deny warnings`, `--file`) — https://github.com/rustsec/rustsec/blob/main/cargo-audit/README.md .
- cargo-deny: конфиг `deny.toml` (`graph.targets`, `bans.skip`, `licenses.allow/exceptions`, `sources`) — https://embarkstudios.github.io/cargo-deny/checks/cfg.html ; advisories (`yanked`, `unmaintained`, `unsound`, `patched`, поля удалены в 0.22) — https://raw.githubusercontent.com/EmbarkStudios/cargo-deny/main/docs/src/checks/advisories/cfg.md ; релиз 0.22.3 — https://github.com/EmbarkStudios/cargo-deny/releases/tag/0.22.3 .
- OSV-Scanner (GitHub Action / usage `scan source -L`, `fail-on-vuln`; установка — prebuilt binary с релиза + `SHA256SUMS`) — https://google.github.io/osv-scanner/installation , https://google.github.io/osv-scanner/github-action/ , https://raw.githubusercontent.com/google/osv-scanner/main/docs/usage.md , https://github.com/google/osv-scanner/releases/tag/v2.8.0 .
- zizmor (personas, exit codes 11–14, форматы, online-режим, конфиг) — https://docs.zizmor.sh/usage/ , https://raw.githubusercontent.com/zizmorcore/zizmor/main/docs/configuration.md , https://raw.githubusercontent.com/zizmorcore/zizmor/main/docs/integrations.md , https://raw.githubusercontent.com/zizmorcore/zizmor/main/docs/audits.md ; релиз v1.33.1.
- actionlint (checks, install) — https://github.com/rhysd/actionlint ; релиз v1.7.12 и checksums.
- gitleaks / gitleaks-action (личный аккаунт без лицензии, env-переменные) — https://github.com/gitleaks/gitleaks , https://raw.githubusercontent.com/gitleaks/gitleaks-action/master/README.md .
- actions/dependency-review-action v5.0.1 (inputs `fail-on-severity`, `fail-on-scopes`, `allow-licenses`) — https://raw.githubusercontent.com/actions/dependency-review-action/main/README.md .
- CodeQL: поддерживаемые языки (Rust, JS/TS, Actions) — https://docs.github.com/en/code-security/concepts/code-scanning/codeql/codeql-code-scanning ; `build-mode: none` для Rust — https://docs.github.com/en/code-security/reference/code-scanning/codeql/build-options-for-compiled-languages .
- CycloneDX: `cargo cyclonedx` (флаги `--format`, `--manifest-path`, `--override-filename`) — https://raw.githubusercontent.com/CycloneDX/cyclonedx-rust-cargo/main/cargo-cyclonedx/README.md .
- Chrome Web Store API: OAuth/refresh token, upload/publish workflow и замечание про `/upload` URI — https://developer.chrome.com/docs/webstore/using-api ; v2 endpoints (upload/fetchStatus/publish) — https://developer.chrome.com/blog/cws-api-v2 ; правила версии манифеста — https://developer.chrome.com/docs/extensions/reference/manifest/version .
- Модель Dependabot `cooldown` — https://docs.github.com/en/code-security/dependabot/working-with-dependabot/dependabot-options-reference#cooldown- .
- taiki-e/install-action (список инструментов, пины, checksum/attestation, `fallback: none`) — https://raw.githubusercontent.com/taiki-e/install-action/main/README.md , https://raw.githubusercontent.com/taiki-e/install-action/main/TOOLS.md .
