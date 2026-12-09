import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DAY_MS, HOUR_MS, MINUTE_MS, UNKNOWN_MINUTES } from '../src/constants.js';
import { trainBoard } from './helpers/api.js';
import {
  APP_ID,
  APP_KEY,
  NOON,
  advance,
  lastOf,
  makeCredential,
  sent,
  setup,
  stop,
} from './helpers/harness.js';
import { memFs } from './helpers/memfs.js';

const status = (h) => h.gladys.fake.connectionStatus;

test('a created device is read once, then counts down every minute without a request', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  assert.equal(lastOf(h, 'next_minutes'), 11);
  assert.equal(lastOf(h, 'next_delay'), 2);
  assert.match(
    lastOf(h, 'info'),
    /Read at 12:00 \(UK time\) · source: transportapi\.com \(Network Rail\)/,
  );
  await advance(h, 5 * MINUTE_MS);
  // 12:12 seen at 12:04:59.99 (the tick just before the read's minute).
  assert.equal(lastOf(h, 'next_minutes'), 7);
  assert.equal(sent(h), 1);
  assert.equal(status(h).connected, true);
  assert.match(status(h).message.en, /read every 60 min .* source: transportapi\.com/);
});

test('the next departure gone, the countdown moves to the next one; none left = unknown', async (t) => {
  const h = await setup({ config: { refresh_minutes: 1440 } });
  t.after(() => stop(h));
  await advance(h, 13 * MINUTE_MS);
  assert.equal(lastOf(h, 'next_minutes'), 12, 'the 12:25 train');
  assert.equal(lastOf(h, 'next_delay'), UNKNOWN_MINUTES, 'no real time: unknown, not 0');
  await advance(h, 30 * MINUTE_MS);
  assert.equal(lastOf(h, 'next_minutes'), UNKNOWN_MINUTES);
  assert.match(lastOf(h, 'departures'), /No departure left in the last reading/);
  assert.equal(sent(h), 1);
});

test('nothing is read before the credentials, the sources and the devices exist', async (t) => {
  const none = await setup({ config: { app_id: '', app_key: '' } });
  t.after(() => stop(none));
  assert.equal(sent(none), 0);
  assert.equal(none.gladys.fake.connectionStatus.connected, false);
  assert.match(none.gladys.fake.connectionStatus.message.en, /Enter your TransportAPI app_id/);
  const keyOnly = await setup({ config: { app_id: '' } });
  t.after(() => stop(keyOnly));
  assert.equal(sent(keyOnly), 0);
  assert.match(status(keyOnly).message.en, /app_id is missing/);
  const notCreated = await setup({ created: false });
  t.after(() => stop(notCreated));
  await advance(notCreated, 2 * HOUR_MS);
  assert.equal(sent(notCreated), 0);
  assert.match(status(notCreated).message.en, /Ready: 1 device\(s\) to add/);
});

test('the interval stretches so a day of reads fits in the budget', async (t) => {
  const h = await setup({
    config: { sources: 'EUS, KGX, bus:490000077E', active_from: 0, active_to: 24 },
  });
  t.after(() => stop(h));
  await advance(h, HOUR_MS);
  assert.match(status(h).message.en, /read every 167 min/);
  await advance(h, DAY_MS - HOUR_MS);
  // 26 automatic requests a day at most (30 minus the reserve of 4).
  assert.ok(sent(h) <= 26, `${sent(h)} requests`);
  assert.ok(sent(h) >= 24, `${sent(h)} requests`);
});

test('no automatic read outside the active hours (UK time)', async (t) => {
  // 23:30 UK time in winter.
  const h = await setup({ start: Date.UTC(2026, 0, 12, 23, 30) });
  t.after(() => stop(h));
  assert.equal(sent(h), 0);
  await advance(h, 6 * HOUR_MS + 29 * MINUTE_MS); // 05:59
  assert.equal(sent(h), 0);
  await advance(h, 2 * MINUTE_MS);
  assert.equal(sent(h), 1);
});

test('a restart reads no sooner than the interval after the last attempt (in /data)', async (t) => {
  const fs = memFs();
  const first = await setup({ fs });
  await advance(first, 20 * MINUTE_MS);
  await stop(first);
  assert.equal(sent(first), 1);
  const second = await setup({ fs, start: NOON + 20 * MINUTE_MS });
  t.after(() => stop(second));
  assert.equal(sent(second), 0);
  await advance(second, 39 * MINUTE_MS);
  assert.equal(sent(second), 0);
  await advance(second, 2 * MINUTE_MS);
  assert.equal(sent(second), 1);
  assert.equal(second.fs.state().requests.length, 2, 'the counter survived the restart');
});

