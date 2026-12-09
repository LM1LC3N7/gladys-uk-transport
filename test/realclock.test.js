// -----------------------------------------------------------------------------
// The real clock, sped up 600 times: the tick runs every minute and a source
// is read every refresh interval, never sooner (gaps measured on the spy).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../src/app.js';
import { MINUTE_MS } from '../src/constants.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { fakeFetch, trainBoard } from './helpers/api.js';
import { APP_ID, APP_KEY, memoryLogger } from './helpers/harness.js';
import { memFs } from './helpers/memfs.js';

test('real clock: a tick a minute, a read every 5 min, never early', async (t) => {
  const clock = realClock({ speed: 600 });
  const fetchImpl = fakeFetch(() => ({ body: trainBoard(clock.now()) }));
  const gladys = createFakeGladys({
    config: {
      app_id: APP_ID,
      app_key: APP_KEY,
      sources: 'EUS',
      refresh_minutes: 5,
      daily_requests: 10_000,
      active_from: 0,
      active_to: 24,
    },
  });
  const app = new App({
    gladys,
    logger: memoryLogger(),
    fetchImpl,
    monotonic: clock.monotonic,
    now: clock.now,
    timers: clock.timers,
    fs: memFs(),
  }).register();
  // Cleanup first: a failing assertion never leaves timers running.
  t.after(async () => {
    await gladys.fake.shutdown().catch(() => {});
    clock.close();
  });
  const ticks = spyOn(app, 'tick', clock);
  const reads = spyOn(app, 'readSource', clock);
  await app.store.load();
  await gladys.connect();
  for (const device of gladys.fake.discoveredDevices) await gladys.fake.deviceCreated(device);
  // A created device asks for a tick at once: the period is measured after.
  ticks.calls.length = 0;
  await measurePeriod(ticks, { count: 4, period: MINUTE_MS });
  await measurePeriod(reads, { count: 3, period: 5 * MINUTE_MS, min: 5 * MINUTE_MS });
  assert.ok(fetchImpl.requests.length >= 3);
});
