// RustCoat — content script (document_start, all frames).
// 1. Collects classes/ids present on the page and asks the background which
//    generic cosmetic selectors should be hidden.
// 2. Receives engine procedural actions (has-text / upward / xpath /
//    remove-attr / remove-class / style) from the background and applies them
//    with DOM APIs only — rule strings are data, validated by ProcLib.

(() => {
  let pending = false;
  let lastRun = 0;
  const THROTTLE_MS = 800;

  // Cosmetic apply is best-effort at document_start: if the service worker
  // (and its wasm engine) is not up yet on a fresh/refresh load the first ask
  // answers ok:false. Keep retrying until selectors actually applied.
  let appliedOnce = false;
  let retryTimer = 0;
  const RETRY_MS = 600;
  const MAX_RETRIES = 30;

  function collect() {
    const classes = new Set();
    const ids = new Set();
    const els = document.querySelectorAll('[class],[id]');
    const limit = 4000;
    let n = 0;
    for (const el of els) {
      if (++n > limit) break;
      if (el.id) ids.add(el.id);
      if (el.classList) for (const c of el.classList) classes.add(c);
    }
    return {
      classes: Array.from(classes).slice(0, 1500),
      ids: Array.from(ids).slice(0, 1500),
    };
  }

  function stopRetries() {
    if (retryTimer) { clearTimeout(retryTimer); retryTimer = 0; }
  }

  function ask(force) {
    if (pending) return;
    if (!force && appliedOnce) { stopRetries(); return; }
    const now = Date.now();
    if (!force && now - lastRun < THROTTLE_MS) return;
    lastRun = now;
    pending = true;
    const { classes, ids } = collect();
    try {
      chrome.runtime.sendMessage(
        { type: 'genericHide', url: location.href, classes, ids },
        (resp) => {
          void chrome.runtime.lastError;
          pending = false;
          if (resp && resp.ok) {
            appliedOnce = true;
            stopRetries();
            // The content script owns cosmetic CSS now (SW returns selectors
            // instead of scripting.insertCSS) so the toggle can remove it.
            if (Array.isArray(resp.selectors)) setStyleNode('data-abrs-engine', resp.selectors);
            if (resp.disabled) {
              setStyleNode('data-abrs-engine', []);
              setProcedural([]);
            } else {
              setProcedural(Array.isArray(resp.procedural) ? resp.procedural : []);
            }
          } else {
            scheduleRetry();
          }
        }
      );
    } catch (_) {
      pending = false;
      scheduleRetry();
    }
  }

  function scheduleRetry() {
    if (retryTimer || appliedOnce) return;
    if (retryLeft <= 0) retryLeft = MAX_RETRIES;
    if (--retryLeft <= 0) return;
    retryTimer = setTimeout(() => { retryTimer = 0; ask(true); }, RETRY_MS);
  }

  // Re-ask path: visibility change / pageshow / explicit nudge from the SW.
  function refresh() {
    if (appliedOnce) return;
    stopRetries();
    retryLeft = MAX_RETRIES;
    ask(true);
  }

  function startObserver() {
    try {
      const mo = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.addedNodes && m.addedNodes.length) {
            // collect() walks the DOM; run it in an idle slot, not inside the
            // mutation microtask that may land before the first paint.
            whenIdle(() => ask(false));
            break;
          }
        }
      });
      mo.observe(document.documentElement || document, {
        childList: true,
        subtree: true,
      });
    } catch (_) {}
  }

  // --- procedural cosmetic actions -----------------------------------------

  let procRules = [];
  let procTimer = 0;
  let procObserver = null;
  let retryLeft = MAX_RETRIES;
  // Undo log for procedural actions: when cosmetic filtering is switched off
  // (or rules become empty) we restore the DOM mutations we made.
  const procUndo = new Map();

  function rememberUndo(el, key, fn) {
    let m = procUndo.get(el);
    if (!m) {
      m = new Map();
      procUndo.set(el, m);
    }
    if (!m.has(key)) m.set(key, fn);
  }

  function restoreProcedural() {
    if (procTimer) {
      clearTimeout(procTimer);
      procTimer = 0;
    }
    if (procObserver) {
      try { procObserver.disconnect(); } catch (_) {}
      procObserver = null;
    }
    for (const m of procUndo.values()) {
      for (const fn of m.values()) {
        try { fn(); } catch (_) {}
      }
    }
    procUndo.clear();
    procRules = [];
  }

  // Content-owned <style> nodes: engine selectors, cached fast-path selectors
  // and picker userHide. Shared helper so the cosmetic toggle can create,
  // replace and remove them (no scripting.insertCSS left in the page).
  function setStyleNode(attr, selectors) {
    try {
      const good = (Array.isArray(selectors) ? selectors : []).filter(
        (x) => typeof x === 'string' && x && (!window.ProcLib || window.ProcLib.isSafeSelector(x))
      );
      let st = document.querySelector('style[' + attr + ']');
      if (!good.length) {
        if (st) st.remove();
        return;
      }
      if (!st) {
        st = document.createElement('style');
        st.setAttribute(attr, '1');
        const put = () => {
          const root = document.documentElement;
          if (!root) return false;
          (document.head || root).appendChild(st);
          return true;
        };
        if (!put()) {
          const obs = new MutationObserver(() => {
            if (put()) obs.disconnect();
          });
          obs.observe(document, { childList: true, subtree: false });
        }
      }
      st.textContent = good.map((x) => x + ' { display: none !important; }').join('\n');
    } catch (_) {}
  }

  // Defer non-essential main-thread work (collect() over the DOM, the
  // generic class/id ask) off the first-paint path: the cached site selectors
  // and procedural rules are already applied at document_start, the generic
  // pass can safely wait for an idle slot.
  function whenIdle(fn) {
    try {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(() => fn(), { timeout: 1500 });
      else setTimeout(fn, 200);
    } catch (_) {
      setTimeout(fn, 200);
    }
  }

  function applyAction(el, action) {
    if (!el || !el.style) return;
    if (action.type === 'hide') {
      const prev = el.style.getPropertyValue('display');
      const prio = el.style.getPropertyPriority('display');
      rememberUndo(el, 'display', () => {
        if (prev) el.style.setProperty('display', prev, prio);
        else el.style.removeProperty('display');
      });
      el.style.setProperty('display', 'none', 'important');
    } else if (action.type === 'style') {
      for (const [prop, value] of action.decls) {
        const prev = el.style.getPropertyValue(prop);
        const prio = el.style.getPropertyPriority(prop);
        rememberUndo(el, 'style:' + prop, () => {
          if (prev) el.style.setProperty(prop, prev, prio);
          else el.style.removeProperty(prop);
        });
        el.style.setProperty(prop, value, 'important');
      }
    } else if (action.type === 'remove-attr') {
      if (el.hasAttribute(action.arg)) {
        const old = el.getAttribute(action.arg);
        rememberUndo(el, 'attr:' + action.arg, () => {
          try { el.setAttribute(action.arg, old); } catch (_) {}
        });
        try { el.removeAttribute(action.arg); } catch (_) {}
      }
    } else if (action.type === 'remove-class') {
      if (el.classList.contains(action.arg)) {
        rememberUndo(el, 'class:' + action.arg, () => {
          try { el.classList.add(action.arg); } catch (_) {}
        });
        try { el.classList.remove(action.arg); } catch (_) {}
      }
    }
  }

  function runRule(rule) {
    const lib = window.ProcLib;
    if (!lib) return;
    const steps = rule.steps;
    let set = null;
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
      if (st.type === 'matches-path') {
        if (!lib.matchesPath(st.arg, location.pathname + location.search)) return;
        continue;
      }
      if (st.type === 'css-selector' && set === null) {
        let nodes;
        try {
          nodes = document.querySelectorAll(st.arg);
        } catch (_) {
          return;
        }
        set = Array.from(nodes);
      } else if (st.type === 'css-selector') {
        // refine: keep elements matching the selector as filter
        set = set.filter((el) => {
          try {
            return el.matches(st.arg);
          } catch (_) {
            return false;
          }
        });
      } else if (st.type === 'has-text') {
        const needle = st.arg.toLowerCase();
        set = set.filter((el) => (el.textContent || '').toLowerCase().includes(needle));
      } else if (st.type === 'upward') {
        set = set.map((el) => {
          let cur = el;
          for (let k = 0; k < st.arg && cur; k++) cur = cur.parentElement;
          return cur;
        }).filter(Boolean);
      } else if (st.type === 'xpath') {
        const out = [];
        try {
          const snap = document.evaluate(st.arg, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
          for (let k = 0; k < snap.snapshotLength; k++) out.push(snap.snapshotItem(k));
        } catch (_) {}
        set = set ? set.concat(out) : out;
      }
    }
    if (!set) return;
    for (const el of set) applyAction(el, rule.action);
  }

  function runProcedural() {
    procTimer = 0;
    if (!procRules.length || !window.ProcLib) return;
    for (const rule of procRules) {
      try {
        runRule(rule);
      } catch (_) {}
    }
  }

  function scheduleProcedural() {
    if (procTimer) return;
    // Run on the next task, not after 250ms: Yandex Images inserts a skeleton
    // ad card and replaces it with the real creative within ~250ms. A delayed
    // run misses the skeleton selector (:has(...Wrapper_skeleton)) and the card
    // becomes visible. applyAction sets inline display:none, which then stays
    // on the element after the skeleton is gone.
    procTimer = setTimeout(runProcedural, 0);
  }

  function setProcedural(rawRules) {
    if (!window.ProcLib) return 0;
    const next = window.ProcLib.compileRules(rawRules);
    if (!next.length) {
      restoreProcedural();
      return 0;
    }
    procRules = next;
    scheduleProcedural();
    if (!procObserver) {
      try {
        procObserver = new MutationObserver(() => scheduleProcedural());
        procObserver.observe(document.documentElement || document, {
          childList: true,
          subtree: true,
        });
      } catch (_) {}
    }
    return procRules.length;
  }

  // --- user hide rules (picker): content-owned <style data-abrs-userhide> ----
  // The SW no longer injects userHide into its CSS: the content script renders
  // the rules itself from chrome.storage.local — perm `userHide` and temp
  // `userHideTempV1` entries whose `until > now`. chrome.storage.onChanged
  // re-renders the style, so adding / deleting a rule in the picker panel or
  // the popup hides / un-hides the element instantly, without a reload; the
  // same style is applied at document_start (before first paint).
  let userHideTimer = 0;
  function renderUserHide(permRaw, tempRaw) {
    try {
      if (userHideTimer) {
        clearTimeout(userHideTimer);
        userHideTimer = 0;
      }
      const host = location.hostname;
      const lib = window.ProcLib;
      const out = [];
      const seen = new Set();
      const add = (s) => {
        if (typeof s === 'string' && s && !seen.has(s) && (!lib || lib.isSafeSelector(s))) {
          seen.add(s);
          out.push(s);
        }
      };
      const now = Date.now();
      const pl = permRaw && typeof permRaw === 'object' && Array.isArray(permRaw[host]) ? permRaw[host] : [];
      for (const s of pl) add(s);
      const tl = tempRaw && typeof tempRaw === 'object' && Array.isArray(tempRaw[host]) ? tempRaw[host] : [];
      let nextUntil = 0;
      for (const e of tl) {
        if (!e || typeof e.selector !== 'string') continue;
        const until = Number(e.until);
        if (!Number.isFinite(until) || until <= now) continue;
        add(e.selector);
        if (!nextUntil || until < nextUntil) nextUntil = until;
      }
      let st = document.querySelector('style[data-abrs-userhide]');
      if (!out.length) {
        if (st) st.remove();
      } else {
        if (!st) {
          st = document.createElement('style');
          st.setAttribute('data-abrs-userhide', '1');
          const put = () => {
            const root = document.documentElement;
            if (!root) return false;
            (document.head || root).appendChild(st);
            return true;
          };
          if (!put()) {
            const obs = new MutationObserver(() => {
              if (put()) obs.disconnect();
            });
            obs.observe(document, { childList: true, subtree: false });
          }
        }
        st.textContent = out.map((x) => x + ' { display: none !important; }').join('\n');
      }
      // Temp rules expire while the page stays open: re-render right after the
      // nearest `until` (bounded to 24 h so a very long ttl does not overflow).
      if (nextUntil) {
        const wait = Math.min(Math.max(250, nextUntil - now + 250), 24 * 3600 * 1000);
        userHideTimer = setTimeout(applyUserHide, wait);
      }
    } catch (_) {}
  }
  function applyUserHide() {
    try {
      if (!chrome.storage || !chrome.storage.local) return;
      chrome.storage.local.get(['userHide', 'userHideTempV1', 'cosmeticEnabled'], (s) => {
        try {
          void chrome.runtime.lastError;
          if (s && s.cosmeticEnabled === false) {
            renderUserHide(null, null);
            return;
          }
          renderUserHide(s && s.userHide, s && s.userHideTempV1);
        } catch (_) {}
      });
    } catch (_) {}
  }
  function onCosmeticEnabled(enabled) {
    if (!enabled) {
      stopRetries();
      setStyleNode('data-abrs-engine', []);
      setStyleNode('data-abrs-cache', []);
      setStyleNode('data-abrs-userhide', []);
      setProcedural([]);
      return;
    }
    appliedOnce = false;
    retryLeft = MAX_RETRIES;
    stopRetries();
    applyUserHide();
    applyCachedSelectors();
    ask(true);
  }
  try {
    if (chrome.storage && chrome.storage.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes.cosmeticEnabled) onCosmeticEnabled(changes.cosmeticEnabled.newValue !== false);
        if (changes.userHide || changes.userHideTempV1) applyUserHide();
      });
    }
  } catch (_) {}

  // --- fast-path cached cosmetic CSS + procedural (before first paint) ------
  // The SW stores the last applied payload per host in chrome.storage.local
  // (one key per host: cosmeticCacheV1:<host> = {selectors, procedural}; see
  // cosmetic_cache.js). Reading it here and injecting the <style>/procedural
  // rules at document_start hides the ad slots before first paint and without
  // waiting for the (possibly sleeping) service worker to wake up and
  // deserialize the engine — otherwise a refresh (F5) flashes ads for the time
  // the engine takes to come up. Selectors are re-validated with the same
  // ProcLib whitelist the SW uses; procedural rules are compiled by ProcLib.
  function applyCachedSelectors() {
    try {
      if (!chrome.storage || !chrome.storage.local) return;
      const key = 'cosmeticCacheV1:' + location.hostname;
      chrome.storage.local.get([key, 'cosmeticEnabled'], (s) => {
        try {
          void chrome.runtime.lastError;
          if (s && s.cosmeticEnabled === false) {
            setStyleNode('data-abrs-cache', []);
            return;
          }
          const entry = s && s[key];
          if (!entry || typeof entry !== 'object') return;
          setStyleNode('data-abrs-cache', Array.isArray(entry.selectors) ? entry.selectors : []);
          if (Array.isArray(entry.procedural) && entry.procedural.length) {
            setProcedural(entry.procedural);
          }
        } catch (_) {}
      });
    } catch (_) {}
  }

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'procedural') {
        const count = setProcedural(msg.rules || []);
        sendResponse({ ok: true, count });
      } else if (msg && msg.type === 'cosmeticRefresh') {
        refresh();
        sendResponse({ ok: true });
      }
      return undefined;
    });
  } catch (_) {}

  // First ask at document_start itself (empty classes/ids): the SW applies the
  // URL-specific hide selectors for this frame's new document immediately.
  // Cached CSS goes in first (synchronously with the first ask) so the page
  // never paints the ad slots while the SW wakes up.
  applyUserHide();
  applyCachedSelectors();
  ask(true);
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      startObserver();
      scheduleProcedural();
      whenIdle(() => ask(true));
    });
  } else {
    startObserver();
    scheduleProcedural();
  }

  // Best-effort re-ask while the page is visible: catches the case where the
  // engine finishes building right after document_start raced past us.
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') refresh();
    });
    window.addEventListener('pageshow', refresh);
  } catch (_) {}
})();