// -----------------------------------------------------------------------------
// The integration: configuration, the reading schedule under the daily
// budget, the devices, the buttons and the status line. index.js only builds
// the SDK object and calls `new App({ gladys }).register().start()`; the tests
// drive this class with the SDK's fake Gladys, a fake fetch, a fake /data and
// a test clock.
//
// The schedule: a local tick every minute recomputes the countdowns (no
// request) and reads the created devices that are due, one request at a time
// for the whole account. A source is due once its interval has passed since
// its last attempt (kept in /data: a restart reads no sooner). The interval
// is the configured one, stretched so that the automatic reads of every
// created device over the active hours fit in the daily budget minus the
// requests left to the buttons.
// -----------------------------------------------------------------------------

import { randomBytes } from 'node:crypto';
import { createLogger } from '@gladysassistant/integration-sdk';
import { cleanText, credentialsOf, normalizeConfig } from './config.js';
import {
  ACTIONS,
  CONFIG_RETRY_FIRST_MS,
  CONFIG_RETRY_MAX_MS,
  MANUAL_REFRESH_BUDGET_MS,
  MANUAL_REFRESH_SPACING_MS,
  MINUTE_MS,
  OUTAGE_AFTER_FAILURES,
  OUTAGE_AFTER_MS,
  PAUSE_CLIENT_MS,
  PAUSE_QUOTA_MS,
  PAUSE_RATE_MS,
  PAUSE_SERVER_MS,
  REQUEST_SPACING_MS,
  SEARCH_SPACING_MS,
  STALE_AFTER_MS,
  TICK_MS,
} from './constants.js';
import { buildDevice, idsOf, statesOf } from './devices.js';
import { Budget, Pauses, Refusal, fingerprints, toMonotonic } from './guards.js';
import { createClient } from './http.js';
import { activeMinutes, inActiveHours, londonClock } from './london.js';
import { placesLines, readingOf } from './model.js';
import { describeStatus } from './status.js';
import { FileStore } from './store.js';

const ACCOUNT = 'account';
const PLACES = 'places';
const sourceKey = (source) => `source:${source.key}`;

const WHY = {
  refused: {
    en: 'TransportAPI refused the app_id / app_key',
    fr: 'TransportAPI a refusé l’app_id / app_key',
  },
  waiting: { en: 'not read yet', fr: 'pas encore lu' },
  stale: { en: 'last reading older than 6 h', fr: 'dernière lecture de plus de 6 h' },
  server: { en: 'TransportAPI is not answering.', fr: 'TransportAPI ne répond pas.' },
  client: (status) => ({
    en: `TransportAPI does not know this code (HTTP ${status}).`,
    fr: `TransportAPI ne connaît pas ce code (HTTP ${status}).`,
  }),
};

