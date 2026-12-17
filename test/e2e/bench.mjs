#!/usr/bin/env node
// E2E test bench for the Adblock Rust MV3 extension.
// Loads the unpacked extension into a real Chromium (Chrome for Testing or any
// Chromium-based browser), drives it over CDP and reports:
//   - correctness: cosmetic hiding on ad pages, survival across F5 reload,
//     procedural (matches-path) rules from AdGuard Popups, no over-hiding on a
//     clean page, storage state (enabled flags, list meta, DNR), diag log scan;
//   - resources: CPU per process type (CDP SystemInfo), RSS of the browser
//     process tree (OS query), page JS heap / DOM counters;
//   - problems: every FAIL/WARN is collected and printed, exit code 1 on FAIL.
//
// Usage:
//   node test/e2e/bench.mjs [--chrome <path>] [--headed] [--keep-profile]
//                            [--seed-dir <dir>] [--json <report.json>]
//   --seed-dir  directory with index.json {urls:{url:filename}} + list text
//               files printed by a previous run (offline/deterministic run);
//               without it the bench starts with an empty profile and lets the
//               extension fetch the lists itself.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const EXT = path.join(ROOT, 'extension');
const CACHE_KEY = 'listCacheV1';
const SOURCES_KEY = 'listSourcesV1';

const args = process.argv.slice(2);
const flag = (n) => args.includes('--' + n);
const opt = (n, d = null) => {
  const i = args.indexOf('--' + n);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : d;
};
const HEADED = flag('headed');
const KEEP = flag('keep-profile');
const SEED_DIR = opt('seed-dir');
const JSON_OUT = opt('json');
const TIMEOUT_MS = Number(opt('timeout', 45000));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const env = process.env.CHROME_PATH;
  const cands = [];
  if (env) cands.push(env);
  const tools = path.join(os.homedir(), 'AppData', 'Local', 'hermes', 'tools');
  try {
    for (const d of fs.readdirSync(tools)) {
      if (d.startsWith('chromium-')) cands.push(path.join(tools, d, 'chrome-win64', 'chrome.exe'));
    }
  } catch {}
  if (process.platform === 'win32') {
    cands.push(
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      path.join(os.homedir(), 'AppData', 'Local', 'Yandex', 'YandexBrowser', 'Application', 'browser.exe')
    );
  } else if (process.platform === 'darwin') {
    cands.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium');
  } else {
    cands.push('/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser');
  }
  const found = cands.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('Chromium not found; pass --chrome <path> or CHROME_PATH');
  return found;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
    srv.on('error', reject);
  });
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let id = 0;
    const pending = new Map();
    ws.onopen = () =>
      resolve({
        send(method, params = {}) {
          return new Promise((res, rej) => {
            const i = ++id;
            pending.set(i, { res, rej });
            ws.send(JSON.stringify({ id: i, method, params }));
          });
        },
        close() {
          try { ws.close(); } catch {}
        },
      });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      }
    };
    ws.onerror = () => reject(new Error('ws error ' + wsUrl));
  });
}

async function listTargets(port) {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(200);
  }
  throw new Error('CDP: /json/list not reachable');
}

// Chromium exposes several component-extension service workers
// (admcc.../background.js etc.) — pick ours by its manifest entry point.
function isOurSw(t) {
  return t && t.type === 'service_worker' && typeof t.url === 'string' && /\/sw\.js(\?|$)/.test(t.url);
}

async function evalIn(wsUrl, expr, awaitPromise = true) {
  const c = await connect(wsUrl);
  try {
    await c.send('Runtime.enable');
    const r = await c.send('Runtime.evaluate', { expression: expr, awaitPromise, returnByValue: true });
    if (r.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 400));
    return r.result.value;
  } finally {
    c.close();
  }
}

