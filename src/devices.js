// -----------------------------------------------------------------------------
// One device per watched station or stop (pure).
//
// Features (keys are forever: stored in user scenes and dashboards):
//   next_minutes    minutes before the next departure not cancelled
//   next_delay      its delay in minutes (negative: early)
//   next_departure  text: time, destination, platform, expected time
//   departures      text: the next departures, cancelled ones marked
//   info            text: when the board was read, and the attribution
//
// The countdown is recomputed every minute from the departure times of the
// last reading, against the server's clock carried forward on the monotonic
// one: no request is needed for it to move. When nothing is known (no
// reading yet, an outage, a reading older than 6 h, no departure left in the
// reading), the minute features say 999 and the texts say why: a value is
// never published as 0 nor as "no departure" when it is not known.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES,
  DEVICE_FEATURE_TYPES,
  DEVICE_FEATURE_UNITS,
} from '@gladysassistant/integration-sdk';
import { cleanText } from './config.js';
import { ATTRIBUTION, UNKNOWN_MINUTES } from './constants.js';
import { londonClock } from './london.js';

export const FEATURES = {
  NEXT_MINUTES: 'next_minutes',
  NEXT_DELAY: 'next_delay',
  NEXT_DEPARTURE: 'next_departure',
  DEPARTURES: 'departures',
  INFO: 'info',
};

const NAMES = {
  en: {
    nextMinutes: 'Next departure (min)',
    nextDelay: 'Next departure delay (min)',
    nextDeparture: 'Next departure',
    departures: 'Next departures',
    info: 'Data',
  },
  fr: {
    nextMinutes: 'Prochain départ (min)',
    nextDelay: 'Retard du prochain départ (min)',
    nextDeparture: 'Prochain départ',
    departures: 'Prochains départs',
    info: 'Données',
  },
};

const number = (name, externalId, min, max) => ({
  name,
  external_id: externalId,
  category: DEVICE_FEATURE_CATEGORIES.DURATION,
  type: DEVICE_FEATURE_TYPES.DURATION.INTEGER,
  unit: DEVICE_FEATURE_UNITS.MINUTES,
  min,
  max,
  read_only: true,
  has_feedback: false,
  // A countdown changes every minute: its history would be thousands of
  // rows a day of a timetable.
  keep_history: false,
});

const textFeature = (name, externalId) => ({
  name,
  external_id: externalId,
  category: DEVICE_FEATURE_CATEGORIES.TEXT,
  type: DEVICE_FEATURE_TYPES.TEXT.TEXT,
  // The core stores 0/0 for a text feature (the columns are NOT NULL).
  min: 0,
  max: 0,
  read_only: true,
  has_feedback: false,
  keep_history: false,
});

export function idsOf(gladys, source) {
  return gladys.externalIds(source.kind, source.platformId);
}

export function deviceName(source, language) {
  if (source.name) return source.name;
  const via = source.filters.length
    ? source.kind === 'train'
      ? language === 'fr'
        ? ` vers ${source.filters[0]}`
        : ` to ${source.filters[0]}`
      : ` (${source.filters.join(', ')})`
    : '';
  const what = source.kind === 'train' ? (language === 'fr' ? 'Gare' : 'Station') : 'Bus';
  return `${what} ${source.code}${via}`;
}

export function buildDevice(gladys, source, config) {
  const ids = idsOf(gladys, source);
  const n = NAMES[config.language];
  return {
    name: deviceName(source, config.language),
    external_id: ids.device,
    // The integration reads on its own timer (src/app.js): a free plan of
    // 30 requests a day has nothing to do with the core's poll pace.
    should_poll: false,
    params: [{ name: 'source', value: `${source.kind}:${source.code}` }],
    features: [
      number(n.nextMinutes, ids.feature(FEATURES.NEXT_MINUTES), 0, UNKNOWN_MINUTES),
      number(n.nextDelay, ids.feature(FEATURES.NEXT_DELAY), -60, UNKNOWN_MINUTES),
      textFeature(n.nextDeparture, ids.feature(FEATURES.NEXT_DEPARTURE)),
      textFeature(n.departures, ids.feature(FEATURES.DEPARTURES)),
      textFeature(n.info, ids.feature(FEATURES.INFO)),
    ],
  };
}