export class App {
  /**
   * @param {{ gladys: object, logger?: object, fetchImpl?: typeof fetch,
   *   monotonic?: () => number, now?: () => number, timers?: object,
   *   dataDir?: string, fs?: object, api?: object }} options
   */
  constructor({
    gladys,
    logger = createLogger({ name: 'uk-transport' }),
    fetchImpl,
    monotonic = () => performance.now(),
    now = Date.now,
    timers = globalThis,
    dataDir = '/data',
    fs,
    api = {},
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    // Tests only: { baseUrl, timeoutMs } of a local fake server.
    this.api = api;
    this.monotonic = monotonic;
    this.now = now;
    this.timers = timers;
    this.store = new FileStore({
      dir: dataDir,
      fs,
      timers,
      logger,
      monotonic,
      onLoaded: (data) => this.onStoreLoaded(data),
    });
    this.budget = new Budget();
    this.pauses = new Pauses();
    this.refusal = new Refusal();
    this.salt = null;
    /** source key -> monotonic instant of the last attempt */
    this.attempts = new Map();
    /** source key -> monotonic instant before which it is not read again */
    this.nextAt = new Map();
    /** source key -> { reading, monoAt, wallAt } */
    this.readings = new Map();
    /** source key -> { count, since, why } */
    this.failures = new Map();
    /** pause key -> 'quota' | 'rate' (why the account pause was taken) */
    this.pauseKinds = new Map();
    this.config = normalizeConfig();
    this.configReady = false;
    this.client = null;
    this.generation = 0;
    this.connection = 0;
    this.configTimer = null;
    this.tickTimer = null;
    this.ticking = null;
    this.lock = Promise.resolve();
    this.lastManual = -Infinity;
    this.lastSearch = -Infinity;
    this.lastStatus = null;
    this.stopped = false;
  }

  // --- Wiring ----------------------------------------------------------------

  register() {
    const g = this.gladys;
    g.onScanRequest(async () => {
      await this.publishDevices();
      await this.reportStatus();
    });
    g.onDeviceCreated(async (device) => this.deviceChanged(device));
    g.onDeviceUpdated(async (device) => this.deviceChanged(device));
    g.onDeviceDeleted(async () => this.reportStatus());
    g.onConfigUpdated(async (raw) => this.applyConfig(raw));
    g.onAction(ACTIONS.REFRESH, () => this.refreshNow());
    g.onAction(ACTIONS.SEARCH, (fields) => this.search(fields));
    g.on('connected', () => this.connected());
    g.on('disconnected', () => this.disconnected());
    g.handleShutdown(() => this.shutdown());
    return this;
  }

  start() {
    // Read in the background: the first automatic read waits for it (2 s at
    // most), nothing else does.
    this.store.load();
    return this.gladys.connect();
  }

  // --- /data -----------------------------------------------------------------

  onStoreLoaded(data) {
    const wall = this.now();
    const mono = this.monotonic();
    this.salt =
      typeof data.salt === 'string' && /^[0-9a-f]{32}$/.test(data.salt)
        ? data.salt
        : randomBytes(16).toString('hex');
    this.budget.restore(data.requests, wall, mono);
    this.pauses.restore(data.pauses, wall, mono);
    for (const [key, entry] of Object.entries(data.pauseKinds ?? {}).slice(0, 10)) {
      if (entry === 'quota' || entry === 'rate') this.pauseKinds.set(key, entry);
    }
    if (data.attempts && typeof data.attempts === 'object') {
      for (const [key, value] of Object.entries(data.attempts).slice(0, 50)) {
        if (!Number.isFinite(value)) continue;
        const at = toMonotonic(value, wall, mono);
        if (!(this.attempts.get(key) > at)) this.attempts.set(key, at);
      }
    }
    this.refusal.restore(data.refusal);
    if (this.refusal.value !== null && !this.refusal.stored) {
      this.refusal.stored = fingerprints(this.salt, this.refusal.value);
    }
    this.budget.setDegraded(false, mono);
    this.persist().catch(() => {});
  }

  snapshot() {
    const wall = this.now();
    const mono = this.monotonic();
    const attempts = {};
    for (const [key, at] of this.attempts) attempts[key] = Math.round(wall - (mono - at));
    const pauseKinds = {};
    for (const [key, kind] of this.pauseKinds) {
      if (this.pauses.left(key, mono) > 0) pauseKinds[key] = kind;
    }
    return {
      version: 1,
      salt: this.salt,
      requests: this.budget.serialize(wall, mono),
      attempts,
      pauses: this.pauses.serialize(wall, mono),
      pauseKinds,
      refusal: this.refusal.serialize(),
    };
  }

  /** Save the state; a failed or slow save puts the budget on its fallback. */
  async persist({ counting } = {}) {
    if (this.store.state !== 'ok') return false;
    const saved = await this.store.save(this.snapshot());
    this.budget.setDegraded(!saved, this.monotonic(), { counting });
    return saved;
  }

  // --- Configuration and lifecycle -------------------------------------------

  connected() {
    const connection = ++this.connection;
    this.timers.clearTimeout(this.configTimer);
    let delay = CONFIG_RETRY_FIRST_MS;
    const attempt = async () => {
      this.configTimer = null;
      let raw;
      try {
        raw = await this.gladys.getConfig();
      } catch (err) {
        if (connection !== this.connection) return;
        const seconds = Math.round(delay / 1000);
        this.logger.warn(`Configuration not read (${err?.message}): next try in ${seconds} s`);
        await this.setStatus(false, {
          en: `Waiting for the configuration from Gladys: next try in ${seconds} s.`,
          fr: `En attente de la configuration de Gladys : prochain essai dans ${seconds} s.`,
        });
        if (connection !== this.connection) return;
        this.configTimer = this.timers.setTimeout(attempt, delay);
        delay = Math.min(delay * 2, CONFIG_RETRY_MAX_MS);
        return;
      }
      if (connection !== this.connection) return;
      // A (re)connection may be another Gladys: publish everything again.
      this.gladys.forgetPublishedStates?.();
      this.lastStatus = null;
      await this.applyConfig(raw, { force: true });
    };
    return attempt();
  }

  disconnected() {
    this.connection += 1;
    this.generation += 1;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = null;
    this.stopTicking();
  }

  async shutdown() {
    this.stopped = true;
    this.disconnected();
    await this.persist().catch(() => {});
    await this.store.stop();
  }

  async applyConfig(raw, { force = false } = {}) {
    const next = normalizeConfig(raw);
    const changed =
      force || !this.configReady || JSON.stringify(next) !== JSON.stringify(this.config);
    const newCredentials = this.configReady && credentialsOf(next) !== credentialsOf(this.config);
    this.config = next;
    this.configReady = true;
    this.budget.setLimit(next.dailyRequests);
    if (changed) {
      // Results of requests sent under the previous configuration are dropped.
      this.generation += 1;
      this.client = next.credentials === 'ok' ? this.makeClient(next) : null;
      this.nextAt.clear();
      // New credentials are tried at the next tick, not an interval after
      // the attempt the old ones made (the budget still holds).
      if (newCredentials) this.attempts.clear();
      // An outage stays one across a save or a reconnection: only a good read
      // ends it (never the last reading shown again as if new).
      const keys = new Set(next.sources.map((s) => s.key));
      for (const key of this.failures.keys()) if (!keys.has(key)) this.failures.delete(key);
      for (const key of this.readings.keys()) if (!keys.has(key)) this.readings.delete(key);
    }
    try {
      await this.publishDevices();
    } catch (err) {
      this.logger.warn(`Devices not published: ${err.message}`);
    }
    this.startTicking();
    await this.reportStatus();
  }

  makeClient(config) {
    return createClient({
      appId: config.appId,
      appKey: config.appKey,
      fetchImpl: this.fetchImpl,
      wallNow: this.now,
      ...this.api,
    });
  }

  // --- Devices ---------------------------------------------------------------

  async publishDevices() {
    const devices = this.config.sources.map((s) => buildDevice(this.gladys, s, this.config));
    await this.gladys.publishDiscoveredDevices(devices);
  }

  /** The configured sources whose device the user created. */
  createdSources() {
    const created = new Set((this.gladys.devices ?? []).map((d) => d.external_id));
    return this.config.sources.filter((s) => created.has(idsOf(this.gladys, s).device));
  }

  async deviceChanged(device) {
    const source = this.config.sources.find(
      (s) => idsOf(this.gladys, s).device === device?.external_id,
    );
    if (source) await this.publishSource(source);
    await this.reportStatus();
    // A new device is due at once (it was never read), within its interval
    // otherwise: the tick decides, in the background.
    this.tick().catch((err) => this.logger.warn(`Tick failed: ${err.message}`));
  }

  isOutage(key, mono) {
    const entry = this.failures.get(key);
    if (!entry) return false;
    return entry.count >= OUTAGE_AFTER_FAILURES || mono - entry.since >= OUTAGE_AFTER_MS;
  }

  viewOf(source, mono) {
    if (this.refusal.holds(credentialsOf(this.config), this.salt)) {
      return { unknownWhy: WHY.refused };
    }
    if (this.isOutage(source.key, mono)) {
      return { unknownWhy: this.failures.get(source.key).why ?? WHY.server };
    }
    const kept = this.readings.get(source.key);
    if (!kept) return { unknownWhy: WHY.waiting };
    const age = mono - kept.monoAt;
    if (age > STALE_AFTER_MS) return { unknownWhy: WHY.stale };
    // The server's clock at the read, carried forward on the monotonic one.
    return { reading: kept.reading, nowMs: (kept.reading.requestMs ?? kept.wallAt) + age };
  }

  async publishSource(source) {
    const states = statesOf(
      this.gladys,
      source,
      this.viewOf(source, this.monotonic()),
      this.config,
    );
    await this.gladys
      .publishChangedStates(states, { heartbeat: 30 * MINUTE_MS })
      .catch((err) => this.logger.warn(`States not published: ${err.message}`));
  }

  // --- Schedule --------------------------------------------------------------

  startTicking() {
    if (this.tickTimer || this.stopped) return;
    const loop = () => {
      this.tickTimer = this.timers.setTimeout(loop, TICK_MS);
      this.tick().catch((err) => this.logger.warn(`Tick failed: ${err.message}`));
    };
    loop();
  }

  stopTicking() {
    this.timers.clearTimeout(this.tickTimer);
    this.tickTimer = null;
  }

  /** The interval of the automatic reads of one source, in minutes. */
  intervalMinutes(count = this.createdSources().length) {
    const n = Math.max(1, count);
    const auto = Math.max(1, this.budget.limit - this.budget.reserve);
    const span = activeMinutes(this.config.activeFrom, this.config.activeTo);
    return Math.max(this.config.refreshMinutes, Math.ceil((span * n) / auto));
  }

  isDue(source, mono, intervalMs) {
    const next = this.nextAt.get(source.key);
    if (next !== undefined) return mono >= next;
    const last = this.attempts.get(source.key);
    return last === undefined || mono - last >= intervalMs;
  }

  tick() {
    if (!this.ticking) {
      this.ticking = this.doTick().finally(() => {
        this.ticking = null;
      });
    }
    return this.ticking;
  }

  async doTick() {
    if (!this.configReady) return;
    const generation = this.generation;
    const sources = this.createdSources();
    for (const source of sources) await this.publishSource(source);
    if (await this.mayReadAutomatically()) {
      const intervalMs = this.intervalMinutes(sources.length) * MINUTE_MS;
      let first = true;
      for (const source of sources) {
        if (generation !== this.generation) return;
        if (!this.isDue(source, this.monotonic(), intervalMs)) continue;
        if (!first) await this.sleep(REQUEST_SPACING_MS);
        first = false;
        if (generation !== this.generation) return;
        const result = await this.exclusive(() => this.readSource(source, 'auto', generation));
        if (result.stop) break;
      }
    }
    if (generation === this.generation) await this.reportStatus();
  }

  async mayReadAutomatically() {
    const creds = credentialsOf(this.config);
    if (!creds || !this.client) return false;
    if (!inActiveHours(this.now(), this.config.activeFrom, this.config.activeTo)) return false;
    // The refusal and the counter of the previous run come from /data: wait
    // for it (2 s at most, then the fallback budget).
    if (this.store.state === 'pending') await this.store.load();
    return !this.refusal.holds(creds, this.salt);
  }

  sleep(ms) {
    return new Promise((resolve) => this.timers.setTimeout(resolve, ms));
  }

  /** One request at a time for the whole account. */
  exclusive(fn) {
    const run = this.lock.then(fn);
    this.lock = run.catch(() => {});
    return run;
  }

  /**
   * Read one source, if its pauses and the budget allow.
   * @param {'auto' | 'manual'} kind
   * @returns {Promise<{ ok?: boolean, skipped?: string, error?: object, stop?: boolean }>}
   */
  async readSource(source, kind, generation) {
    const mono = this.monotonic();
    const creds = credentialsOf(this.config);
    if (!creds || !this.client || generation !== this.generation) return { skipped: 'stopped' };
    if (this.pauses.left(ACCOUNT, mono) > 0) return { skipped: 'paused', stop: true };
    if (this.pauses.left(sourceKey(source), mono) > 0) return { skipped: 'paused' };
    if (!this.budget.allows(kind, mono)) return { skipped: 'budget', stop: true };

    // Counted before it leaves, never given back.
    this.budget.reserveOne(mono);
    this.attempts.set(source.key, mono);
    this.nextAt.delete(source.key);
    await this.persist({ counting: mono });
    if (generation !== this.generation) return { skipped: 'stopped' };

    const client = this.client;
    try {
      const { json, date } = await client.departures(source);
      const reading = readingOf(source, json, date);
      if (generation !== this.generation) return { skipped: 'stopped' };
      const done = this.monotonic();
      this.readings.set(source.key, { reading, monoAt: done, wallAt: this.now() });
      this.failures.delete(source.key);
      this.pauses.clear(ACCOUNT);
      this.pauses.clear(sourceKey(source));
      this.refusal.clear();
      this.nextAt.set(source.key, mono + this.intervalMinutes() * MINUTE_MS);
      await this.persist();
      await this.publishSource(source);
      return { ok: true, count: reading.departures.length };
    } catch (err) {
      if (generation !== this.generation) return { skipped: 'stopped' };
      return this.readFailed(source, err, creds, mono);
    }
  }

  async readFailed(source, err, creds, mono) {
    const kind = err?.kind ?? 'invalid';
    this.logger.warn(`Reading ${source.kind}:${source.code} failed (${kind}): ${err?.message}`);
    let stop = false;
    if (kind === 'refused') {
      this.refusal.refuse(creds, this.salt);
      stop = true;
    } else if (kind === 'quota' || kind === 'rate') {
      // Account-wide: the plan's limit, or its rate.
      const base = kind === 'quota' ? PAUSE_QUOTA_MS : PAUSE_RATE_MS;
      this.pauses.record(ACCOUNT, mono, base, err.retryAfterMs);
      this.pauseKinds.set(ACCOUNT, kind);
      stop = true;
    } else {
      const base = kind === 'client' ? PAUSE_CLIENT_MS : PAUSE_SERVER_MS;
      const ms = this.pauses.record(sourceKey(source), mono, base, err.retryAfterMs);
      this.nextAt.set(source.key, mono + ms);
      const entry = this.failures.get(source.key) ?? { count: 0, since: mono };
      entry.count += 1;
      entry.why = kind === 'client' ? WHY.client(err.status) : WHY.server;
      this.failures.set(source.key, entry);
    }
    await this.persist();
    for (const s of stop ? this.createdSources() : [source]) await this.publishSource(s);
    return { error: err, stop };
  }

  // --- Buttons ---------------------------------------------------------------

  async refreshNow() {
    const t = (en, fr) => ({ en, fr });
    if (!this.configReady) return t('Not ready yet.', 'Pas encore prêt.');
    const creds = credentialsOf(this.config);
    if (!creds || !this.client) {
      return t(
        'Enter the app_id and app_key first, then save.',
        'Saisissez d’abord l’app_id et l’app_key, puis enregistrez.',
      );
    }
    const sources = this.createdSources();
    if (sources.length === 0) {
      return t(
        'Add the devices of the "Discover" tab first.',
        'Ajoutez d’abord les appareils de l’onglet « Découverte ».',
      );
    }
    const mono = this.monotonic();
    const wait = MANUAL_REFRESH_SPACING_MS - (mono - this.lastManual);
    if (wait > 0) {
      const minutes = Math.ceil(wait / MINUTE_MS);
      return t(
        `Already refreshed a moment ago: try again in ${minutes} min (the free plan allows 30 requests a day).`,
        `Déjà actualisé il y a peu : réessayez dans ${minutes} min (l’offre gratuite permet 30 requêtes par jour).`,
      );
    }
    this.lastManual = mono;
    if (this.store.state === 'pending') await this.store.load();
    const generation = this.generation;
    // Refused credentials: one try only, which lifts the refusal on success.
    const refused = this.refusal.holds(creds, this.salt);
    const lines = { en: [], fr: [] };
    for (const source of refused ? sources.slice(0, 1) : sources) {
      if (this.monotonic() - mono > MANUAL_REFRESH_BUDGET_MS) break;
      const result = await this.exclusive(() => this.readSource(source, 'manual', generation));
      const name = `${source.kind}:${source.code}`;
      if (result.ok) {
        lines.en.push(`${name}: ${result.count} departure(s) read.`);
        lines.fr.push(`${name} : ${result.count} départ(s) lu(s).`);
      } else if (result.error) {
        const why = cleanText(result.error.message, 120);
        lines.en.push(`${name}: failed (${why}).`);
        lines.fr.push(`${name} : échec (${why}).`);
      } else if (result.skipped === 'budget') {
        lines.en.push(`${name}: daily budget used, not read.`);
        lines.fr.push(`${name} : budget du jour épuisé, non lu.`);
      } else if (result.skipped === 'paused') {
        lines.en.push(`${name}: paused after failures, not read.`);
        lines.fr.push(`${name} : en pause après des échecs, non lu.`);
      }
      if (result.stop || generation !== this.generation) break;
    }
    await this.reportStatus();
    if (lines.en.length === 0) return t('Nothing read.', 'Rien lu.');
    return { en: lines.en.join('\n'), fr: lines.fr.join('\n') };
  }

  async search(fields = {}) {
    const t = (en, fr) => ({ en, fr });
    const query = cleanText(fields.query, 60);
    if (query.length < 2) {
      return t('Type at least 2 characters.', 'Tapez au moins 2 caractères.');
    }
    const creds = credentialsOf(this.config);
    if (!this.configReady || !creds || !this.client) {
      return t(
        'Enter the app_id and app_key first, then save.',
        'Saisissez d’abord l’app_id et l’app_key, puis enregistrez.',
      );
    }
    if (this.store.state === 'pending') await this.store.load();
    if (this.refusal.holds(creds, this.salt)) {
      return t(
        'TransportAPI refused these credentials: fix them first.',
        'TransportAPI a refusé ces identifiants : corrigez-les d’abord.',
      );
    }
    return this.exclusive(async () => {
      const mono = this.monotonic();
      if (mono - this.lastSearch < SEARCH_SPACING_MS) {
        return t(
          'One search per minute: try again shortly.',
          'Une recherche par minute : réessayez bientôt.',
        );
      }
      if (this.pauses.left(ACCOUNT, mono) > 0 || this.pauses.left(PLACES, mono) > 0) {
        return t(
          'TransportAPI is paused after failures.',
          'TransportAPI est en pause après des échecs.',
        );
      }
      if (!this.budget.allows('manual', mono)) {
        return t(
          'Daily budget used: try again later.',
          'Budget du jour épuisé : réessayez plus tard.',
        );
      }
      this.lastSearch = mono;
      this.budget.reserveOne(mono);
      await this.persist({ counting: mono });
      try {
        const { json } = await this.client.places(query);
        this.pauses.clear(PLACES);
        const lines = placesLines(json);
        if (lines.length === 0) return t('Nothing found.', 'Rien trouvé.');
        return t(lines.join('\n'), lines.join('\n'));
      } catch (err) {
        // A refusal here (401, 403 "Authorisation failed") is not taken as a
        // refusal of the credentials (another route): no pause, nothing kept.
        if (['quota', 'rate'].includes(err?.kind)) {
          this.pauses.record(
            ACCOUNT,
            mono,
            err.kind === 'quota' ? PAUSE_QUOTA_MS : PAUSE_RATE_MS,
            err.retryAfterMs,
          );
          this.pauseKinds.set(ACCOUNT, err.kind);
        } else if (['server', 'network', 'invalid', 'oversize'].includes(err?.kind)) {
          this.pauses.record(PLACES, mono, PAUSE_SERVER_MS, err.retryAfterMs);
        }
        await this.persist();
        const why = cleanText(err?.message, 160);
        return t(`Search failed: ${why}`, `La recherche a échoué : ${why}`);
      }
    });
  }

  // --- Status ----------------------------------------------------------------

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`Status not set: ${err.message}`));
  }

  statusSnapshot() {
    const mono = this.monotonic();
    const wall = this.now();
    const created = this.createdSources();
    const clock = (monoAt) => londonClock(wall + (monoAt - mono));
    const accountLeft = this.pauses.left(ACCOUNT, mono);
    const down = created.filter((s) => this.isOutage(s.key, mono));
    const perDayFull = this.budget.nextFreeAt('auto', mono);
    const interval = this.intervalMinutes(created.length);
    const span = activeMinutes(this.config.activeFrom, this.config.activeTo);
    return {
      credentials: this.config.credentials,
      refused: this.refusal.holds(credentialsOf(this.config), this.salt),
      configured: this.config.sources.length,
      invalid: this.config.invalid,
      ignored: this.config.ignored,
      created: created.length,
      waiting: this.config.sources.length - created.length,
      storeState: this.store.state === 'ok' && !this.budget.degraded ? 'ok' : this.store.state,
      used: this.budget.used(mono),
      limit: this.budget.limit,
      budgetFullUntil: perDayFull !== null && perDayFull > mono ? clock(perDayFull) : null,
      accountPause:
        accountLeft > 0
          ? { kind: this.pauseKinds.get(ACCOUNT) ?? 'rate', until: clock(mono + accountLeft) }
          : null,
      outage: {
        count: down.length,
        all: down.length > 0 && down.length === created.length,
        why: down.map((s) => this.failures.get(s.key)?.why).find(Boolean),
      },
      intervalMinutes: interval,
      // The automatic reads never pass the budget minus the reserve.
      perDay: Math.min(
        Math.ceil(span / interval) * Math.max(1, created.length),
        Math.max(0, this.budget.limit - this.budget.reserve),
      ),
      activeNow: inActiveHours(wall, this.config.activeFrom, this.config.activeTo),
      activeFrom: this.config.activeFrom,
      activeTo: this.config.activeTo,
    };
  }

  async reportStatus() {
    if (!this.configReady) return;
    const { connected, message } = describeStatus(this.statusSnapshot());
    await this.setStatus(connected, message);
  }
}
