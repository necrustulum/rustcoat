// Scriptlet implementations, injected into the page's MAIN world via
// chrome.scripting.executeScript({func, args}) — the function must be
// self-contained (no closures/imports): executeScript serializes its source.
// Only whitelisted names reach here; args are plain data values, never code.

export function runScriptlets(batch) {
  if (!Array.isArray(batch)) return 0;
  const marks = window.__adbrScriptlets || (window.__adbrScriptlets = { applied: Object.create(null), timers: [] });
  let applied = 0;

  function onReady(fn) {
    if (document.documentElement || document.readyState !== 'loading') {
      try { fn(document); } catch (_) {}
    } else {
      document.addEventListener('DOMContentLoaded', () => { try { fn(document); } catch (_) {} }, { once: true });
    }
  }

  function chainTarget(prop, makeDesc, tries) {
    // prop may be "a.b.c": try to define on the parent object, retrying while
    // the parent is not yet created by the page.
    const parts = String(prop).split('.').filter(Boolean);
    if (!parts.length) return;
    // second line of defence against prototype pollution
    if (parts.some((p) => /^(__proto__|prototype|constructor)$/i.test(p))) return;
    const define = () => {
      let parent = window;
      for (let i = 0; i < parts.length - 1; i++) {
        parent = parent[parts[i]];
        if (!parent || typeof parent !== 'object') return false;
      }
      const last = parts[parts.length - 1];
      try {
        Object.defineProperty(parent, last, makeDesc(last));
        return true;
      } catch (_) {
        return true; // non-configurable already: nothing more to do
      }
    };
    if (define()) return;
    let n = tries || 40;
    const id = setInterval(() => {
      if (define() || --n <= 0) clearInterval(id);
    }, 100);
    marks.timers.push(id);
  }

  function literal(v) {
    const s = String(v == null ? '' : v);
    if (s === 'true') return true;
    if (s === 'false') return false;
    if (s === 'null') return null;
    if (s === 'undefined') return undefined;
    if (s === 'noopFunc') return function () {};
    if (s === 'trueFunc') return function () { return true; };
    if (s === 'falseFunc') return function () { return false; };
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    return s;
  }

  const impl = {
    aopr(prop) {
      chainTarget(prop, (last) => ({
        get() { throw new ReferenceError(last + ' is not defined'); },
        set() {},
        enumerable: false,
        configurable: true,
      }));
    },
    aopw(prop) {
      chainTarget(prop, (last) => ({
        get() { return window[last]; },
        set() {},
        enumerable: false,
        configurable: true,
      }));
    },
    acs(prop, pattern) {
      // abort-current-script: throwing getter on the property; when a pattern
      // is given, only throw for an inline script whose text contains it.
      const pat = pattern == null ? '' : String(pattern);
      chainTarget(prop, (last) => ({
        get() {
          if (pat) {
            let src = '';
            try {
              const cs = document.currentScript;
              src = (cs && (cs.textContent || cs.src)) || '';
            } catch (_) {}
            if (!String(src).includes(pat)) return undefined;
          }
          throw new ReferenceError(last + ' is not defined');
        },
        set() {},
        enumerable: false,
        configurable: true,
      }));
    },
    'json-prune'() {
      // uBO `json-prune prop1 prop2` and AdGuard `json-prune('seatbid rtb direct')`:
      // one argument may carry several whitespace-separated property names.
      const needleList = Array.prototype.slice.call(arguments).flatMap((a) => String(a).split(/\s+/).filter(Boolean));
      const prune = (o, depth) => {
        if (!o || typeof o !== 'object' || depth > 8) return o;
        for (const needle of needleList) {
          const path = needle.split('.');
          let holder = o;
          for (let i = 0; i < path.length - 1 && holder; i++) holder = holder[path[i]];
          if (holder && typeof holder === 'object') delete holder[path[path.length - 1]];
        }
        for (const k of Object.keys(o)) prune(o[k], depth + 1);
        return o;
      };
      const origParse = JSON.parse;
      JSON.parse = function () {
        const obj = origParse.apply(JSON, arguments);
        try { prune(obj, 0); } catch (_) {}
        return obj;
      };
      // Yandex (and many SPAs) consume ad payloads via fetch(...).json(); that
      // path uses the spec's JSON.parse operation, not the overridable global,
      // so hook Response.prototype.json too (uBO/AdGuard json-prune does).
      try {
        const origJson = Response.prototype.json;
        if (typeof origJson === 'function') {
          Response.prototype.json = function () {
            return origJson.apply(this, arguments).then((obj) => {
              try { prune(obj, 0); } catch (_) {}
              return obj;
            });
          };
        }
      } catch (_) {}
    },
    'set-local-storage-item'(key, value) {
      try {
        if (!key) return;
        if (value === '$remove$') window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, literal(value == null ? '' : value) + '');
      } catch (_) {}
    },
    'set-session-storage-item'(key, value) {
      try {
        if (!key) return;
        if (value === '$remove$') window.sessionStorage.removeItem(key);
        else window.sessionStorage.setItem(key, literal(value == null ? '' : value) + '');
      } catch (_) {}
    },
    'set-cookie'(name, value, path) {
      if (!name) return;
      try {
        // simplified uBO mapping: keyword true/yes/accept/ok -> "accept",
        // false/no/reject -> "reject"; anything else is written literally.
        let v = value == null ? '' : String(value);
        const kw = v.toLowerCase();
        if (['true', 'yes', 'accept', 'ok', 'allow'].includes(kw)) v = 'accept';
        else if (['false', 'no', 'reject', 'deny'].includes(kw)) v = 'reject';
        const p = path ? String(path) : '/';
        const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
        if (desc && desc.set) {
          Object.defineProperty(document, 'cookie', {
            configurable: true,
            get() { return desc.get.call(this); },
            set(x) {
              try {
                const cn = String(x).split('=')[0].trim();
                if (cn === name) { desc.set.call(this, name + '=' + v + '; path=' + p); return; }
              } catch (_) {}
              desc.set.call(this, x);
            },
          });
        }
        document.cookie = name + '=' + v + '; path=' + p;
      } catch (_) {}
    },
    'remove-node-text'(nodeNames, textMatch) {
      const names = String(nodeNames || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const needle = textMatch == null ? '' : String(textMatch);
      const run = () => {
        try {
          const all = document.querySelectorAll(names.length ? names.join(',') : '*');
          for (const el of all) {
            if (!needle || (el.textContent || '').includes(needle)) {
              try { el.remove(); } catch (_) {}
            }
          }
        } catch (_) {}
      };
      onReady(run);
      const id = setInterval(run, 500);
      marks.timers.push(id);
      setTimeout(() => clearInterval(id), 15000);
    },
    'remove-attr'(attr, selector) {
      const a = String(attr || '').trim();
      if (!a || !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(a)) return;
      const sel = selector ? String(selector) : '[' + a + ']';
      const run = () => {
        try {
          for (const el of document.querySelectorAll(sel)) {
            try { el.removeAttribute(a); } catch (_) {}
          }
        } catch (_) {}
      };
      onReady(run);
      const id = setInterval(run, 500);
      marks.timers.push(id);
      setTimeout(() => clearInterval(id), 15000);
    },
    'remove-class'(cls, selector) {
      const c = String(cls || '').trim();
      if (!c || !/^[A-Za-z0-9_-]+$/.test(c)) return;
      const sel = selector ? String(selector) : '';
      const run = () => {
        try {
          const all = document.querySelectorAll(sel || '[class]');
          for (const el of all) {
            try { el.classList.remove(c); } catch (_) {}
          }
        } catch (_) {}
      };
      onReady(run);
      const id = setInterval(run, 500);
      marks.timers.push(id);
      setTimeout(() => clearInterval(id), 15000);
    },
    'addeventlistener-defuser'(typeNeedle, listenerNeedle) {
      // uBO: addEventListener-defuser(type, pattern, runAt?); aeld is an alias.
      // empty type matches any event type; empty pattern blocks all listeners
      // of that type.
      const t = String(typeNeedle || '').toLowerCase();
      const l = String(listenerNeedle || '');
      const orig = EventTarget.prototype.addEventListener;
      EventTarget.prototype.addEventListener = function (type, listener) {
        try {
          const ts = String(type || '').toLowerCase();
          if (!t || ts.includes(t)) {
            if (!l) return;
            let src = '';
            try { src = typeof listener === 'function' ? listener.toString() : ''; } catch (_) {}
            if (src.includes(l)) return;
          }
        } catch (_) {}
        return orig.apply(this, arguments);
      };
    },
    'set-constant'(prop, value) {
      const v = literal(value);
      chainTarget(prop, () => ({ get: () => v, set() {}, enumerable: false, configurable: true }));
    },
    aeld(selector) {
      // obsolete: kept out of the registry (aeld is addEventListener-defuser in uBO)
    },
    'remove-cookie'(name) {
      if (!name) return;
      try {
        const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie');
        if (!desc || !desc.set) return;
        Object.defineProperty(document, 'cookie', {
          configurable: true,
          get() { return desc.get.call(this); },
          set(v) {
            try {
              const cn = String(v).split('=')[0].trim();
              if (cn === name) return; // drop the write
            } catch (_) {}
            desc.set.call(this, v);
          },
        });
      } catch (_) {}
    },
    nowoif(needle) {
      const orig = window.open;
      const pat = needle == null ? '' : String(needle);
      window.open = function (url) {
        try {
          if (!pat || String(url).includes(pat)) return null;
        } catch (_) {}
        return orig.apply(window, arguments);
      };
    },
    nostif(needle) {
      const orig = window.setTimeout;
      const pat = needle == null ? '' : String(needle);
      window.setTimeout = function (handler) {
        try {
          if (typeof handler === 'string' && String(handler).includes(pat)) return 0;
        } catch (_) {}
        return orig.apply(window, arguments);
      };
    },
    nowebrtc() {
      try {
        Object.defineProperty(window, 'RTCPeerConnection', { value: undefined, configurable: true, writable: true });
        Object.defineProperty(window, 'webkitRTCPeerConnection', { value: undefined, configurable: true, writable: true });
      } catch (_) {}
    },
    'no-fetch-if'(needle) {
      const orig = window.fetch;
      if (typeof orig !== 'function') return;
      const pat = needle == null ? '' : String(needle);
      window.fetch = function (input) {
        try {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          if (!pat || String(url).includes(pat)) return Promise.reject(new Error('blocked by adblock-rust'));
        } catch (_) {}
        return orig.apply(window, arguments);
      };
    },
    'no-xhr-if'(needle) {
      const XHR = window.XMLHttpRequest;
      if (!XHR || !XHR.prototype) return;
      const open = XHR.prototype.open;
      const send = XHR.prototype.send;
      const pat = needle == null ? '' : String(needle);
      XHR.prototype.open = function (method, url) {
        try {
          this.__abrsAbort = !!pat && String(url).includes(pat);
        } catch (_) {}
        return open.apply(this, arguments);
      };
      XHR.prototype.send = function () {
        if (this.__abrsAbort) {
          try { this.abort(); } catch (_) {}
          return;
        }
        return send.apply(this, arguments);
      };
    },
  };

  for (const item of batch) {
    if (!Array.isArray(item)) continue;
    const name = String(item[0] || '');
    const args = Array.isArray(item[1]) ? item[1].map((a) => (typeof a === 'string' ? a : String(a))) : [];
    if (!Object.prototype.hasOwnProperty.call(impl, name)) continue;
    const key = name + '|' + args.join('|');
    if (marks.applied[key]) continue;
    marks.applied[key] = 1;
    try {
      impl[name].apply(null, args);
      applied++;
    } catch (_) {}
  }
  return applied;
}