// CodeQL js/improper-code-sanitization: JSON.stringify не экранирует символы,
// способные разорвать JS-строку/контекст </script> (<, >, U+2028/U+2029).
// Экранируем результат перед подстановкой в выражение для Runtime.evaluate
// (набор символов — из рекомендации CodeQL для этого запроса).
const UNSAFE_CHAR_MAP = {
  '<': '\\u003C',
  '>': '\\u003E',
  '/': '\\u002F',
  '\\': '\\\\',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\0': '\\0',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};

function escapeUnsafeChars(str) {
  return String(str).replace(/[<>\b\f\n\r\t\0\u2028\u2029]/g, (x) => UNSAFE_CHAR_MAP[x]);
}

// Extension API bindings (chrome.storage, chrome.declarativeNetRequest) may
// not be installed in the service worker global the moment its target shows
// up; wait until they answer before evaluating against chrome.*.
async function waitSwApi(wsUrl, timeoutMs = 15000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const ok = await evalIn(
        wsUrl,
        `(async () => { try { if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return false; await chrome.storage.local.get('__probe__'); return true; } catch (e) { return false; } })()`
      );
      if (ok === true) return true;
    } catch {}
    if (Date.now() - t0 > timeoutMs) return false;
    await sleep(250);
  }
}

// --- checks / report --------------------------------------------------------
const results = [];
const problems = [];
function check(name, ok, detail, level = 'FAIL') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : level}  ${name}${detail ? ' — ' + detail : ''}`);
  if (!ok) problems.push({ level, name, detail });
}
function info(name, detail) {
  results.push({ name, ok: true, detail, info: true });
  console.log(`INFO  ${name}${detail ? ' — ' + detail : ''}`);
}

// --- page probes ------------------------------------------------------------
const PROBE_POGODA = `(() => {
  const sels = ['div[class^="MainPage_topBlockWithMoney_"]','li[class^="AppForecastMoney_wrap_"]','article[class^="AppMoney_wrap_"]'];
  let total = 0, hidden = 0;
  for (const s of sels) { const els = Array.from(document.querySelectorAll(s)); total += els.length; hidden += els.filter(e => getComputedStyle(e).display === 'none').length; }
  return { url: location.href, total, hidden, ready: document.readyState, cacheStyle: !!document.querySelector('style[data-abrs-cache]') };
})()`;

const PROBE_YA = `(() => {
  const banner = Array.from(document.querySelectorAll('.main-home-banner'));
  const cards = Array.from(document.querySelectorAll('ul[data-id="content-feed-list"] > li:has(> div[class^="advert-card-"])'));
  const hs = (els) => els.filter(e => getComputedStyle(e).display === 'none').length;
  return { url: location.href, bannerTotal: banner.length, bannerHidden: hs(banner), cardTotal: cards.length, cardHidden: hs(cards) };
})()`;

const PROBE_CLEAN = `(() => {
  const body = document.body;
  const text = ((body && body.innerText) || '').trim();
  const bodyDisplay = body ? getComputedStyle(body).display : null;
  const visible = Array.from(document.querySelectorAll('body p, body h1, body a')).filter(e => getComputedStyle(e).display !== 'none').length;
  return { url: location.href, bodyDisplay, textLen: text.length, visibleTextEls: visible };
})()`;

async function waitHidden(ws, probe, requireTotal = true, timeoutMs = TIMEOUT_MS) {
  const t0 = Date.now();
  for (;;) {
    let st;
    try { st = await evalIn(ws, probe); } catch { st = null; }
    if (st && (!requireTotal || st.total > 0) && st.hidden === st.total) return { ms: Date.now() - t0, st };
    if (Date.now() - t0 > timeoutMs) return { ms: Date.now() - t0, st, timeout: true };
    await sleep(100);
  }
}

function osMetrics(profileDir) {
  try {
    if (process.platform !== 'win32') return null;
    const ps = `Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'chrome.exe' -and $_.CommandLine -like '*${profileDir.replace(/'/g, "''")}*' } | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p) { '{0} {1}' -f $p.WorkingSet64, $p.CPU } }`;
    const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', timeout: 20000 });
    let rss = 0, cpu = 0, n = 0;
    for (const line of out.split(/\r?\n/)) {
      const [ws, c] = line.trim().split(/\s+/).map(Number);
      if (Number.isFinite(ws) && ws > 0) { rss += ws; cpu += Number.isFinite(c) ? c : 0; n++; }
    }
    return { processes: n, rssMB: Math.round(rss / 1048576), cpuSec: Math.round(cpu * 10) / 10 };
  } catch {
    return null;
  }
}

