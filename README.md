# RustCoat — MV3-расширение с движком Oxid (Rust → WASM, на базе Brave adblock-rust)

Расширение для Chromium-браузеров с Manifest V3 (проверено: Яндекс Браузер 26.10.3.836 = Chromium 152, с 26.8.0 в Яндексе остался только MV3 — MV2 отключён).

Названия: **RustCoat** — само расширение (`extension/`, в манифесте `name`/`default_title`, UI попапа, пикер, страница блокировки); **Oxid** — wasm-движок (`engine/`, крейт/пакет `oxid`, артефакты `extension/pkg/oxid.js` + `oxid_bg.wasm`, `engine/pkg-node/oxid.js`). Oxid — обёртка над крейтом Brave `adblock` (adblock-rust 0.13.7, MPL-2.0), атрибуция движка сохранена в лицензионных строках и описании манифеста.

## Архитектура

MV3 запрещает блокирующий `webRequest.onBeforeRequest`, поэтому фильтрация разделена на два слоя:

| Слой | Механизм | Кто делает |
|---|---|---|
| Сетевые правила | `declarativeNetRequest`, статические рулсеты `extension/rules/*.json` | `tools/dnr-builder` (Rust) конвертирует ABP/uBO-списки в DNR на этапе сборки |
| Косметика (скрытие элементов, generic class/id) | Oxid — `adblock-rust` (WASM) в service worker + `chrome.scripting.insertCSS` | `engine/` (Rust → wasm-bindgen) |

Движок adblock-rust в рантайме MV3 сетевые запросы блокировать не может (DNR — декларативный), поэтому он отвечает за косметику и парсинг списков, а сетевую блокировку несут DNR-рулсеты, сгенерированные из тех же списков.

## Состав

```
Cargo.toml                     workspace: engine + tools/dnr-builder
engine/                        Oxid (`oxid`): wasm-bindgen обёртка над крейтом adblock 0.13.7
  src/lib.rs                   Engine::from_rules / check / check_json / url_cosmetic_resources /
                               hidden_class_id_selectors / serialize / deserialize
  pkg-node/                    сборка --target nodejs для smoke-тестов
tools/dnr-builder/src/main.rs  Rust CLI: ABP/uBO-список -> DNR-рулсеты (парсер, маппинг опций, дедуп, чанки)
extension/                     готовое MV3-расширение (загружать распакованным)
  manifest.json                MV3 v0.4.0, service_worker (module), rule_resources dnr-0..dnr-7
  sw.js                        движок + косметика + рулсеты + allowlist (session allowAllRequests) + userHide
  content.js                   сбор классов/ids -> generic-селекторы (все фреймы)
  popup.*                      UI (macOS-стиль, light/dark, prefers-reduced-motion)
  picker.js                    элемент-пикер (внедряется по кнопке, click -> селектор -> скрытие)
  blocked.html/blocked.js      страница блокировки для $document-правил («Назад» / «Перейти всё равно»)
  redirect/                    noop-ресурсы для $redirect (noop.js/txt/json/html/css, 1x1.gif)
  pkg/                         wasm-bindgen web-сборка движка (Oxid: oxid.js + oxid_bg.wasm)
  icons/                       иконки расширения 16/32/48/128 (щит: патина → ржавчина; RGBA, прозрачный фон), объявлены в manifest.icons и action.default_icon
  i18n.js                      хелпер над chrome.i18n для страниц расширения (t(), data-i18n)
  _locales/en|ru/messages.json локализация UI (en — default_locale, ru) — попап, пикер, страница блокировки, имя/описание
  rules/                       dnr-*.json + rule_resources.json + stats.json
test/smoke.mjs                 node smoke-тест движка на реальных EasyList+EasyPrivacy
test/validate-extension.mjs    валидация манифеста/рулсетов (структура и ограничения DNR)
build.sh                       полная пересборка + тесты
```

## Списки фильтров (DNR)

- EasyList — https://easylist.to/easylist/easylist.txt
- EasyPrivacy — https://easylist.to/easylist/easyprivacy.txt
- AdGuard Russian filter — https://filters.adtidy.org/extension/ublock/filters/1.txt
- uBlock filters — https://ublockorigin.github.io/uAssets/filters/filters.txt
- HaGeZi Multi LIGHT (adblock) — https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/light.txt
- uBlock filters – Badware risks — https://ublockorigin.github.io/uAssets/filters/badware.txt
- uBlock filters – Privacy — https://ublockorigin.github.io/uAssets/filters/privacy.txt
- uBlock filters – Quick fixes — https://ublockorigin.github.io/uAssets/filters/quick-fixes.txt
- uBlock filters – Unbreak — https://ublockorigin.github.io/uAssets/filters/unbreak.txt
- Peter Lowe's Ad and tracking server list — https://pgl.yoyo.org/adservers/
- Spam404 main blacklist (scam/malware) — https://raw.githubusercontent.com/Spam404/lists/master/main-blacklist.txt
- NoCoin cryptominer list — https://raw.githubusercontent.com/hoshsadiq/adblock-nocoin-list/master/nocoin.txt
- HaGeZi Threat Intelligence Feeds mini (adblock) — https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/tif.mini.txt

По результатам сборки (v0.4.2): 313 201 уникальное DNR-правило в 13 рулсетах по ≤25 000 (regex 147, redirect 3 616, $csp modifyHeaders 21; лимит DNR — 330 000 static-правил на расширение; запас ~16.8k). Косметический движок собирается из 8 списков; HaGeZi light/TIF mini, Peter Lowe's, Spam404, NoCoin — domain/security-блоклисты, идут только в DNR. Malware-класс: uBlock Badware + HaGeZi TIF mini + Spam404 + NoCoin (криптомайнеры); $csp-правила (modifyHeaders append Content-Security-Policy) добавлены — 21 правило (AdGuard/списки: script-src 'none', sandbox, worker-src 'none'). URLhaus (malware-filter, 24 МБ → 266k правил) и Phishing Army (151k) не влезли в бюджет 330k; AdGuard Tracking Prot. 3.txt 19 МБ — дубль EasyPrivacy.

Конвертация (dnr-builder v0.4.0): urlFilter-паттерны, `@@`-исключения (priority 3), `$important` (4), `$redirect=noop*` → локальные noop-ресурсы (2), `$document` block-правила → redirect на `/blocked.html` (2), `/regex/` → `regexFilter` (RE2-подмножество, не более 1000, ASCII), `$third-party`/`$~third-party`/`$first-party` → `domainType`, `$domain=`/`$from=`, типы ресурсов, `$match-case`, hosts-формат, safe-rules отсев коротких неякорных generic-паттернов. Пропускаются честно: `$removeparam` (DNR не умеет переписывать URL), `$csp` (DNR не инжектит CSP; редкие 23 правила в списках), `$redirect-rule`, `$popup`, `$badfilter`, regex с lookaround/обратными ссылками.

## Что нового в v0.4.0

- Тумблер «Отключить на этом сайте» (per-site allowlist: session-правила `allowAllRequests`, сохраняется в storage; восстанавливается на `onStartup`; косметика и generic-hide для сайта отключаются).
- Счётчик «заблокировано тут» в popup: `declarativeNetRequest.getMatchedRules({tabId})` через `activeTab` + бейдж-счётчик (`setExtensionActionOptions({displayActionCountAsBadgeText:true})`) без лишних permissions.
- Элемент-пикер: кнопка «Выбрать» → `scripting.executeScript({files:['picker.js']})`, hover-подсветка, клик → CSS-селектор → правило скрытия для хоста (storage `userHide`) + мгновенный insertCSS.
- Страница блокировки для `$document`-правил: `blocked.html` (Назад / Перейти всё равно → сайт в allowlist). Оригинальный URL определяется через read-only `webRequest.onBeforeRequest` (без blocking).
- Разрешения: + `activeTab` и `webRequest` (только наблюдение main_frame).

