// -----------------------------------------------------------------------------
// Constants of the UK Transport integration (TransportAPI).
//
// The free TransportAPI plan allows 30 requests a day (every endpoint counts
// one hit): every pace below follows from that number.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

// The package name is the repository name; the version is never written in
// src/ (the release workflow bumps package.json only).
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export const PACKAGE_NAME = pkg.name;
export const USER_AGENT = `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`;

/** TransportAPI v3 (https://developer.transportapi.com/docs). */
export const API_BASE = 'https://transportapi.com';
/** The attribution TransportAPI requires wherever its data is shown. */
export const ATTRIBUTION = 'source: transportapi.com';
export const CREDITS_URL = 'https://www.transportapi.com/credits/';

/** One request answers in a second or two; 15 s is a stalled connection. */
export const REQUEST_TIMEOUT_MS = 15_000;
/** A busy station board is ~100 KB; anything past 2 MB is not a board. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Only a few words of an error body are ever shown. */
export const MAX_ERROR_BODY_BYTES = 16 * 1024;
/** Departures kept per answer (the API default is 50). */
export const MAX_DEPARTURES_READ = 60;

export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Requests allowed per rolling 24 h while /data cannot hold the counter. */
export const FALLBACK_BUDGET = 2;
/** Requests of the daily budget the automatic reads leave to the buttons. */
export const MANUAL_RESERVE = 4;
/** Watched stops and stations at most (each read costs one request). */
export const MAX_SOURCES = 5;

/** The local tick: countdowns recomputed, due sources read. */
export const TICK_MS = MINUTE_MS;
/** Two automatic requests are spaced by this much. */
export const REQUEST_SPACING_MS = 1_000;
/** The "Refresh now" button works at most once per this delay. */
export const MANUAL_REFRESH_SPACING_MS = 15 * MINUTE_MS;
/** The "Search" button works at most once per this delay. */
export const SEARCH_SPACING_MS = MINUTE_MS;
/** The "Refresh now" button stops starting requests after this long. */
export const MANUAL_REFRESH_BUDGET_MS = 40_000;

/** Pauses: first pause per kind of failure, doubled per failure in a row. */
export const PAUSE_MAX_MS = 6 * HOUR_MS;
export const PAUSE_SERVER_MS = 5 * MINUTE_MS;
export const PAUSE_RATE_MS = MINUTE_MS;
export const PAUSE_QUOTA_MS = HOUR_MS;
export const PAUSE_CLIENT_MS = HOUR_MS;

/** A source fails this many times in a row, or this long: outage. */
export const OUTAGE_AFTER_FAILURES = 3;
export const OUTAGE_AFTER_MS = 5 * MINUTE_MS;
/** A reading older than this is not shown any more. */
export const STALE_AFTER_MS = 6 * HOUR_MS;

/** The value of a minute feature when nothing is known (documented). */
export const UNKNOWN_MINUTES = 999;

/** /data: the state file, its bound, the retry of an unreadable one. */
export const STATE_FILE = 'state.json';
export const STATE_MAX_BYTES = 1024 * 1024;
export const STATE_RETRY_MS = 10_000;
export const STATE_IO_TIMEOUT_MS = 2_000;

/** getConfig() on `connected`: first retry, then doubled up to the max. */
export const CONFIG_RETRY_FIRST_MS = 5_000;
export const CONFIG_RETRY_MAX_MS = 5 * MINUTE_MS;

/** Manifest keys (forever: stored in user configurations). */
export const ACTIONS = { REFRESH: 'refresh_now', SEARCH: 'search_stops' };
