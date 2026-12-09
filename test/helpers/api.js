// -----------------------------------------------------------------------------
// Synthetic TransportAPI answers, shaped after the official OpenAPI document
// (docs.transportapi.com/openapi, examples of train/station_timetables and
// bus/stop_timetables): no real answer is captured nor redistributed.
// Times are built around the instant given, in UK local time.
// -----------------------------------------------------------------------------

import { londonClock, londonDate } from '../../src/london.js';

const MIN = 60_000;

/**
 * A train board. Each item: { in: minutes, late?: minutes, status?, platform?,
 * to? }.
 */
export function trainBoard(nowMs, items = [{ in: 10 }], { station = 'London Euston' } = {}) {
  return {
    date: londonDate(nowMs),
    time_of_day: londonClock(nowMs),
    request_time: new Date(nowMs).toISOString(),
    station_name: station,
    station_code: 'crs:EUS',
    departures: {
      all: items.map((item, i) => {
        const aimed = nowMs + item.in * MIN;
        const expected = item.late === undefined ? null : aimed + item.late * MIN;
        return {
          mode: 'train',
          service: String(24671105 + i),
          train_uid: `Y7094${i}`,
          platform: item.platform ?? String(i + 1),
          operator: 'XX',
          operator_name: item.operator ?? 'Example Railway',
          aimed_departure_time: londonClock(aimed),
          aimed_arrival_time: null,
          aimed_pass_time: null,
          origin_name: 'London Euston',
          destination_name: item.to ?? 'Manchester Piccadilly',
          source: 'Network Rail',
          category: 'OO',
          // The API can echo the credentials of the request in its URLs.
          service_timetable: {
            id: `http://transportapi.com/v3/uk/train/service_timetables/Y7094${i}?app_id=${item.echo ?? ''}`,
          },
          status: item.status ?? (expected === null ? null : item.late > 0 ? 'LATE' : 'ON TIME'),
          expected_arrival_time: null,
          expected_departure_time: expected === null ? null : londonClock(expected),
          best_departure_estimate_mins: item.in,
        };
      }),
    },
  };
}

/** A bus stop board. Each item: { in, late?, line?, cancelled?, to? }. */
export function busBoard(nowMs, items = [{ in: 5, line: '73' }], { echo = '' } = {}) {
  const at = (ms) => ({ date: londonDate(ms), time: londonClock(ms) });
  return {
    id: `https://transportapi.com/v3/uk/bus/stop_timetables/490000077E.json?app_key=${echo}`,
    request_time: new Date(nowMs).toISOString(),
    atcocode: '490000077E',
    smscode: '74192',
    name: 'Example Road (Stop E)',
    stop_name: 'Example Road',
    bearing: 'S',
    indicator: 'Stop E',
    locality: 'Example',
    location: { type: 'Point', coordinates: [-0.1, 51.5] },
    departures: {
      all: items.map((item) => {
        const aimed = nowMs + item.in * MIN;
        const expected = item.late === undefined ? null : aimed + item.late * MIN;
        return {
          id: `https://transportapi.com/v3/uk/bus/route/XX/${item.line ?? '73'}/inbound/490000077E/x/timetable.json?app_id=${echo}&app_key=${echo}`,
          mode: 'bus',
          dir: 'inbound',
          line: item.line ?? '73',
          line_name: item.line ?? '73',
          direction: item.to ?? 'Example Town',
          operator: 'XXXX',
          operator_name: 'Example Buses',
          date: londonDate(aimed),
          aimed_departure_time: londonClock(aimed),
          aimed: { arrival: at(aimed), departure: at(aimed) },
          expected_departure_date: expected === null ? null : londonDate(expected),
          expected_departure_time: expected === null ? null : londonClock(expected),
          expected:
            expected === null
              ? { arrival: { date: null, time: null }, departure: { date: null, time: null } }
              : { arrival: at(expected), departure: at(expected) },
          best_departure_estimate: londonClock(expected ?? aimed),
          status: { cancellation: { value: item.cancelled === true, reason: null } },
          source: 'tnds, Countdown instant',
        };
      }),
    },
  };
}

/** A places answer. */
export function placesAnswer() {
  return {
    source: 'Network Rail, NaPTAN',
    acknowledgements: 'Contains information of Network Rail Infrastructure Limited.',
    member: [
      { type: 'train_station', name: 'London Euston', station_code: 'EUS', tiploc_code: 'EUSTON' },
      {
        type: 'bus_stop',
        name: 'Euston Station (Stop E)',
        description: 'Euston',
        atcocode: '490000077E',
      },
      { type: 'settlement', name: 'Euston', description: 'Suffolk' },
    ],
  };
}

/**
 * A fake `fetch` answering through `route(url, init)`, which returns
 * { status?, body?, headers? } (body: object -> JSON, string as is) or throws.
 * Every request is recorded (url, headers).
 */
export function fakeFetch(route) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), headers: { ...init.headers }, redirect: init.redirect });
    const answer = await route(String(url), init, requests.length);
    const { status = 200, body = {}, headers = {} } = answer ?? {};
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(status === 204 ? null : text, {
      status,
      headers: {
        'content-type': typeof body === 'string' ? 'text/html' : 'application/json',
        ...headers,
      },
    });
  };
  fetchImpl.requests = requests;
  return fetchImpl;
}