const L = {
  en: {
    platform: (p) => `plat. ${p}`,
    expected: (t) => `exp. ${t}`,
    cancelled: 'CANCELLED',
    read: (t) => `Read at ${t} (UK time)`,
    none: 'No departure left in the last reading',
    unknown: 'Unknown',
  },
  fr: {
    platform: (p) => `quai ${p}`,
    expected: (t) => `prévu ${t}`,
    cancelled: 'SUPPRIMÉ',
    read: (t) => `Lu à ${t} (heure du Royaume-Uni)`,
    none: 'Plus aucun départ dans la dernière lecture',
    unknown: 'Inconnu',
  },
};

function departureLine(d, language) {
  const l = L[language];
  const parts = [`${londonClock(d.aimedAt)} ${cleanText(`${d.line} → ${d.destination}`, 70)}`];
  if (d.platform) parts.push(l.platform(d.platform));
  if (d.cancelled) parts.push(l.cancelled);
  else if (d.expectedAt !== null && d.expectedAt !== d.aimedAt) {
    parts.push(l.expected(londonClock(d.expectedAt)));
  }
  return parts.join(', ');
}

/** The attribution line: TransportAPI and the sources it credits. */
export function attribution(reading) {
  const providers = reading?.providers?.length ? ` (${reading.providers.join(', ')})` : '';
  return `${ATTRIBUTION}${providers}`;
}

/**
 * The states of a device at an instant.
 * @param {object} gladys
 * @param {object} source
 * @param {{ reading?: object, nowMs?: number, unknownWhy?: { en: string, fr: string } }} view
 *   `nowMs`: the server's clock now; `unknownWhy`: why nothing is shown
 * @param {object} config
 */
export function statesOf(gladys, source, view, config) {
  const ids = idsOf(gladys, source);
  const l = L[config.language];
  const state = (key, value) => ({ device_feature_external_id: ids.feature(key), state: value });
  const text = (key, value) => ({
    device_feature_external_id: ids.feature(key),
    text: cleanText(value, 250) || '-',
  });

  const unknown = (why) => [
    state(FEATURES.NEXT_MINUTES, UNKNOWN_MINUTES),
    state(FEATURES.NEXT_DELAY, UNKNOWN_MINUTES),
    text(FEATURES.NEXT_DEPARTURE, `${l.unknown}: ${why}`),
    text(FEATURES.DEPARTURES, `${l.unknown}: ${why}`),
    text(FEATURES.INFO, `${why} · ${ATTRIBUTION}`),
  ];

  if (view.unknownWhy || !view.reading || view.nowMs === undefined) {
    const why = view.unknownWhy?.[config.language] ?? l.unknown;
    return unknown(why);
  }
  const { reading, nowMs } = view;
  // A departure stays listed during its minute.
  const upcoming = reading.departures.filter((d) => d.at >= nowMs - 30_000);
  const read = `${l.read(londonClock(reading.requestMs ?? nowMs))} · ${attribution(reading)}`;
  const next = upcoming.find((d) => !d.cancelled);
  if (!next) {
    return [...unknown(l.none).slice(0, 4), text(FEATURES.INFO, read)];
  }
  const minutes = Math.min(
    UNKNOWN_MINUTES - 1,
    Math.max(0, Math.floor((next.at - nowMs) / 60_000)),
  );
  const delay = next.delay === null ? UNKNOWN_MINUTES : Math.min(998, Math.max(-60, next.delay));
  return [
    state(FEATURES.NEXT_MINUTES, minutes),
    state(FEATURES.NEXT_DELAY, delay),
    text(FEATURES.NEXT_DEPARTURE, departureLine(next, config.language)),
    text(
      FEATURES.DEPARTURES,
      upcoming
        .slice(0, config.departures)
        .map((d) => departureLine(d, config.language))
        .join(' | '),
    ),
    text(FEATURES.INFO, read),
  ];
}
