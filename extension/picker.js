// Element picker — Liquid Glass selection lens (iOS 27.2.1 24B156 numbers
// from debian-image DESIGN.md / crates/gui/src/ui/{motion,lens,components}.rs
// and the Apple HIG "Focus and selection" guidance):
//  • the highlight is a glass lens that glides to the hovered element on
//    springs (liquidLens.lift: dampingRatio 0.625, response 0.27s; retarget
//    keeps velocity so direction changes stay interruptible) and squashes /
//    stretches along the velocity vector (LiquidLens::stretch_vec:
//    w*(1+0.45·s), h*(1−0.14·s), s = clamp(|v|/v0, 0, 0.85))
//  • NO caret accent bar on the lens edge (removed by request); the highlight
//    is a clear liquid-glass lens WITHOUT backdrop blur (blur removed by
//    request — only the opening panel keeps its blur)
//  • glass material: transparent colourless fill, bright specular rim, thin
//    inner highlight and a small drop shadow; no backdrop-filter on the lens,
//    so the highlight costs one composited box per frame; the lens only
//    touches the DOM when the quantised geometry changes (transform + size);
//    panel = card recipe blur 26 px, hairline border, specular (kept)
//  • click opens a glass panel anchored to the element (transform-origin at
//    the element, glassContainer enter 500 ms cubic-bezier(0.32,1.24,0.62,1)):
//    shield icon (same as the popup / extension), «Скрыть навсегда»,
//    «Скрыть на 1 час», per-site rule list with delete («Вернуть»),
//    license note at the bottom
//  • prefers-reduced-motion: no springs / stretch, plain cross-fade
//  • prefers-contrast: more → solid surfaces; colour scheme light / dark
// Injected on demand by the SW via chrome.scripting.executeScript (isolated
// world, not a module). Re-injectable: a second injection replaces the first.
(() => {
  if (window.__adblockRustPicker && typeof window.__adblockRustPicker.stop === 'function') {
    window.__adblockRustPicker.stop();
  }

  const HOST = typeof location !== 'undefined' ? location.hostname : '';
  const TEMP_TTL_MS = 60 * 60 * 1000;
  const t = (key, ...subs) => {
    try { return (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getMessage(key, subs.map(String))) || key; } catch (_) { return key; }
  };
  const LICENSE = t('licenseLine');
  const SHIELD_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z"/><path d="M9 12l2 2 4-4"/></svg>';

  const reduceMQ = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const RM = !!(reduceMQ && reduceMQ.matches);

  // --- spring (Apple damping ratio + response; retarget keeps velocity) -----
  class Spring {
    constructor(v) {
      this.x = v;
      this.v = 0;
      this.target = v;
      this.damping = 0.625;
      this.response = 0.27;
    }
    set(target) {
      this.target = target;
    }
    snap(target) {
      this.x = target;
      this.v = 0;
      this.target = target;
    }
    step(dt) {
      const w0 = (2 * Math.PI) / Math.max(0.02, this.response);
      const k = w0 * w0;
      const c = 2 * this.damping * w0;
      const steps = Math.max(1, Math.ceil(dt / 0.002));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        const a = -k * (this.x - this.target) - c * this.v;
        this.v += a * h;
        this.x += this.v * h;
      }
      return this.x;
    }
  }

  // --- shadow DOM host + styles ---------------------------------------------
  const hostEl = document.createElement('div');
  hostEl.setAttribute('data-abrs-picker', '1');
  hostEl.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;';
  const root = hostEl.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .root {
      position: fixed; inset: 0; pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      -webkit-font-smoothing: antialiased;
      --accent: #b7410e; --accent-ink: #ffffff;
      --fg: #1d1d1f; --fg-muted: #6e6e73;
      --panel-bg: rgba(250, 250, 252, 0.80); --panel-border: rgba(0, 0, 0, 0.08);
      --panel-spec: rgba(255, 255, 255, 0.85);
      --btn-bg: rgba(118, 118, 128, 0.14); --btn-spec: rgba(255, 255, 255, 0.7);
      --hover: rgba(0, 0, 0, 0.06); --divider: rgba(0, 0, 0, 0.07);
      --badge-bg: rgba(0, 0, 0, 0.06); --badge-temp: rgba(183, 65, 14, 0.12); --badge-temp-fg: #8a3209;
      --danger: #d70015; --danger-bg: rgba(215, 0, 21, 0.10);
      --icon-bg: rgba(183, 65, 14, 0.12); --chip-bg: rgba(250, 250, 252, 0.80);
      --lens-fill: rgba(160, 74, 24, 0.22);
      --lens-sheen: linear-gradient(180deg, rgba(255, 255, 255, 0.18) 0%, rgba(255, 255, 255, 0.02) 100%);
      --lens-border: rgba(255, 255, 255, 0.72);
      --lens-spec: rgba(255, 255, 255, 0.9);
      --lens-rim: rgba(255, 255, 255, 0.28);
      --lens-shadow: 0 2px 10px rgba(0, 0, 0, 0.18);
    }
    @media (prefers-color-scheme: dark) {
      .root {
        --accent: #e0652a; --accent-ink: #ffffff;
        --fg: #f5f5f7; --fg-muted: #98989d;
        --panel-bg: rgba(28, 28, 30, 0.72); --panel-border: rgba(255, 255, 255, 0.14);
        --panel-spec: rgba(255, 255, 255, 0.16);
        --btn-bg: rgba(255, 255, 255, 0.10); --btn-spec: rgba(255, 255, 255, 0.10);
        --hover: rgba(255, 255, 255, 0.10); --divider: rgba(255, 255, 255, 0.09);
        --badge-bg: rgba(255, 255, 255, 0.10); --badge-temp: rgba(224, 101, 42, 0.22); --badge-temp-fg: #f2a57a;
        --danger: #ff453a; --danger-bg: rgba(255, 69, 58, 0.16);
        --icon-bg: rgba(224, 101, 42, 0.20); --chip-bg: rgba(28, 28, 30, 0.72);
        --lens-fill: rgba(255, 164, 102, 0.20);
        --lens-border: rgba(255, 224, 200, 0.62);
        --lens-spec: rgba(255, 244, 234, 0.9);
        --lens-rim: rgba(255, 196, 156, 0.24);
        --lens-shadow: 0 2px 12px rgba(0, 0, 0, 0.32);
      }
    }
    @media (prefers-contrast: more) {
      .root { --panel-bg: #ffffff; }
      @media (prefers-color-scheme: dark) { .root { --panel-bg: #1c1c1e; } }
    }

    .lens {
      position: absolute; left: 0; top: 0; box-sizing: border-box;
      border-radius: 12px; pointer-events: none; opacity: 0;
      background-color: var(--lens-fill);
      background-image: var(--lens-sheen);
      border: 1.5px solid var(--lens-border);
      box-shadow: inset 0 1px 0 var(--lens-spec), inset 0 0 0 1px var(--lens-rim),
        inset 0 -1px 0 rgba(0, 0, 0, 0.07), var(--lens-shadow);
      will-change: transform, opacity;
      transition: opacity 140ms ease, background-color 240ms ease, border-color 240ms ease, box-shadow 240ms ease;
    }
    /* Dodge layer — the iPhone home-indicator trick: a translucent white layer
       with mix-blend-mode: difference flips itself against whatever is behind
       the lens (lightens dark surfaces, darkens light ones), so the highlight
       adapts to photos / gradients / video too, without reading pixels or a
       backdrop-filter. iOS liquid-glass numbers (_UIFlexInteractionGlowSettings
       in ios27_dsc): dodgeWhiteDark=0.75, dodgeWhiteLight=0.4 — our flat layer
       uses 0.28 (dark) / 0.32 (light) to stay a subtle rim, not a veil. */
    .lens::after {
      content: ""; position: absolute; inset: 0; border-radius: inherit;
      pointer-events: none;
      background-color: rgba(255, 255, 255, var(--lens-dodge, 0.30));
      mix-blend-mode: difference;
      transition: background-color 240ms ease;
    }
    /* Adaptive warm tint: JS class from the element's flat background colour
       (bgTone); on a light surface the orange-rust scrim is stronger/darker,
       on a dark surface the amber fill is lighter. */
    .lens.on-light {
      --lens-fill: rgba(92, 38, 10, 0.46);
      --lens-dodge: 0.12;
      --lens-border: rgba(255, 255, 255, 0.88);
      --lens-spec: rgba(255, 255, 255, 0.95);
      --lens-rim: rgba(96, 38, 12, 0.26);
      --lens-shadow: 0 2px 10px rgba(96, 38, 12, 0.30);
    }
    .lens.on-dark {
      --lens-fill: rgba(255, 176, 110, 0.32);
      --lens-dodge: 0.34;
      --lens-border: rgba(255, 224, 200, 0.62);
      --lens-spec: rgba(255, 244, 234, 0.9);
      --lens-rim: rgba(255, 196, 156, 0.24);
      --lens-shadow: 0 2px 12px rgba(0, 0, 0, 0.34);
    }
    .lens.locked {
      border-color: var(--accent);
      box-shadow: inset 0 1px 0 var(--lens-spec), inset 0 0 0 1px var(--lens-rim),
        0 0 0 1px var(--accent), var(--lens-shadow);
    }

    .chip {
      position: absolute; left: 0; top: 0; pointer-events: none; opacity: 0;
      max-width: 300px; padding: 4px 9px; border-radius: 999px;
      font-size: 11px; font-weight: 560; letter-spacing: 0.01em; line-height: 1.3;
      color: var(--fg); background: var(--chip-bg);
      -webkit-backdrop-filter: blur(14px) saturate(1.5); backdrop-filter: blur(14px) saturate(1.5);
      border: 1px solid var(--panel-border);
      box-shadow: inset 0 1px 0 var(--panel-spec), 0 4px 14px rgba(0, 0, 0, 0.16);
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
      transition: opacity 140ms ease;
    }

    .panel {
      position: absolute; left: 0; top: 0; width: 312px; box-sizing: border-box;
      padding: 12px 12px 10px; border-radius: 20px; pointer-events: auto; visibility: hidden;
      color: var(--fg); background: var(--panel-bg);
      -webkit-backdrop-filter: blur(26px) saturate(1.6); backdrop-filter: blur(26px) saturate(1.6);
      border: 1px solid var(--panel-border);
      box-shadow: inset 0 1px 0 var(--panel-spec), 0 18px 48px rgba(0, 0, 0, 0.28),
        0 2px 8px rgba(0, 0, 0, 0.16);
      opacity: 0; transform: scale(0.94); transform-origin: 50% 0%;
      transition: opacity 180ms ease, transform 500ms cubic-bezier(0.32, 1.24, 0.62, 1);
    }
    .panel.open { visibility: visible; opacity: 1; transform: scale(1); }
    .head { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; min-width: 0; }
    .icon {
      width: 30px; height: 30px; border-radius: 10px; flex: none;
      display: grid; place-items: center; color: var(--accent);
      background: var(--icon-bg); box-shadow: inset 0 1px 0 var(--panel-spec);
    }
    .titles { min-width: 0; flex: 1; }
    .ttl { font-size: 13px; font-weight: 650; letter-spacing: -0.01em; line-height: 1.25; }
    .sel {
      margin-top: 2px; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      font-size: 10.5px; color: var(--fg-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .actions { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
    .btn {
      appearance: none; border: 0; cursor: pointer; font: inherit; font-size: 12px; font-weight: 600;
      letter-spacing: -0.005em; padding: 8px 12px; border-radius: 999px; color: var(--fg);
      background: var(--btn-bg); box-shadow: inset 0 1px 0 var(--btn-spec), 0 1px 2px rgba(0, 0, 0, 0.08);
      transition: transform 110ms ease, opacity 110ms ease, background 140ms ease;
    }
    .btn:hover { background: var(--hover); }
    .btn:active { transform: scale(0.96); }
    .btn.primary {
      background: var(--accent); color: var(--accent-ink);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), 0 2px 10px rgba(183, 65, 14, 0.32);
    }
    .btn.primary:hover { background: var(--accent); filter: brightness(1.06); }
    .btn.ghost { background: transparent; box-shadow: none; color: var(--fg-muted); }
    .btn.ghost:hover { background: var(--hover); }
    .rules-head {
      display: flex; align-items: baseline; justify-content: space-between;
      font-size: 10.5px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase;
      color: var(--fg-muted); padding: 2px 4px 4px;
    }
    .rules-count { font-weight: 600; letter-spacing: 0; text-transform: none; font-size: 11px; }
    .rules {
      max-height: 132px; overflow-y: auto; display: flex; flex-direction: column; gap: 2px;
      margin: 0 -4px; padding: 0 4px; scrollbar-width: thin;
    }
    .rules-empty { font-size: 11.5px; color: var(--fg-muted); padding: 6px 4px 4px; }
    .rule { display: flex; align-items: center; gap: 8px; padding: 5px 6px; border-radius: 9px; transition: background 120ms ease; }
    .rule:hover { background: var(--hover); }
    .rule-sel {
      flex: 1; min-width: 0; font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .rule-badge {
      flex: none; font-size: 10px; font-weight: 600; padding: 2px 7px; border-radius: 999px;
      background: var(--badge-bg); color: var(--fg-muted); white-space: nowrap;
    }
    .rule-badge.temp { background: var(--badge-temp); color: var(--badge-temp-fg); }
    .rule-del {
      flex: none; appearance: none; border: 0; cursor: pointer; width: 22px; height: 22px;
      border-radius: 999px; background: transparent; color: var(--fg-muted);
      font-size: 12px; line-height: 1; display: grid; place-items: center;
      transition: background 120ms ease, color 120ms ease, transform 110ms ease;
    }
    .rule-del:hover { background: var(--danger-bg); color: var(--danger); }
    .rule-del:active { transform: scale(0.9); }
    .license {
      margin-top: 10px; padding-top: 8px; border-top: 1px solid var(--divider);
      font-size: 10px; line-height: 1.4; color: var(--fg-muted); text-align: center; letter-spacing: 0.01em;
    }

    .toast {
      position: absolute; left: 50%; bottom: 24px; display: flex; align-items: center; gap: 10px;
      padding: 9px 10px 9px 14px; border-radius: 999px; pointer-events: auto;
      color: var(--fg); background: var(--panel-bg);
      -webkit-backdrop-filter: blur(22px) saturate(1.6); backdrop-filter: blur(22px) saturate(1.6);
      border: 1px solid var(--panel-border);
      box-shadow: inset 0 1px 0 var(--panel-spec), 0 14px 36px rgba(0, 0, 0, 0.26);
      font-size: 12px; font-weight: 560; letter-spacing: -0.005em; max-width: min(520px, calc(100vw - 32px));
      opacity: 0; visibility: hidden; transform: translateX(-50%) translateY(12px) scale(0.96);
      transition: opacity 200ms ease, transform 500ms cubic-bezier(0.32, 1.24, 0.62, 1),
        visibility 0s linear 200ms;
    }
    .toast.open { opacity: 1; visibility: visible; transform: translateX(-50%) translateY(0) scale(1); transition-delay: 0s; }
    .toast-text { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .toast-btn {
      flex: none; appearance: none; border: 0; cursor: pointer; font: inherit; font-size: 12px;
      font-weight: 650; padding: 6px 11px; border-radius: 999px;
      color: var(--accent); background: var(--btn-bg);
      transition: transform 110ms ease, background 140ms ease;
    }
    .toast-btn:hover { background: var(--hover); }
    .toast-btn:active { transform: scale(0.95); }

    @media (prefers-reduced-motion: reduce) {
      .panel, .toast, .btn, .rule-del { transition-duration: 120ms !important; }
      .panel, .toast { transform: none; }
    }
  `;
  root.appendChild(style);

  const wrap = document.createElement('div');
  wrap.className = 'root';
  root.appendChild(wrap);

  const lens = document.createElement('div');
  lens.className = 'lens';
  const chip = document.createElement('div');
  chip.className = 'chip';
  wrap.append(lens, chip);

  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.innerHTML =
    '<div class="head"><span class="icon">' + SHIELD_SVG + '</span>' +
    '<div class="titles"><div class="ttl">' + t('pickerTitle') + '</div><div class="sel"></div></div></div>' +
    '<div class="actions">' +
    '<button class="btn primary" data-act="perm">' + t('hidePerm') + '</button>' +
    '<button class="btn" data-act="temp">' + t('hideTemp') + '</button>' +
    '<button class="btn ghost" data-act="cancel">' + t('cancel') + '</button></div>' +
    '<div class="rules-head"><span>' + t('rulesHead') + '</span><span class="rules-count"></span></div>' +
    '<div class="rules"></div>' +
    '<div class="license">' + LICENSE + '</div>';
  wrap.appendChild(panel);
  const panelSel = panel.querySelector('.sel');
  const rulesBox = panel.querySelector('.rules');
  const rulesCount = panel.querySelector('.rules-count');
  const rulesHead = panel.querySelector('.rules-head');

  const toast = document.createElement('div');
  toast.className = 'toast';
  const toastText = document.createElement('span');
  toastText.className = 'toast-text';
  const toastBtn = document.createElement('button');
  toastBtn.className = 'toast-btn';
  toastBtn.textContent = t('undo');
  toast.append(toastText, toastBtn);
  wrap.appendChild(toast);

  // --- state ----------------------------------------------------------------
  const springs = {
    x: new Spring(0),
    y: new Spring(0),
    w: new Spring(0),
    h: new Spring(0),
  };

  let alive = true;
  let mode = 'hover'; // 'hover' | 'panel' | 'toast'
  let currentEl = null;
  let currentSel = '';
  let rules = [];
  let toastTimer = 0;
  let lastPaint = '';
  let raf = 0;
  let lastT = 0;
  let toastAction = null; // {selector, kind}

  function send(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          void chrome.runtime.lastError;
          resolve(resp || null);
        });
      } catch (_) {
        resolve(null);
      }
    });
  }

  // --- selector --------------------------------------------------------------
  // Только «голые» CSS-идентификаторы: sanitize.js (isSafeSelector) намеренно
  // запрещает обратный слэш, а CSS-экранирование tailwind-классов вида
  // h-[calc(100vh-64px-56px)] / w-1/2 / hover:bg-* добавляет '\' — SW отвечал
  // ok:false, и кнопки пикера «Скрыть…» молча ничего не делали (Reddit-баннер
  // с h-[calc(...)]). Такие классы пропускаем; уникальность добираем цепочкой
  // предков и :nth-of-type.
  const BARE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_-]*$/;

  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && BARE_IDENT_RE.test(el.id)) {
      const idSel = '#' + el.id;
      try {
        if (document.querySelectorAll(idSel).length === 1) return idSel;
      } catch (_) {}
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id && BARE_IDENT_RE.test(node.id)) {
        part += '#' + node.id;
        parts.unshift(part);
        break;
      }
      if (node.classList && node.classList.length) {
        const bare = Array.from(node.classList)
          .filter((c) => BARE_IDENT_RE.test(c))
          .slice(0, 3);
        if (bare.length) part += '.' + bare.join('.');
      }
      const parent = node.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (sameTag.length > 1) {
          part += ':nth-of-type(' + (sameTag.indexOf(node) + 1) + ')';
        }
      }
      parts.unshift(part);
      const candidate = parts.join(' > ');
      try {
        if (document.querySelectorAll(candidate).length === 1) return candidate;
      } catch (_) {}
      node = parent;
    }
    return parts.join(' > ');
  }

  function describe(el) {
    if (!el) return '';
    let s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    else if (el.classList && el.classList.length) {
      s += '.' + Array.from(el.classList).slice(0, 2).join('.');
    }
    return s.length > 34 ? s.slice(0, 33) + '…' : s;
  }

  // --- target selection --------------------------------------------------------
  function rectOf(el) {
    try {
      return el.getBoundingClientRect();
    } catch (_) {
      return null;
    }
  }

  // Adaptive glass tone: flat backgrounds give an exact answer from the
  // ancestor chain (first background-color with alpha >= 0.35, classified by
  // 0.2126 R + 0.7152 G + 0.0722 B against 0.42). Elements showing a photo /
  // gradient / video (img, picture, video, canvas, background-image) cannot
  // be judged from CSS — the content script may not read cross-origin pixels —
  // so they ask the SW to sample the rendered tab (toneSample message:
  // captureVisibleTab + OffscreenCanvas average of the element rect, lens
  // cells masked out) and refine the class when the answer arrives; the CSS
  // transitions make that refinement smooth. Runs only on retarget.
  function bgTone(el) {
    try {
      let sawImage = false;
      const schemeDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
      const scheme = schemeDark ? 'dark' : 'light';
      for (let n = el, i = 0; n && n.nodeType === 1 && i < 12; i++, n = n.parentElement) {
        const tn = n.tagName;
        if (tn === 'IMG' || tn === 'VIDEO' || tn === 'CANVAS' || tn === 'PICTURE' || tn === 'IFRAME') sawImage = true;
        const cs = getComputedStyle(n);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') sawImage = true;
        const bg = cs.backgroundColor;
        const m = bg && bg.match(/rgba?\(([^)]+)\)/);
        if (m) {
          const p = m[1].split(',').map(Number);
          const a = p.length > 3 ? p[3] : 1;
          if (a >= 0.35) {
            if (sawImage) return { tone: scheme, sample: true };
            const lum = (0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2]) / 255;
            return { tone: lum < 0.42 ? 'dark' : 'light', sample: false };
          }
        }
        if (n === document.body || n === document.documentElement) break;
      }
      return { tone: scheme, sample: sawImage };
    } catch (_) {
      return { tone: 'dark', sample: false };
    }
  }

  const toneCache = new WeakMap();
  let toneToken = 0;
  let toneTimer = 0;
  let toneBusy = false;
  let toneLastAt = 0;
  function setLensTone(tone) {
    lens.classList.toggle('on-light', tone === 'light');
    lens.classList.toggle('on-dark', tone === 'dark');
  }
  // captureVisibleTab is quota-limited (2 calls/sec): one request in flight,
  // at least ~0.5 s between captures; stale requests are dropped by token.
  function sampleTone(el, token) {
    if (token !== toneToken || currentEl !== el || !alive) return;
    if (toneBusy || Date.now() - toneLastAt < 520) {
      toneTimer = setTimeout(() => sampleTone(el, token), 120);
      return;
    }
    const r = rectOf(el);
    if (!r) return;
    const lr = rectOf(lens) || { left: 0, top: 0, width: 0, height: 0 };
    toneBusy = true;
    toneLastAt = Date.now();
    send({
      type: 'toneSample',
      rect: { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height },
      dpr: window.devicePixelRatio || 1,
      avoid: { x: lr.left + scrollX, y: lr.top + scrollY, w: lr.width, h: lr.height },
    }).then((resp) => {
      toneBusy = false;
      if (token !== toneToken || currentEl !== el) return;
      if (resp && resp.ok && Number.isFinite(resp.lum)) {
        const tone = resp.lum < 0.42 ? 'dark' : 'light';
        toneCache.set(el, tone);
        setLensTone(tone);
      } else {
        // quota / capture error: retry once later, keep the provisional tone
        toneTimer = setTimeout(() => sampleTone(el, token), 900);
      }
    }, () => {
      toneBusy = false;
    });
  }
  function applyTone(el) {
    const cached = toneCache.get(el);
    if (cached) {
      setLensTone(cached);
      return;
    }
    const info = bgTone(el);
    setLensTone(info.tone);
    if (!info.sample) {
      toneCache.set(el, info.tone);
      return;
    }
    const token = ++toneToken;
    if (toneTimer) clearTimeout(toneTimer);
    // settle delay: a fast sweep across many thumbnails never triggers a
    // capture; only a pointer that rests on a photo gets one sample (cached).
    toneTimer = setTimeout(() => sampleTone(el, token), 260);
  }

  function retarget(el) {
    if (!el || el.nodeType !== 1 || el === document.documentElement || el === document.body) return false;
    if (el === currentEl) return true;
    const r = rectOf(el);
    if (!r) return false;
    currentEl = el;
    currentSel = '';
    applyTone(el);
    if (RM) {
      springs.x.snap(r.left);
      springs.y.snap(r.top);
      springs.w.snap(r.width);
      springs.h.snap(r.height);
    } else {
      springs.x.set(r.left);
      springs.y.set(r.top);
      springs.w.set(r.width);
      springs.h.set(r.height);
    }
    chip.textContent = describe(el) + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
    return true;
  }

  function refreshCurrentRect() {
    if (!currentEl || !currentEl.isConnected) return;
    const r = rectOf(currentEl);
    if (!r) return;
    if (RM) {
      springs.x.snap(r.left);
      springs.y.snap(r.top);
      springs.w.snap(r.width);
      springs.h.snap(r.height);
    } else {
      springs.x.set(r.left);
      springs.y.set(r.top);
      springs.w.set(r.width);
      springs.h.set(r.height);
    }
  }

  // --- render loop --------------------------------------------------------------
  function paint() {
    const x = springs.x.x;
    const y = springs.y.x;
    const w = Math.max(0, springs.w.x);
    const h = Math.max(0, springs.h.x);
    // squash & stretch along the velocity vector (LiquidLens::stretch_vec)
    let wst = w;
    let hst = h;
    let ox = 0;
    let oy = 0;
    if (!RM) {
      const vx = springs.x.v;
      const vy = springs.y.v;
      const ax = Math.min(0.85, Math.abs(vx) / 2600);
      const ay = Math.min(0.85, Math.abs(vy) / 2600);
      const s = Math.min(0.85, Math.hypot(ax, ay));
      if (s > 0.002) {
        const denom = ax * ax + ay * ay || 1;
        const t = (ay * ay) / denom;
        const gain = 0.45;
        const squash = 0.14;
        const minDim = 14;
        const wh = Math.max(w * (1 + gain * s), minDim);
        const hh = Math.max(h * (1 - squash * s), minDim * 0.55);
        const wv = Math.max(w * (1 - squash * s), minDim * 0.55);
        const hv = Math.max(h * (1 + gain * s), minDim);
        wst = wh * (1 - t) + wv * t;
        hst = hh * (1 - t) + hv * t;
        ox = (w - wst) / 2;
        oy = (h - hst) / 2;
      }
    }
    const visible = (mode === 'hover' || mode === 'panel') && !!currentEl && w > 0 && h > 0;
    const lensKey = [Math.round(x * 4), Math.round(y * 4), Math.round(wst * 4), Math.round(hst * 4), visible ? 1 : 0, mode].join(',');
    if (lensKey !== lastPaint) {
      lastPaint = lensKey;
      lens.style.transform = 'translate3d(' + (x + ox).toFixed(2) + 'px,' + (y + oy).toFixed(2) + 'px,0)';
      lens.style.width = wst.toFixed(2) + 'px';
      lens.style.height = hst.toFixed(2) + 'px';
      lens.style.opacity = visible ? '1' : '0';
    }
    // chip follows the lens top-left, above the element
    if (mode === 'hover' && visible) {
      const cx = Math.max(6, Math.min(x, window.innerWidth - 310));
      const cy = y - 30 >= 6 ? y - 30 : y + h + 8;
      chip.style.transform = 'translate3d(' + cx.toFixed(2) + 'px,' + cy.toFixed(2) + 'px,0)';
      chip.style.opacity = '1';
    } else if (paint._chip !== '0') {
      chip.style.opacity = '0';
    }
    paint._chip = mode === 'hover' && visible ? '1' : '0';
  }

  function frame(t) {
    if (!alive) return;
    const dt = lastT ? Math.min(0.032, Math.max(0.001, (t - lastT) / 1000)) : 0.016;
    lastT = t;
    if (!RM) {
      for (const k of ['x', 'y', 'w', 'h']) springs[k].step(dt);
    } else {
      for (const k of ['x', 'y', 'w', 'h']) springs[k].snap(springs[k].target);
    }
    paint();
    raf = requestAnimationFrame(frame);
  }

  // --- panel --------------------------------------------------------------------
  function fmtRemaining(until) {
    const ms = Math.max(0, until - Date.now());
    const m = Math.round(ms / 60000);
    if (m < 1) return t('lessThanMinute');
    if (m < 60) return t('minutesFmt', m);
    const h = Math.floor(m / 60);
    const mm = m % 60;
    return mm ? t('hoursMinutesFmt', h, mm) : t('hoursFmt', h);
  }

  function renderRules() {
    rulesCount.textContent = rules.length ? String(rules.length) : '';
    rulesBox.textContent = '';
    if (!rules.length) {
      const empty = document.createElement('div');
      empty.className = 'rules-empty';
      empty.textContent = t('pickerEmpty');
      rulesBox.appendChild(empty);
      return;
    }
    for (const rule of rules) {
      const row = document.createElement('div');
      row.className = 'rule';
      const sel = document.createElement('span');
      sel.className = 'rule-sel';
      sel.textContent = rule.selector;
      sel.title = rule.selector;
      const badge = document.createElement('span');
      badge.className = 'rule-badge' + (rule.kind === 'temp' ? ' temp' : '');
      badge.textContent = rule.kind === 'temp' ? t('badgeTempFmt', fmtRemaining(rule.until)) : t('badgePerm');
      const del = document.createElement('button');
      del.className = 'rule-del';
      del.type = 'button';
      del.title = t('deleteRule');
      del.setAttribute('aria-label', t('deleteRule'));
      del.textContent = '✕';
      del.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        const resp = await send({ type: 'pickerDelete', host: HOST, selector: rule.selector, kind: rule.kind });
        rules = resp && Array.isArray(resp.rules) ? resp.rules : rules.filter((x) => x.selector !== rule.selector);
        renderRules();
      });
      row.append(sel, badge, del);
      rulesBox.appendChild(row);
    }
  }

  async function loadRules() {
    const resp = await send({ type: 'pickerRules', host: HOST });
    rules = resp && Array.isArray(resp.rules) ? resp.rules : [];
    renderRules();
  }

  function positionPanel() {
    if (!currentEl) return;
    const r = rectOf(currentEl);
    if (!r) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pw = panel.offsetWidth || 312;
    const ph = panel.offsetHeight || 220;
    const gap = 12;
    let left = r.left + r.width / 2 - pw / 2;
    left = Math.max(8, Math.min(left, vw - pw - 8));
    let top = r.bottom + gap;
    if (top + ph > vh - 8) {
      const above = r.top - gap - ph;
      top = above >= 8 ? above : Math.max(8, vh - ph - 8);
    }
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
    // transform-origin at the element (anchored popover)
    const ox = Math.max(0, Math.min(pw, r.left + r.width / 2 - left));
    const oy = Math.max(0, Math.min(ph, r.top + r.height / 2 - top));
    panel.style.transformOrigin = ox.toFixed(1) + 'px ' + oy.toFixed(1) + 'px';
  }

  function openPanel(el) {
    if (!el) return;
    if (!retarget(el)) return;
    mode = 'panel';
    lens.classList.add('locked');
    chip.style.opacity = '0';
    panelSel.textContent = selectorFor(currentEl);
    panelSel.title = panelSel.textContent;
    renderRules();
    panel.classList.add('open');
    void loadRules();
    positionPanel();
  }

  function closePanel() {
    panel.classList.remove('open');
    lens.classList.remove('locked');
  }

  function cancelSelection() {
    closePanel();
    mode = 'hover';
    currentEl = null;
    lastPaint = '';
  }

  async function hideSelected(kind) {
    if (!currentEl) return;
    const selector = selectorFor(currentEl);
    if (!selector) return;
    const resp = await send({
      type: 'pickerResult',
      selector,
      mode: kind === 'temp' ? 'temp' : 'perm',
      ttlMs: TEMP_TTL_MS,
    });
    if (!resp || !resp.ok) {
      // Раньше отказ SW (например, селектор с '\' из CSS-экранирования) был молчаливым
      // return — кнопки «Скрыть…» выглядели неработающими. Показываем причину.
      toastText.textContent = t('hideFailed');
      toast.classList.add('open');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toast.classList.remove('open');
      }, 2600);
      return;
    }
    rules = Array.isArray(resp.rules) ? resp.rules : rules;
    closePanel();
    mode = 'toast';
    toastAction = { selector, kind: kind === 'temp' ? 'temp' : 'perm' };
    toastText.textContent = (kind === 'temp' ? t('toastTemp') : t('toastPerm')) + selector;
    toast.classList.add('open');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      if (mode === 'toast') destroy();
    }, 5200);
  }

  // --- events ------------------------------------------------------------------
  function pickAt(x, y) {
    const el = document.elementFromPoint(x, y);
    if (!el || el === hostEl) return;
    if (el === document.documentElement || el === document.body) return;
    if (el !== currentEl) retarget(el);
  }

  function onMove(e) {
    if (mode === 'hover') pickAt(e.clientX, e.clientY);
  }

  function isInShadow(e) {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    return path.indexOf(hostEl) !== -1;
  }

  function onClick(e) {
    if (mode === 'panel') {
      if (isInShadow(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      cancelSelection();
      return;
    }
    if (mode !== 'hover') return;
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    if (currentEl) openPanel(currentEl);
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (mode === 'panel') cancelSelection();
      else stop();
      return;
    }
    if (e.key === 'ArrowUp' && mode === 'hover' && currentEl) {
      const up = currentEl.parentElement;
      if (up && up !== document.body && up !== document.documentElement) {
        e.preventDefault();
        e.stopPropagation();
        retarget(up);
      }
    }
  }

  function onScrollResize() {
    refreshCurrentRect();
    if (mode === 'panel') positionPanel();
  }

  panel.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('button[data-act]') : null;
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    const act = btn.getAttribute('data-act');
    if (act === 'perm') void hideSelected('perm');
    else if (act === 'temp') void hideSelected('temp');
    else if (act === 'cancel') cancelSelection();
  });
  panel.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
  });

  toastBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!toastAction) return destroy();
    await send({ type: 'pickerDelete', host: HOST, selector: toastAction.selector, kind: toastAction.kind });
    destroy();
  });

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScrollResize, true);
  window.addEventListener('resize', onScrollResize, true);
  (document.body || document.documentElement).appendChild(hostEl);
  raf = requestAnimationFrame(frame);

  function destroy() {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(raf);
    if (toastTimer) clearTimeout(toastTimer);
    if (toneTimer) clearTimeout(toneTimer);
    toneToken++;
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', onScrollResize, true);
    window.removeEventListener('resize', onScrollResize, true);
    hostEl.remove();
    if (window.__adblockRustPicker && window.__adblockRustPicker.stop === destroy) window.__adblockRustPicker = null;
  }

  function stop() {
    destroy();
  }

  window.__adblockRustPicker = { stop, version: 2 };
})();
