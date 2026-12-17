'use strict';

// Blocking page logic: resolve the original URL (tracked by the service worker
// via the read-only webRequest observer), allow navigation back or proceed
// (proceed adds the host to the per-site allowlist first).
(async () => {
  const urlEl = document.getElementById('url');
  const backBtn = document.getElementById('back');
  const proceedBtn = document.getElementById('proceed');

  let blockedUrl = '';
  let tabId = null;
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tabs && tabs[0]) {
      tabId = tabs[0].id;
      const info = await chrome.runtime.sendMessage({ type: 'blockedInfo', tabId });
      if (info && info.url) blockedUrl = info.url;
    }
  } catch (_) {}

  let host = '';
  try {
    host = blockedUrl ? new URL(blockedUrl).hostname : '';
  } catch (_) {}

  document.title = t('blockedTitle');
  urlEl.textContent = blockedUrl || t('urlUnknown');

  backBtn.addEventListener('click', () => history.back());

  proceedBtn.addEventListener('click', () => {
    void (async () => {
      try {
        if (host) await chrome.runtime.sendMessage({ type: 'allowSite', host });
        if (blockedUrl && tabId != null) {
          await chrome.tabs.update(tabId, { url: blockedUrl });
        } else {
          history.back();
        }
      } catch (_) {
        history.back();
      }
    })();
  });
})();
