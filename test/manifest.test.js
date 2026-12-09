// -----------------------------------------------------------------------------
// The manifest tied to the code: defaults, keys, actions, store rules.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULTS, LANGUAGES } from '../src/config.js';
import { ACTIONS } from '../src/constants.js';

const manifest = JSON.parse(
  readFileSync(new URL('../gladys-assistant-integration.json', import.meta.url), 'utf8'),
);
const field = (key) => manifest.config_schema.find((f) => f.key === key);

test('the store fields: type, category, country, Gladys version, transports', () => {
  assert.equal(manifest.manifest_version, 1);
  assert.equal(manifest.type, 'device');
  assert.deepEqual(manifest.categories, ['transport']);
  assert.deepEqual(manifest.countries, ['GB']);
  assert.deepEqual(manifest.transports, ['cloud']);
  assert.equal(manifest.gladys_version, '>=5.3.0');
  assert.equal(manifest.keywords, undefined);
  assert.equal(manifest.location, undefined, 'the house location is not used');
  for (const lang of ['en', 'fr']) {
    const length = manifest.description[lang].length;
    assert.ok(length >= 10 && length <= 100, `${lang}: ${length}`);
    assert.match(manifest.description[lang], /non officiel|Unofficial/);
  }
});

test('every default of the manifest is the default of the code', () => {
  for (const [key, value] of Object.entries(DEFAULTS)) {
    if (key === 'sources') {
      assert.equal(field(key).default, undefined);
      continue;
    }
    assert.equal(field(key).default, value, key);
  }
  assert.deepEqual(
    field('language').options.map((o) => o.value),
    LANGUAGES,
  );
});

test('the app_key is a secret without default, described without any false claim', () => {
  const key = field('app_key');
  assert.equal(key.type, 'secret');
  assert.equal(key.default, undefined);
  assert.equal(key.required, true);
  assert.match(
    key.description.en,
    /Kept by Gladys in its database, never shown again, sent only to TransportAPI/,
  );
  assert.equal(field('app_id').required, true);
});

test('the actions of the manifest are the ones the code handles', () => {
  assert.deepEqual(manifest.actions.map((a) => a.key).sort(), Object.values(ACTIONS).sort());
  for (const action of manifest.actions) {
    assert.ok(action.timeout_seconds >= 5 && action.timeout_seconds <= 120);
  }
  assert.ok(manifest.actions.find((a) => a.key === ACTIONS.REFRESH).timeout_seconds >= 60);
});

test('the attribution and the credits are in the configuration screen', () => {
  const intro = field('intro');
  for (const lang of ['en', 'fr'])
    assert.match(intro.description[lang], /source: transportapi\.com/);
  const urls = intro.links.map((l) => l.url);
  assert.ok(urls.includes('https://www.transportapi.com/credits/'));
  assert.ok(urls.includes('https://www.transportapi.com/terms/'));
});

test('every text of the manifest has en and fr, keys are [a-z0-9_]', () => {
  const walk = (value, path) => {
    if (Array.isArray(value)) return value.forEach((v, i) => walk(v, `${path}[${i}]`));
    if (value && typeof value === 'object') {
      if ('en' in value || 'fr' in value) {
        assert.ok(value.en && value.fr, path);
        return undefined;
      }
      for (const [k, v] of Object.entries(value)) walk(v, `${path}.${k}`);
    }
    return undefined;
  };
  walk(manifest.config_schema, 'config_schema');
  walk(manifest.actions, 'actions');
  for (const f of manifest.config_schema) assert.match(f.key, /^[a-z0-9_]+$/);
});
