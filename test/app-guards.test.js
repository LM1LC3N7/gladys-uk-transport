// -----------------------------------------------------------------------------
// The guards of the App, each with a test that fails if the guard goes:
// counted before it leaves (in /data), never given back, the search counted
// and bounded, account-wide pauses kept across a restart, an outage that
// survives a save or a reconnection, the refusal by a 403 "Authorisation
// failed", the monotonic age of a reading.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HOUR_MS, DAY_MS, MINUTE_MS, UNKNOWN_MINUTES } from '../src/constants.js';
import { trainBoard } from './helpers/api.js';
import {
  APP_ID,
  APP_KEY,
  NOON,
  advance,
  lastOf,
  makeCredential,
  sent,
  settleTicks,
  setup,
  stop,
} from './helpers/harness.js';
import { gate, memFs } from './helpers/memfs.js';

const status = (h) => h.gladys.fake.connectionStatus;
const used = (h) => h.app.budget.used(h.clock.monotonic());
const base = { app_id: APP_ID, app_key: APP_KEY };

// The answer of the live service to unknown credentials (2026-12-09), with
// the app_id it repeats.
const authorisationFailed = () => ({
  status: 403,
  body: {
    error: `Authorisation failed for app_key xxx and app_id ${APP_ID} with error 'application with id="xxx" was not found' (code 'application_not_found')`,
  },
});

test('403 "Authorisation failed": a refusal (persisted, no retry), new credentials tried', async () => {
  const fs = memFs();
  const route = (url, init) =>
    init.headers['X-App-Key'] === APP_KEY ? authorisationFailed() : { body: trainBoard(NOON) };
  const h = await setup({ fs, route });
  assert.equal(sent(h), 1);
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.en, /refused the app_id \/ app_key/);
  assert.doesNotMatch(status(h).message.en, /usage limit/);
  assert.deepEqual(Object.keys(fs.state().refusal).sort(), ['a', 'b']);
  assert.match(lastOf(h, 'next_departure'), /refused the app_id/);
  await advance(h, DAY_MS);
  assert.equal(sent(h), 1, 'no automatic retry');
  const ack = await h.gladys.fake.action('refresh_now', {});
  assert.equal(sent(h), 2, 'the button tries once');
  assert.match(ack.data.message.en, /failed \(HTTP 403: Authorisation failed/);
  assert.ok(!JSON.stringify([h.logger.lines, ack]).includes(APP_ID), 'the app_id is redacted');
  const other = makeCredential(9, 32);
  await h.gladys.fake.configUpdated({ ...base, app_key: other, sources: 'EUS' });
  await advance(h, MINUTE_MS);
  assert.equal(sent(h), 3, 'new credentials tried at once');
  assert.equal(h.fetchImpl.requests[2].headers['X-App-Key'], other);
  assert.equal(fs.state().refusal, null);
  await stop(h);
});

test('new credentials after a refusal are tried at the next tick, not an interval later', async (t) => {
  const route = (url, init) =>
    init.headers['X-App-Key'] === APP_KEY
      ? { status: 401, body: { error: 'no' } }
      : { body: trainBoard(NOON) };
  const h = await setup({ route });
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  await advance(h, 5 * MINUTE_MS);
  await h.gladys.fake.configUpdated({ ...base, app_key: makeCredential(12, 32), sources: 'EUS' });
  await advance(h, 2 * MINUTE_MS);
  assert.equal(sent(h), 2);
  assert.equal(status(h).connected, true);
});

test('an outage survives a configuration save and a reconnection', async (t) => {
  const h = await setup({
    config: { refresh_minutes: 5, daily_requests: 1000 },
    route: (url, init, n) =>
      n === 1 ? { body: trainBoard(NOON, [{ in: 300 }]) } : { status: 503, body: 'down' },
  });
  t.after(() => stop(h));
  assert.ok(lastOf(h, 'next_minutes') >= 299);
  await advance(h, 70 * MINUTE_MS);
  const down = () => {
    assert.equal(lastOf(h, 'next_minutes'), UNKNOWN_MINUTES);
    assert.match(lastOf(h, 'next_departure'), /TransportAPI is not answering/);
    assert.equal(status(h).connected, false);
  };
  down();
  await h.gladys.fake.configUpdated({
    ...base,
    sources: 'EUS',
    departures: 2,
    refresh_minutes: 5,
    daily_requests: 1000,
  });
  await advance(h, MINUTE_MS);
  down();
  await h.gladys.disconnect();
  await h.gladys.connect();
  await advance(h, MINUTE_MS);
  down();
});

test('a request is in /data before it leaves', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  const seen = [];
  h.api.train = () => {
    seen.push(h.fs.state().requests.length);
    return { body: trainBoard(NOON) };
  };
  const write = gate();
  h.fs.gate.writeFile = write.promise;
  const pending = h.gladys.fake.action('refresh_now', {});
  await h.clock.advance(0);
  assert.equal(sent(h), 1, 'nothing leaves while the count is being written');
  delete h.fs.gate.writeFile;
  write.open();
  await pending;
  assert.equal(sent(h), 2);
  assert.deepEqual(seen, [2], 'the file counted it when it left');
});

