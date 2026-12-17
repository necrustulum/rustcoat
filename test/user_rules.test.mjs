// Tests for extension/user_rules.js (picker: hide forever / hide for an hour,
// delete rules, expire temp rules).
import assert from 'node:assert/strict';
import {
  USER_HIDE_KEY,
  USER_HIDE_TEMP_KEY,
  USER_TEMP_TTL_MS,
  USER_RULES_MAX_PER_HOST,
  normalizeRules,
  listRules,
  effectiveSelectors,
  addRule,
  removeRule,
  totalCount,
  hostsWithRules,
} from '../extension/user_rules.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

ok(USER_HIDE_KEY === 'userHide' && USER_HIDE_TEMP_KEY === 'userHideTempV1', 'storage keys');
ok(USER_TEMP_TTL_MS === 3600000, 'temp ttl = 1h');
ok(USER_RULES_MAX_PER_HOST >= 100, 'cap positive');

const NOW = 1_800_000_000_000;

// normalize: legacy perm shape + temp, drops garbage & expired & temp dup of perm
{
  const st = normalizeRules(
    { 'ya.ru': ['#a', '#a', ' ', 5, '#b'] },
    {
      'ya.ru': [
        { selector: '.t1', until: NOW + 1000 },
        { selector: '.t2', until: NOW - 1 }, // expired
        { selector: '#a', until: NOW + 1000 }, // dup of perm
        { selector: '.t1', until: NOW + 5000 }, // dup selector
        'bad',
      ],
      'x.test': [{ selector: '#x', until: NOW + 10 }],
    },
    NOW
  );
  ok(JSON.stringify(st.perm['ya.ru']) === '["#a","#b"]', 'perm normalized');
  ok(st.temp['ya.ru'].length === 1 && st.temp['ya.ru'][0].selector === '.t1', 'temp: expired/dup dropped');
  ok(st.temp['x.test'].length === 1, 'other host kept');
  ok(normalizeRules(null, null, NOW).perm && Object.keys(normalizeRules(undefined, undefined, NOW).perm).length === 0, 'empty inputs');
}

// add perm / add temp / dedupe / promotion temp -> perm
{
  let st = normalizeRules({}, {}, NOW);
  let r = addRule(st, 'ya.ru', '#ad', 'perm', NOW);
  ok(r.added === true && r.kind === 'perm', 'add perm');
  ok(JSON.stringify(listRules(r.state, 'ya.ru', NOW)) === '[{"selector":"#ad","kind":"perm","until":null}]', 'list perm');
  r = addRule(r.state, 'ya.ru', '#ad', 'perm', NOW);
  ok(r.added === false, 'perm duplicate is a no-op');
  r = addRule(r.state, 'ya.ru', '.tmp', 'temp', NOW, 60_000);
  ok(r.added === true && r.kind === 'temp', 'add temp');
  ok(listRules(r.state, 'ya.ru', NOW).length === 2 && effectiveSelectors(r.state, 'ya.ru', NOW).length === 2, 'effective = perm+temp');
  ok(listRules(r.state, 'ya.ru', NOW + 60_001).length === 1, 'temp gone after ttl');
  ok(effectiveSelectors(r.state, 'ya.ru', NOW + 60_001).length === 1, 'effective drops expired temp');
  // temp on a perm selector: no-op
  r = addRule(r.state, 'ya.ru', '#ad', 'temp', NOW, 60_000);
  ok(r.added === false, 'temp over perm is a no-op');
  // perm promotion removes the temp twin
  let s2 = addRule(r.state, 'ya.ru', '.tw', 'temp', NOW, 60_000).state;
  const s3 = addRule(s2, 'ya.ru', '.tw', 'perm', NOW).state;
  ok(s3.perm['ya.ru'].includes('.tw') && !(s3.temp['ya.ru'] || []).some((e) => e.selector === '.tw'), 'temp promoted to perm');
  // cap
  let big = normalizeRules({}, {}, NOW);
  for (let i = 0; i < USER_RULES_MAX_PER_HOST; i++) big = addRule(big, 'cap.test', '.c' + i, 'perm', NOW).state;
  const over = addRule(big, 'cap.test', '.overflow', 'perm', NOW);
  ok(over.added === false && over.full === true, 'per-host cap enforced');
}

// remove: perm, temp, any-kind, missing
{
  let st = addRule(addRule(normalizeRules({}, {}, NOW), 'ya.ru', '#p', 'perm', NOW).state, 'ya.ru', '.t', 'temp', NOW, 60_000).state;
  let r = removeRule(st, 'ya.ru', '#p', 'perm');
  ok(r.removed === true && listRules(r.state, 'ya.ru', NOW).length === 1, 'remove perm');
  ok(JSON.stringify(listRules(r.state, 'ya.ru', NOW).map((x) => x.selector)) === '[".t"]', 'temp remains');
  r = removeRule(r.state, 'ya.ru', '.t');
  ok(r.removed === true && listRules(r.state, 'ya.ru', NOW).length === 0, 'remove without kind');
  r = removeRule(r.state, 'ya.ru', '.t', 'temp');
  ok(r.removed === false, 'remove missing is false');
  ok(Object.keys(r.state.perm).length === 0 && Object.keys(r.state.temp).length === 0, 'empty hosts cleaned');
  // remove temp by perm-kind mismatch does not remove temp entry
  const st2 = addRule(normalizeRules({}, {}, NOW), 'ya.ru', '.t2', 'temp', NOW, 60_000).state;
  const r2 = removeRule(st2, 'ya.ru', '.t2', 'perm');
  ok(r2.removed === false && listRules(r2.state, 'ya.ru', NOW).length === 1, 'kind mismatch keeps rule');
}

// aggregate helpers for popup
{
  let st = normalizeRules({ 'b.test': ['#b'] }, { 'a.test': [{ selector: '.a', until: NOW + 5000 }] }, NOW);
  ok(totalCount(st) === 2 && totalCount(st, 'b.test') === 1, 'totalCount');
  const h = hostsWithRules(st, NOW);
  ok(h.length === 2 && h[0].host === 'a.test' && h[1].host === 'b.test', 'hostsWithRules sorted');
  ok(hostsWithRules(st, NOW + 6000).length === 1, 'expired host disappears');
}

console.log('USER_RULES TESTS OK (' + n + ' assertions)');
