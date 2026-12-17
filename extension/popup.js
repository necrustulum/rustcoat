'use strict';

const els = {
  statusPill: document.getElementById('statusPill'),
  statusText: document.getElementById('statusText'),
  netToggle: document.getElementById('netToggle'),
  cosToggle: document.getElementById('cosToggle'),
  netSub: document.getElementById('netSub'),
  cosSub: document.getElementById('cosSub'),
  siteToggle: document.getElementById('siteToggle'),
  siteSub: document.getElementById('siteSub'),
  pickBtn: document.getElementById('pickBtn'),
  rulesBox: document.getElementById('rulesBox'),
  rulesCount: document.getElementById('rulesCount'),
  statRules: document.getElementById('statRules'),
  listBox: document.getElementById('listBox'),
  statBlocked: document.getElementById('statBlocked'),
  statEngine: document.getElementById('statEngine'),
  reloadBtn: document.getElementById('reloadBtn'),
  reloadText: document.getElementById('reloadText'),
  errorLine: document.getElementById('errorLine'),
  warnBox: document.getElementById('warnBox'),
  warnText: document.getElementById('warnText'),
  confirmBtn: document.getElementById('confirmBtn'),
  secSecurity: document.getElementById('secSecurity'),
  logBox: document.getElementById('logBox'),
};

let rulesTotal = null;
let activeTab = null;
let siteHost = '';

function send(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (resp) => {
      void chrome.runtime.lastError;
      resolve(resp || null);
    });
  });
}

async function loadStats() {
  try {
    const res = await fetch(chrome.runtime.getURL('rules/stats.json'));
    if (res.ok) {
      const s = await res.json();
      rulesTotal = s.totalRules;
    }
  } catch (_) {}
}

function fmt(n) {
  return Number(n).toLocaleString('ru-RU');
}

async function loadTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    activeTab = tabs && tabs[0] ? tabs[0] : null;
    if (activeTab && activeTab.url) {
      try {
        const u = new URL(activeTab.url);
        siteHost = /^https?:$/.test(u.protocol) ? u.hostname : '';
      } catch (_) {
        siteHost = '';
      }
    }
  } catch (_) {
    activeTab = null;
    siteHost = '';
  }
}

async function loadMatched() {
  if (!activeTab || activeTab.id == null || !siteHost) {
    els.statBlocked.textContent = '—';
    return;
  }
  try {
    const res = await chrome.declarativeNetRequest.getMatchedRules({ tabId: activeTab.id });
    const n = (res && res.matchedRules && res.matchedRules.length) || 0;
    els.statBlocked.textContent = fmt(n);
  } catch (_) {
    els.statBlocked.textContent = '—';
  }
}

function isAllowed(allowlist, host) {
  if (!host || !Array.isArray(allowlist)) return false;
  return allowlist.some((h) => host === h || host.endsWith('.' + h));
}

function render(s) {
  if (!s || s.error) {
    els.statusPill.className = 'pill pill-loading';
    els.statusText.textContent = 'Ошибка';
    els.errorLine.hidden = false;
    els.errorLine.textContent = (s && s.error) || 'Нет ответа от service worker';
    return;
  }
  els.errorLine.hidden = true;
  const ready = !!s.ready;
  els.statusPill.className = 'pill ' + (ready ? 'pill-ok' : 'pill-loading');
  els.statusText.textContent = ready ? 'Активен' : 'Загрузка…';
  els.netToggle.checked = !!s.networkEnabled;
  els.cosToggle.checked = !!s.cosmeticEnabled;
  els.netSub.textContent =
    'declarativeNetRequest · ' + s.rulesets.enabled + '/' + s.rulesets.total + ' рулсетов';
  els.cosSub.textContent = 'скрытие элементов · ' + (s.lists.count || '—') + ' списка';
  els.statRules.textContent = rulesTotal ? fmt(rulesTotal) : '—';
  els.statEngine.textContent = s.engineMs ? s.engineMs + ' мс' : '—';
  if (els.listBox && Array.isArray(s.lists.sources)) {
    els.listBox.textContent = '';
    for (const name of s.lists.sources) {
      const row = document.createElement('div');
      row.className = 'list-row';
      const dot = document.createElement('span');
      dot.className = 'list-dot';
      const label = document.createElement('span');
      label.textContent = name;
      row.appendChild(dot);
      row.appendChild(label);
      els.listBox.appendChild(row);
    }
  }

  if (els.logBox) {
    const logs = Array.isArray(s.logs) ? s.logs : [];
    els.logBox.textContent = logs.length
      ? logs
          .slice(-40)
          .map((e) => {
            const d = new Date(e.t || 0);
            const p = (v) => String(v).padStart(2, '0');
            return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '  ' + e.m;
          })
          .join('\n')
      : 'пока пусто';
  }

  const hasSite = !!siteHost;
  els.siteToggle.disabled = !hasSite;
  els.pickBtn.disabled = !hasSite;
  els.siteSub.textContent = hasSite ? siteHost : 'страница недоступна';
  els.siteToggle.checked = hasSite && isAllowed(s.allowlist, siteHost);
  els.siteSub.textContent =
    (hasSite ? siteHost : 'страница недоступна') +
    (els.siteToggle.checked ? ' · отключено' : '');
  if (els.warnBox) {
    const wl = s.lists && s.lists.meta && s.lists.meta.withheld;
    const wd = s.dnrLive && s.dnrLive.withheld;
    const tamper = !!(wl || wd);
    const outage = !tamper && !!((s.dnrLive && s.dnrLive.partial) || (s.lists && s.lists.meta && s.lists.meta.failed > 0));
    if (els.secSecurity) els.secSecurity.hidden = !(tamper || outage);
    els.warnBox.hidden = !(tamper || outage);
    if (tamper) {
      if (els.warnText) {
        els.warnText.textContent =
          'Обновление списков подозрительно (резкое изменение размера/числа правил) — не применено. Нажмите «Подтвердить», чтобы применить.';
      }
      if (els.confirmBtn) els.confirmBtn.hidden = false;
    } else if (outage) {
      if (els.warnText) {
        els.warnText.textContent =
          'Часть источников списков сейчас недоступна — обновление применено частично (это сбой сети, не аномалия).';
      }
      if (els.confirmBtn) els.confirmBtn.hidden = true;
    }
  }
}

