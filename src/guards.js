// -----------------------------------------------------------------------------
// The three guards in front of every request (pure, monotonic clock):
//
// - Budget: the requests of the last 24 h, rolling. The automatic reads stop
//   MANUAL_RESERVE requests short of the daily limit, the buttons may use it
//   all. A request is counted when it is reserved, before it leaves, and is
//   never given back (a timeout, a 429 or a 5xx may have been billed). While
//   /data cannot hold the counter (unreadable, not read yet, a save that
//   failed), at most FALLBACK_BUDGET requests per 24 h.
// - Pauses: after a 403/429/5xx/timeout, the account or the source is left
//   alone for a growing while (never shorter than its Retry-After, 6 h max).
// - Refusal: credentials refused (401, 403 "Authorisation failed") are not sent again by the automatic
//   reads. In this process, the refused value itself is kept (memory only)
//   and compared exactly; across a restart, two 8-bit fingerprints of
//   different labels (salted HMAC) are compared, so new credentials are
//   always tried and only a 1-in-65 536 coincidence would hold back.
// Instants are stored in /data on the wall clock and turned back into
// monotonic ones at load; an instant dated in the future counts as "now".
// -----------------------------------------------------------------------------

import { createHmac } from 'node:crypto';
import { DAY_MS, FALLBACK_BUDGET, MANUAL_RESERVE, PAUSE_MAX_MS } from './constants.js';

/** Wall instant -> monotonic, a future date clamped to now. */
export function toMonotonic(wall, wallNow, monoNow) {
  return monoNow - Math.max(0, wallNow - wall);
}

export class Budget {
  constructor() {
    /** @type {number[]} monotonic instants of the requests (24 h) */
    this.entries = [];
    /** @type {number[]} the requests made while degraded (24 h) */
    this.fallback = [];
    this.degraded = true;
    this.limit = 30;
  }

  setLimit(limit) {
    this.limit = limit;
  }

  /** The requests the automatic reads leave to the buttons. */
  get reserve() {
    return Math.min(MANUAL_RESERVE, Math.floor(this.limit / 5));
  }

  prune(mono) {
    this.entries = this.entries.filter((t) => mono - t < DAY_MS);
    this.fallback = this.fallback.filter((t) => mono - t < DAY_MS);
  }

  used(mono) {
    this.prune(mono);
    return this.entries.length;
  }

  /**
   * Whether one more request may leave.
   * @param {'auto' | 'manual'} kind
   */
  allows(kind, mono) {
    this.prune(mono);
    if (this.degraded && this.fallback.length >= FALLBACK_BUDGET) return false;
    const cap = kind === 'auto' ? this.limit - this.reserve : this.limit;
    return this.entries.length < cap;
  }

  /** Count a request about to leave. */
  reserveOne(mono) {
    this.entries.push(mono);
    if (this.degraded) this.fallback.push(mono);
  }

  /** /data cannot hold the counter: the fallback budget applies. */
  setDegraded(degraded, mono, { counting } = {}) {
    if (degraded && !this.degraded && counting !== undefined) this.fallback.push(counting);
    this.degraded = degraded;
    if (mono !== undefined) this.prune(mono);
  }

  /** When the next request of this kind may leave (monotonic), or null. */
  nextFreeAt(kind, mono) {
    this.prune(mono);
    const times = [];
    if (this.degraded && this.fallback.length >= FALLBACK_BUDGET) {
      times.push(this.fallback[this.fallback.length - FALLBACK_BUDGET] + DAY_MS);
    }
    const cap = kind === 'auto' ? this.limit - this.reserve : this.limit;
    if (cap <= 0) return null;
    if (this.entries.length >= cap) {
      const sorted = [...this.entries].sort((a, b) => a - b);
      times.push(sorted[sorted.length - cap] + DAY_MS);
    }
    return times.length ? Math.max(...times) : mono;
  }

