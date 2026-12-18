<p align="center">
  <img src="extension/icons/icon128.png" width="112" height="112" alt="Иконка RustCoat">
</p>

<h1 align="center">RustCoat</h1>

<p align="center">
  Блокировщик рекламы для Chromium-браузеров (Chrome, Yandex Browser, Edge) на Manifest V3:<br>
  сетевые правила в declarativeNetRequest, косметика и процедурные фильтры — через движок <b>Oxid</b> (Rust → WebAssembly, на базе Brave adblock-rust).
</p>

<p align="center">
  <a href="https://github.com/necrustulum/rustcoat/actions/workflows/ci.yml"><img src="https://github.com/necrustulum/rustcoat/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI status"></a>
  <a href="https://github.com/necrustulum/rustcoat/actions/workflows/security.yml"><img src="https://github.com/necrustulum/rustcoat/actions/workflows/security.yml/badge.svg?branch=main" alt="Security status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue?style=flat-square" alt="License: GPL-3.0-or-later"></a>
  <a href="extension/manifest.json"><img src="https://img.shields.io/badge/manifest-v3-2ea44f?style=flat-square" alt="Manifest V3"></a>
  <a href="extension/manifest.json"><img src="https://img.shields.io/badge/version-0.7.24-blue?style=flat-square" alt="Version 0.7.24"></a>
  <a href="engine/Cargo.toml"><img src="https://img.shields.io/badge/engine-adblock--rust_0.13.7_MPL--2.0-lightgrey?style=flat-square" alt="Engine: adblock-rust 0.13.7, MPL-2.0"></a>
  <a href="docs/ci-cd.md"><img src="https://img.shields.io/badge/Rust-1.100.1-orange?style=flat-square&logo=rust&logoColor=white" alt="Rust 1.100.1"></a>
</p>

