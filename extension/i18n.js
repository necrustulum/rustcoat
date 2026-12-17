"use strict";
// Tiny i18n helper over chrome.i18n (_locales/ru, _locales/en).
// Extension pages (popup.html, blocked.html) load this before their scripts.
(function () {
  function getMsg(key, subs) {
    try {
      var s = chrome.i18n.getMessage(key, (subs || []).map(String));
      return s || "";
    } catch (_) {
      return "";
    }
  }
  function t(key) {
    var subs = Array.prototype.slice.call(arguments, 1);
    return getMsg(key, subs) || key;
  }
  function apply(root) {
    var scope = root || document;
    try {
      var ui = chrome.i18n.getUILanguage ? chrome.i18n.getUILanguage() : "";
      if (ui && scope.documentElement) scope.documentElement.lang = ui;
    } catch (_) {}
    var nodes = scope.querySelectorAll ? scope.querySelectorAll("[data-i18n]") : [];
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = t(nodes[i].getAttribute("data-i18n"));
    nodes = scope.querySelectorAll ? scope.querySelectorAll("[data-i18n-title]") : [];
    for (var j = 0; j < nodes.length; j++) nodes[j].title = t(nodes[j].getAttribute("data-i18n-title"));
    nodes = scope.querySelectorAll ? scope.querySelectorAll("[data-i18n-aria]") : [];
    for (var k = 0; k < nodes.length; k++) nodes[k].setAttribute("aria-label", t(nodes[k].getAttribute("data-i18n-aria")));
    nodes = scope.querySelectorAll ? scope.querySelectorAll("[data-i18n-placeholder]") : [];
    for (var m = 0; m < nodes.length; m++) nodes[m].placeholder = t(nodes[m].getAttribute("data-i18n-placeholder"));
  }
  window.t = t;
  window.applyI18n = apply;
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { apply(document); });
  } else {
    apply(document);
  }
})();
