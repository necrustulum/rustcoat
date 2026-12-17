// Tests for extension/dnr_delta.js (delta dynamic DNR layer: new list hosts
// since the static rulesets were built -> dynamic block rules in a reserved
// id sub-range).
import assert from 'node:assert/strict';
import {
  extractHosts,
  planDelta,
  buildDeltaRules,
  isDeltaRuleId,
  DELTA_STATE_KEY,
  DELTA_MAX_ADDED,
  DELTA_MAX_RULES,
} from '../extension/dnr_delta.js';
import { DELTA_ID_START, DELTA_ID_END, LIVE_ID_START, LIVE_ALLOW_ID_START, USER_ID_START, dynamicRulesFromLists } from '../extension/dnr_live.js';

let n = 0;
const ok = (cond, msg) => {
  assert.ok(cond, msg);
  n++;
};

ok(DELTA_STATE_KEY === 'dnrDeltaV1', 'state key');
ok(DELTA_ID_START === 22000 && DELTA_ID_END === 27999, 'delta id range');
ok(DELTA_ID_START > LIVE_ID_START && DELTA_ID_END < LIVE_ALLOW_ID_START && DELTA_ID_END < USER_ID_START, 'delta range sits between live block and live allow ids');
ok(DELTA_MAX_RULES === DELTA_ID_END - DELTA_ID_START + 1, 'max rules = range size');

// extractHosts: same parser as the live layer
{
  const h = extractHosts(['! comment\n||ads.example^\n||tracker.example^$third-party\n0.0.0.0 hosts.example\nbare.example\n@@||allow.example^\n||bad host^\n']);
  ok(h.has('ads.example') && h.has('tracker.example') && h.has('hosts.example') && h.has('bare.example'), 'hosts extracted: ' + Array.from(h).join(','));
  ok(!h.has('allow.example') && h.size === 4, 'exceptions/invalid skipped, size ' + h.size);
}

// planDelta: first run = baseline, no additions; later runs diff against the
// BASELINE (not the previous refresh) so new hosts accumulate across refreshes
{
  const t1 = ['||a.example^\n||b.example^\n'];
  const p1 = planDelta([], t1, 100);
  ok(p1.firstRun === true && p1.addedHosts.length === 0 && p1.newCount === 2, 'first run is baseline');
  ok(p1.state.base.length === 2 && p1.state.ts === 100, 'state baseline saved');

  const t2 = ['||a.example^\n||b.example^\n||c.example^\n||d.example^\n'];
  const p2 = planDelta(p1.state.base, t2, 200);
  ok(p2.firstRun === false, 'second run not baseline');
  ok(JSON.stringify(p2.addedHosts) === '["c.example","d.example"]', 'only new hosts added: ' + JSON.stringify(p2.addedHosts));
  ok(p2.removed === 0 && p2.newCount === 4, 'counters');
  ok(p2.state.added === 2 && p2.state.addedTotal === 2, 'state counters');
  ok(JSON.stringify(p2.state.base) === '["a.example","b.example"]', 'baseline is not updated by a refresh');

  // accumulation: the next refresh diffs against the same baseline, so hosts
  // added earlier are still returned (not wiped by "+0 hosts" on refresh #3)
  const t3 = ['||a.example^\n||b.example^\n||c.example^\n||d.example^\n||e.example^\n'];
  const p3 = planDelta(p2.state.base, t3, 250);
  ok(JSON.stringify(p3.addedHosts) === '["c.example","d.example","e.example"]', 'earlier additions kept: ' + JSON.stringify(p3.addedHosts));

  // removed hosts are counted but not "added"
  const t4 = ['||a.example^\n||c.example^\n'];
  const p4 = planDelta(p2.state.base, t4, 300);
  ok(p4.addedHosts.length === 1 && p4.addedHosts[0] === 'c.example', 'only non-baseline host kept: ' + JSON.stringify(p4.addedHosts));
  ok(p4.removed === 1, 'removals counted vs baseline: ' + p4.removed);
}

// planDelta maxAdded cap
{
  const many = Array.from({ length: 10 }, (_, i) => '||h' + i + '.example^').join('\n');
  const p = planDelta(['h0.example'], [many], 1, { maxAdded: 3 });
  ok(p.addedHosts.length === 3, 'maxAdded cap: ' + p.addedHosts.length);
  ok(p.state.addedTotal === 9, 'addedTotal counts all: ' + p.state.addedTotal);
  ok(DELTA_MAX_ADDED > 0, 'default cap positive');
}

// buildDeltaRules: ids inside delta range, fail-safe block rules only
{
  const rules = buildDeltaRules(['a.example', 'b.example', 'a.example', 'bad host', '']);
  ok(rules.length === 2, 'dedupe/invalid: ' + rules.length);
  ok(rules[0].id === DELTA_ID_START && rules[1].id === DELTA_ID_START + 1, 'ids from DELTA_ID_START');
  ok(rules.every((r) => r.action.type === 'block' && r.condition.urlFilter.startsWith('||') && Object.keys(r.condition).length === 1), 'plain block urlFilter rules');
  ok(rules.every((r) => isDeltaRuleId(r.id)), 'isDeltaRuleId true for delta ids');
  ok(!isDeltaRuleId(LIVE_ID_START) && !isDeltaRuleId(LIVE_ALLOW_ID_START) && !isDeltaRuleId(USER_ID_START) && !isDeltaRuleId(DELTA_ID_END + 1), 'isDeltaRuleId false outside');
  const max = buildDeltaRules(['a.example', 'b.example', 'c.example'], { idStart: 100, idEnd: 101 });
  ok(max.length === 2 && max[1].id === 101, 'id range cap');
}

// range partition: live block rules never reach the delta range
{
  const big = Array.from({ length: 30000 }, (_, i) => '||h' + i + '.example^').join('\n');
  const live = dynamicRulesFromLists([big], 29000);
  ok(live.rules.length === DELTA_ID_START - 1, 'live cap clamped to delta start - 1: ' + live.rules.length);
  ok(live.rules.every((r) => !isDeltaRuleId(r.id)), 'live rules never use delta ids');
  ok(live.rules[live.rules.length - 1].id === DELTA_ID_START - 1, 'last live id = DELTA_ID_START-1');
}

console.log('DNR_DELTA TESTS OK (' + n + ' assertions)');
