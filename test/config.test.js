import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS, credentialsOf, normalizeConfig, parseSource } from '../src/config.js';

test('a bare 3-letter code is a train station, anything else a bus stop', () => {
  assert.deepEqual(parseSource('eus'), {
    kind: 'train',
    code: 'EUS',
    filters: [],
    name: undefined,
    key: 'train:eus',
    platformId: 'eus',
  });
  const bus = parseSource('490000077E@n73|73:Home bus');
  assert.equal(bus.kind, 'bus');
  assert.equal(bus.code, '490000077E');
  assert.deepEqual(bus.filters, ['73', 'N73']);
  assert.equal(bus.name, 'Home bus');
  assert.equal(bus.platformId, '490000077e-73-n73');
});

test('the prefixes, the calling point and the name', () => {
  const train = parseSource(' train : EUS@man:Commute: evening ');
  assert.equal(train.kind, 'train');
  assert.deepEqual(train.filters, ['MAN']);
  assert.equal(train.name, 'Commute: evening');
  assert.equal(train.key, 'train:eus-man');
  assert.equal(parseSource('bus:490000077E').kind, 'bus');
});

test('malformed entries are reported, never guessed', () => {
  for (const entry of [
    'train:EU',
    'train:EUS@MAN|LDS', // one calling point only
    'train:EUS@M1N',
    'bus:12',
    'bus:ABC123', // an ATCO code starts with 3 digits
    'bus:490000077E@TOOLONGLINE',
    'bus:490000077E@1|2|3|4|5|6',
    'bus:490..077E',
    'bus:490:077E',
  ]) {
    assert.ok(parseSource(entry)?.invalid, entry);
  }
  assert.equal(parseSource('   '), undefined);
});

test('ids carry no "." nor ":" and control characters never reach a name', () => {
  const source = parseSource(`EUS:Line${String.fromCharCode(10)}two${String.fromCharCode(0)}`);
  assert.equal(source.name, 'Line two');
  assert.match(source.platformId, /^[a-z0-9-]+$/);
});

test('five sources at most, duplicates dropped, the rest reported', () => {
  const config = normalizeConfig({
    app_id: 'a1b2',
    app_key: 'c3d4',
    sources: 'EUS, eus, KGX, PAD, VIC, WAT, LBG, nope!',
  });
  assert.deepEqual(
    config.sources.map((s) => s.code),
    ['EUS', 'KGX', 'PAD', 'VIC', 'WAT'],
  );
  assert.deepEqual(config.ignored, ['train:LBG']);
  assert.deepEqual(config.invalid, ['nope!']);
});

test('the credentials: both needed, no space nor control character inside', () => {
  assert.equal(normalizeConfig({}).credentials, 'missing');
  assert.equal(normalizeConfig({ app_key: 'k' }).credentials, 'id_missing');
  assert.equal(normalizeConfig({ app_id: 'i' }).credentials, 'key_missing');
  assert.equal(normalizeConfig({ app_id: 'i', app_key: 'a b' }).credentials, 'invalid');
  assert.equal(
    normalizeConfig({ app_id: `i${String.fromCharCode(13)}x`, app_key: 'k' }).credentials,
    'invalid',
  );
  // Outside printable ASCII: a request header cannot carry it.
  for (const key of ['k\u20acy', 'caf\u00e9', 'k\u00a0y', 'k\u200by']) {
    assert.equal(normalizeConfig({ app_id: 'i', app_key: key }).credentials, 'invalid', key);
  }
  const ok = normalizeConfig({ app_id: ' i ', app_key: 'k' });
  assert.equal(ok.credentials, 'ok');
  assert.equal(credentialsOf(ok), 'i\nk');
  assert.equal(credentialsOf(normalizeConfig({ app_id: 'i' })), null);
});

test('numbers: bounded, a decimal or an empty value is the default, never 0', () => {
  const config = normalizeConfig({
    departures: 9,
    refresh_minutes: '',
    daily_requests: 12.5,
    active_from: -3,
    active_to: null,
  });
  assert.equal(config.departures, 5);
  assert.equal(config.refreshMinutes, DEFAULTS.refresh_minutes);
  assert.equal(config.dailyRequests, DEFAULTS.daily_requests);
  assert.equal(config.activeFrom, 0);
  assert.equal(config.activeTo, DEFAULTS.active_to);
  assert.equal(normalizeConfig({ language: 'de' }).language, 'en');
});