async function refresh() {
  render(await send({ type: 'getState' }));
  await loadMatched();
}

els.netToggle.addEventListener('change', async () => {
  render(await send({ type: 'setNetwork', value: els.netToggle.checked }));
});

els.cosToggle.addEventListener('change', async () => {
  render(await send({ type: 'setCosmetic', value: els.cosToggle.checked }));
});

els.siteToggle.addEventListener('change', async () => {
  if (!siteHost) return;
  const msg = els.siteToggle.checked
    ? { type: 'allowSite', host: siteHost }
    : { type: 'disallowSite', host: siteHost };
  render(await send(msg));
});

els.pickBtn.addEventListener('click', async () => {
  if (!activeTab || activeTab.id == null) return;
  await send({ type: 'pickElement', tabId: activeTab.id });
  window.close();
});

els.reloadBtn.addEventListener('click', async () => {
  els.reloadBtn.disabled = true;
  els.reloadBtn.classList.add('busy');
  els.reloadText.textContent = 'Обновляю списки…';
  render(await send({ type: 'reload' }));
  els.reloadBtn.disabled = false;
  els.reloadBtn.classList.remove('busy');
  els.reloadText.textContent = 'Обновить фильтры';
});

els.confirmBtn.addEventListener('click', async () => {
  els.confirmBtn.disabled = true;
  render(await send({ type: 'confirmUpdates' }));
  els.confirmBtn.disabled = false;
});

// --- «Скрытые элементы»: picker rules (perm + temp) with delete -----------
function fmtRemaining(until) {
  const m = Math.round(Math.max(0, until - Date.now()) / 60000);
  if (m < 1) return 'меньше минуты';
  if (m < 60) return m + ' мин';
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return mm ? h + ' ч ' + mm + ' мин' : h + ' ч';
}

function renderUserRules(resp) {
  if (!els.rulesBox) return;
  const hosts = resp && Array.isArray(resp.hosts) ? resp.hosts : [];
  const total = (resp && resp.total) || 0;
  if (els.rulesCount) els.rulesCount.textContent = total ? '· ' + total : '';
  els.rulesBox.textContent = '';
  if (!hosts.length) {
    const empty = document.createElement('div');
    empty.className = 'rules-empty';
    empty.textContent = 'Пока нет скрытых элементов — выберите элемент на странице';
    els.rulesBox.appendChild(empty);
    return;
  }
  for (const group of hosts) {
    const head = document.createElement('div');
    head.className = 'rule-host';
    head.textContent = group.host;
    els.rulesBox.appendChild(head);
    for (const rule of group.rules) {
      const row = document.createElement('div');
      row.className = 'rule-row';
      const sel = document.createElement('span');
      sel.className = 'rule-sel';
      sel.textContent = rule.selector;
      sel.title = rule.selector;
      const badge = document.createElement('span');
      badge.className = 'rule-badge' + (rule.kind === 'temp' ? ' temp' : '');
      badge.textContent = rule.kind === 'temp' ? 'временно · ' + fmtRemaining(rule.until) : 'всегда';
      const del = document.createElement('button');
      del.className = 'rule-del';
      del.type = 'button';
      del.title = 'Удалить правило';
      del.setAttribute('aria-label', 'Удалить правило');
      del.dataset.host = group.host;
      del.dataset.selector = rule.selector;
      del.dataset.kind = rule.kind;
      del.textContent = '✕';
      row.append(sel, badge, del);
      els.rulesBox.appendChild(row);
    }
  }
}

async function loadUserRules() {
  renderUserRules(await send({ type: 'userRulesAll' }));
}

if (els.rulesBox) {
  els.rulesBox.addEventListener('click', async (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('button.rule-del') : null;
    if (!btn) return;
    e.preventDefault();
    btn.disabled = true;
    await send({ type: 'userRulesDelete', host: btn.dataset.host, selector: btn.dataset.selector, kind: btn.dataset.kind });
    await loadUserRules();
  });
}

// (Removed pointer-driven lens sheen: per-pointermove CSS var updates forced a
// style invalidation on every move and a repaint of the radial gradient.)

void (async () => {
  await loadTab();
  await loadStats();
  await refresh();
  await loadUserRules();
})();
