import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeMinutes,
  inActiveHours,
  londonClock,
  londonDate,
  londonToUtc,
  shiftDate,
} from '../src/london.js';

test('UK local time in winter (GMT) and in summer (BST)', () => {
  assert.equal(londonToUtc('2026-01-12', '12:00'), Date.UTC(2026, 0, 12, 12, 0));
  assert.equal(londonToUtc('2026-07-01', '12:00'), Date.UTC(2026, 6, 1, 11, 0));
  assert.equal(londonClock(Date.UTC(2026, 6, 1, 23, 30)), '00:30');
  assert.equal(londonDate(Date.UTC(2026, 6, 1, 23, 30)), '2026-07-02');
});

test('the clock changes: spring (29 March 2026) and autumn (25 October 2026)', () => {
  // 00:30 then 02:30: 01:00 GMT became 02:00 BST.
  assert.equal(londonToUtc('2026-03-29', '00:30'), Date.UTC(2026, 2, 29, 0, 30));
  assert.equal(londonToUtc('2026-03-29', '02:30'), Date.UTC(2026, 2, 29, 1, 30));
  // The skipped 01:30 is read with the summer offset.
  assert.equal(londonToUtc('2026-03-29', '01:30'), Date.UTC(2026, 2, 29, 0, 30));
  // 01:30 happens twice in autumn: the first one (BST).
  assert.equal(londonToUtc('2026-10-25', '01:30'), Date.UTC(2026, 9, 25, 0, 30));
  assert.equal(londonToUtc('2026-10-25', '02:30'), Date.UTC(2026, 9, 25, 2, 30));
});

test('unreadable dates and times are null, never "now" nor midnight', () => {
  for (const [d, t] of [
    ['2026-02-30', '10:00'],
    ['2026-13-01', '10:00'],
    ['2026-01-01', '24:00'],
    ['2026-01-01', '9:00'],
    [null, '10:00'],
    ['2026-01-01', ''],
  ]) {
    assert.equal(londonToUtc(d, t), null, `${d} ${t}`);
  }
  assert.equal(shiftDate('2026-12-31', 1), '2027-01-01');
  assert.equal(shiftDate('2026-03-01', -1), '2026-02-28');
});

test('active hours, the window past midnight included, on UK hours', () => {
  // 05:59 and 06:00 UK time in summer (04:59 and 05:00 UTC).
  assert.equal(inActiveHours(Date.UTC(2026, 6, 1, 4, 59), 6, 23), false);
  assert.equal(inActiveHours(Date.UTC(2026, 6, 1, 5, 0), 6, 23), true);
  assert.equal(inActiveHours(Date.UTC(2026, 6, 1, 22, 0), 6, 23), false); // 23:00 BST
  assert.equal(inActiveHours(Date.UTC(2026, 0, 1, 23, 30), 22, 6), true);
  assert.equal(inActiveHours(Date.UTC(2026, 0, 1, 3, 0), 22, 6), true);
  assert.equal(inActiveHours(Date.UTC(2026, 0, 1, 12, 0), 22, 6), false);
  assert.equal(inActiveHours(Date.UTC(2026, 0, 1, 12, 0), 0, 24), true);
  assert.equal(activeMinutes(6, 23), 17 * 60);
  assert.equal(activeMinutes(22, 6), 8 * 60);
  assert.equal(activeMinutes(5, 5), 24 * 60);
});