test('a configuration change while the count is written: the request does not leave', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  const write = gate();
  h.fs.gate.writeFile = write.promise;
  const pending = h.gladys.fake.action('refresh_now', {});
  await h.clock.advance(0);
  await h.gladys.fake.configUpdated({ ...base, sources: 'EUS', language: 'fr' });
  delete h.fs.gate.writeFile;
  write.open();
  await pending;
  await h.clock.advance(0);
  assert.equal(sent(h), 1);
  assert.equal(used(h), 2, 'still counted, never given back');
});

test('the first read waits for /data (its counter may be full)', async (t) => {
  const first = await setup({ created: false });
  const devices = first.gladys.fake.discoveredDevices;
  await stop(first);
  const requests = Array.from({ length: 30 }, (_, i) => NOON - (i + 1) * MINUTE_MS);
  const fs = memFs({
    '/data/state.json': JSON.stringify({ version: 1, salt: '0'.repeat(32), requests }),
  });
  const open = gate();
  fs.gate.open = open.promise;
  const h = await setup({ fs, devices, created: false, waitStore: false });
  t.after(() => stop(h));
  assert.equal(h.app.createdSources().length, 1, 'the device exists from the start');
  assert.equal(sent(h), 0, 'no read before /data');
  delete fs.gate.open;
  open.open();
  await settleTicks(h);
  assert.equal(sent(h), 0);
  assert.equal(used(h), 30);
  assert.match(status(h).message.en, /Daily budget used \(30\/30/);
});

test('a failed request stays counted (never given back)', async (t) => {
  const h = await setup({ route: () => ({ status: 503, body: 'down' }) });
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  assert.equal(used(h), 1);
  assert.equal(h.fs.state().requests.length, 1);
});

test('Search: counted in /data, and refused once the budget is used', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  assert.equal(used(h), 1);
  await h.gladys.fake.action('search_stops', { query: 'Euston' });
  assert.equal(sent(h), 2);
  assert.equal(used(h), 2);
  assert.equal(h.fs.state().requests.length, 2);

  const full = await setup({ config: { daily_requests: 1 } });
  t.after(() => stop(full));
  assert.equal(sent(full), 1);
  const ack = await full.gladys.fake.action('search_stops', { query: 'Euston' });
  assert.match(ack.data.message.en, /Daily budget used/);
  assert.equal(sent(full), 1);
});

test('429 pauses the whole account: the other source is not read either', async (t) => {
  const h = await setup({
    config: { sources: 'EUS, KGX', refresh_minutes: 5, daily_requests: 1000 },
    route: (url) =>
      url.includes('crs:EUS')
        ? { status: 429, body: {}, headers: { 'retry-after': '1800' } }
        : { body: trainBoard(NOON) },
  });
  t.after(() => stop(h));
  const kgx = () => h.fetchImpl.requests.filter((r) => r.url.includes('crs:KGX')).length;
  assert.equal(sent(h), 1);
  await advance(h, 20 * MINUTE_MS);
  assert.equal(kgx(), 0);
  const ack = await h.gladys.fake.action('refresh_now', {});
  assert.match(ack.data.message.en, /train:EUS: paused after failures/);
  assert.equal(sent(h), 1);
  await advance(h, 12 * MINUTE_MS);
  assert.ok(sent(h) >= 2, 'tried again after the Retry-After');
});

test('an account pause survives a restart, with its reason', async (t) => {
  const fs = memFs();
  const route = () => ({
    status: 403,
    body: { error: 'usage limits are exceeded' },
    headers: { 'retry-after': '7200' },
  });
  const config = { refresh_minutes: 5, daily_requests: 1000 };
  const first = await setup({ fs, route, config });
  assert.equal(sent(first), 1);
  await stop(first);
  const second = await setup({ fs, route, config, start: NOON + 5 * MINUTE_MS });
  t.after(() => stop(second));
  await advance(second, 60 * MINUTE_MS);
  assert.equal(sent(second), 0);
  assert.match(
    status(second).message.en,
    /usage limit of your plan is reached \(HTTP 403\): next try at 14:00/,
  );
  await advance(second, 60 * MINUTE_MS);
  assert.equal(sent(second), 1);
});

test('the Retry-After of a 5xx is kept', async (t) => {
  const h = await setup({
    config: { refresh_minutes: 5, daily_requests: 1000 },
    route: () => ({ status: 503, body: 'busy', headers: { 'retry-after': '3600' } }),
  });
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  await advance(h, 55 * MINUTE_MS);
  assert.equal(sent(h), 1);
  await advance(h, 7 * MINUTE_MS);
  assert.equal(sent(h), 2);
});

test('the age of a reading is on the monotonic clock: a wall clock jump changes nothing', async (t) => {
  const h = await setup({ config: { refresh_minutes: 1440 } });
  t.after(() => stop(h));
  await advance(h, MINUTE_MS);
  const before = lastOf(h, 'next_minutes');
  h.wall.shift = 3 * HOUR_MS;
  await advance(h, MINUTE_MS);
  assert.equal(lastOf(h, 'next_minutes'), before - 1);
  assert.match(lastOf(h, 'info'), /Read at 12:00/);
  h.wall.shift = -3 * HOUR_MS;
  await advance(h, MINUTE_MS);
  assert.equal(lastOf(h, 'next_minutes'), before - 2);
  assert.equal(sent(h), 1);
});

test('the status never announces more automatic requests than the budget leaves', async (t) => {
  const h = await setup({ config: { sources: 'EUS, KGX, MAN, LIV, BHM' } });
  t.after(() => stop(h));
  assert.match(status(h).message.en, /read every 197 min .*about 26 requests a day/);
});
