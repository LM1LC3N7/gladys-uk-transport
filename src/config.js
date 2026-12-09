// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized.
//
// The `sources` field lists the watched stations and stops, separated by
// commas:
//
//   EUS                      a train station (3-letter code)
//   train:EUS@MAN            trains from London Euston calling at Manchester
//   bus:490000077E@73|N73    buses of lines 73 and N73 at one stop (ATCO code)
//   EUS@MAN:Commute          ...with a device name after the last ":"
//
// A bare 3-letter code is a train station, anything else a bus stop.
// -----------------------------------------------------------------------------

import { MAX_SOURCES } from './constants.js';

/** Defaults: they MUST match the `default` values of the manifest. */
export const DEFAULTS = {
  sources: '',
  departures: 3,
  refresh_minutes: 60,
  daily_requests: 30,
  active_from: 6,
  active_to: 23,
  language: 'en',
};

export const LANGUAGES = ['en', 'fr'];

// Control characters (C0, DEL, C1).
const CONTROL = /\p{Cc}/gu;

/** A text from the user or the API, without control characters, bounded. */
export function cleanText(value, max = 80) {
  return String(value ?? '')
    .replace(CONTROL, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const integer = (value, fallback, min, max) => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};

/**
 * A credential as typed: trimmed; one with a space, a control character or
 * anything outside printable ASCII inside is refused (a request header
 * cannot carry it: `fetch` would throw after the request was counted),
 * never "cleaned".
 * @returns {{ value: string, valid: boolean }}
 */
function credential(value) {
  const text = String(value ?? '').trim();
  if (!text) return { value: '', valid: false };
  const valid = /^[\x21-\x7e]{1,128}$/.test(text);
  return { value: valid ? text : '', valid };
}

const CRS = /^[A-Z]{3}$/;
// ATCO codes: a 3-digit area prefix, then letters and digits.
const ATCO = /^[0-9]{3}[0-9A-Z]{1,12}$/;
const LINE = /^[0-9A-Z]{1,6}$/;

/**
 * One entry of the `sources` field.
 * @returns {{ kind: 'train' | 'bus', code: string, filters: string[],
 *   name?: string, key: string, platformId: string } | { invalid: string }}
 */
export function parseSource(entry) {
  const text = cleanText(entry, 120);
  if (!text) return undefined;
  let rest = text;
  let kind;
  const prefix = /^(train|bus)\s*:\s*/i.exec(rest);
  if (prefix) {
    kind = prefix[1].toLowerCase();
    rest = rest.slice(prefix[0].length);
  }
  const colon = rest.indexOf(':');
  const head = colon >= 0 ? rest.slice(0, colon) : rest;
  const name = colon >= 0 ? cleanText(rest.slice(colon + 1), 40) || undefined : undefined;
  const [rawCode, rawFilter = ''] = head.split('@');
  const code = rawCode.trim().toUpperCase();
  kind ??= /^[A-Z]{3}$/.test(code) ? 'train' : 'bus';
  const filters = rawFilter
    .split('|')
    .map((f) => f.trim().toUpperCase())
    .filter(Boolean);
  if (kind === 'train') {
    // The API filters on one calling point only.
    if (!CRS.test(code) || filters.length > 1 || !filters.every((f) => CRS.test(f))) {
      return { invalid: text };
    }
  } else if (!ATCO.test(code) || filters.length > 5 || !filters.every((f) => LINE.test(f))) {
    return { invalid: text };
  }
  const sorted = [...new Set(filters)].sort();
  // The platform id goes into the external id: lower-case letters, digits
  // and dashes only (no ":" nor "."), stable for a given entry.
  const platformId = [code, ...sorted].join('-').toLowerCase();
  return {
    kind,
    code,
    filters: sorted,
    name,
    key: `${kind}:${platformId}`,
    platformId,
  };
}

export function normalizeConfig(raw = {}) {
  const language = String(raw.language ?? DEFAULTS.language).toLowerCase();
  const appId = credential(raw.app_id);
  const appKey = credential(raw.app_key);
  const sources = [];
  const invalid = [];
  const ignored = [];
  for (const entry of String(raw.sources ?? '').split(',')) {
    const parsed = parseSource(entry);
    if (!parsed) continue;
    if (parsed.invalid) {
      invalid.push(parsed.invalid);
    } else if (sources.some((s) => s.key === parsed.key)) {
      continue;
    } else if (sources.length >= MAX_SOURCES) {
      ignored.push(`${parsed.kind}:${parsed.code}`);
    } else {
      sources.push(parsed);
    }
  }
  return {
    appId: appId.value,
    appKey: appKey.value,
    // 'missing' | 'id_missing' | 'key_missing' | 'invalid' | 'ok'
    credentials:
      !String(raw.app_id ?? '').trim() && !String(raw.app_key ?? '').trim()
        ? 'missing'
        : !String(raw.app_id ?? '').trim()
          ? 'id_missing'
          : !String(raw.app_key ?? '').trim()
            ? 'key_missing'
            : appId.valid && appKey.valid
              ? 'ok'
              : 'invalid',
    sources,
    invalid,
    ignored,
    departures: integer(raw.departures, DEFAULTS.departures, 1, 5),
    refreshMinutes: integer(raw.refresh_minutes, DEFAULTS.refresh_minutes, 5, 1440),
    dailyRequests: integer(raw.daily_requests, DEFAULTS.daily_requests, 1, 100_000),
    activeFrom: integer(raw.active_from, DEFAULTS.active_from, 0, 23),
    activeTo: integer(raw.active_to, DEFAULTS.active_to, 1, 24),
    language: LANGUAGES.includes(language) ? language : DEFAULTS.language,
  };
}

/** The credentials as one string (compared in memory, never stored). */
export function credentialsOf(config) {
  return config.credentials === 'ok' ? `${config.appId}\n${config.appKey}` : null;
}
