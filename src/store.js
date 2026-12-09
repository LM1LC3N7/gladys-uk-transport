// -----------------------------------------------------------------------------
// /data/state.json: what must survive a restart.
//
//   salt       random, for the fingerprints of refused credentials
//   requests   the instants of the requests of the last 24 h (the budget)
//   attempts   the last attempt per source (no read faster than the interval
//              after a restart)
//   pauses     the pauses after 403/429/5xx
//   refusal    two 8-bit fingerprints of refused credentials, or null
//
// The rules of an unreliable /data:
// - unreadable (EACCES, EIO, EISDIR, a read that hangs) is NOT empty: the
//   file is never written over, the integration runs on the fallback budget
//   (src/budget.js) and the file is read again every 10 s, one read at a time;
// - corrupt (bad JSON, past 1 MB): same, and after 24 h of fallback (every
//   request it counted has expired by then) it is moved aside and a fresh one
//   starts;
// - missing (ENOENT): a first start, a fresh state;
// - a save is bounded in time: a caller never waits more than 2 s, a save that
//   fails or times out is reported (the budget falls back).
// -----------------------------------------------------------------------------

import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import {
  DAY_MS,
  STATE_FILE,
  STATE_IO_TIMEOUT_MS,
  STATE_MAX_BYTES,
  STATE_RETRY_MS,
} from './constants.js';

class CorruptError extends Error {
  constructor(message) {
    super(message);
    this.code = 'ECORRUPT';
  }
}

/** Resolve within `ms` or reject with ETIMEDOUT (the operation runs on). */
function bounded(promise, ms, timers) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = timers.setTimeout(
        () => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })),
        ms,
      );
    }),
  ]).finally(() => timers.clearTimeout(timer));
}

export class FileStore {
  /**
   * @param {{ dir?: string, fs?: object, timers?: object, logger?: object,
   *   monotonic?: () => number, onLoaded?: (data: object) => void }} options
   */
  constructor({
    dir = '/data',
    fs = fsPromises,
    timers = globalThis,
    logger = console,
    monotonic = () => performance.now(),
    onLoaded = () => {},
  } = {}) {
    this.path = join(dir, STATE_FILE);
    this.fs = fs;
    this.timers = timers;
    this.logger = logger;
    this.monotonic = monotonic;
    this.onLoaded = onLoaded;
    /** 'pending' | 'ok' | 'failed' */
    this.state = 'pending';
    this.problem = null;
    this.reading = null;
    this.retryTimer = null;
    this.corruptSince = null;
    this.queue = Promise.resolve();
    this.stopped = false;
  }

  async readFile() {
    const handle = await this.fs.open(this.path, 'r');
    try {
      const buffer = Buffer.alloc(STATE_MAX_BYTES + 1);
      let size = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (bytesRead === 0) break;
        size += bytesRead;
        if (size > STATE_MAX_BYTES) throw new CorruptError('larger than 1 MB');
      }
      try {
        const data = JSON.parse(buffer.subarray(0, size).toString('utf8'));
        if (data === null || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('not an object');
        }
        return data;
      } catch (err) {
        throw new CorruptError(`not JSON (${err.message})`);
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** Read the file (in the background; a read in flight is never doubled). */
  load() {
    if (this.stopped || this.state === 'ok') return Promise.resolve(this.state);
    if (!this.reading) {
      this.reading = this.readFile()
        .then(
          (data) => this.loaded(data),
          (err) => {
            if (err?.code === 'ENOENT') return this.loaded({});
            return this.failed(err);
          },
        )
        .finally(() => {
          this.reading = null;
        });
    }
    // The caller waits 2 s at most; the read itself may go on.
    return bounded(this.reading, STATE_IO_TIMEOUT_MS, this.timers).then(
      () => this.state,
      (err) => {
        if (this.state === 'pending') this.failed(err);
        return this.state;
      },
    );
  }

  loaded(data) {
    if (this.stopped) return;
    this.state = 'ok';
    this.problem = null;
    this.corruptSince = null;
    this.onLoaded(data);
  }

  failed(err) {
    if (this.stopped || this.state === 'ok') return;
    const code = err?.code ?? 'EUNKNOWN';
    this.state = 'failed';
    this.problem = code;
    if (code === 'ECORRUPT') {
      this.corruptSince ??= this.monotonic();
      if (this.monotonic() - this.corruptSince >= DAY_MS) {
        // A day of fallback budget: every request the file counted has
        // expired. Moved aside, never deleted.
        this.logger.warn(`State file corrupt for 24 h (${err.message}): starting a fresh one`);
        this.fs
          .rename(this.path, `${this.path}.corrupt`)
          .catch(() => {})
          .then(() => this.loaded({}));
        return;
      }
    }
    this.logger.warn(`State file not read (${code}): fallback budget, next try in 10 s`);
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      this.load();
    }, STATE_RETRY_MS);
    this.retryTimer?.unref?.();
  }

  /**
   * Write the state (the last call wins, one write at a time). Never before
   * the file was read: an unreadable file is never overwritten.
   * @returns {Promise<boolean>} written within 2 s
   */
  save(data) {
    if (this.state !== 'ok' || this.stopped) return Promise.resolve(false);
    const text = `${JSON.stringify(data)}\n`;
    const write = this.queue.then(async () => {
      await this.fs.writeFile(`${this.path}.tmp`, text);
      await this.fs.rename(`${this.path}.tmp`, this.path);
    });
    this.queue = write.catch(() => {});
    return bounded(write, STATE_IO_TIMEOUT_MS, this.timers).then(
      () => true,
      (err) => {
        this.logger.warn(`State not saved to /data: ${err?.code ?? err?.message}`);
        return false;
      },
    );
  }

  /** No more reads nor writes; the last write gets 2 s at most. */
  async stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await bounded(this.queue, STATE_IO_TIMEOUT_MS, this.timers).catch(() => {});
  }
}
