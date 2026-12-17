// Selector sanitizer shared by the service worker and the validator tests.
// Filter lists and the element picker are untrusted input: a selector is
// spliced into `sel { display: none !important; }`, so braces/semicolons/URLs
// could otherwise break out of the rule and inject CSS (e.g. background url()
// for data exfiltration). Character whitelist + explicit denials only.

const SAFE_SELECTOR_RE = /^[\p{L}\p{N}_#.*:\[\]=~^$|(),'"!+>\-\s]+$/u;

export function isSafeSelector(selector) {
  if (typeof selector !== 'string') return false;
  const s = selector.trim();
  if (!s || s.length > 1000) return false;
  if (!SAFE_SELECTOR_RE.test(s)) return false;
  // explicit denials even though '/' and ',' are already excluded above
  if (/url\s*\(/i.test(s) || /expression\s*\(/i.test(s) || /javascript:/i.test(s)) return false;
  return true;
}

export function cssFromSelectors(selectors) {
  return selectors
    .filter(isSafeSelector)
    .map((s) => s.trim() + ' { display: none !important; }')
    .join('\n');
}
