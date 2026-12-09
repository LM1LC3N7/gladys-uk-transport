# TODO

## Decisions

- **Version 0.1.0** set by hand in package.json, the lock, the manifest and
  `docker_image` (first release; the Release workflow takes over after).
- **API re-checked on 2026-12-09**: `transportapi.com/v3/uk/...` answers 401
  without credentials (alive), sign-up open (free plan), OpenAPI document at
  docs.transportapi.com/openapi/transportapi.yaml. Endpoints used:
  `train/station_timetables/crs:XXX.json?live=true` and
  `bus/stop_timetables/<ATCO>.json?live=true`, `places.json` for the search.
  Credentials in the `X-App-Id` / `X-App-Key` headers (documented
  alternative to the query string), so no URL carries them.
- **Terms** (transportapi.com/terms): free plan of 30 requests a day, each
  endpoint hit counts one; display to customers allowed; attribution
  "source: http://transportapi.com/" plus the credits page; credentials kept
  confidential. Nothing forbids each user from holding their own free
  account: every Gladys user is the licensee of their own account. Free
  access may be withdrawn by Placr on 30 days' notice (said in the docs).
- **No logo**: the terms grant no use of the TransportAPI marks (clause
  12.5: trade names of Placr not free for general use) and say nothing of a
  logo; operators' logos are theirs. Cover generated without any logo
  (scripts/cover.mjs); trade mark mention in README, docs and notices.
- **Name** "UK Transport" (12 characters), descriptive, no brand.
- **Budget** (lot 30 brief): rolling 24 h counter in /data, counted before
  sending, never refunded; reserve of 4 for the buttons; fallback 2 / 24 h
  when /data is unreadable, not yet read (2 s at most) or a save failed.
  Default interval 60 min, stretched by the number of created devices over
  the active hours (default 06-23 UK time, an addition to spare the quota at
  night). Only devices the user created are read.
- **Refresh button**: reads now (bypasses the interval on purpose: it is the
  capped "actualiser" of the brief), once per 15 min, within the budget and
  the pauses; with refused credentials, one request only.
- **403: a refusal or the plan limit**: the live service answers unknown
  credentials with `403 {"error":"Authorisation failed for app_key xxx and
app_id ... (code 'application_not_found')"}` (review r1, checked on
  2026-12-09; 401 only without the headers). Such a body is a refusal (same
  path as 401: persisted fingerprints, one try per button, new credentials
  always tried). Any other 403 is the plan limit: TransportAPI documents it
  as usage limits exceeded (or IP allow-list / private cluster). It pauses the whole
  account (1 h doubled), like 429 (1 min doubled, Retry-After kept), since
  the quota is per account. 5xx, timeouts, unreadable answers pause one
  source (5 min doubled); 4xx (404/400/422) pause one source 1 h doubled.
- **Outage** (rule of gladys-york-region-transit): 3 failures in a row or
  5 min since the first one -> 999 / "Unknown" with the reason. A quota
  pause is not an outage: the last reading still counts down (timetable
  times), until it is 6 h old.
- **Countdown**: computed every minute from the departure times of the last
  reading, against the server's `request_time` carried forward on the
  monotonic clock (no request, no dependence on the container clock).
  999 = unknown (as in gladys-york-region-transit); a delay without real
  time is 999, never 0.
- **Wall clock** is used for: /data dates, and the UK hour of the active
  window (a time-of-day setting by nature). Every pause, budget and
  interval decision is on the monotonic clock.
- **Refusal**: two 8-bit salted HMAC fingerprints in /data, exact compare
  in memory; a success (automatic or button) lifts it.
- **Credential echo**: the API returns `id` URLs that may carry
  `app_id`/`app_key`; the parser never reads them and every error text goes
  through `redact`.
- **Redirects** are not followed (`redirect: 'manual'`): a custom header
  would be sent to the redirect target.
- **No `location`**: no house lookup (it would cost requests); the Search
  button gives the codes. No `keywords`.
- **Workflows** untouched (template, Dependabot).
- **`ws` 8.21.1 -> 8.23.1** in the lock (`npm audit fix`, GHSA-37g9-w4hg-h9qr).

## Not verified

- Never run against the real TransportAPI (no account): the fake server
  follows the OpenAPI document and its examples. To check with a real key:
  that the headers authentication works on the three endpoints, the exact
  quota 403 and 429 bodies (the 403 of unknown credentials was seen by
  the review r1) and whether 429 carries Retry-After, the bus grouping of
  `departures`, `request_time` format, and whether a hit is counted on a 4xx.

## Ideas (later milestones)

- Scene triggers (departure approaching, delayed, cancelled) and a widget.
- Stations near the house (places with lat/lon, one request on demand).
- `to_offset` sized to the read interval when it exceeds 2 h.

## Next patch

Review r2 minors: test redact with a key holding %2B / +, document that a 5xx pause of a source lasts up to 6 h even after new credentials.
