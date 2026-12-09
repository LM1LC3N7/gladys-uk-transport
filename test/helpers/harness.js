// -----------------------------------------------------------------------------
// An App on the SDK's fake Gladys, a fake TransportAPI (fake fetch), an
// in-memory /data and a virtual clock. Credentials are built at run time:
// no string of the real format sits in the tests.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { App } from '../../src/app.js';
import { testClock } from '../kit/clock.mjs';
import { busBoard, fakeFetch, placesAnswer, trainBoard } from './api.js';
import { memFs } from './memfs.js';

/** A credential made at run time (hex, like the real ones, never a literal). */
export const makeCredential = (seed, length) =>
  Array.from({ length }, (_, i) => ((seed * 7 + i * 13) % 16).toString(16)).join('');

export const APP_ID = makeCredential(3, 8);
export const APP_KEY = makeCredential(5, 32);

// 2026-01-12 (a Monday, GMT) at 12:00 UK time.
export const NOON = Date.UTC(2026, 0, 12, 12, 0);

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}

/**
 * @param {{ config?: object, start?: number, files?: object, route?: Function,
 *   created?: boolean, devices?: object[], waitStore?: boolean }} options
 *   `created`: the user creates every configured device after the start;
 *   `devices`: devices Gladys already has at the start; `waitStore: false`:
 *   the start does not wait for /data to be read
 */
export async function setup({
  config = {},
  start = NOON,
  files = {},
  route,
  created = true,
  devices = [],
  waitStore = true,
  fs = memFs(files),
} = {}) {
  const clock = testClock({ start });
  // The wall clock can be moved on its own (`wall.shift`), the monotonic one not.
  const wall = { shift: 0 };
  const logger = memoryLogger();
  const api = {
    // What the fake TransportAPI answers, per kind of request.
    train: () => ({ body: trainBoard(clock.now(), [{ in: 10, late: 2 }, { in: 25 }]) }),
    bus: () => ({ body: busBoard(clock.now()) }),
    places: () => ({ body: placesAnswer() }),
  };
  const fetchImpl = fakeFetch(
    route ??
      ((url) => {
        if (url.includes('/train/')) return api.train(url);
        if (url.includes('/bus/')) return api.bus(url);
        return api.places(url);
      }),
  );
  const fullConfig = { app_id: APP_ID, app_key: APP_KEY, sources: 'EUS', ...config };
  const gladys = createFakeGladys({ config: fullConfig, devices });
  const app = new App({
    gladys,
    logger,
    fetchImpl,
    monotonic: clock.monotonic,
    now: () => clock.now() + wall.shift,
    timers: clock.timers,
    fs,
  }).register();
  if (waitStore) await app.store.load();
  await gladys.connect();
  await clock.advance(0);
  if (created) {
    for (const device of gladys.fake.discoveredDevices) {
      await gladys.fake.deviceCreated(device);
    }
    await settleTicks({ app, clock });
  }
  return { app, gladys, clock, fetchImpl, fs, logger, api, wall };
}

/** The requests sent to TransportAPI. */
export const sent = (h) => h.fetchImpl.requests.length;

/** The last state of a feature of the first device. */
export function lastOf(h, key, index = 0) {
  const device = h.gladys.fake.discoveredDevices[index];
  return h.gladys.fake.lastState(`${device.external_id}:${key}`);
}

/**
 * Let a running tick finish: its spacing sleeps are timers of the virtual
 * clock, so the clock moves on by seconds until it is done (bounded).
 */
export async function settleTicks(h) {
  await h.clock.advance(0);
  for (let i = 0; i < 120 && h.app.ticking; i += 1) await h.clock.advance(1_000);
  if (h.app.ticking) throw new Error('the tick did not finish');
}

/** Advance the clock and let the tick finish. */
export async function advance(h, ms) {
  await h.clock.advance(ms);
  await settleTicks(h);
}

export async function stop(h) {
  await h.gladys.fake.shutdown();
}
