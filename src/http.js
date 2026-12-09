// -----------------------------------------------------------------------------
// The only place that talks to TransportAPI.
//
// - The credentials travel in the `X-App-Id` / `X-App-Key` headers, never in
//   the URL (a URL ends up in logs); a redirect is not followed (a custom
//   header would follow it to another host).
// - Every request has a timeout, every body is read up to a bound, whatever
//   its Content-Type (the real service can answer an HTML page).
// - An answer is classified once, here (`ApiError.kind`):
//     refused  401, or a 403 whose body says "Authorisation failed" or
//                   "application_not_found": the app_id / app_key are not
//                   accepted (the live service answers unknown credentials
//                   with that 403, checked on 2026-12-09; 401 only when the
//                   headers are missing)
//     quota    any other 403: usage limits of the plan exceeded (or an IP
//                   allow-list / private cluster)
//     rate     429
//     server   5xx
//     client   another 4xx or 3xx (an unknown code, a malformed request)
//     network  no answer, timeout, reset
//     oversize a body past the bound
//     invalid  not JSON
// - Any text shown from an error goes through `redact`: no credential, no
//   `app_key=` parameter ever reaches a status line or a log.
// -----------------------------------------------------------------------------

import {
  API_BASE,
  MAX_BODY_BYTES,
  MAX_ERROR_BODY_BYTES,
  REQUEST_TIMEOUT_MS,
  USER_AGENT,
} from './constants.js';

export class ApiError extends Error {
  /**
   * @param {string} kind
   * @param {string} message already redacted
   * @param {{ status?: number, retryAfterMs?: number | null }} [extra]
   */
  constructor(kind, message, { status, retryAfterMs = null } = {}) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** The body of the 403 TransportAPI gives to unknown credentials. */
const CREDENTIALS_REFUSED = /Authori[sz]ation failed|application_not_found/i;

/** Remove the credentials (and any app_id/app_key parameter) from a text. */
export function redact(text, secrets = []) {
  let out = String(text ?? '');
  // Each value as typed, and as a URL or a form would carry it; the longest
  // first (one credential may hold the other).
  const forms = new Set();
  for (const secret of secrets) {
    if (!secret) continue;
    forms.add(secret);
    forms.add(encodeURIComponent(secret));
    forms.add(new URLSearchParams({ s: secret }).toString().slice(2));
  }
  for (const form of [...forms].sort((a, b) => b.length - a.length)) {
    out = out.split(form).join('***');
  }
  return out.replace(/(app_(?:id|key)=)[^&\s"'<>]*/gi, '$1***');
}

/**
 * The delay a `Retry-After` asks for, in ms, or null. An HTTP date is read
 * against the server's own `Date` header; without one, against ours.
 */
export function retryAfterMs(value, dateHeader, wallNow) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (/^\d{1,9}$/.test(text)) return Number(text) * 1000;
  if (!/^[A-Za-z]{3},? /.test(text) || text.length > 64) return null;
  const at = Date.parse(text);
  if (!Number.isFinite(at)) return null;
  const serverNow = Date.parse(String(dateHeader ?? ''));
  return Math.max(0, at - (Number.isFinite(serverNow) ? serverNow : wallNow));
}

/** The body, read up to `maxBytes` (announced or streamed). */
export async function readBounded(response, maxBytes) {
  const announced = Number(response.headers.get('content-length'));
  if (Number.isFinite(announced) && announced > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new ApiError('oversize', `Answer larger than ${maxBytes} bytes: not read`);
  }
  if (!response.body) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    // Throwing out of the loop cancels the stream: nothing more is read.
    if (size > maxBytes) throw new ApiError('oversize', `Answer larger than ${maxBytes} bytes`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A short, credential-free explanation from an error body. */
function errorText(body, secrets) {
  let message = '';
  try {
    const json = JSON.parse(body);
    if (typeof json?.error === 'string') message = json.error;
  } catch {
    // Not JSON: an HTML page or plain text.
    message = body.replace(/<[^>]*>/g, ' ');
  }
  return redact(message.replace(/\s+/g, ' ').trim().slice(0, 160), secrets);
}

/**
 * The TransportAPI client of one pair of credentials.
 * @param {{ appId: string, appKey: string, fetchImpl?: typeof fetch,
 *   wallNow?: () => number, timeoutMs?: number, baseUrl?: string }} options
 *   `baseUrl` and `timeoutMs` are changed by the tests only
 */
export function createClient({
  appId,
  appKey,
  fetchImpl = (...args) => globalThis.fetch(...args),
  wallNow = Date.now,
  timeoutMs = REQUEST_TIMEOUT_MS,
  baseUrl = API_BASE,
}) {
  const secrets = [appId, appKey];

  /**
   * GET a JSON document of the API.
   * @param {string} path with its query string
   * @returns {Promise<{ json: object, date: string | null }>}
   */
  async function getJson(path) {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/json',
          'X-App-Id': appId,
          'X-App-Key': appKey,
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new ApiError('network', redact(`No answer: ${err?.cause?.code ?? err?.name}`, secrets));
    }
    const status = response.status;
    const date = response.headers.get('date');
    if (status >= 200 && status < 300) {
      let body;
      try {
        body = await readBounded(response, MAX_BODY_BYTES);
      } catch (err) {
        if (err instanceof ApiError) throw err;
        throw new ApiError('network', `Answer cut: ${err?.name}`);
      }
      try {
        return { json: JSON.parse(body), date };
      } catch {
        throw new ApiError('invalid', 'The answer is not JSON', { status });
      }
    }
    let body = '';
    try {
      body = await readBounded(response, MAX_ERROR_BODY_BYTES);
    } catch {
      // The status says enough.
    }
    const why = errorText(body, secrets);
    const message = `HTTP ${status}${why ? `: ${why}` : ''}`;
    const retry = retryAfterMs(response.headers.get('retry-after'), date, wallNow());
    if (status === 401 || (status === 403 && CREDENTIALS_REFUSED.test(body))) {
      throw new ApiError('refused', message, { status });
    }
    if (status === 403) throw new ApiError('quota', message, { status, retryAfterMs: retry });
    if (status === 429) throw new ApiError('rate', message, { status, retryAfterMs: retry });
    if (status >= 500) throw new ApiError('server', message, { status, retryAfterMs: retry });
    throw new ApiError('client', message, { status });
  }

  return {
    /** The live board of a train station or a bus stop. */
    departures(source) {
      if (source.kind === 'train') {
        const query = new URLSearchParams({ live: 'true', train_status: 'passenger' });
        if (source.filters[0]) query.set('calling_at', source.filters[0]);
        return getJson(
          `/v3/uk/train/station_timetables/crs:${encodeURIComponent(source.code)}.json?${query}`,
        );
      }
      const query = new URLSearchParams({ live: 'true' });
      return getJson(`/v3/uk/bus/stop_timetables/${encodeURIComponent(source.code)}.json?${query}`);
    },
    /** Train stations and bus stops matching a text. */
    places(text) {
      const query = new URLSearchParams({
        query: text,
        type: 'train_station,bus_stop',
        limit: '10',
      });
      return getJson(`/v3/uk/places.json?${query}`);
    },
  };
}
