// Procedural cosmetic filter support (uBO/AdGuard extended CSS subset).
// Pure, dependency-free, loads as a classic content script AND via require()
// in node tests. Security: every piece of a rule (selector, has-text, xpath,
// action args) is untrusted DATA from filter lists — validated here, never
// concatenated into code, never executed. Rules with unsupported steps
// (matches-css, matches-attr, watch-attr, ...) are dropped.

(function (root) {
  'use strict';

  // Same character whitelist as sanitize.js SAFE_SELECTOR_RE ('@' and '/' for
  // attribute selectors like [data-apiary-widget-name="@monetize/HeroShowcase"],
  // at-rules / CSS comments denied explicitly).
  const SAFE_SELECTOR_RE = /^[\p{L}\p{N}_#.*:\[\]=~^$|(),'"!+>\-\s@/]+$/u;
  const MAX_SELECTOR = 1000;
  const MAX_TEXT = 500;
  const MAX_XPATH = 512;
  const MAX_UPWARD = 16;
  const MAX_RULES = 2000;

  const STYLE_PROPS = new Set([
    'display', 'visibility', 'opacity', 'height', 'width', 'max-height', 'max-width',
    'min-height', 'min-width', 'position', 'top', 'left', 'right', 'bottom', 'margin',
    'margin-top', 'margin-bottom', 'margin-left', 'margin-right', 'padding',
    'padding-top', 'padding-bottom', 'padding-left', 'padding-right', 'overflow',
    'pointer-events', 'z-index', 'background', 'background-color', 'color', 'font-size',
    'line-height', 'text-indent', 'transform', 'clip-path', 'content-visibility',
  ]);
  const STYLE_VALUE_RE = /^[#a-zA-Z0-9(),.%\s'!+-]+$/;
  const STYLE_BAD_RE = /url\s*\(|expression\s*\(|javascript:|\\|\/\*|\*\/|@/i;

  function isSafeSelector(sel) {
    if (typeof sel !== 'string') return false;
    const s = sel.trim();
    if (!s || s.length > MAX_SELECTOR) return false;
    if (/^@/.test(s) || s.includes('/*') || s.includes('*/')) return false;
    if (!SAFE_SELECTOR_RE.test(s)) return false;
    if (/url\s*\(|expression\s*\(|javascript:/i.test(s)) return false;
    return true;
  }

  function sanitizeStyleDecl(decl) {
    if (typeof decl !== 'string' || decl.length > MAX_SELECTOR) return null;
    if (STYLE_BAD_RE.test(decl)) return null;
    const out = [];
    for (const part of decl.split(';')) {
      const t = part.trim();
      if (!t) continue;
      const i = t.indexOf(':');
      if (i <= 0) return null;
      const prop = t.slice(0, i).trim().toLowerCase();
      const value = t.slice(i + 1).trim();
      if (!STYLE_PROPS.has(prop)) return null;
      if (!value || !STYLE_VALUE_RE.test(value)) return null;
      out.push([prop, value]);
    }
    return out.length ? out : null;
  }

  function compileRule(raw) {
    let obj = raw;
    if (typeof raw === 'string') {
      try {
        obj = JSON.parse(raw);
      } catch (_) {
        return null;
      }
    }
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.selector) || !obj.selector.length) {
      return null;
    }
    const steps = [];
    for (const st of obj.selector) {
      if (!st || typeof st !== 'object') return null;
      if (st.type === 'css-selector') {
        if (!isSafeSelector(st.arg)) return null;
        steps.push({ type: 'css-selector', arg: String(st.arg).trim() });
      } else if (st.type === 'has-text') {
        if (typeof st.arg !== 'string' || !st.arg || st.arg.length > MAX_TEXT) return null;
        steps.push({ type: 'has-text', arg: st.arg });
      } else if (st.type === 'upward') {
        const n = Number(st.arg);
        if (!Number.isInteger(n) || n < 1 || n > MAX_UPWARD) return null;
        steps.push({ type: 'upward', arg: n });
      } else if (st.type === 'xpath') {
        if (typeof st.arg !== 'string' || !st.arg || st.arg.length > MAX_XPATH) return null;
        if (/[\x00-\x1f]/.test(st.arg)) return null;
        steps.push({ type: 'xpath', arg: st.arg });
      } else if (st.type === 'matches-path') {
        // uBO :matches-path(arg): arg is plain text (substring of path+search)
        // or a /regex/flags literal. Validated here; evaluated at runtime
        // against location.pathname + location.search.
        if (typeof st.arg !== 'string' || !st.arg || st.arg.length > MAX_XPATH) return null;
        if (/[\x00-\x1f]/.test(st.arg)) return null;
        const m = /^\/(.+)\/([gimuys]*)$/.exec(st.arg);
        if (m) {
          try {
            new RegExp(m[1], m[2].replace(/[gy]/g, ''));
          } catch (_) {
            return null;
          }
        }
        steps.push({ type: 'matches-path', arg: st.arg });
      } else {
        return null; // unsupported step -> whole rule dropped
      }
    }
    const act = obj.action == null ? { type: 'hide' } : obj.action;
    if (!act || typeof act !== 'object') return null;
    let action;
    if (act.type === 'hide' || act.type === undefined) {
      action = { type: 'hide' };
    } else if (act.type === 'style') {
      const decls = sanitizeStyleDecl(act.arg);
      if (!decls) return null;
      action = { type: 'style', decls };
    } else if (act.type === 'remove-attr') {
      if (typeof act.arg !== 'string' || !/^[a-zA-Z][a-zA-Z0-9-]{0,60}$/.test(act.arg)) return null;
      action = { type: 'remove-attr', arg: act.arg };
    } else if (act.type === 'remove-class') {
      if (typeof act.arg !== 'string' || !/^[A-Za-z0-9_-]{1,200}$/.test(act.arg)) return null;
      action = { type: 'remove-class', arg: act.arg };
    } else {
      return null;
    }
    return { steps, action };
  }

  function compileRules(rawList) {
    const out = [];
    if (!Array.isArray(rawList)) return out;
    for (const raw of rawList) {
      if (out.length >= MAX_RULES) break;
      const r = compileRule(raw);
      if (r) out.push(r);
    }
    return out;
  }

  // uBO :matches-path(arg) semantics: arg is plain text (substring of
  // path+query) or a /regex/flags literal tested against path+query.
  function matchesPath(pattern, pathAndSearch) {
    try {
      const s = String(pattern || '');
      const target = String(pathAndSearch == null ? '' : pathAndSearch);
      const m = /^\/(.+)\/([gimuys]*)$/.exec(s);
      const re = m
        ? new RegExp(m[1], m[2].replace(/[gy]/g, ''))
        : new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      return re.test(target);
    } catch (_) {
      return false;
    }
  }

  const api = { isSafeSelector, sanitizeStyleDecl, compileRule, compileRules, matchesPath };
  root.ProcLib = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : self);