## Установка в Яндекс Браузер (Windows)

1. `yandex://extensions` (или Меню → Дополнения) → включить «Режим разработчика».
2. «Загрузить распакованное расширение» → выбрать папку `extension/` (скопируйте её на Windows-диск, напр. `C:\Users\Public\adblock-rust-extension\extension`).
3. Открыть popup: статус «Активен», тумблеры «Сетевая блокировка» / «Косметические фильтры».

Примечание: локально загруженные расширения Яндекс может помечать как потенциально небезопасные (см. их доки по корпоративной установке — `ExtensionSettings` / `ExtensionInstallForcelist`).

## Сборка

Нужны: rustup с `wasm32-unknown-unknown`, `wasm-bindgen-cli` 0.2.130, node ≥ 20.

```
./build.sh
```

## Безопасность (v0.4.1): вредоносный код не внедряется

- Нет remote code: весь JS/WASM в пакете; списки — данные. Ни eval, ни new Function, ни WebSocket/XHR/sendBeacon; единственные fetch — 6 HTTPS-URL списков + локальный stats.json. CSP для extension_pages задан явно: `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; base-uri 'none'; frame-ancestors 'none'`.
- DNR-правила из списков ограничены действиями block/allow/redirect, причём redirect только на локальные файлы из фиксированного whitelist (`/blocked.html`, `/redirect/<noop-файл>`); валидатор проверяет это по каждому правилу и блокирует правила с иными action-типами.
- Косметические селекторы санитизируются перед insertCSS (extension/sanitize.js): Unicode-whitelist символов, длина ≤1000, запрет `{}` `;` `@` `\` `/` `,`, `url(`, `javascript:`, `expression(` — селектор из списка не может «выйти» из правила и внедрить CSS/URL-эксфильтрацию; то же для элемент-пикера (валидация в SW).
- WASM-модуль: импорты только из собственного wasm-bindgen glue (нет сетевых/WASI импортов).
- Валидатор тестирует санитайзер (6 good / 11 bad селекторов) и структурные ограничения DNR.

## Надёжность и extended CSS (v0.4.3)

- Падение загрузки списков не ломает расширение: `extension/lists.js` (`refreshLists`) — при ошибке fetch/HTML-ответе используется кэшированная копия (TTL 24ч), список без кэша пропускается, остальные работают; ошибка записи кэша в storage (квота) не роняет сборку движка; если списков нет вообще — движок не строится, косметика молча отключается, network DNR (статические рулсеты) продолжает работать. 22 теста в `test/lists.test.mjs`.
- Extended CSS (пункт e1): `procedural_actions` движка (`:has-text`, `:upward`, `:xpath`, `:has`, `remove-attr`, `remove-class`, `style`) применяются контент-скриптом через DOM API (`extension/proc_lib.js` + `content.js`), аргументы — данные: селектор через Unicode-whitelist, style — только whitelist свойств и значений без `url()`/`expression()`/комментариев, xpath ≤512, upward 1..16; `matches-path` (uBO `:matches-path`: plain text или `/regex/flags`, проверяется по `location.pathname + location.search`) поддержан; неподдерживаемые шаги (`matches-css`, `matches-attr`, ...) отбрасываются. 58 тестов в `test/proc.test.mjs`; SW шлёт правила на `loading` и повторяет на `complete`. Быстрый путь против мигания после F5: SW сохраняет последний набор hide-селекторов по хосту в `chrome.storage.local` (`cosmeticCacheV1`, `extension/cosmetic_cache.js`, 12 тестов в `test/cosmetic_cache.test.mjs`), `content.js` на `document_start` читает его и сам вставляет `<style data-abrs-cache>` до первой отрисовки, не дожидаясь пробуждения SW и десериализации движка (проверено в Chrome for Testing 158 с распакованным расширением на `yandex.ru/pogoda/ru`: после F5 слоты скрыты уже на `readyState=loading`).

## Автообновление сети (v0.5.0, пункт u1)

- Статические 13 рулсетов (313 201 правило) остаются базовым слоем и обновляются при пересборке/обновлении расширения.
- Живой слой (v0.5.2): `chrome.alarms` (alert `dnrLive`, период 360 мин, delay 1 мин, listener синхронно на верхнем уровне SW) + install/startup/ручной «reload» тянет 3 активных списка (uBlock Badware, uBlock Privacy, NoCoin — последний коммит 2026-09), конвертит `extension/dnr_live.js` в dynamic DNR и заменяет набор через `updateDynamicRules`: удаляются только live-правила id 1..29 999 (future user/$tag: id ≥ 30 000), добавление чанками по 4000. Маппинг: hostname или IPv4-литерал → `urlFilter:'||host^'`; IDN-хосты → punycode через `new URL` (UTS46); опции: $third-party/3p → `domainType:'thirdParty'`, $~third-party/1p → `firstParty`, $important → `priority:3`, $match-case → `isUrlFilterCaseSensitive:true`, $doc/$document → `resourceTypes:['main_frame']` ТОЛЬКО (по uBO wiki document = main frame; sub-frames — $frame/$subdocument → `['sub_frame']`), $all → все типы, типовые $script/$image/$xhr/... → соответствующие resourceTypes; прочие опции ($domain, $redirect, $removeparam, $popup, $ipaddress, $to, …) → правило пропускается. main_frame-правила ($doc, $all) НЕ блокируются голым `block`, а деградируют в `redirect` на локальную `/blocked.html` (страница блокировки вместо ERR_BLOCKED_BY_CLIENT; $all = redirect(main_frame) + block(остальные типы)); sub_frame — обычный block. $important в DNR не пробивает пользовательские исключения: session `allowAllRequests` priority 1000 перекрывает block priority 3 (осознанный дрейф от uBO-семантики). Скачивание — stream с лимитом 5 МБ и таймаутом 30 с; в meta пишутся sha256, bytes, count и флаг anomaly (10× скачок/падение count при смене хэша — журнал, не защита). Факт на сегодня: 4 479 правил (1 347 block + 3 132 redirect на main_frame), 3385 skipped. Spam404 убран из live-набора (uBO-issues#1766, из дефолтов uBO выпилен в 2021; в репозитории коммиты всё же есть до 2025-09) — в статическом слое остаётся. Сбой скачивания → прежние dynamic-правила не трогаются, ошибка в `dnrLiveV1.error` (видно в getState). Allowlist: session `allowAllRequests` priority 1000 перекрывает dynamic-правила priority 1..3 — сайт из allowlist выходит и из-под live-блокировок (осознанно). Ограничение: dynamic-слой только добавляет блокировку; снятие домена из списка не разблокирует его в статическом слое до пересборки.

## Режим «как у uBlock Origin» (v0.5.3)

- Косметические списки теперь выбираются из `assets.json` самого uBO (`https://raw.githubusercontent.com/gorhill/uBlock/master/assets/assets.json`): берутся записи `content:"filters"` с `off !== true` (то есть включённые в uBO по умолчанию) и первым `contentURL` на HTTPS с хоста из whitelist (`ublockorigin.github.io`, `malware-filter.gitlab.io`, `curbengh.github.io`, `pgl.yoyo.org`, `easylist.to`) — подменённый assets.json не может увести движок на сторонний URL. Сегодня это 9 списков: uBlock Ads/Badware/Privacy/Unbreak/Quick fixes, EasyList, EasyPrivacy, Online Malicious URL Blocklist (URLhaus AGH-online), Peter Lowe's; сверху всегда добавляется AdGuard Russian. Peter Lowe's в assets.json — hosts-формат (`hostformat=hosts`): в тексте нет `||`/`##`/`! `, поэтому `looksLikeList()` отбрасывал его как «unexpected list content» (в логе вечное `1 failed: pgl.yoyo.org`) и движок не получал из него правил; `canonicalizeListUrl()` переписывает URL на `hostformat=adblockplus&showintro=0&mimetype=plaintext` (тот же хост, живая проверка: HTTP 200, 71 012 Б, `[Adblock Plus 1.1]`, `looksLikeList` true) — этот же URL использует `build.sh` для статических DNR-рулсетов. Если uBO добавит/убавит список в дефолтах или снимет `off:true` — расширение подхватит при следующем обновлении (TTL 24 ч или кнопка «Обновить»).
- Цепочка фолбэков: свежий assets.json → последний сохранённый набор (`listSourcesV1`) → встроенный `FALLBACK_LIST_SOURCES`; ошибка assets.json не ломает загрузку списков. Выбранные источники видны в `getState().lists.sources`.
- Сетевой live-слой (dynamic DNR) остаётся на фиксированных security-списках (uBlock Badware, uBlock Privacy, NoCoin) — см. выше; статический базовый слой — из build.sh.
- AdGuard: кроме 9 дефолтов uBO всегда добавляются три списка AdGuard — Russian (filters/1.txt), Base (filters/2.txt) и Popups (filters/19.txt, 1.44 МБ; секция «Anti-adblock - Yandex direct»: блоки «Money» на `yandex.*/pogoda` через `##:matches-path(/pogoda|hava/) div[class^="MainPage_topBlockWithMoney_"]` и т.п., реклама в Maps/Images/Video/поиске, промо в ленте ya.ru; приходят из списка как процедурные правила с шагом matches-path — support в `proc_lib`, никаких своих селекторов в коде нет) — все три тянутся с `filters.adtidy.org/extension/ublock/filters/` (официальный CDN AdGuard, TLS CN=filters.adtidy.org) по тому же TTL 24 ч, то есть обновляются автоматически. Метаданные AdGuard (`filters.json`, 89 фильтров) не имеют флага «включён по умолчанию»; Tracking Protection (3.txt, ~19 МБ) и Social (4.txt) не добавлены — дублируют EasyPrivacy/соц-блокировку и раздувают движок. Вариант с `raw.githubusercontent.com/AdguardTeam/FiltersRegistry/master/filters/filter_*_*/filter.txt` проверен (200, 1,08 МБ / 8,25 МБ) — это full-формат для продуктов AdGuard, не uBO-оптимизированный, поэтому оставлен официальный CDN.
- Доверие к источникам (v0.6.3/v0.6.4): uAssets GitHub Pages (`ublockorigin.github.io/uAssets/...`) канонизируется в `raw.githubusercontent.com/uBlockOrigin/uAssets/master/...` (ветка master подтверждена через GitHub API); EasyList/EasyPrivacy — через uAssets thirdparties; Peter Lowe — `pgl.yoyo.org`; URLhaus AGH — `malware-filter.gitlab.io`. TLS-сертификаты всех хостов проверены. host_permissions у нас `<all_urls>`, так что cross-origin fetch из SW на raw.githubusercontent.com разрешён (CORS там тоже есть). Build-time генератор `tools/build-scriptlets.mjs` резолвит мастер-коммиты (api.github.com/repos/.../commits/master) и качает raw-URL с SHA коммита — неизменяемый снапшот, пин записан в шапку `scriptlets_static.js` (`// pins: uBlockOrigin/uAssets@4d6a3276...`); runtime-обновления по TTL идут по master. Журнал per-refresh: getLists() пишет `listMetaV1` {ts, bytes, sha256, anomaly (3× скачок размера при смене хэша), lists} → виден в `getState().lists.meta`; для live-слоя аналогичный sha256/anomaly в `dnrLiveV1`. В модели «список = данные» это журнал, не защита: компрометация хоста может изменить только состав блокировок, но не внедрить код (селекторы — whitelist, скриптлеты — 10 наших имён, DNR — block/redirect-на-локальное/append-CSP, HTML-мусор и >12 МБ отбрасываются). Учтено: raw.githubusercontent ~5000 запросов/час на IP — при TTL 24 ч не проблема, при более частых обновлениях нужен backoff.

## Скриптлеты (v0.6.0, пункт s1)

- Из текста списков парсятся правила `домен(ы)##+js(name, args...)` (`extension/scriptlets.js`): белый список имён/алиасов, args — только данные (строка ≤300 без control chars, ≤3 аргументов), generic- и доменные правила (поддомены наследуют), исключения `#@#`, негативные/`*`/`|`-домены и неизвестные имена отбрасываются. 32 теста.
- `extension/scriptlet_runner.js` — самодостаточная функция (сериализуется `executeScript`), инъекция в MAIN world: `chrome.scripting.executeScript({func: runScriptlets, args:[batch], world:'MAIN', allFrames:true})` на `loading`; повторное применение дедуплицируется маркером на window. Реализованы: `aopr/abort-on-property-read`, `aopw/abort-on-property-write`, `set/set-constant`, `aeld/abort-element-load`, `remove-cookie`, `nowoif/no-window-open-if`, `nostif/no-setTimeout-if`, `nowebrtc`, `no-fetch-if`, `no-xhr-if` (покрывают ~70% scriptlet-правил списков; остальные имена не исполняются). eval/new Function отсутствуют; args никогда не склеиваются в код.
- include: реальный парс текущих списков ~3 000 правил (76 имён) из ~10 МБ текста — движок собирает scriptlets при buildEngine; getState().lists.scriptlets показывает число правил.
- Гибрид (v0.6.2): основной путь инъекции — статический MAIN-бандл `extension/scriptlets_static.js` (401 068 Б, 3 347 правил; генерируется `tools/build-scriptlets.mjs` из build-списков: uBlock filters/badware/privacy/quick-fixes/unbreak + AdGuard 1.txt/2.txt, раннер инлайнится, индекс generic + по доменам), регистрируется через `chrome.scripting.registerContentScripts` (id `abrs-static`, `runAt:'document_start'`, `world:'MAIN'`, `allFrames:true`, `persistAcrossSessions:true`) — браузер инъектит его сам, без пробуждения SW и без cold-start задержки; `cosmeticEnabled` снимает/ставит регистрацию, per-site allowlist → `excludeMatches` (`*://h/*`, `*://*.h/*`), пересинк на старте/onInstalled/reload/изменении storage. Рантайм-`executeScript` (с `injectImmediately`) остался fallback-ом для правил из списков, обновлённых после сборки (live-слой — доменные security-списки, scriptlet-правил там почти нет). Проверено по докам Chrome: `world`, `persistAcrossSessions` (default true), `excludeMatches` в RegisteredContentScript.
- Тайминг (v0.6.1): gating-состояние (cosmeticEnabled + allowlist) кэшируется в памяти SW и синхронизируется через storage.onChanged, поэтому путь `tabs.onUpdated(loading)` → `executeScript` проходит без storage-раундтрипов; вызов идёт с `injectImmediately: true` (Chrome 102+: инъекция «as soon as possible», документировано в developer.chrome.com/docs/extensions/reference/api/scripting; без гарантии «до загрузки страницы» — поэтому и сделан статический document_start бандл выше).
- Защита от prototype pollution: args-цепочки `a.b.c` отклоняются парсером, если сегмент `__proto__`/`prototype`/`constructor` — только у путевых скриптлетов (aopr/aopw/set-constant, args[0]); не-путевые args (например селектор aeld) не проверяются. В runner — вторая линия проверки в chainTarget. 38 тестов + 12 тестов генератора бандла.
- CSP: `$csp` из списков всегда эмитится с `operation:"append"` (никогда set/remove — ослабить политику сайта добавлением нельзя, политики пересекаются), валидатор падает при любом другом operation/header.
- Исключения скриптлетов: строки `#@#+js(...)` не содержат подстроку `##+js(` и отбрасываются явно; косметические `#@#` в scriptlet-парсер вообще не попадают.
- Лимит скачивания поднят с 5 до 12 МБ: AdGuard Base (filters/2.txt) — 6 683 826 байт, старый лимит молча отбрасывал бы его при fetch. AdGuard источники — официальный CDN AdGuard (filters.adtidy.org), контент — текст-данные.

## r1 — аудит adblock-rust (что взято / что нет)

- Используется: `Engine::from_rules` + `serialize/deserialize` (кэш в IndexedDB), `url_cosmetic_resources` → `hide_selectors`, `procedural_actions` (e1), `exceptions`, `generichide`, `hidden_class_id_selectors` (generic hide).
- Не используется осознанно: `injected_script` (движок отдаёт его только с `with_filter_resources`; заменён своим реестром scriptlets без eval), `get_csp_directives` ($csp идёт через DNR modifyHeaders из списков), `rewritten_url`/removeparam (d2 — см. ниже).

## Решения по d2 и x1

- d2 ($removeparam/$urltransform): в актуальных статических списках всего 3 правила `$removeparam` (AdGuard Russian 1, uBlock filters 2) — выигрыш нулевой против расхода regex-бюджета (147/1000 занято) и сложности redirect+regexSubstitution; отложено до момента, когда стоит подключить privacy-removeparam (214 правил).
- x1 (AdGuard Extra): первоисточник — userscript `userscripts.adtidy.org/release/adguard-extra/1.0/adguard-extra.user.js`, 923 929 байт, лицензия MIT, 1 868 строк; репозиторий AdguardTeam/AdguardExtra содержит только README (сборка не публикуется). Не встраивается: 900 КБ стороннего MAIN-world кода на каждую страницу меняет модель доверия «только наш код» и требует per-site списка; ставится отдельным расширением.

## Защита канала обновлений: fail-closed (v0.7.0, уровень 1 из TUF-подхода)

- Аномалии теперь с действием: если после refresh размер конкатенации косметических списков меняется >50% против прошлого (listMetaV1.bytes), либо число/размер live-правил меняется >30% / >50% (dnrLiveV1), новый набор НЕ применяется — остаются прежние правила/кэш, а в meta пишется `withheld:{ts,bytes,sha256|count}`, `anomaly:true`. В popup появляется блок «Безопасность» с кнопкой «Подтвердить» → сообщение `confirmUpdates` (форсированный рефетч и применение).
- Компрометация хоста в этой модели может лишь задержать новые блокировки (до подтверждения), но не подменить набор молча.
- Проверено: Ed25519 в WebCrypto — Baseline с 2025-05-29 (Chrome/Edge 137+, Firefox 129+, Safari 17+) по developer.chrome.com/docs/modern-web-guidance/guides/security/digital-signatures; уровень 4 (свой подписанный манифест minisign/Ed25519 с ключом в пакете) возможен без библиотек, но требует своего хостинга манифеста — не реализован.
- Уровень 5 (CRX-подпись стора) де-факто покрывает статическую часть: 313 201 правило DNR + scriptlets_static.js обновляются только с версией расширения.

## Исправления по ревью v0.7.0 (v0.7.1)

- fail-open в `confirmUpdates` устранён: кэш списков больше не стирается — ставится `ts:0` с сохранением `lists`, поэтому при оффлайне `refreshLists` берёт прежние кэшированные тексты (флаг force снимает только гейт аномалий).
- «outage ≠ подмена»: live-гейт аномалий работает только при `failed.length === 0`; частичный сбой помечается `partial: true` (и `failed` в listMetaV1) и показывается в popup отдельным текстом без кнопки подтверждения; секция «Безопасность» скрыта целиком, если нет ни tamper, ни outage.
- В suspicious-ветке live-слоя теперь пишется sha256 предложенного набора (`withheld.sha256`).
- `RuleTypes::CosmeticOnly` включён в wasm-обёртке (`FilterSet::add_filter_list(..., ParseOptions { rule_types: CosmeticOnly, ..default })`): сетевые правила движок не парсит (их ведёт DNR) — buildEngine 579 мс вместо 778 мс на EasyList+EasyPrivacy, serialize 5,09 МБ, косметика идентична (430 селекторов). `css-validation` уже был включён в engine/Cargo.toml.
- API-имена: JS-метод обёртки называется `Engine.from_rules(rules, debug)`, внутри он использует `FilterSet::add_filter_list` + `ParseOptions` + `EngineInternal::new_with_filter_set` (не `Engine::from_rules` из Rust API — так в README и написано).
- Уточнение к прошлому ревью: пин коммитов на билде БЫЛ реализован в v0.6.4 — `tools/build-scriptlets.mjs` (`resolvePins()` через api.github.com/repos/.../commits/master, `pinRawUrl()`), в шапке `scriptlets_static.js` записано `// pins: uBlockOrigin/uAssets@<sha>`, тесты pinRawUrl в scriptlets_static.test.mjs (16 assertions).
- Не реализовано (зафиксировано): кворум зеркал (уровень 2), подписанный Ed25519-манифест (уровень 4), интеграция brave/adblock-resources (функциональные редиректы и расширение scriptlet-реестра до ~40 имён), актуализация allow-правил для доменов, ушедших из live-списков, cargo-audit/deny/vet/fuzz/Miri в гейте.

## Кэш движка и версия adblock-rust (v0.7.2)

- В adblock-rust 0.13.x сериализованный формат (DAT) меняется между минорными версиями: 0.13.0 → v4, 0.13.1 → v5, 0.13.3 → v6, 0.13.4 → v7 (CHANGELOG, «DAT format version bumped»; запись Removed в 0.13.0: «Support for cross-version compatibility of the serialized binary format… The format may be unreadable across minor version bumps of adblock-rust; prepare your code to re-parse from list text if necessary»). В обёртку добавлена `adblock_version()` («0.13.7», синхронизировать с Cargo.toml), ключ кэша в IndexedDB теперь `urls + ':' + length + ':' + adblockVersion` — при смене версии движка кэш пересобирается из текста списков (deserialize не вызывается), `getState().adblockVersion` показывает значение.
- docs.rs: на странице `adblock::engine::Engine` для 0.13.7 (docs.rs/latest = 0.13.7) есть `new_with_filter_set` (наш путь); `from_rules`/`from_filter_set`/`from_rules_debug`/`from_rules_parametrised` на ней отсутствуют (они есть только в master-исходниках — будущий релиз). В CHANGELOG 0.13.0 — «Removed EngineOptions — optimize is now enabled unconditionally»; `RuleTypes::CosmeticOnly` есть и в Rust (`lists::RuleTypes`), и в npm-типах (`RuleTypes: ALL/COSMETIC_ONLY/NETWORK_ONLY`). Состояние CHANGELOG master на 2026-12-17: 0.13.7 (2026-12-10, фикс утечки generic-правил), 0.13.6 (2026-11-17, $to=).
- brave/adblock-resources (перепроверено по raw metadata.json на 2026-12-17): лицензия MPL-2.0, ветка master; 60 записей, все `kind: {"mime":"application/javascript"}`, `kind:"template"` в текущем metadata.json нет ни одной (README допускает template), `permission_mask` не задан ни у одной (0 из 60) — т.е. permission-битмаска в текущем репозитории не используется, но код должен быть готов к её появлению. `readResources` → base64-контент для `Engine::use_resources`. Не интегрировано (остаётся следующим шагом: функциональные `$redirect` в `redirect/*` + расширение scriptlet-реестра).
- Лицензия проекта: GPL-3.0-or-later (`LICENSE`, текст с gnu.org); `engine/` и adblock-rust — MPL-2.0. Механика: MPL-2.0 §1.12 определяет «Secondary License» (GPL 2.0, LGPL 2.1, AGPL 3.0 или более поздние), §3.3 + FAQ Q14 разрешают «Larger Work» при трёх условиях: код не «Incompatible With Secondary Licenses», Larger Work — реальная комбинация с кодом под Secondary License, MPL-код дополнительно распространяется под MPL (получатель вправе взять его и под MPL, и под GPL); — это обязательство «двойной раздачи» MPL-файлов (`engine/` остаётся MPL-2.0). FAQ Q25: простой текст MPL без Exhibit B-заголовка сам по себе не делает код Incompatible; проверено: в adblock-rust src/engine.rs Exhibit B-заголовка нет (в LICENSE — только шаблон Exhibit B). AGPL-3.0-or-later тоже совместим, но для локального расширения без сетевого сервиса достаточно GPL-3.0-or-later.

## Дельта-слой DNR для свежих доменов (dynamic, v0.7.4)

- Статические рулсеты (`dnr-0..12`, 313 149 правил) — часть пакета: Chrome индексирует их с контрольными суммами, а `updateStaticRules()` умеет только включать/выключать известные id правил (перечислить их API не даёт), так что до нового релиза статический слой не обновить.
- `extension/dnr_delta.js`: после каждого успешного обновления списков (`getLists`, TTL 24 ч / кнопка «Обновить фильтры») SW берёт тексты списков из IDB-кэша (`listCacheV1`), парсит их тем же `parseRuleLine`/`isValidHost` (dnr_live.js) в множество хостов и сравнивает с БАЗЛАЙНОМ `dnrDeltaV1.base` — набором хостов, зафиксированным при первом запуске (он НЕ перезаписывается при обновлениях списков). Только хосты, которых нет в базлайне, добавляются как dynamic block-правила `||host^` в id-диапазоне 22000–27999 (6000 правил, cap 4000 новых хостов, priority 1). Новые хосты накапливаются между обновлениями: хост, появившийся в списках после установки, остаётся в дельта-слое и при следующих обновлениях, где он уже входит в скачанный снапшот (иначе `+0 hosts` на втором обновлении сбрасывал бы правила первого).
- Первый запуск — только базлайн (`dnrDeltaV1 = {ts, base:[...], added:0, addedTotal:0, removed:0}` без правил); дальше в diag пишется `delta DNR: +N hosts -> M rules in Xms (removed from lists: R, total hosts T)`. Старое состояние v0.7.13 с полем `hosts` читается как `base` (миграция). Live-обновление (`refreshDynamicRules`, раз в 6 ч) удаляет только id 1..21999 и 28000..29999 (`isDeltaRuleId`), поэтому дельта-правила переживают live-refresh; `dynamicRulesFromLists` ограничен id ≤ 21999 (`LIVE_BLOCK_ID_END = DELTA_ID_START - 1`).
- Ограничения (осознанно): только добавление — хосты, ушедшие из списков, остаются заблокированными старыми статическими рулсетами до релиза (updateStaticRules мог бы снять отдельные правила, но их id API не перечисляет); тяжёлая косметика/скриптлеты сюда не входят (косметика обновляется кнопкой, скриптлеты — syncScriptletRegistration); снапшот (массив хостов: 121 502 хоста, ~2,7 МБ JSON; `extractHosts` по 12 спискам ~120 мс) лежит в `storage.local`.
- Тесты: `test/dnr_delta.test.mjs` (28 assertions: extractHosts/planDelta/buildDeltaRules/isDeltaRuleId, накопление добавленных хостов между обновлениями, диапазоны id не пересекаются с live/allow/user); стенд: check `storage:dnr-delta-baseline`.

## Dynamic allow для ушедших из live-списков доменов (v0.7.3)

- refreshDynamicRules запоминает домены live-слоя (`dnrLiveV1.domains`); домены, пропавшие из списков, получают dynamic `allow`-правила (priority 6, id-поддиапазон 28000–29999, `resourceTypes` = все типы включая main_frame, urlFilter `||host^`, cap 500: `makeAllowRule`/`buildRemovedAllowRules` в dnr_live.js) — снятие домена из списка теперь разблокирует его в пределах TTL-цикла, без пересборки статического слоя. Block-правила ограничены id ≤ 27999. Meta пишет `allowCount`. Тесты dnr_live 68 assertions.

## Расширение scriptlet-реестра и авто-версия движка (v0.7.4)

- Реестр скриптлетов расширен с 10 до 19 канонических реализаций: добавлены `acs/abort-current-script` (≈976 правил в списках), `json-prune`, `set-local-storage-item`, `set-session-storage-item`, `set-cookie`, `remove-node-text` (rmnt), `remove-attr`, `remove-class`, `addeventlistener-defuser`; алиасы: `prevent-fetch`→`no-fetch-if`, `abort-current-inline-script`→`acs`, `no-settimeout-if`→`nostif`, `prevent-addeventlistener`→`addeventlistener-defuser`. Покрытие scriptlet-правил в uAssets filters/privacy + AdGuard 1.txt/2.txt: 5000 из 7405 строк (67.5%); статический бандл пересобран: 5 853 правила, 846 847 Б (пин uAssets 4d6a3276…). Тесты scriptlets 54 assertions.
- `engine/build.rs` читает версию `adblock` из Cargo.lock и печатает `ADBLOCK_VERSION`; `adblock_version()` возвращает её (проверено: «0.13.7»). Обновление adblock-rust = поднять версию в Cargo.toml + пересобрать (build.sh): кэш движка инвалидируется сам, ключ кэша `urls:length:adblockVersion`. Требуется выпуск новой версии расширения (стор/перезагрузка unpacked) — само расширение не обновляется; при этом списки (косметика TTL 24ч, live dynamic DNR 6ч) и правила scriptlets, попавшие в списки после сборки, подтягиваются в рантайме через executeScript-fallback.
- brave/adblock-resources: измерено — 60 файлов (cookie/consent-скрипты Brave: onetrust-sourcepoint-didomi-…), ни одно имя не встречается в наших списках (0 вхождений) → как источник покрытия scriptlets не подходит; не интегрирован осознанно.
- Остаётся: кворум зеркал (ур.2), подписанный Ed25519-манифест (ур.4), cargo-audit/deny/vet/fuzz/Miri в гейте.

## Скриптлеты: правки по сверке с uBO Resources Library (v0.7.5)

- Коллизия `aeld` исправлена: в uBO `aeld` — алиас `addEventListener-defuser` (скриптлета abort-element-load в uBO нет); реализация abort-element-load удалена, `aeld` мапится на `addeventlistener-defuser`, пустой первый аргумент (`+js(aeld, , preventDefault)`) матчит любой тип события. Добавлен deprecated-алиас `acis`→`acs`.
- `set-cookie`: ключевые слова true/yes/accept/ok/allow → "accept", false/no/reject/deny → "reject", третий аргумент — path (упрощённо по сравнению с uBO).
- Упрощённые реализации (помечено): `json-prune` (без keep-списков/`[]`-wildcard), `remove-node-text (rmnt)`, `remove-attr (ra)`, `remove-class (rc)` (без токенов condition/excludes/stay, MutationObserver → интервал 500 мс/15 с), `acs` (по document.currentScript.textContent). Покрытие 67.5% (5000 из 7405 строк scriptlet-правил в uAssets filters/privacy + AdGuard 1/2) — это доля распознанных имён, не гарантия полной семантики uBO. Статический бандл: 5 849 правил, 850 686 Б.

## Канал обновлений: уровни 2 и 4 (v0.7.5)

- Уровень 2 (кворум зеркал): `extension/quorum.js` — для списков uBlockOrigin/uAssets, отдаваемых двумя независимыми точками (raw.githubusercontent.com ↔ ublockorigin.github.io GitHub Pages), обе копии скачиваются и сравниваются (нормализация CRLF/хвостовых пробелов); расхождение → suspicious-withhold (как аномалия, до подтверждения), недоступность зеркала просто пишется в meta.quorum {verified, mismatched, unavailable} для косметических (getLists) и live-DNR списков. зеркало GitHub Pages отстаёт от raw: деплой после коммита (~1 мин, `Last-Modified` 18:06:41 при коммите 18:05:38Z) и `Cache-Control: max-age=600`, query-параметр кэш не сбрасывает (`X-Cache: HIT`, тот же Age), т.е. после правки списка до ~10 мин отдаётся старая копия; поэтому mismatch — не сразу аномалия: `quorumVerdict()` в пределах `QUORUM_GRACE_MS` (20 мин) даёт `pending` (апдейт откладывается, `anomaly:false`, `quorumPendingSince` в meta, одноразовый будильник `quorumRetry` через 4 мин, пока идёт серия — getLists перезапрашивает списки мимо 24-часового TTL), и только если mismatch держится дольше — `withhold` (аномалия до подтверждения); успешная сверка/подтверждение сбрасывают `quorumPendingSince`. 22 теста.
- Уровень 4 (подписанный Ed25519-манифест): `extension/signed_manifest.js` — verifySignedManifest(manifestText, sigB64, pubkeyB64) на WebCrypto Ed25519 (ключ — raw 32 байта в пакете, never downloaded), схема {schema:1, version, expires, lists:[{url,sha256}]}, acceptManifestVersion — монотонная версия (rollback) + expiry; 11 тестов с настоящей парой ключей node:crypto. В sw.js заведён dormant-путь refreshSignedManifest (+ `.sig`-сайдкар, storage signedManifestV1, вызов на alarm), включается установкой SIGNED_MANIFEST_URL/SIGNED_MANIFEST_PUBKEY_B64 — пока пусто (нет хостинга манифеста).
- Гейт: `scripts/gate.sh` — fmt/check/clippy(-D warnings, host+wasm)/tests + js-тесты + cargo audit (если установлен) + cargo deny/vet (SKIP если нет) и напоминание про nightly-only fuzz/miri; `fuzz/` — cargo-fuzz harness parse_rules (adblock 0.13.7 + css-validation, Unix+nightly).

## Rust edition 2024 и гейт (v0.7.6)

- Все крейты переведены на `edition = "2024"` (engine, tools/dnr-builder, fuzz; rustc 1.100.1). Первоисточник: doc.rust-lang.org/edition-guide/rust-2024 — RFC #3501, release version 1.85.0; edition 2024 подразумевает `resolver = "3"` (учёт rust-version), изменения: RPIT capture, ранний drop временных в `if let`, запрет ссылок на `static mut`, `unsafe extern`, `gen` keyword.
- Прогон после перехода: `cargo fmt --check` OK; `cargo check --workspace --all-targets` OK; `cargo clippy --workspace --all-targets -- -D warnings` — 0 предупреждений; `cargo test --workspace` — 14 passed (dnr-builder), 0 failed; wasm пересобран (3m08s), SMOKE OK, VALIDATION OK; adblock_version=0.13.7.
- `scripts/gate.sh` — локальный гейт (fmt/check/clippy host+wasm/test + js-тесты + cargo audit/deny/vet при наличии; nightly-only fuzz/miri — напоминание).
- `cargo-audit` 0.23.0 установлен; `cargo audit` на workspace: 1659 advisories (RustSec), 133 crate-зависимости в Cargo.lock, уязвимостей не найдено (exit 0). `scripts/gate.sh`, `cargo-deny`/`cargo-vet`/fuzz/miri требуют установки/nightly — в скрипте SKIP с инструкцией.

## Стиль popup: Liquid Glass из debian-image-master.zip (v0.7.7)

- Источник стиля — `debian-image/DESIGN.md` (iOS 27.2.1 24B156, Liquid Glass) из `Downloads/debian-image-master.zip`, плюс `design/liquid-glass-a-predict.md`, `crates/gui/src/glass.rs`, `crates/gui/src/ui/lens.rs`, `references/design-guides.md`. Взято:
  - слои стекла: card — blur 26px, saturate 1.15, edge-bleed/спекуляр .12, inner-shadow .35; control — blur 12–14px; clear-lens (ручка тумблера, иконка) — blur 2.5px, highlight .55; фоновые blobs + вуаль (`rgba(8,8,14,.22)` тёмная / `rgba(245,245,247,.80)` светлая), чтобы backdrop-filter реально размывал;
  - линза/спекуляр: радиальный блик, следующий за курсором (`--mx/--my`, popup.js pointermove), цветная дисперсионная кромка (розовый→белый→синий, 1px по верху карточки), inset-блики и внутренняя тень;
  - палитра из DESIGN.md: bg #F5F5F7/#0E0E10, fg #1D1D1F/#F5F5F7, muted #6E6E7A/#9898A1, accent (Debian red) #CE0056, success-track #2FD159/#248A3D, danger #FF453A/#D70015, hairline white .09 / black .08, separator white .065 / black .07, OFF-трек #5A595E (dark) / #B9B9BF (light) — по нейтрализации iOS 27;
  - плавность (motion-токены): knob `0.488 s` spring `cubic-bezier(.34,1.56,.64,1)` (stiffness 438.65 / damping 31.42), trackOn 0.588 s, trackOff 0.999 s, press 0.3 s (scale .96), release/lens 0.5 s, вход popup 0.5 s bounce 0.3 (glass-entrance), hover-подъём stat-card, `prefers-reduced-motion` отключает всё.
- Функциональность popup не тронута (те же id/классы); `node --check popup.js` OK, VALIDATION OK.

## Regex-правила: лимит 2KB скомпилированного regex (v0.7.8)

- Chrome пропускает DNR-правило, если скомпилированный regex занимает ≥2KB памяти (developer.chrome.com: «each rule must be less than 2KB once compiled»); ошибки были на правилах с `{100,}`, `{300,}`, длинными перечислениями доменов. В `tools/dnr-builder/src/main.rs` добавлена оценка `regex_compiled_bytes` (10 Б на инструкцию, `{n,m}` разворачивается в m копий, класс — 40 Б) с бюджетом `REGEX_MEMORY_BUDGET = 750`; правила сверх бюджета не эмитятся (эмпирически предупреждения Chrome начинались с ~790 Б по этой оценке). Та же оценка продублирована в `test/validate-extension.mjs` (порог 750) — сборка с превышением теперь падает на валидации. После пересборки: 313 149 правил в 13 рулсетах, regex-правил 71 (было 147, отброшено 76), redirect 3607, csp 21. Тесты dnr-builder 15 (новый тест `regex_memory_budget_rejects_expanded_repeats`).
- Там же в popup.css (v0.7.8): убран разноцветный фон-блюр и свечения; цвета взяты из `theme.rs` приложения: фон `#1C1C1E`/`#ECECEF`, стекло-карточка `white .055`/`white .72`, `card_surface #2C2C2E`/`#F2F2F5`, `field_bg`, рамки `white .09`/`black .08`; тумблеры — как в iOS 27 (капсула-ручка 35×24 в треке 63×28, масштаб 52×26/30×22, OFF `#5A595E`, ON `#2FD159`, пружина knob 0.488 c); блик-линза за курсором — слабый, без цветной дисперсионной кромки.

## Свечение и лаги popup: оптимизация (v0.7.9)

- Убраны `backdrop-filter: blur(26px) saturate(1.15)` с карточек и радиальные блики-«свечения» (`::before` на .card и .btn), убран pointermove-обработчик, обновлявший CSS-переменные на каждое движение мыши. Обоснование по источникам: Chrome for Developers «Animating a blur» (блюр пересчитывается, когда под ним что-то меняется/анимируется; при анимации transform родителя — каждый кадр), кейс INP 616→48 мс (замена backdrop-filter на полупрозрачные градиенты), uiglass.com/backdrop-filter-performance (стоимость растёт с площадью, радиусом и частотой изменения фона; на плоском фоне выигрыша нет). В приложении debian-image фон тоже плоский (`window` красит корневой div в `theme::background()`), поэтому blur в popup был чистым оверхе́дом.
- Осталось GPU-дёшево: только `opacity`/`transform` (вход 500 мс, press 300 мс, пружина тумблера 488 мс), смена `background` на hover, `prefers-reduced-motion` отключает всё.
- WASM-сборка уже соответствует рекомендациям: `opt-level = "s"`, `lto = true`, `codegen-units = 1`, движок парсит только косметику (`RuleTypes::CosmeticOnly`) — сетевые правила не попадают в wasm (ими занимается DNR), wasm 2.76 МБ; `wasm-opt`/twiggy в окружении не установлены (отмечено честно).

## Кворум: живая проверка зеркала + логи и ускорение загрузки (v0.7.10)

- Живая проверка (curl, 2026-12-17): `ublockorigin.github.io/uAssets/filters/filters.txt` — 200 (455 137 Б, 0.44 c), `raw.githubusercontent.com/.../filters/filters.txt` — 200 (455 117 Б, 6.6 c); отличие ровно в одной строке: `! Last modified: %timestamp%` (raw) против `! Last modified: Mon, 14 Dec 2026 01:03:37 +0000` (Pages) — остальные 10 494 строки идентичны. `normalizeListText` теперь построчно снимает `! Last modified:` (и хвостовые пробелы, CRLF), иначе кворум давал бы mismatch на каждом обновлении; тест `last-modified header normalized (raw vs GitHub Pages)` добавлен (quorum 12 assertions). Слой 2 активен.
- uBO Resources Library (wiki raw): `aeld / prevent-addEventListener`, `acis` — подтверждено, исправление aeld верное.
- Логи: в SW добавлен кольцевой журнал `diagLogV1` (120 записей) с временем: fetch списков (max/медленные), `engine build|deserialize N ms (списки, символы, wasm-версия)`, `live DNR: X block + Y allow in Z ms, failed, quorum v/m/u`, ошибки и withheld. В popup — раздел «Диагностика / логи» (последние 40 записей). Консоль SW (`browser://extensions` → service worker) видит те же предупреждения.
- Скорость: загрузка списков и live-DNR переведена на параллельный `Promise.all` (раньше последовательно ~15 запросов); замер движка на EasyList 2.16 МБ / 82 651 строк: build 506 мс, serialize 5 мс, deserialize 5 мс (1.34 МБ DAT). Статические 13 DNR-рулсетов включены в манифесте (`enabled: 13/13`) — сетевая блокировка работает с момента загрузки расширения, до любых сетевых обновлений; live-слой (Badware/Privacy/NoCoin) добавляется после первого fetch, кэш движка в IndexedDB ускоряет повторные старты.

## Логи v0.7.10 → исправления v0.7.11

- «lists: 8 ok, 3 failed»: живьём проверено — `raw.githubusercontent.com/uBlockOrigin/uAssets/master/thirdparties/easylist.txt` и `.../easyprivacy.txt` → HTTP 404; в master-ветке uAssets файлы лежат по вложенному пути `thirdparties/easylist/easylist.txt` и `thirdparties/easylist/easyprivacy.txt` → 200 (2 157 570 Б / 1 519 309 Б), а GitHub Pages отдаёт их плоско (200, 2 157 590 Б / 1 519 329 Б; отличие только в строке `! Last modified:`). `canonicalizeListUrl` переводит `thirdparties/easylist.txt` → `thirdparties/easylist/easylist.txt` (и easyprivacy аналогично), `mirrorUrlFor` знает обратное соответствие — кворум работает и для них; незнакомые thirdparties остаются на Pages (raw-зеркала нет). В логе печатаются имена упавших хостов.
- «engine deserialize 3934 ms» включал в себя ожидание getLists (fetch 1720 мс + чтение кэша из chrome.storage) — метрика разбита на фазы: `engine <mode> total (lists Xms, idb Yms, <mode> Zms, scriptlets Wms; N lists, chars, wasm)`. По источникам: chrome.storage.local сериализует значение целиком в JSON при каждом чтении, для больших данных медленно (mv3-extension.com «Measuring Storage Read and Write Latency», «Choosing Between chrome.storage and IndexedDB»; StackOverflow: большие объекты в IndexedDB до 10× быстрее); плюс лимит storage.local 10 МБ — кэш ~9 МБ был на грани квоты → перенесён в IndexedDB (тот же object store, что и движок; старая копия в storage.local мигрируется и удаляется ТОЛЬКО после успешной записи в IDB — при сбое IDB рабочая копия остаётся в storage). `Engine.from_rules(joined, false)` — debug-режим не нужен (docs.rs FilterSet::new(debug): сохраняет исходный текст правил рядом с компактным представлением, лишние память/размер DAT).

## Ограничения v0.4

- `$removeparam` не конвертируется (DNR не имеет действия перезаписи URL как первоклассного; план — redirect+regexSubstitution, пункт d2). `$csp` реализован (modifyHeaders append), но CSP-исключения `@@...$csp` пропускаются.
- `$redirect-rule` (условный redirect только вместе с блок-правилом) — DNR не умеет, пропускается.
- Скриплеты из `injected_script` движка (`url_cosmetic_resources().injected_script`) по-прежнему НЕ исполняются: в MV3 `scripting.executeScript` принимает только файлы, не строки. Задел на v0.5 — файл-раннер для scriptlets через `world: "MAIN"`.
- `procedural_actions` (процедурные косметические фильтры `:has`/`:xpath`) движок возвращает, но мы их не применяем.
- `url_cosmetic_resources`/generic-селекторы считаются в service worker; при засыпании SW движок восстанавливается из IndexedDB-кэша (deserialize).
- `$document`-блокировка реализована как redirect на blocking page; исходный URL для страницы берётся из in-memory карты наблюдателя webRequest (после перезапуска вкладки ссылка может быть неизвестна — тогда остаётся «Назад»).

## Пикер элементов: Liquid Glass-линза, «навсегда / на час», удаление правил (v0.7.14)

- `extension/picker.js` переписан на Shadow DOM оверлей (изолирован от стилей страницы): линза-стекло следует за элементом под курсором на пружинах из iOS 27.2.1 24B156 (`liquidLens.lift`: dampingRatio 0.625 / response 0.27 s; ретаргет сохраняет скорость — движение прерываемое), squash-and-stretch по вектору скорости (`LiquidLens::stretch_vec`: w·(1+0.45·s), h·(1−0.14·s), s = clamp(|v|/v0, 0, 0.85)), каретка-акцент слева (капсула 2.6+1.1·pulse, высота 78 % элемента ≤72 px, pulse-пружина 0.16/0.86 — референс `crates/gui/src/ui/components.rs` debian-image), материалы: стекло blur 3 px / saturate 1.5 / подсветка кромки / внутренняя тень, панель — card-рецепт (blur 26 px, hairline, specular, radius 20), вход панели `cubic-bezier(0.32,1.24,0.62,1)` 500 мс с transform-origin в элементе (glassContainer). Учтены prefers-reduced-motion (без пружин), prefers-contrast, светлая/тёмная схемы. Подсказка-чип с тегом/размерами, Esc/↑ — отмена/родитель.
- Клик открывает панель: иконка-щит как в попапе/расширении (тот же SVG), селектор, кнопки «Скрыть навсегда» / «Скрыть на 1 час» / «Отмена», список «Правила сайта» с кнопками ✕ (удалить), внизу — пометка лицензий: `RustCoat · GPL-3.0-or-later · движок Oxid на adblock-rust (MPL-2.0)`. После скрытия — тост с «Вернуть» (5 с).
- Модель правил: `extension/user_rules.js` (чистый модуль, 26 assertions): `userHide` = {host: [selector]} (навсегда, прежний формат), `userHideTempV1` = {host: [{selector, until}]} (временно, TTL 1 ч, истёкшие вычищаются при чтении); лимит 300 правил на хост; `addRule/removeRule/listRules/effectiveSelectors/hostsWithRules`.
- Применение/удаление без перезагрузки: SW больше не вливает userHide в свой insertCSS; контент-скрипт сам рендерит `<style data-abrs-userhide>` из storage (perm + активные temp) на document_start и по `chrome.storage.onChanged` — добавление/удаление правила мгновенно скрывает/возвращает элемент; таймер на ближайший `until` снимает истёкшее временное правило. Кэш-фастпас `cosmeticCacheV1:<host>` теперь содержит только селекторы движка.
- SW: `pickerResult {selector, mode:'perm'|'temp', ttlMs}` → addRule; `pickerRules`/`pickerDelete`/`userRules`/`userRulesDelete`/`userRulesAll`; записи в diag (`user hide: perm|temp host selector`).
- Попап: секция «Скрытые элементы» — группировка по хостам, бейджи «всегда» / «временно · N мин», кнопка ✕ (удаление через `userRulesDelete`), внизу — та же лицензионная строка.
- E2E-проверка (Chrome for Testing, CDP, реальные события мыши): линза совпадает с геометрией элемента (417,203,416×128 == target), чип/каретка видны, клик открывает панель (3 кнопки, иконка, лицензия), «Скрыть навсегда» → `userHide['example.com']=['p:nth-of-type(1)']` и `display:none` через `style[data-abrs-userhide]`, тост «Скрыто навсегда · … Вернуть»; «Вернуть» → правило удалено, элемент снова `block`, пикер уничтожен; «Скрыть на 1 час» → `userHideTempV1` с `until ≈ now+3600 с`, элемент скрыт; снятие storage → элемент снова виден. 15/15 PASS.

## Локализация (en/ru) и прозрачные иконки (v0.7.16)

- `_locales/en/messages.json` (default_locale) и `_locales/ru/messages.json`: все строки UI — попап (`data-i18n` + `t()` в popup.js), пикер (`chrome.i18n.getMessage` в content script), страница блокировки, имя/описание/`default_title` в манифесте (`__MSG_extName__`, `__MSG_extDesc__`). Язык выбирает Chrome по локали браузера (ru → русский, иначе английский); `document.documentElement.lang` выставляется в `chrome.i18n.getUILanguage()`.
- `extension/i18n.js` — хелпер `t(key, ...subs)` / `applyI18n(document)` (data-i18n, data-i18n-title, data-i18n-aria, data-i18n-placeholder); подключён в popup.html и blocked.html до их скриптов.
- Иконки перегенерированы с альфа-каналом (RGBA, фон прозрачный): раньше headless-скриншот клал белый фон (color type 2) — в тулбаре был белый квадрат. Генерация: CDP `Emulation.setDefaultBackgroundColorOverride {a:0}` + `Page.captureScreenshot {omitBackground:true}`.
- Проверка: `node`-скрипт с CFT headless (`--lang=en` и `--lang=ru`, `--load-extension`): SW регистрируется (`sw=ok`), попап в en показывает "Protection / Network blocking / …", в ru — русские строки, подстановки `$1/$2` работают (`declarativeNetRequest · 3/12 rulesets`, `временно · 59 min`).
- «An unknown error occurred when fetching the script.» (status code 3) — ошибка регистрации service worker, когда старый SW в браузере ещё импортировал удалённый после переименования `./pkg/adblock_wasm.js`; лечится «Обновить» на странице расширения (перечитать sw.js → `./pkg/oxid.js`).

## E2E-стенд (test/e2e/bench.mjs)

- Запуск: `node test/e2e/bench.mjs` (нужен Chromium: Chrome for Testing / Chrome / Edge / Яндекс Браузер; путь — `--chrome <path>` или `CHROME_PATH`; `--headed` — показать окно; `--seed-dir <dir>` — офлайн-кэш списков; `--json <file>` — отчёт; `--keep-profile` — не удалять профиль).
- Что проверяет в реальном браузере с распакованным расширением (CDP, headless=new): `yandex.ru/pogoda/ru` — блоки «Money» скрыты (`pogoda:ad-slots-hidden`, время до скрытия), держатся после F5 (`pogoda:f5-hidden`, включая cacheStyle), `ya.ru` — `.main-home-banner` скрыт (карточки ленты — WARN, пока их нет в списках), `example.com` — ничего лишнего не скрыто; состояние SW (`cosmeticEnabled`/`networkEnabled`, `listMetaV1`, `dnrLiveV1`, число статических рулсетов и dynamic-правил, скан `diagLogV1` на error/withheld/failed).
- Ресурсы: CPU по типам процессов (CDP `SystemInfo.getProcessInfo`), RSS дерева процессов браузера (PowerShell по user-data-dir), JS-heap/узлы страницы (`performance.memory`). Все FAIL/WARN собираются в `PROBLEMS`, exit code 1 при FAIL.
- Списки для детерминированного прогона стенд качает сам в node (UA node не режет AdGuard CDN, а HeadlessChrome получает от `filters.adtidy.org` HTTP 403) и кладёт в `chrome.storage.local` (`listCacheV1`) до первой навигации; `--no-seed` — пусть расширение грузит списки само.
- Проверено (запуск стенда на этом хосте, Chrome for Testing 158, seed 12 списков = 14 127 773 символов): `pogoda:ad-slots-hidden` 9/9 за ~930 мс (nav+load), `pogoda:f5-hidden` 9/9, `ya:main-home-banner-hidden` 1/1, `example.com` ок, `lists=12 failed=0 anomaly=false`, `dnr dynamic=4479 rulesets=13`, diag clean; по меткам внутри страницы после F5: документ создан на 950 мс от начала навигации, кэш-CSS вставлен через 9 мс, procedural-правила (Money-блоки) применены через 28 мс — SW уже не на критическом пути.
- Ускорение (fast-path v2): кэш теперь по одному ключу на хост (`cosmeticCacheV1:<host>` = `{ts, selectors, procedural}`, индекс `cosmeticCacheV1:index`, лимиты 600 селекторов / 200 procedural / 150 хостов) — content script на `document_start` читает только свой хост (не парсит payload всех хостов) и применяет и CSS, и procedural-правила (`setProcedural`) без ожидания SW; первая прогонка procedural — сразу на `DOMContentLoaded` без 250-мс дебаунса. Замер bench: CSS −9 мс, скрытие Money −28 мс от старта документа (раньше ждали ответа SW после его пробуждения/десериализации).
