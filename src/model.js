// -----------------------------------------------------------------------------
// TransportAPI answers -> departures (pure).
//
//   train: GET /v3/uk/train/station_timetables/crs:XXX.json?live=true
//          departures.all[]: aimed/expected_departure_time "HH:MM" (UK time,
//          date of the request), status (CANCELLED, LATE...), platform
//   bus:   GET /v3/uk/bus/stop_timetables/<ATCO>.json?live=true
//          departures.<group>[]: aimed.departure {date, time},
//          expected.departure {date, time}, status.cancellation.value
//
// Nothing of the answer is kept but the fields below: the `id` URLs of the
// API can carry the credentials of the request, they are never read.
// -----------------------------------------------------------------------------

import { cleanText } from './config.js';
import { HOUR_MS, MAX_DEPARTURES_READ } from './constants.js';
import { londonToUtc, shiftDate } from './london.js';

/** An answer that is not the board asked for (an HTML page, another API). */
export class UnexpectedAnswerError extends Error {
  constructor(what) {
    super(`Unexpected TransportAPI answer: ${what}`);
    this.name = 'UnexpectedAnswerError';
    this.kind = 'invalid';
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 60) =>
  typeof value === 'string' || typeof value === 'number' ? cleanText(value, max) : '';

/**
 * The server's "now": `request_time` of the answer (ISO 8601 with offset),
 * else its `Date` header, else null.
 */
export function serverNow(json, dateHeader) {
  const fromBody = Date.parse(typeof json?.request_time === 'string' ? json.request_time : '');
  if (Number.isFinite(fromBody)) return fromBody;
  const fromHeader = Date.parse(String(dateHeader ?? ''));
  return Number.isFinite(fromHeader) ? fromHeader : null;
}

/**
 * A train time "HH:MM" of the day of the request: a time more than 6 h
 * before the request is the next day (a board read at 23:30 lists 00:10).
 */
function trainInstant(date, time, requestMs) {
  const at = londonToUtc(date, time);
  if (at === null) return null;
  if (requestMs !== null && at < requestMs - 6 * HOUR_MS) {
    return londonToUtc(shiftDate(date, 1), time);
  }
  if (requestMs !== null && at > requestMs + 18 * HOUR_MS) {
    return londonToUtc(shiftDate(date, -1), time);
  }
  return at;
}

const delayOf = (aimedAt, expectedAt) =>
  expectedAt === null ? null : Math.round((expectedAt - aimedAt) / 60_000);

/** @returns {Array<object>} the departures of a train board, sorted */
export function trainDepartures(json, requestMs) {
  if (!isObject(json) || !isObject(json.departures) || !Array.isArray(json.departures.all)) {
    throw new UnexpectedAnswerError('no departures.all');
  }
  const date =
    typeof json.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(json.date) ? json.date : null;
  const out = [];
  for (const item of json.departures.all.slice(0, MAX_DEPARTURES_READ)) {
    if (!isObject(item) || !date) continue;
    const aimedAt = trainInstant(date, item.aimed_departure_time, requestMs);
    if (aimedAt === null) continue;
    const expectedAt = trainInstant(date, item.expected_departure_time, requestMs);
    const status = text(item.status, 20).toUpperCase();
    out.push({
      aimedAt,
      expectedAt,
      at: expectedAt ?? aimedAt,
      delay: delayOf(aimedAt, expectedAt),
      cancelled: status === 'CANCELLED',
      line: text(item.operator_name) || text(item.operator, 10),
      destination: text(item.destination_name),
      platform: text(item.platform, 6) || null,
      source: text(item.source, 40),
    });
  }
  return out.sort((a, b) => a.at - b.at);
}

function busInstant(times, legacyDate, legacyTime) {
  const departure = isObject(times) && isObject(times.departure) ? times.departure : null;
  if (departure) {
    const at = londonToUtc(departure.date, departure.time);
    if (at !== null) return at;
  }
  return londonToUtc(legacyDate, legacyTime);
}

/** @returns {Array<object>} the departures of a bus stop, sorted */
export function busDepartures(json, filters = []) {
  if (!isObject(json) || !isObject(json.departures)) {
    throw new UnexpectedAnswerError('no departures');
  }
  const wanted = new Set(filters.map((f) => f.toUpperCase()));
  const out = [];
  let seen = 0;
  for (const group of Object.values(json.departures)) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      if (++seen > MAX_DEPARTURES_READ * 2) break;
      if (!isObject(item)) continue;
      const line = text(item.line_name, 10) || text(item.line, 10);
      if (wanted.size > 0 && !wanted.has(line.toUpperCase())) continue;
      const aimedAt = busInstant(item.aimed, item.date, item.aimed_departure_time);
      if (aimedAt === null) continue;
      const expectedAt = busInstant(
        item.expected,
        item.expected_departure_date,
        item.expected_departure_time,
      );
      out.push({
        aimedAt,
        expectedAt,
        at: expectedAt ?? aimedAt,
        delay: delayOf(aimedAt, expectedAt),
        cancelled: isObject(item.status) && item.status.cancellation?.value === true,
        line,
        destination: text(item.direction),
        platform: null,
        source: text(item.source, 40),
      });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, MAX_DEPARTURES_READ);
}

/**
 * One reading of a source.
 * @param {{ kind: string, filters: string[] }} source
 * @param {object} json the answer
 * @param {string | null} dateHeader its `Date` header
 */
export function readingOf(source, json, dateHeader) {
  const requestMs = serverNow(json, dateHeader);
  const departures =
    source.kind === 'train'
      ? trainDepartures(json, requestMs)
      : busDepartures(json, source.filters);
  const providers = [...new Set(departures.map((d) => d.source).filter(Boolean))].slice(0, 2);
  return {
    stationName: text(json.station_name ?? json.name, 60) || null,
    requestMs,
    departures,
    providers,
  };
}

/**
 * The places of a search answer, as "train:EUS  London Euston" lines.
 * @returns {string[]}
 */
export function placesLines(json) {
  if (!isObject(json) || !Array.isArray(json.member)) {
    throw new UnexpectedAnswerError('no member list');
  }
  const lines = [];
  for (const place of json.member.slice(0, 10)) {
    if (!isObject(place)) continue;
    const name = text(place.name);
    if (place.type === 'train_station' && /^[A-Z]{3}$/.test(String(place.station_code ?? ''))) {
      lines.push(`train:${place.station_code}  ${name}`);
    } else if (/^[0-9]{3}[0-9A-Z]{1,12}$/.test(String(place.atcocode ?? ''))) {
      const where = text(place.description, 40);
      lines.push(`bus:${place.atcocode}  ${name}${where && where !== name ? ` (${where})` : ''}`);
    }
  }
  return lines;
}