// --- main -------------------------------------------------------------------
const chromePath = findChrome();
const port = await freePort();
const profileDir = path.join(os.tmpdir(), 'abrs-bench-profile');
if (fs.existsSync(profileDir)) fs.rmSync(profileDir, { recursive: true, force: true });
fs.mkdirSync(profileDir, { recursive: true });

info('bench', `chrome=${chromePath} port=${port} profile=${profileDir}`);

// optional offline list seed
// Default: reuse the local cache test/e2e/.list-cache (if present), otherwise
// fetch the same list sources the extension uses with node (undici's UA is not
// filtered by the AdGuard CDN, while a headless Chromium UA gets HTTP 403
// there) and save the result for the next runs. --seed-dir <dir> reads an
// explicit cache dir; --refresh-seed forces a network refetch; --no-seed lets
// the extension fetch the lists itself (live network test).
const SEED_CACHE = path.join(HERE, '.list-cache');
const SEED_SRC = SEED_DIR || SEED_CACHE;
let seed = null;
{
  const { UBO_ASSETS_URL, pickDefaultAssets, sourcesWithExtras } = await import('../../extension/ubo_defaults.js');
  const readSeedDir = (dir) => {
    const idxFile = path.join(dir, 'index.json');
    if (!fs.existsSync(idxFile)) return null;
    const idx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    const lists = {};
    for (const [url, fn] of Object.entries(idx.urls || {})) lists[url] = fs.readFileSync(path.join(dir, fn), 'utf8');
    return { lists, sources: idx.sources || Object.keys(lists).map((u) => ({ name: u, url: u })) };
  };
  const writeSeedDir = (dir, lists, sources) => {
    fs.mkdirSync(dir, { recursive: true });
    const idx = { urls: {}, sources };
    for (const [url, text] of Object.entries(lists)) {
      const fn = crypto.createHash('sha1').update(url).digest('hex') + '.txt';
      fs.writeFileSync(path.join(dir, fn), text);
      idx.urls[url] = fn;
    }
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(idx, null, 1));
  };
  if (!flag('no-seed')) {
    let fromDir = flag('refresh-seed') ? null : readSeedDir(SEED_SRC);
    if (!fromDir && SEED_DIR) throw new Error('--seed-dir has no index.json: ' + SEED_DIR);
    let sources = fromDir ? fromDir.sources : [];
    let lists = fromDir ? fromDir.lists : {};
    if (!fromDir || flag('refresh-seed')) {
      // network fetch of the current sources
      const get = async (url) => {
        let lastErr;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
            if (!r.ok) throw new Error('HTTP ' + r.status);
            const t = await r.text();
            if (t.length < 500) throw new Error('short body ' + t.length);
            return t;
          } catch (e) {
            lastErr = e;
            await sleep(1500);
          }
        }
        throw lastErr;
      };
      try {
        const assets = JSON.parse(await get(UBO_ASSETS_URL));
        sources = sourcesWithExtras(pickDefaultAssets(assets));
        const fetched = {};
        await Promise.all(
          sources.map(async (s) => {
            try { fetched[s.url] = await get(s.url); } catch {}
          })
        );
        // keep previously cached texts for lists that failed to refetch
        lists = Object.assign({}, lists, fetched);
        if (!SEED_DIR) writeSeedDir(SEED_CACHE, lists, sources);
      } catch (e) {
        info('seed', 'list fetch for seeding failed: ' + String(e).slice(0, 120));
      }
    }
    // Pad sources without a cached text with an empty list so the extension
    // takes the cache branch instead of fetching them live (deterministic run).
    const missing = [];
    for (const s of sources) {
      if (!(s.url in lists)) {
        lists[s.url] = '';
        missing.push(s.name || s.url);
      }
    }
    if (sources.length) {
      seed = { lists, sources };
      const nonEmpty = Object.values(lists).filter((t) => t.length > 0).length;
      info('seed', `${Object.keys(lists).length} lists (${nonEmpty} non-empty), ${Object.values(lists).reduce((a, t) => a + t.length, 0)} chars${fromDir && !flag('refresh-seed') ? ' from ' + SEED_SRC : ' fetched'}`);
      if (missing.length) check('seed:all-lists-cached', false, 'missing (empty in seed): ' + missing.join(', '), 'WARN');
    }
  }
}

