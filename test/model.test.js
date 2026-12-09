import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSource } from '../src/config.js';
import { placesLines, readingOf, serverNow, trainDepartures } from '../src/model.js';
import { busBoard, placesAnswer, trainBoard } from './helpers/api.js';
import { makeCredential, NOON } from './helpers/harness.js';

const MIN = 60_000;

test('a train board: times, delay, cancellation, platform, attribution', () => {
  const json = trainBoard(NOON, [
    { in: 10, late: 4, platform: '5' },
    { in: 3, status: 'CANCELLED' },
    { in: 20 },
  ]);
  const reading = readingOf(parseSource('EUS'), json, null);
  assert.equal(reading.requestMs, NOON);
  assert.equal(reading.stationName, 'London Euston');
  assert.deepEqual(reading.providers, ['Network Rail']);
  const [cancelled, late, plain] = reading.departures;
  assert.equal(cancelled.cancelled, true);
  assert.equal(late.aimedAt, NOON + 10 * MIN);
  assert.equal(late.at, NOON + 14 * MIN);
  assert.equal(late.delay, 4);
  assert.equal(late.platform, '5');
  assert.equal(plain.expectedAt, null);
  assert.equal(plain.delay, null, 'no real time: the delay is unknown, not 0');
});

test('a board read at 23:50 lists the trains after midnight on the next day', () => {
  const at = Date.UTC(2026, 0, 12, 23, 50);
  const reading = readingOf(parseSource('EUS'), trainBoard(at, [{ in: 25 }]), null);
  assert.equal(reading.departures[0].at, at + 25 * MIN);
});

test('a bus board: explicit dates, line filter, cancellation', () => {
  const json = busBoard(NOON, [
    { in: 4, line: '73', late: 1 },
    { in: 6, line: '38' },
    { in: 9, line: 'N73', cancelled: true },
  ]);
  const reading = readingOf(parseSource('bus:490000077E@73|n73'), json, null);
  assert.deepEqual(
    reading.departures.map((d) => [d.line, d.delay, d.cancelled]),
    [
      ['73', 1, false],
      ['N73', null, true],
    ],
  );
});

test('the URLs of the answer (which may carry the credentials) are never kept', () => {
  const secret = makeCredential(9, 32);
  const reading = readingOf(
    parseSource('bus:490000077E'),
    busBoard(NOON, [{ in: 4 }], { echo: secret }),
    null,
  );
  assert.ok(!JSON.stringify(reading).includes(secret));
  const train = readingOf(parseSource('EUS'), trainBoard(NOON, [{ in: 4, echo: secret }]), null);
  assert.ok(!JSON.stringify(train).includes(secret));
});

test('not a board: refused, never read as "no departure"', () => {
  for (const json of [null, [], 'html', { departures: {} }, { departures: { all: 'x' } }]) {
    assert.throws(() => trainDepartures(json, NOON), { kind: 'invalid' });
  }
  assert.throws(() => readingOf(parseSource('bus:490000077E'), { error: 'x' }, null), {
    kind: 'invalid',
  });
  // Unreadable items are skipped, the others kept.
  const json = trainBoard(NOON, [{ in: 5 }]);
  json.departures.all.unshift(null, { aimed_departure_time: 'soon' });
  assert.equal(trainDepartures(json, NOON).length, 1);
});

test('the server time: request_time, else the Date header, else unknown', () => {
  assert.equal(serverNow({ request_time: '2026-01-12T12:00:00+00:00' }, null), NOON);
  assert.equal(serverNow({}, new Date(NOON).toUTCString()), NOON);
  assert.equal(serverNow({}, 'garbage'), null);
});

test('the bound: a huge board is cut to 60 departures', () => {
  const items = Array.from({ length: 500 }, (_, i) => ({ in: 1 + (i % 100) }));
  assert.equal(readingOf(parseSource('EUS'), trainBoard(NOON, items), null).departures.length, 60);
});

test('places: train stations and bus stops with their codes, the rest left out', () => {
  assert.deepEqual(placesLines(placesAnswer()), [
    'train:EUS  London Euston',
    'bus:490000077E  Euston Station (Stop E) (Euston)',
  ]);
  assert.throws(() => placesLines({}), { kind: 'invalid' });
});