  serialize(wallNow, monoNow) {
    this.prune(monoNow);
    return this.entries.map((t) => Math.round(wallNow - (monoNow - t)));
  }

  /** Merge the requests read from /data (kept with those of this run). */
  restore(walls, wallNow, monoNow) {
    if (!Array.isArray(walls)) return;
    for (const wall of walls.slice(-100_000)) {
      if (!Number.isFinite(wall)) continue;
      const mono = toMonotonic(wall, wallNow, monoNow);
      if (monoNow - mono < DAY_MS) this.entries.push(mono);
    }
    this.entries.sort((a, b) => a - b);
  }
}

/** The pause after `failures` failures in a row. */
export function pauseFor(failures, base, asked) {
  const growing = base * 2 ** Math.min(Math.max(0, failures - 1), 16);
  return Math.min(PAUSE_MAX_MS, Math.max(growing, asked ?? 0));
}

export class Pauses {
  constructor() {
    /** @type {Map<string, { until: number, failures: number }>} */
    this.map = new Map();
  }

  record(key, mono, base, asked) {
    const failures = (this.map.get(key)?.failures ?? 0) + 1;
    const ms = pauseFor(failures, base, asked);
    this.map.set(key, { until: mono + ms, failures });
    return ms;
  }

  clear(key) {
    this.map.delete(key);
  }

  /** Time left on the pause of `key`, in ms (0: free). */
  left(key, mono) {
    const pause = this.map.get(key);
    return pause ? Math.max(0, pause.until - mono) : 0;
  }

  serialize(wallNow, monoNow) {
    const out = {};
    for (const [key, { until, failures }] of this.map) {
      if (until > monoNow) out[key] = { until: Math.round(wallNow + (until - monoNow)), failures };
    }
    return out;
  }

  restore(saved, wallNow, monoNow) {
    if (saved === null || typeof saved !== 'object') return;
    for (const [key, entry] of Object.entries(saved).slice(0, 100)) {
      // A pause past its longest possible end (a wall clock set back since it
      // was saved, an edit) is kept at its longest, never dropped.
      const left = Math.min(PAUSE_MAX_MS, Number(entry?.until) - wallNow);
      const failures = Number(entry?.failures);
      if (!Number.isFinite(left) || left <= 0) continue;
      if (!Number.isInteger(failures) || failures < 1 || failures > 64) continue;
      const current = this.map.get(key);
      if (!current || current.until < monoNow + left) {
        this.map.set(key, { until: monoNow + left, failures });
      }
    }
  }
}

/** The two 8-bit fingerprints of a pair of credentials. */
export function fingerprints(salt, credentials) {
  const one = (label) => createHmac('sha256', salt).update(`${label}\n${credentials}`).digest()[0];
  return { a: one('uk-transport-a'), b: one('uk-transport-b') };
}

export class Refusal {
  constructor() {
    /** The refused credentials, in memory only (never saved, never logged). */
    this.value = null;
    /** @type {{ a: number, b: number } | null} */
    this.stored = null;
  }

  refuse(credentials, salt) {
    this.value = credentials;
    this.stored = salt ? fingerprints(salt, credentials) : null;
  }

  clear() {
    this.value = null;
    this.stored = null;
  }

  /** Whether these credentials are the refused ones. */
  holds(credentials, salt) {
    if (credentials === null) return false;
    // In this process the refused value is known: exact comparison, a
    // fingerprint coincidence never holds new credentials back.
    if (this.value !== null) return this.value === credentials;
    if (!this.stored || !salt) return false;
    const now = fingerprints(salt, credentials);
    return now.a === this.stored.a && now.b === this.stored.b;
  }

  serialize() {
    return this.stored ? { ...this.stored } : null;
  }

  restore(saved) {
    if (this.value !== null || this.stored) return;
    const valid = (n) => Number.isInteger(n) && n >= 0 && n <= 255;
    if (saved && valid(saved.a) && valid(saved.b)) this.stored = { a: saved.a, b: saved.b };
  }
}