test('401: refused, persisted, never sent again by itself; new credentials are tried', async () => {
  const fs = memFs();
  const route = (url, init) =>
    init.headers['X-App-Key'] === APP_KEY
      ? { status: 401, body: { error: 'invalid app_key and app_id' } }
      : { body: trainBoard(NOON) };
  const h = await setup({ fs, route });
  assert.equal(sent(h), 1);
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.en, /refused the app_id \/ app_key \(HTTP 401/);
  assert.match(lastOf(h, 'next_departure'), /refused the app_id/, 'refused, not "not read yet"');
  assert.match(lastOf(h, 'info'), /source: transportapi\.com/, 'attribution on "unknown" too');
  assert.equal(fs.state().requests.length, 1, 'a refused request stays counted');
  assert.equal(lastOf(h, 'next_minutes'), UNKNOWN_MINUTES);
  await advance(h, DAY_MS);
  assert.equal(sent(h), 1, 'no automatic retry');
  const refusal = fs.state().refusal;
  assert.deepEqual(Object.keys(refusal).sort(), ['a', 'b']);
  await stop(h);

  // A restart with the same credentials: still refused, nothing sent.
  const again = await setup({ fs, route, start: NOON + DAY_MS });
  await advance(again, 3 * HOUR_MS);
  assert.equal(sent(again), 0);
  // New credentials: tried at once.
  const other = makeCredential(11, 32);
  await again.gladys.fake.configUpdated({ app_id: APP_ID, app_key: other, sources: 'EUS' });
  await advance(again, MINUTE_MS);
  assert.equal(sent(again), 1);
  assert.equal(again.fetchImpl.requests[0].headers['X-App-Key'], other);
  assert.equal(fs.state().refusal, null, 'a success lifts the refusal');
  await stop(again);
});

test('the Refresh button tries refused credentials once, and lifts the refusal on success', async (t) => {
  let accept = false;
  const h = await setup({
    config: { sources: 'EUS, KGX' },
    route: () => (accept ? { body: trainBoard(NOON) } : { status: 401, body: { error: 'no' } }),
  });
  t.after(() => stop(h));
  const before = sent(h);
  accept = true;
  const ack = await h.gladys.fake.action('refresh_now', {});
  assert.equal(sent(h), before + 1, 'one try only while refused');
  assert.match(ack.data.message.en, /train:EUS: 1 departure\(s\) read/);
  await advance(h, 2 * MINUTE_MS);
  assert.ok(sent(h) >= before + 2, 'the automatic reads resume');
  assert.equal(status(h).connected, true);
});

test('403 (plan limit) pauses the whole account, keeps the reading and says so', async (t) => {
  let answer = { status: 403, body: { error: 'usage limits are exceeded' } };
  const h = await setup({
    config: { sources: 'EUS, KGX', refresh_minutes: 5, daily_requests: 1000 },
    route: (url, init, n) => (n === 1 ? { body: trainBoard(NOON) } : answer),
  });
  t.after(() => stop(h));
  await advance(h, MINUTE_MS);
  assert.equal(sent(h), 2);
  assert.equal(status(h).connected, false);
  assert.match(
    status(h).message.en,
    /usage limit of your plan is reached \(HTTP 403\): next try at 13:01/,
  );
  assert.equal(lastOf(h, 'next_minutes'), 9, 'the last reading still counts down');
  await advance(h, 59 * MINUTE_MS);
  assert.equal(sent(h), 2, 'nothing during the pause');
  answer = { body: trainBoard(NOON + HOUR_MS) };
  await advance(h, 2 * MINUTE_MS);
  assert.ok(sent(h) >= 3);
});

test('429 keeps its Retry-After', async (t) => {
  const h = await setup({
    config: { refresh_minutes: 5, daily_requests: 1000 },
    route: (url, init, n) =>
      n === 1
        ? { body: trainBoard(NOON) }
        : { status: 429, body: {}, headers: { 'retry-after': '1800' } },
  });
  t.after(() => stop(h));
  await advance(h, 6 * MINUTE_MS);
  assert.equal(sent(h), 2);
  await advance(h, 29 * MINUTE_MS);
  assert.equal(sent(h), 2);
  await advance(h, 3 * MINUTE_MS);
  assert.equal(sent(h), 3);
});

