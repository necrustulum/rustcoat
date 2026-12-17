# Разбор 9 репозиториев из пасты: что берём в расширение, что нет

Расширение — Chromium MV3 (Яндекс Браузер 26.10 = Chromium 152, только MV3).
Слои: DNR-рулсеты (сеть) + adblock-rust WASM (косметика). Оцениваем каждый
репозиторий по критерию «можно ли встроить в этот стек».

| Репозиторий | Что это | Вердикт |
|---|---|---|
| AdguardTeam/AdGuardHome | Go, DNS-сервер с фильтрацией | В расширение не встраивается — это сетевой/ОС-уровень (отдельный слой для хоста, не для браузера) |
| AdguardTeam/AdguardForAndroid | Android-приложение, VPN-фильтрация | Не для desktop-расширения |
| AdguardTeam/AdguardFilters | Исходники списков AdGuard | **Взято**: AdGuard Russian filter (`filters/1.txt`) → DNR + косметика. Base+EasyList не дублируем (EasyList уже есть) |
| AdguardTeam/AdguardBrowserExtension + tsurlfilter | Эталон MV3-блокировщика: `@adguard/agtree` (AST-парсер), `@adguard/dnr-converter` (adblock→DNR), `@adguard/dnr-rulesets` (CLI сборки рулсетов), `@adguard/api-mv3` | **Перенята архитектура** (статические rulesets в manifest, приоритеты allow>block, чанкинг, подсчёт safe rules). Код TS — наш аналог на Rust: `tools/dnr-builder` + `adblock-rust`. TODO v0.4: `safe rules`-проверка regex/redirect как у них |
| hagezi/dns-blocklists | DNS-блоклисты (adblock/wildcard/dnsmasq/hosts) | **Взято**: `adblock/light.txt` (ABP-синтаксис `||domain^`) → DNR-рулсет. DNS-форматы тоже конвертируемы (наш парсер понимает hosts-style) |
| Loyalsoldier/clash-rules | Правила маршрутизации Clash | Не берём: рекламный только `reject.txt`, остальное — маршруты/CIDR. Доменный блоклист покрыт hagezi |
| pi-hole/pi-hole | DNS-сервер (shell/PHP) | Не для расширения — DNS/ОС-уровень |
| 0xERR0R/blocky | Go DNS-сервер, wildcard-форматы | Не для расширения — DNS/ОС-уровень; форматы hagezi wildcard учтены |
| uBlockOrigin/uAssets | Списки uBO | **Взято**: `filters.txt` → DNR + косметика (adblock-rust парсит эти же списки) |

Итого источники расширения:
- DNR (сеть): EasyList, EasyPrivacy, AdGuard Russian, uBlock filters, hagezi light.
- adblock-rust (косметика): EasyList, EasyPrivacy, AdGuard Russian, uBlock filters.