const chromeArgs = [
  ...(HEADED ? [] : ['--headless=new']),
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profileDir}`,
  `--load-extension=${EXT}`,
  `--disable-extensions-except=${EXT}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--window-size=1600,1000',
  'about:blank',
];
const chrome = spawn(chromePath, chromeArgs, { stdio: 'ignore' });

const report = { startedAt: new Date().toISOString(), chrome: chromePath, checks: results, resources: {}, problems };
let exitCode = 0;

try {
  // wait for targets: page + extension service worker
  let tg = null;
  for (let i = 0; i < 150; i++) {
    try { tg = await listTargets(port); } catch { await sleep(200); continue; }
    if (tg.some((t) => t.type === 'page') && tg.some((t) => t.type === 'service_worker' && isOurSw(t))) break;
    await sleep(200);
  }
  if (!tg) throw new Error('browser did not start');
  const sw = tg.find((t) => t.type === 'service_worker' && isOurSw(t));
  const page = tg.find((t) => t.type === 'page');
  if (!sw) throw new Error('extension service worker target not found');
  if (!page) throw new Error('page target not found');
  info('extension', sw.url);
  const swReady = await waitSwApi(sw.webSocketDebuggerUrl);
  check('extension:sw-api-ready', swReady, swReady ? 'chrome.storage отвечает' : 'chrome.storage не поднялся за 15с');

  // seed list cache straight into chrome.storage.local before any navigation
  if (seed && swReady) {
    const t0 = Date.now();
    const seedPayload = JSON.stringify({
      [SOURCES_KEY]: { ts: Date.now(), sources: seed.sources },
      [CACHE_KEY]: { ts: Date.now(), lists: seed.lists },
    });
    const ok = await evalIn(
      sw.webSocketDebuggerUrl,
      `(async () => { await chrome.storage.local.set(${escapeUnsafeChars(seedPayload)}); return 'seeded'; })()`
    );
    info('seed-set', `${ok} in ${Date.now() - t0}ms`);
  }

  const pc = await connect(page.webSocketDebuggerUrl);
  await pc.send('Page.enable');
  await pc.send('Runtime.enable');

  // 1. yandex.ru/pogoda — AdGuard Popups (matches-path procedural) hides Money slots
  const tNav = Date.now();
  await pc.send('Page.navigate', { url: 'https://yandex.ru/pogoda/ru?lat=55.755863&lon=37.6177' });
  const w1 = await waitHidden(page.webSocketDebuggerUrl, PROBE_POGODA, true, TIMEOUT_MS);
  check('pogoda:ad-slots-hidden', !w1.timeout && w1.st && w1.st.hidden === w1.st.total,
    w1.st ? `hidden ${w1.st.hidden}/${w1.st.total} in ${w1.ms}ms (nav+load ${Date.now() - tNav}ms)` : 'probe failed');
  info('pogoda:details', JSON.stringify(w1.st));
  await sleep(1500);
  const pogodaSettled = await evalIn(page.webSocketDebuggerUrl, PROBE_POGODA);
  check('pogoda:still-hidden-later', pogodaSettled.total > 0 && pogodaSettled.hidden === pogodaSettled.total, JSON.stringify(pogodaSettled));

  // 2. F5: procedural matches-path rules must re-apply after reload
  await sleep(2000);
  await pc.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const st = { styleAt: null, hiddenAt: null, startAt: Math.round(performance.now()) };
      window.__abrsF5 = st;
      const check = () => {
        if (st.styleAt == null && document.querySelector('style[data-abrs-cache]')) st.styleAt = Math.round(performance.now());
        if (st.hiddenAt == null) {
          const el = document.querySelector('div[class^="MainPage_topBlockWithMoney_"]') || document.querySelector('li[class^="AppForecastMoney_wrap_"]');
          if (el && getComputedStyle(el).display === 'none') st.hiddenAt = Math.round(performance.now());
        }
        if (st.styleAt != null && st.hiddenAt != null) obs.disconnect();
      };
      const obs = new MutationObserver(check);
      obs.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['style'] });
      try { check(); } catch (e) {}
    })()`,
  });
  await pc.send('Page.reload', { ignoreCache: false });
  const w2 = await waitHidden(page.webSocketDebuggerUrl, PROBE_POGODA, true, 15000);
  let f5t = null;
  try { f5t = await evalIn(page.webSocketDebuggerUrl, 'JSON.stringify(window.__abrsF5 || null)'); } catch {}
  check('pogoda:f5-hidden', !w2.timeout && w2.st && w2.st.hidden === w2.st.total,
    w2.st ? `hidden ${w2.st.hidden}/${w2.st.total} in ${w2.ms}ms, cacheStyle=${w2.st.cacheStyle}, pageTiming=${f5t}` : 'probe failed');

  // 3. ya.ru: main-page banner hidden; feed ad cards are measured (informational)
  await pc.send('Page.navigate', { url: 'https://ya.ru/' });
  await sleep(6000);
  let ya = null;
  try { ya = await evalIn(page.webSocketDebuggerUrl, PROBE_YA); } catch {}
  if (ya) {
    if (ya.bannerTotal > 0) check('ya:main-home-banner-hidden', ya.bannerHidden === ya.bannerTotal, `hidden ${ya.bannerHidden}/${ya.bannerTotal}`);
    else info('ya:main-home-banner', 'not present on page');
    if (ya.cardTotal > 0) check('ya:feed-ad-cards-hidden', ya.cardHidden === ya.cardTotal, `hidden ${ya.cardHidden}/${ya.cardTotal}`, 'WARN');
    else info('ya:feed-ad-cards', 'no feed ad cards served in this run');
  } else {
    info('ya:probe', 'page did not evaluate (skip)');
  }

  // 4. clean page: nothing over-hidden
  await pc.send('Page.navigate', { url: 'https://example.com/' });
  await sleep(3000);
  const clean = await evalIn(page.webSocketDebuggerUrl, PROBE_CLEAN);
  check('sanity:example-com', clean.bodyDisplay !== 'none' && clean.textLen > 50 && clean.visibleTextEls > 0, JSON.stringify(clean));

  // 5. storage / SW state
  const state = JSON.parse(
    await evalIn(
      sw.webSocketDebuggerUrl,
      `(async () => {
        const s = await chrome.storage.local.get(['cosmeticEnabled','networkEnabled','listMetaV1','dnrLiveV1','diagLogV1','allowlist','userHide','dnrDeltaV1']);
        let dyn = 0, sets = [];
        try { dyn = (await chrome.declarativeNetRequest.getDynamicRules()).length; } catch {}
        try { sets = await chrome.declarativeNetRequest.getEnabledRulesets(); } catch {}
        const diag = (s.diagLogV1 || []).slice(-200);
        const bad = diag.filter(e => /error|withheld|exception|failed/i.test(e.m)).map(e => e.m);
        return JSON.stringify({
          cosmeticEnabled: s.cosmeticEnabled, networkEnabled: s.networkEnabled,
          allowlist: s.allowlist || [], userHide: s.userHide || {},
          listMeta: s.listMetaV1 || null,
          dnr: { dynamicRules: dyn, enabledRulesets: sets.length },
          dnrLive: s.dnrLiveV1 ? { count: s.dnrLiveV1.count, anomaly: !!s.dnrLiveV1.anomaly, error: s.dnrLiveV1.error || null } : null,
          dnrDelta: s.dnrDeltaV1 ? { base: Array.isArray(s.dnrDeltaV1.base) ? s.dnrDeltaV1.base.length : (Array.isArray(s.dnrDeltaV1.hosts) ? s.dnrDeltaV1.hosts.length : -1), added: s.dnrDeltaV1.added || 0, rules: s.dnrDeltaV1.rules || 0, ts: s.dnrDeltaV1.ts || null } : null,
          diagBad: bad, diagTail: diag.slice(-6).map(e => new Date(e.t).toLocaleTimeString('ru-RU', { hour12: false }) + ' ' + e.m)
        });
      })()`
    )
  );
  check('storage:cosmetic+network-enabled', state.cosmeticEnabled === true && state.networkEnabled === true, JSON.stringify({ c: state.cosmeticEnabled, n: state.networkEnabled }));
  const lm = state.listMeta || {};
  check('storage:lists-healthy', lm.anomaly !== true && (lm.failed || 0) === 0, `lists=${lm.lists} bytes=${lm.bytes} failed=${lm.failed} anomaly=${lm.anomaly} pending=${lm.quorumPendingSince || null}`, 'WARN');
  check('storage:dnr-live', state.dnrLive && state.dnrLive.count > 0 && !state.dnrLive.anomaly, JSON.stringify(state.dnrLive), 'WARN');
  check('storage:dnr-delta-baseline', state.dnrDelta && state.dnrDelta.base > 0, JSON.stringify(state.dnrDelta), 'WARN');
  check('storage:dnr-static', state.dnr.enabledRulesets > 0 && state.dnr.dynamicRules > 0, `rulesets=${state.dnr.enabledRulesets} dynamic=${state.dnr.dynamicRules}`);
  check('diag:no-error-lines', state.diagBad.length === 0, state.diagBad.slice(0, 3).join(' | ') || 'clean');
  info('diag:tail', state.diagTail.join(' | '));

  // 6. resources
  const bws = await (async () => {
    const v = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    return v.webSocketDebuggerUrl;
  })();
  let cpu = null;
  try {
    const bc = await connect(bws);
    const pi = await bc.send('SystemInfo.getProcessInfo');
    bc.close();
    const byType = {};
    for (const p of pi.processInfo || []) {
      byType[p.type] = byType[p.type] || { n: 0, cpuSec: 0 };
      byType[p.type].n++;
      byType[p.type].cpuSec = Math.round((byType[p.type].cpuSec + (p.cpuTime || 0)) * 100) / 100;
    }
    cpu = byType;
  } catch (e) {
    info('resources:cpu', 'SystemInfo unavailable: ' + String(e).slice(0, 80));
  }
  let mem = null;
  try {
    const m = await evalIn(page.webSocketDebuggerUrl, `(() => { const m = performance.memory || {}; return JSON.stringify({ jsHeapUsedMB: Math.round((m.usedJSHeapSize||0)/1048576*10)/10, jsHeapTotalMB: Math.round((m.totalJSHeapSize||0)/1048576*10)/10, nodes: document.getElementsByTagName('*').length }); })()`);
    mem = JSON.parse(m);
  } catch {}
  const osM = osMetrics(profileDir);
  report.resources = { cpuByProcessType: cpu, pageMetrics: mem, os: osM };
  info('resources:cpu', JSON.stringify(cpu || 'n/a'));
  info('resources:page', JSON.stringify(mem || 'n/a'));
  info('resources:os', osM ? `rss=${osM.rssMB}MB cpu=${osM.cpuSec}s processes=${osM.processes}` : 'n/a');

  try { pc.close(); } catch {}
} catch (e) {
  check('bench:run', false, String((e && e.stack) || e).split('\n').slice(0, 3).join(' | '));
  exitCode = 1;
} finally {
  try { chrome.kill(); } catch {}
  if (!KEEP && fs.existsSync(profileDir)) {
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

report.finishedAt = new Date().toISOString();
report.summary = { pass: results.filter((r) => r.ok && !r.info).length, fail: problems.filter((p) => p.level === 'FAIL').length, warn: problems.filter((p) => p.level === 'WARN').length };
if (problems.some((p) => p.level === 'FAIL')) exitCode = 1;
console.log(`\nBENCH ${exitCode ? 'FAILED' : 'OK'}: pass=${report.summary.pass} fail=${report.summary.fail} warn=${report.summary.warn}`);
if (problems.length) {
  console.log('PROBLEMS:');
  for (const p of problems) console.log(`  [${p.level}] ${p.name}: ${p.detail}`);
}
if (JSON_OUT) {
  fs.writeFileSync(JSON_OUT, JSON.stringify(report, null, 2));
  console.log('report:', JSON_OUT);
}
process.exit(exitCode);
