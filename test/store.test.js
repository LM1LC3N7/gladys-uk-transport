import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DAY_MS, STATE_MAX_BYTES, STATE_RETRY_MS } from '../src/constants.js';
import { FileStore } from '../src/store.js';
import { testClock } from './kit/clock.mjs';
import { memFs } from './helpers/memfs.js';
import { memoryLogger } from './helpers/harness.js';

const PATH = '/data/state.json';

function makeStore(fs, clock = testClock()) {
  const loaded = [];
  const store = new FileStore({
    fs,
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger: memoryLogger(),
    onLoaded: (data) => loaded.push(data),
  });
  return { store, loaded, clock };
}

test('a missing file is a first start; a valid one is read', async () => {
  const fresh = makeStore(memFs());
  assert.equal(await fresh.store.load(), 'ok');
  assert.deepEqual(fresh.loaded, [{}]);
  const read = makeStore(memFs({ [PATH]: '{"salt":"x"}' }));
  await read.store.load();
  assert.deepEqual(read.loaded, [{ salt: 'x' }]);
});

for (const [name, setupFs] of [
  ['EACCES', (fs) => (fs.fail.open = 'EACCES')],
  ['EIO', (fs) => (fs.fail.read = 'EIO')],
  ['EISDIR', (fs) => (fs.fail.read = 'EISDIR')],
  ['truncated JSON', (fs) => fs.files.set(PATH, '{"requests":[1,2')],
  ['larger than 1 MB', (fs) => fs.files.set(PATH, `{"x":"${'a'.repeat(STATE_MAX_BYTES)}"}`)],
]) {
  test(`unreadable /data (${name}) is not empty: never written over, read again in 10 s`, async () => {
    const fs = memFs({ [PATH]: '{"requests":[]}' });
    setupFs(fs);
    const before = fs.files.get(PATH);
    const { store, loaded, clock } = makeStore(fs);
    assert.equal(await store.load(), 'failed');
    assert.deepEqual(loaded, []);
    assert.equal(await store.save({ requests: [] }), false);
    assert.equal(fs.files.get(PATH), before);
    assert.equal(fs.calls.writeFile, 0);
    const opens = fs.calls.open;
    await clock.advance(STATE_RETRY_MS - 1);
    assert.equal(fs.calls.open, opens);
    fs.fail = {};
    fs.files.set(PATH, '{"requests":[]}');
    await clock.advance(1);
    assert.equal(store.state, 'ok');
    assert.equal(loaded.length, 1);
  });
}

test('a read that hangs: failed after 2 s, and never a second read in flight', async () => {
  const fs = memFs();
  fs.hang.open = true;
  const { store, clock } = makeStore(fs);
  const state = store.load();
  await clock.advance(2_000);
  assert.equal(await state, 'failed');
  await clock.advance(5 * STATE_RETRY_MS);
  assert.equal(fs.calls.open, 1);
});

test('a corrupt file for 24 h is moved aside and a fresh state starts', async () => {
  const fs = memFs({ [PATH]: 'not json' });
  const { store, loaded, clock } = makeStore(fs);
  await store.load();
  await clock.advance(DAY_MS - STATE_RETRY_MS);
  assert.equal(store.state, 'failed');
  await clock.advance(2 * STATE_RETRY_MS);
  assert.equal(store.state, 'ok');
  assert.deepEqual(loaded, [{}]);
  assert.equal(fs.files.get(`${PATH}.corrupt`), 'not json');
});

test('a save that fails or hangs answers false within 2 s', async () => {
  const fs = memFs();
  const { store, clock } = makeStore(fs);
  await store.load();
  assert.equal(await store.save({ a: 1 }), true);
  assert.deepEqual(fs.state(), { a: 1 });
  fs.fail.rename = 'ENOSPC';
  assert.equal(await store.save({ a: 2 }), false);
  fs.fail = {};
  fs.hang.writeFile = true;
  const pending = store.save({ a: 3 });
  await clock.advance(2_000);
  assert.equal(await pending, false);
  // stop() does not wait for the hung write either.
  const stopping = store.stop();
  await clock.advance(2_000);
  await stopping;
  assert.equal(await store.save({ a: 4 }), false, 'nothing written after stop');
});

test('a real directory without read permission (skipped as root)', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root reads everything');
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'uk-transport-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'data'));
  await writeFile(join(dir, 'data', 'state.json'), '{}');
  await chmod(join(dir, 'data', 'state.json'), 0o000);
  const store = new FileStore({ dir: join(dir, 'data'), logger: memoryLogger() });
  t.after(() => store.stop());
  assert.equal(await store.load(), 'failed');
  assert.equal(store.problem, 'EACCES');
});
