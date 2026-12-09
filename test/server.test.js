// -----------------------------------------------------------------------------
// The client against a local fake TransportAPI (the testkit HTTP server):
// real sockets, real fetch, latencies and failures injected.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSource } from '../src/config.js';
import { createClient } from '../src/http.js';
import { readingOf } from '../src/model.js';
import { httpServer, reply } from './kit/http.mjs';
import { trainBoard } from './helpers/api.js';
import { APP_ID, APP_KEY } from './helpers/harness.js';

const PATH = '/v3/uk/train/station_timetables/crs:EUS.json';
const EUS = parseSource('EUS@MAN');

async function serve(t, routes, options = {}) {
  const srv = await httpServer({ routes, ...options });
  t.after(() => srv.close());
  const api = createClient({ appId: APP_ID, appKey: APP_KEY, baseUrl: srv.url, timeoutMs: 1_000 });
  return { srv, api };
}

test('a board over a real socket: credentials in headers, the calling point in the query', async (t) => {
  const { srv, api } = await serve(t, {
    [`GET ${PATH}`]: (request) =>
      request.headers['x-app-key'] === APP_KEY
        ? trainBoard(Date.now(), [{ in: 7 }])
        : reply(401, { error: 'no app_key' }),
  });
  const { json, date } = await api.departures(EUS);
  assert.equal(readingOf(EUS, json, date).departures.length, 1);
  const [request] = srv.requests;
  assert.equal(request.headers['x-app-id'], APP_ID);
  assert.deepEqual(request.query, { live: 'true', train_status: 'passenger', calling_at: 'MAN' });
  assert.ok(!request.url.includes(APP_KEY));
});

test('a server that never answers is cut by the timeout', async (t) => {
  const { api } = await serve(t, { [PATH]: 'silent' });
  const started = performance.now();
  await assert.rejects(api.departures(EUS), { kind: 'network' });
  assert.ok(performance.now() - started < 5_000);
});

test('a dropped connection, a 503, a padded body past the bound', async (t) => {
  const dropped = await serve(t, { [PATH]: 'drop' });
  await assert.rejects(dropped.api.departures(EUS), { kind: 'network' });
  const busy = await serve(t, { [PATH]: {} }, { status5xx: 1 });
  await assert.rejects(busy.api.departures(EUS), { kind: 'server', status: 503 });
  const huge = await serve(t, { [PATH]: trainBoard(Date.now()) }, { bigBody: 3 * 1024 * 1024 });
  await assert.rejects(huge.api.departures(EUS), { kind: 'oversize' });
});

test('a redirect is not followed (the key header would go with it)', async (t) => {
  const elsewhere = await serve(t, { [PATH]: trainBoard(Date.now()) });
  const { api } = await serve(t, {
    [PATH]: reply(301, '', { location: `${elsewhere.srv.url}${PATH}` }),
  });
  await assert.rejects(api.departures(EUS), { kind: 'client', status: 301 });
  assert.equal(elsewhere.srv.requests.length, 0);
});