test('every source down: unknown after the outage delay, status not connected', async (t) => {
  const h = await setup({
    config: { sources: 'EUS, bus:490000077E', refresh_minutes: 5, daily_requests: 1000 },
    route: () => ({ status: 503, body: '<html>Service Unavailable</html>' }),
  });
  t.after(() => stop(h));
  await advance(h, 10 * MINUTE_MS);
  assert.equal(lastOf(h, 'next_minutes', 0), UNKNOWN_MINUTES);
  assert.equal(lastOf(h, 'next_minutes', 1), UNKNOWN_MINUTES);
  assert.match(lastOf(h, 'next_departure'), /TransportAPI is not answering/);
  assert.equal(status(h).connected, false);
  assert.match(status(h).message.en, /Every device shows "Unknown" or 999/);
});

test('one source in outage does not pause nor blank the other', async (t) => {
  const h = await setup({
    config: { sources: 'EUS, KGX', refresh_minutes: 5, daily_requests: 1000 },
    route: (url) =>
      url.includes('crs:EUS')
        ? { status: 500, body: { error: 'boom' } }
        : { body: trainBoard(NOON) },
  });
  t.after(() => stop(h));
  await advance(h, 30 * MINUTE_MS);
  assert.equal(lastOf(h, 'next_minutes', 0), UNKNOWN_MINUTES);
  assert.notEqual(lastOf(h, 'next_minutes', 1), UNKNOWN_MINUTES);
  assert.equal(status(h).connected, true);
  assert.match(status(h).message.en, /1 device\(s\) show "Unknown"/);
  const kgx = h.fetchImpl.requests.filter((r) => r.url.includes('crs:KGX')).length;
  assert.ok(kgx >= 5, `KGX read ${kgx} times`);
  const eus = h.fetchImpl.requests.filter((r) => r.url.includes('crs:EUS')).length;
  assert.ok(eus <= 3, `EUS paused, growing: ${eus} requests`);
});

test('an unknown code (404) is paused an hour, never hammered', async (t) => {
  const h = await setup({
    config: { refresh_minutes: 5, daily_requests: 1000 },
    route: () => ({ status: 404, body: { error: 'not found' } }),
  });
  t.after(() => stop(h));
  await advance(h, 59 * MINUTE_MS);
  assert.equal(sent(h), 1);
  assert.match(lastOf(h, 'next_departure'), /does not know this code \(HTTP 404\)/);
});

test('getConfig() failing on `connected` is tried again, spaced, then recovers', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  const original = h.gladys.getConfig.bind(h.gladys);
  // The SDK reads the configuration once itself while connecting; the
  // integration's own read (the second call) fails once.
  let calls = 0;
  h.gladys.getConfig = async () => {
    calls += 1;
    if (calls === 2) throw new Error('busy');
    return original();
  };
  await h.gladys.disconnect();
  await h.gladys.connect();
  await h.clock.advance(0);
  assert.match(status(h).message.en, /Waiting for the configuration from Gladys: next try in 5 s/);
  assert.equal(status(h).connected, false);
  await advance(h, 5_000);
  assert.equal(status(h).connected, true);
});

test('/data unreadable: 2 requests a day at most, and the file is never overwritten', async (t) => {
  const fs = memFs({ '/data/state.json': '{"requests":[' });
  const h = await setup({
    fs,
    config: {
      sources: 'EUS, KGX',
      refresh_minutes: 5,
      daily_requests: 1000,
      active_from: 0,
      active_to: 24,
    },
  });
  t.after(() => stop(h));
  await advance(h, DAY_MS - HOUR_MS);
  assert.equal(sent(h), 2);
  assert.equal(fs.files.get('/data/state.json'), '{"requests":[');
  assert.match(
    status(h).message.en,
    /state file in \/data cannot be read: at most 2 requests a day per start of the integration/,
  );
});

test('a save to /data that fails: the fallback budget applies until a save works', async (t) => {
  const fs = memFs();
  const h = await setup({ fs, config: { refresh_minutes: 5, daily_requests: 1000 } });
  t.after(() => stop(h));
  fs.fail.writeFile = 'ENOSPC';
  await advance(h, 3 * HOUR_MS);
  // The first read was made before; then 2 under the fallback.
  assert.equal(sent(h), 3);
  fs.fail = {};
  await advance(h, DAY_MS);
  assert.ok(sent(h) > 10);
});

