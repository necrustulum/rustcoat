// Adblock Rust — content script (document_start, all frames).
// 1. Collects classes/ids present on the page and asks the background which
//    generic cosmetic selectors should be hidden.
// 2. Receives engine procedural actions (has-text / upward / xpath /
//    remove-attr / remove-class / style) from the background and applies them
//    with DOM APIs only — rule strings are data, validated by ProcLib.

(() => {
  let pending = false;
  let lastRun = 0;
  const THROTTLE_MS = 800;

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

  function ask() {
    if (pending) return;
    const now = Date.now();
    if (now - lastRun < THROTTLE_MS) return;
    lastRun = now;
    pending = true;
    const { classes, ids } = collect();
    if (!classes.length && !ids.length) {
      pending = false;
      return;
    }
    try {
      chrome.runtime.sendMessage(
        { type: 'genericHide', url: location.href, classes, ids },
        () => {
          void chrome.runtime.lastError;
          pending = false;
        }
      );
    } catch (_) {
      pending = false;
    }
  }

  function startObserver() {
    try {
      const mo = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.addedNodes && m.addedNodes.length) {
            ask();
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

  function applyAction(el, action) {
    if (!el || !el.style) return;
    if (action.type === 'hide') {
      el.style.setProperty('display', 'none', 'important');
    } else if (action.type === 'style') {
      for (const [prop, value] of action.decls) el.style.setProperty(prop, value, 'important');
    } else if (action.type === 'remove-attr') {
      try {
        el.removeAttribute(action.arg);
      } catch (_) {}
    } else if (action.type === 'remove-class') {
      try {
        el.classList.remove(action.arg);
      } catch (_) {}
    }
  }

  function runRule(rule) {
    const lib = window.ProcLib;
    if (!lib) return;
    const steps = rule.steps;
    let set = null;
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i];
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
    procTimer = setTimeout(runProcedural, 250);
  }

  function setProcedural(rawRules) {
    if (!window.ProcLib) return 0;
    procRules = window.ProcLib.compileRules(rawRules);
    scheduleProcedural();
    if (!procObserver && procRules.length) {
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

  try {
    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
      if (msg && msg.type === 'procedural') {
        const count = setProcedural(msg.rules || []);
        sendResponse({ ok: true, count });
      }
      return undefined;
    });
  } catch (_) {}

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      ask();
      startObserver();
      scheduleProcedural();
    });
  } else {
    ask();
    startObserver();
    scheduleProcedural();
  }
})();
