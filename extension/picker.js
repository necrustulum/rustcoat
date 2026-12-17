// Element picker: injected on demand by the service worker via
// chrome.scripting.executeScript({files: ['picker.js']}). Hover highlights the
// element under the cursor, click sends the CSS selector to the background,
// Escape cancels. Re-injectable: a second injection replaces the first picker.
(() => {
  if (window.__adblockRustPicker && typeof window.__adblockRustPicker.stop === 'function') {
    window.__adblockRustPicker.stop();
  }

  const overlay = document.createElement('div');
  overlay.setAttribute('data-adblock-rust-picker', '1');
  overlay.style.cssText = [
    'position:fixed',
    'z-index:2147483647',
    'pointer-events:none',
    'border:2px solid #34c759',
    'background:rgba(52,199,89,0.16)',
    'border-radius:4px',
    'box-sizing:border-box',
    'transition:all 60ms cubic-bezier(0.2,0.7,0.2,1)',
    'display:none',
  ].join(';');

  let current = null;

  function selectorFor(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) {
      const idSel = '#' + CSS.escape(el.id);
      try {
        if (document.querySelectorAll(idSel).length === 1) return idSel;
      } catch (_) {}
    }
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        part += '#' + CSS.escape(node.id);
        parts.unshift(part);
        break;
      }
      if (node.classList && node.classList.length) {
        part += '.' + Array.from(node.classList).slice(0, 3).map((c) => CSS.escape(c)).join('.');
      }
      const parent = node.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter(
          (c) => c.tagName === node.tagName
        );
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

  function highlight(el) {
    if (!el || el === overlay || el === document.documentElement) return;
    current = el;
    const r = el.getBoundingClientRect();
    overlay.style.display = 'block';
    overlay.style.left = r.left + 'px';
    overlay.style.top = r.top + 'px';
    overlay.style.width = r.width + 'px';
    overlay.style.height = r.height + 'px';
  }

  function onMove(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (el && el !== current) highlight(el);
  }

  function onClick(e) {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    const el = current || document.elementFromPoint(e.clientX, e.clientY);
    const selector = selectorFor(el);
    stop();
    if (selector) {
      try {
        chrome.runtime.sendMessage({ type: 'pickerResult', selector });
      } catch (_) {}
    }
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      stop();
    }
  }

  function stop() {
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('keydown', onKey, true);
    overlay.remove();
    window.__adblockRustPicker = null;
  }

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('keydown', onKey, true);
  (document.body || document.documentElement).appendChild(overlay);
  window.__adblockRustPicker = { stop };
})();