test('the Refresh button: capped once per 15 min, within the budget', async (t) => {
  const h = await setup({ config: { daily_requests: 3 } });
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  const first = await h.gladys.fake.action('refresh_now', {});
  assert.match(first.data.message.en, /2 departure\(s\) read/);
  const second = await h.gladys.fake.action('refresh_now', {});
  assert.match(second.data.message.en, /try again in 15 min/);
  assert.equal(sent(h), 2);
  await advance(h, 15 * MINUTE_MS);
  await h.gladys.fake.action('refresh_now', {});
  await advance(h, 15 * MINUTE_MS);
  const fourth = await h.gladys.fake.action('refresh_now', {});
  assert.match(fourth.data.message.en, /daily budget used, not read/);
  assert.equal(sent(h), 3);
});

test('Search: codes listed, one per minute, a 401 there is not a refusal', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  const ack = await h.gladys.fake.action('search_stops', { query: 'Euston' });
  assert.equal(
    ack.data.message.en,
    'train:EUS  London Euston\nbus:490000077E  Euston Station (Stop E) (Euston)',
  );
  const again = await h.gladys.fake.action('search_stops', { query: 'Euston' });
  assert.match(again.data.message.en, /One search per minute/);
  h.api.places = () => ({ status: 401, body: { error: 'nope' } });
  await h.clock.advance(MINUTE_MS);
  const refused = await h.gladys.fake.action('search_stops', { query: 'Euston' });
  assert.match(refused.data.message.en, /Search failed: HTTP 401/);
  assert.equal(h.fs.state().refusal, null);
  const short = await h.gladys.fake.action('search_stops', { query: 'E' });
  assert.match(short.data.message.en, /at least 2 characters/);
});

test('the credentials never reach the logs, /data, the statuses nor the states', async (t) => {
  const h = await setup({
    config: { sources: 'EUS, KGX', refresh_minutes: 5, daily_requests: 1000 },
    route: (url, init, n) =>
      n % 2
        ? { status: 500, body: `oops app_key=${APP_KEY} ${APP_ID}` }
        : { status: 401, body: { error: APP_KEY } },
  });
  t.after(() => stop(h));
  await advance(h, HOUR_MS);
  await h.gladys.fake.action('refresh_now', {});
  const everything = JSON.stringify([
    h.logger.lines,
    [...h.fs.files.values()],
    h.gladys.fake.connectionStatuses,
    h.gladys.fake.states,
  ]);
  assert.ok(!everything.includes(APP_KEY));
  assert.ok(!everything.includes(APP_ID));
});

test('a configuration change drops the answers of requests sent before it', async (t) => {
  const h = await setup();
  t.after(() => stop(h));
  let release;
  h.api.train = () =>
    new Promise((resolve) => {
      release = () => resolve({ body: trainBoard(NOON, [{ in: 30 }]) });
    });
  const pending = h.gladys.fake.action('refresh_now', {});
  await h.clock.advance(0);
  assert.equal(sent(h), 2);
  await h.gladys.fake.configUpdated({
    app_id: APP_ID,
    app_key: APP_KEY,
    sources: 'EUS',
    language: 'fr',
  });
  release();
  await pending;
  await h.clock.advance(0);
  assert.equal(lastOf(h, 'next_minutes'), 11, 'still the reading made before the change');
});

test('shutdown: the state is written, no timer is left', async () => {
  const h = await setup();
  await stop(h);
  assert.ok(h.fs.state().requests.length === 1);
  await h.clock.advance(DAY_MS);
  assert.equal(sent(h), 1);
});

test('the Refresh button respects the pause of a failing source', async (t) => {
  const h = await setup({
    config: { daily_requests: 1000 },
    route: () => ({ status: 502, body: { error: 'upstream' } }),
  });
  t.after(() => stop(h));
  assert.equal(sent(h), 1);
  const ack = await h.gladys.fake.action('refresh_now', {});
  assert.match(ack.data.message.en, /paused after failures, not read/);
  assert.equal(sent(h), 1);
});

test('a reading older than 6 h is not shown any more', async (t) => {
  const h = await setup({ config: { refresh_minutes: 1440 } });
  t.after(() => stop(h));
  h.api.train = () => ({ body: trainBoard(NOON, [{ in: 600 }]) });
  await h.gladys.fake.action('refresh_now', {});
  await advance(h, 5 * HOUR_MS);
  assert.notEqual(lastOf(h, 'next_minutes'), UNKNOWN_MINUTES);
  await advance(h, 2 * HOUR_MS);
  assert.equal(lastOf(h, 'next_minutes'), UNKNOWN_MINUTES);
  assert.match(lastOf(h, 'next_departure'), /last reading older than 6 h/);
  assert.equal(sent(h), 2);
});
