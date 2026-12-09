import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSource } from '../src/config.js';
import { USER_AGENT } from '../src/constants.js';
import { createClient, redact, retryAfterMs } from '../src/http.js';
import { fakeFetch, trainBoard } from './helpers/api.js';
import { APP_ID, APP_KEY, NOON } from './helpers/harness.js';

const client = (route) => {
  const fetchImpl = fakeFetch(route);
  return {
    api: createClient({ appId: APP_ID, appKey: APP_KEY, fetchImpl, wallNow: () => NOON }),
    fetchImpl,
  };
};
const EUS = parseSource('EUS@MAN');

test('the credentials travel in headers, never in the URL; redirects are not followed', async () => {
  const { api, fetchImpl } = client(() => ({ body: trainBoard(NOON) }));
  await api.departures(EUS);
  const [request] = fetchImpl.requests;
  assert.equal(
    request.url,
    'https://transportapi.com/v3/uk/train/station_timetables/crs:EUS.json?live=true&train_status=passenger&calling_at=MAN',
  );
  assert.ok(!request.url.includes(APP_KEY) && !request.url.includes(APP_ID));
  assert.equal(request.headers['X-App-Id'], APP_ID);
  assert.equal(request.headers['X-App-Key'], APP_KEY);
  assert.equal(request.headers['User-Agent'], USER_AGENT);
  assert.equal(request.redirect, 'manual');
});

test('every status is classified; 401 only is a refusal of the credentials', async () => {
  const cases = [
    [401, 'refused'],
    [403, 'quota'],
    [429, 'rate'],
    [500, 'server'],
    [503, 'server'],
    [404, 'client'],
    [422, 'client'],
    [301, 'client'],
  ];
  for (const [status, kind] of cases) {
    const { api } = client(() => ({ status, body: { error: 'nope' } }));
    await assert.rejects(api.departures(EUS), (err) => {
      assert.equal(err.kind, kind, String(status));
      assert.equal(err.status, status);
      return true;
    });
  }
});

test('an error body is read whatever its type, without the credentials', async () => {
  const { api } = client(() => ({
    status: 500,
    body: `<html><body><h1>Oops</h1> app_key=${APP_KEY} id ${APP_ID}</body></html>`,
  }));
  await assert.rejects(api.departures(EUS), (err) => {
    assert.match(err.message, /HTTP 500: Oops app_key=\*\*\* id \*\*\*/);
    assert.ok(!err.message.includes(APP_KEY));
    return true;
  });
});

test('Retry-After: seconds or an HTTP date read against the server Date', async () => {
  assert.equal(retryAfterMs('120', null, NOON), 120_000);
  const server = new Date(NOON - 3_600_000);
  const at = new Date(server.getTime() + 600_000).toUTCString();
  assert.equal(retryAfterMs(at, server.toUTCString(), NOON), 600_000);
  assert.equal(retryAfterMs('-5', null, NOON), null);
  const { api } = client(() => ({ status: 429, body: {}, headers: { 'retry-after': '90' } }));
  await assert.rejects(api.departures(EUS), { kind: 'rate', retryAfterMs: 90_000 });
});

test('no answer, a timeout, a body that is not JSON, a body too large', async () => {
  const down = client(() => {
    throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
  });
  await assert.rejects(down.api.departures(EUS), {
    kind: 'network',
    message: 'No answer: ECONNRESET',
  });
  const html = client(() => ({ status: 200, body: '<html>maintenance</html>' }));
  await assert.rejects(html.api.departures(EUS), { kind: 'invalid' });
  const huge = client(() => ({ status: 200, body: 'x'.repeat(3 * 1024 * 1024) }));
  await assert.rejects(huge.api.departures(EUS), { kind: 'oversize' });
  const announced = client(() => ({
    status: 200,
    body: '{}',
    headers: { 'content-length': String(50 * 1024 * 1024) },
  }));
  await assert.rejects(announced.api.departures(EUS), { kind: 'oversize' });
});

test('redact removes the secrets and every app_id/app_key parameter', () => {
  assert.equal(redact('k=SECRETVALUE x', ['SECRETVALUE']), 'k=*** x');
  assert.equal(redact('?app_id=abc&app_key=def'), '?app_id=***&app_key=***');
});

test('places: the query is encoded, limited to stations and stops', async () => {
  const { api, fetchImpl } = client(() => ({ body: { member: [] } }));
  await api.places('King’s Cross & co');
  assert.match(
    fetchImpl.requests[0].url,
    /places\.json\?query=King%E2%80%99s\+Cross\+%26\+co&type=train_station%2Cbus_stop&limit=10$/,
  );
});