**RustCoat** — MV3-расширение, которое блокирует рекламу и трекеры в Chromium-браузерах и скрывает рекламные элементы на страницах. Название **Oxid** носит wasm-движок (`engine/`): обёртка над крейтом Brave [`adblock`](https://crates.io/crates/adblock) 0.13.7 (MPL-2.0).

## Скриншоты

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/hero-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/hero-light.png">
    <img src="docs/assets/screenshots/hero-light.png" alt="Скриншот: страница Яндекс Погоды с открытым попапом RustCoat — статус «Активен», тумблеры защиты, 313 149 правил DNR">
  </picture>
  <br>
  <sub>Попап RustCoat на Яндекс Погоде: защита активна, 313 149 правил DNR, скрытые элементы для yandex.ru</sub>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/panels-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/panels-light.png">
    <img src="docs/assets/screenshots/panels-light.png" width="880" alt="Скриншот: попап RustCoat и панель пикера «Скрыть элемент» с кнопками «Скрыть навсегда» и «Скрыть на 1 час»">
  </picture>
  <br>
  <sub>Попап и пикер элемента: «Скрыть навсегда» / «Скрыть на 1 час» и правила сайта</sub>
</p>

## Возможности

- **Сетевая блокировка** — 13 статических DNR-рулсетов (`extension/rules/dnr-0..12.json`), 313 149 правил: EasyList, EasyPrivacy, uBlock Origin / uAssets (Ads, Badware, Privacy, Quick fixes, Unbreak), AdGuard Russian, HaGeZi (LIGHT и TIF mini), Peter Lowe's, Spam404, NoCoin. Плюс live-слой dynamic DNR (uBlock Badware/Privacy, NoCoin) с обновлением по TTL.
- **Косметика** — Oxid (adblock-rust, `RuleTypes::CosmeticOnly`) в service worker: скрытие элементов, generic class/id-селекторы, `insertCSS` через `chrome.scripting`.
- **Процедурные фильтры и scriptlets** — `:has-text`, `:upward`, `:xpath`, `:has`, `matches-path`, `style`/`remove-attr`/`remove-class`; статический MAIN-world бандл scriptlets (`extension/scriptlets_static.js`) и fallback через `executeScript`.
- **Пикер элементов** — выбор элемента на странице, постоянное/временное (1 ч) правило скрытия, подсветка с адаптивной Liquid Lens.
- **Попап** — статус движка, тумблеры сетевой/косметической блокировки, allowlist на сайт, счётчики правил и заблокированного, диагностические логи, локализация ru/en.
- **Защита от подмены списков** — fail-closed anomaly gate (скачок размера >50 %), кворум зеркал uAssets, подтверждение подозрительных обновлений; статические DNR-рулсеты неизменяемы в пределах релиза, новые хосты добавляются dynamic-слоем delta DNR.
- **Без remote code** — весь JS/WASM в пакете, селекторы санитизируются, CSP `script-src 'self' 'wasm-unsafe-eval'`.

## Установка

### Из GitHub Releases

Релизные сборки публикуются в [Releases](https://github.com/necrustulum/rustcoat/releases) по тегу `v<version>` (workflow [`.github/workflows/release.yml`](.github/workflows/release.yml)): ZIP расширения, CycloneDX SBOM, `SHA256SUMS` и build provenance attestation. Если релиза ещё нет — соберите локально (ниже).

### Сборка из исходников

Нужны: **Rust 1.100.1** с целью `wasm32-unknown-unknown`, **wasm-bindgen-cli 0.2.130** (версия обязана совпадать с крейтом `wasm-bindgen` из `Cargo.lock`), **Node.js ≥ 20** и bash. `build.sh` обращается к сети за списками фильтров.

```bash
git clone https://github.com/necrustulum/rustcoat.git
cd rustcoat

rustup toolchain install 1.100.1 --profile minimal \
  --component rustfmt,clippy --target wasm32-unknown-unknown
rustup default 1.100.1
cargo install wasm-bindgen-cli --version 0.2.130 --locked

./build.sh
```

`build.sh` собирает wasm-движок в `extension/pkg/`, генерирует `extension/scriptlets_static.js` и DNR-рулсеты `extension/rules/*.json`, затем прогоняет валидатор и все node-тесты.

### Загрузка распакованного расширения

1. Chrome/Chromium: `chrome://extensions` → включить **Режим разработчика** → **Загрузить распакованное расширение** → выбрать папку `extension/`.
2. Yandex Browser: `yandex://extensions` → **Режим разработчика** → **Загрузить распакованное расширение** → `extension/`.
3. Открыть попап расширения: статус «Активен», тумблеры «Сетевая блокировка» / «Косметические фильтры».

<details>
<summary>Разрешения из manifest.json</summary>

| Разрешение | Зачем |
|---|---|
| `declarativeNetRequest` | статические и динамические сетевые правила |
| `storage`, `unlimitedStorage` | настройки, allowlist, кэш списков и движка, диагностика |
| `scripting` | `insertCSS`, регистрация scriptlet-бандла, пикер |
| `alarms` | периодическое обновление списков и live DNR |
| `activeTab` | `getMatchedRules` для текущей вкладки, инъекция пикера |
| `webRequest` | read-only наблюдение `main_frame` (URL для страницы блокировки) |
| `host_permissions: <all_urls>` | работа фильтров на всех сайтах |

CSP: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; base-uri 'none'; frame-ancestors 'none'`.

</details>

## Архитектура

MV3 запрещает блокирующий `webRequest.onBeforeRequest`, поэтому фильтрация разделена на слои:

| Слой | Механизм | Код |
|---|---|---|
| Статическая сетевая блокировка | `declarativeNetRequest` static rulesets (`dnr-0..12`) | `tools/dnr-builder` (Rust CLI: ABP/uBO-списки → DNR на этапе сборки) |
| Live-сетевая блокировка | dynamic DNR (Badware/Privacy/NoCoin) + delta DNR для новых хостов | `extension/dnr_live.js`, `extension/dnr_delta.js`, `extension/sw.js` |
| Косметика | Oxid (`adblock-rust` → WASM) + `chrome.scripting.insertCSS` | `engine/` (`oxid`), `extension/sw.js`, `extension/content.js` |
| Процедурные правила | DOM API по `procedural_actions` движка | `extension/proc_lib.js`, `extension/content.js` |
| Scriptlets | статический MAIN-world бандл + fallback `executeScript` | `extension/scriptlet_runner.js`, `tools/build-scriptlets.mjs` |
| Пикер | Shadow DOM оверлей + правила `userHide` | `extension/picker.js`, `extension/sw.js` |

```text
engine/                    Oxid: wasm-bindgen обёртка над adblock 0.13.7 (Rust → WASM)
tools/dnr-builder/         ABP/uBO-списки → статические DNR-рулсеты
tools/build-scriptlets.mjs генерация extension/scriptlets_static.js (пины коммитов uAssets)
extension/                 готовое MV3-расширение (manifest.json, sw.js, content.js, popup.*, picker.js, rules/, pkg/)
test/                      node-тесты (14 файлов: validate-extension, lists, proc, dnr_*, scriptlets*, smoke, …)
test/e2e/bench.mjs         E2E-стенд в реальном Chromium через CDP
scripts/                   gate.sh, check-release-tag.sh, package-release.py, publish-cws.sh
docs/                      ci-cd.md, DEVLOG.md (инженерный журнал и провенанс), repos-review.md
.github/workflows/         ci.yml, security.yml, release.yml; dependabot.yml
deny.toml                  политика cargo-deny (advisories/bans/licenses/sources)
```

## Разработка и тесты

```bash
# быстрые проверки без пересборки списков
node test/validate-extension.mjs
node test/smoke.mjs

# Rust-гейты
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace

# локальный гейт: fmt/clippy/tests + все node-тесты + cargo audit/deny (если установлены)
bash scripts/gate.sh
```

Что проверяет CI (workflow [`ci.yml`](.github/workflows/ci.yml)): `cargo fmt --check`, clippy host и wasm с `-D warnings`, `cargo test --workspace`, `node --check`, полный `build.sh` (wasm → `extension/pkg`, рулсеты, scriptlets, 14 node-тестов включая `validate-extension.mjs` и `smoke.mjs`).

E2E-стенд (нужен Chromium/Chrome for Testing):

```bash
node test/e2e/bench.mjs --chrome <путь> [--headed] [--seed-dir <dir>] [--json report.json]
```

## Безопасность и цепочка поставок

Workflow [`security.yml`](.github/workflows/security.yml) запускается на push/PR и по расписанию:

- **gitleaks** — скан секретов по всей истории; **cargo audit** — RustSec-база; **cargo deny** — `deny.toml` (advisories/yanked/unmaintained/unsound, дубликаты и wildcard-версии, allow-list SPDX-лицензий, только crates.io); **OSV-Scanner** по `Cargo.lock`.
- **CodeQL** для `actions`, `javascript-typescript`, `rust`; **dependency-review** на PR; **actionlint + zizmor --pedantic** для workflow-файлов.
- Все actions закреплены на полный commit SHA, `permissions: {}` + права по job'ам, `persist-credentials: false`, Dependabot с cooldown 7 дней.

Подробности, источники и настройка секретов — в [docs/ci-cd.md](docs/ci-cd.md).

## Релизы

1. Поднять `version` в [`extension/manifest.json`](extension/manifest.json) (сейчас `0.7.24`) и закоммитить.
2. Поставить тег ровно `v<version>` и запушить:

   ```bash
   git tag v0.7.24
   git push origin v0.7.24
   ```

Workflow [`release.yml`](.github/workflows/release.yml) на `push tags: v*` проверяет совпадение тега с manifest, прогоняет QA/security-гейты и `build.sh`, собирает детерминированный `rustcoat-v<version>-chrome.zip`, CycloneDX SBOM и `SHA256SUMS`, подписывает provenance attestation и создаёт GitHub Release. Опционально публикует в Chrome Web Store (API v2) при заданных `CWS_PUBLISHER_ID` / `CWS_EXTENSION_ID` и секретах OAuth.

## Документация

- [docs/ci-cd.md](docs/ci-cd.md) — CI/CD, security-гейты, релизный процесс, настройка Chrome Web Store, официальные источники.
- [docs/DEVLOG.md](docs/DEVLOG.md) — подробный инженерный журнал версий, замеры и провенанс решений (перенесён из прежнего README).
- [docs/repos-review.md](docs/repos-review.md) — обзор репозитория.
- [extension/_locales](extension/_locales) — локализация (en, ru).

## Лицензия и атрибуция

- Проект: **GPL-3.0-or-later** — см. [LICENSE](LICENSE).
- Движок `engine/` (Oxid) и `adblock-rust`: **MPL-2.0** — см. [engine/LICENSE](engine/LICENSE); используется крейт Brave [`adblock`](https://crates.io/crates/adblock) 0.13.7.
- Списки фильтров принадлежат их авторам (EasyList, uBlock Origin / uAssets, AdGuard, HaGeZi, Peter Lowe, Spam404, NoCoin) и распространяются под их лицензиями.
- Проект не аффилирован с Brave, uBlock Origin, AdGuard или Яндексом.
