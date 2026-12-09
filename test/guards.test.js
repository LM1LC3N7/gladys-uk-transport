import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, PAUSE_MAX_MS } from '../src/constants.js';
import { Budget, Pauses, Refusal, fingerprints, pauseFor } from '../src/guards.js';
import { makeCredential } from './helpers/harness.js';

const ready = (limit = 30) => {
  const budget = new Budget();
  budget.setLimit(limit);
  budget.setDegraded(false, 0);
  return budget;
};

test('the budget: 30 a day, the automatic reads leave 4 to the buttons', () => {
  const budget = ready();
  let t = 0;
  while (budget.allows('auto', t)) budget.reserveOne((t += 1000));
  assert.equal(budget.used(t), 26);
  while (budget.allows('manual', t)) budget.reserveOne((t += 1000));
  assert.equal(budget.used(t), 30);
  assert.equal(budget.allows('manual', t), false);
  // Rolling: the first request frees its place 24 h after it left.
  assert.equal(budget.nextFreeAt('manual', t), 1000 + DAY_MS);
  assert.equal(budget.allows('manual', 1000 + DAY_MS - 1), false);
  assert.equal(budget.allows('manual', 1000 + DAY_MS), true);
});

test('the fallback budget: 2 requests per 24 h while /data cannot hold the counter', () => {
  const budget = new Budget();
  budget.setLimit(30);
  assert.equal(budget.degraded, true, 'degraded until /data is read');
  budget.reserveOne(1);
  budget.reserveOne(2);
  assert.equal(budget.allows('manual', 3), false);
  assert.equal(budget.allows('manual', 1 + DAY_MS), true);
  // A save that fails after a reservation counts that request.
  const later = ready();
  later.reserveOne(10);
  later.setDegraded(true, 10, { counting: 10 });
  later.reserveOne(20);
  assert.equal(later.allows('auto', 30), false);
  later.setDegraded(false, 30);
  assert.equal(later.allows('auto', 30), true);
});

test('the counter in /data: wall instants, a future one counts as now', () => {
  const budget = ready();
  const wall = 1_000_000_000_000;
  budget.restore([wall - DAY_MS - 1, wall - 3_600_000, wall + 9_999_999, 'x', null], wall, 50_000);
  assert.equal(budget.used(50_000), 2);
  assert.deepEqual(budget.serialize(wall, 50_000), [wall - 3_600_000, wall]);
});

test('a small plan keeps no reserve it cannot afford', () => {
  assert.equal(ready(3).reserve, 0);
  assert.equal(ready(10).reserve, 2);
  assert.equal(ready(1000).reserve, 4);
});

test('pauses grow, keep Retry-After, stop at 6 h', () => {
  assert.equal(pauseFor(1, 60_000, null), 60_000);
  assert.equal(pauseFor(3, 60_000, null), 240_000);
  assert.equal(pauseFor(1, 60_000, 900_000), 900_000);
  assert.equal(pauseFor(30, 60_000, null), PAUSE_MAX_MS);
  assert.equal(pauseFor(1, 60_000, 99 * PAUSE_MAX_MS), PAUSE_MAX_MS);
  const pauses = new Pauses();
  assert.equal(pauses.record('a', 0, 60_000), 60_000);
  assert.equal(pauses.record('a', 0, 60_000), 120_000);
  assert.equal(pauses.left('a', 100_000), 20_000);
  assert.equal(pauses.left('b', 100_000), 0);
  const wall = 1e12;
  const saved = pauses.serialize(wall, 100_000);
  const back = new Pauses();
  back.restore(
    {
      ...saved,
      old: { until: wall - 1, failures: 1 },
      far: { until: wall + 2 * PAUSE_MAX_MS, failures: 1 },
    },
    wall,
    0,
  );
  assert.equal(back.left('a', 0), 20_000);
  assert.equal(back.left('old', 0), 0);
  assert.equal(
    back.left('far', 0),
    PAUSE_MAX_MS,
    'a pause past 6 h (a clock set back, an edit) is kept at 6 h, never dropped',
  );
});

test('refusal: exact in memory, two fingerprints across a restart', () => {
  const salt = makeCredential(1, 32);
  const bad = `${makeCredential(2, 8)}\n${makeCredential(3, 32)}`;
  const good = `${makeCredential(2, 8)}\n${makeCredential(4, 32)}`;
  const refusal = new Refusal();
  refusal.refuse(bad, salt);
  assert.equal(refusal.holds(bad, salt), true);
  assert.equal(refusal.holds(good, salt), false);
  assert.equal(refusal.holds(null, salt), false);
  const saved = refusal.serialize();
  assert.deepEqual(Object.keys(saved).sort(), ['a', 'b']);
  assert.ok(!JSON.stringify(saved).includes(makeCredential(3, 32)));
  const restarted = new Refusal();
  restarted.restore(saved);
  assert.equal(restarted.holds(bad, salt), true);
  assert.equal(restarted.holds(good, salt), false);
});

test('new credentials whose two fingerprints coincide are still tried in this process', () => {
  const salt = '00112233445566778899aabbccddeeff';
  const bad = 'id\nrefused-key';
  const target = fingerprints(salt, bad);
  let twin = null;
  for (let i = 0; i < 2_000_000 && twin === null; i += 1) {
    const candidate = `id\nkey-${i}`;
    const fp = fingerprints(salt, candidate);
    if (fp.a === target.a && fp.b === target.b) twin = candidate;
  }
  assert.ok(twin, 'a coinciding pair exists within the bound');
  const refusal = new Refusal();
  refusal.refuse(bad, salt);
  assert.equal(refusal.holds(twin, salt), false, 'compared to the refused value in memory');
  // Only across a restart would this 1-in-65 536 coincidence hold it back.
  const restarted = new Refusal();
  restarted.restore(refusal.serialize());
  assert.equal(restarted.holds(twin, salt), true);
});

test('across a restart both fingerprints must match: one alone never holds new credentials', () => {
  const salt = '00112233445566778899aabbccddeeff';
  const bad = 'id\nrefused-key';
  const target = fingerprints(salt, bad);
  const restarted = new Refusal();
  const saved = new Refusal();
  saved.refuse(bad, salt);
  restarted.restore(saved.serialize());
  assert.equal(restarted.holds(bad, salt), true);
  let sameA = null;
  let sameB = null;
  for (let i = 0; i < 200_000 && (sameA === null || sameB === null); i += 1) {
    const candidate = `id\nkey-${i}`;
    const fp = fingerprints(salt, candidate);
    if (sameA === null && fp.a === target.a && fp.b !== target.b) sameA = candidate;
    if (sameB === null && fp.b === target.b && fp.a !== target.a) sameB = candidate;
  }
  assert.ok(sameA && sameB, 'both coincidences exist within the bound (two different labels)');
  assert.equal(restarted.holds(sameA, salt), false, 'fingerprint a alone');
  assert.equal(restarted.holds(sameB, salt), false, 'fingerprint b alone');
});
