# CLAUDE.md

Project rules for coding assistants and human contributors.

## What this is

A Gladys Assistant **external integration** of type `device` (Node 22+, ESM,
no build step, `@gladysassistant/integration-sdk`). It reads the live
departure boards of UK train stations and bus stops from **TransportAPI**
with the user's own free account (app_id + app_key) and publishes one device
per watched station or stop. Unofficial: not affiliated with TransportAPI
(Placr Ltd) nor with any operator. No logo anywhere.

## Commands

```bash
npm install
npm test                      # node --test (with --test-timeout)
npm run lint                  # ESLint
npm run format:check          # Prettier
npm run audit                 # npm audit --omit=dev, must be 0
npm run cover                 # regenerate cover.png
memcap node scripts/mutants.mjs   # mutation check of the guards (one at a time)
```

## Architecture

```
index.js         SDK wiring only
src/app.js       App: config, schedule under the budget, devices, buttons, status
src/http.js      the only network access (headers auth, bounds, classification, redact)
src/model.js     TransportAPI answers -> departures (pure)
src/devices.js   device and states (pure)
src/guards.js    Budget (rolling 24 h), Pauses, Refusal (pure, monotonic)
src/store.js     /data/state.json (unreadable != empty, bounded I/O)
src/status.js    the status line (pure)
src/london.js    UK local time (Intl, Europe/London)
src/config.js    config_schema normalized, the `sources` grammar
test/kit/        copied from gladys-testkit (clocks, HTTP server)
```

## Rules

- **The quota is the design**: 30 requests a day on the free plan. Every
  request is counted before it leaves and never given back; automatic reads
  leave a reserve for the buttons; /data unreadable = 2 requests per 24 h.
- **Credentials** travel in the `X-App-Id` / `X-App-Key` headers only, never
  in a URL; redirects are not followed; error texts go through `redact`.
  The API echoes credentials in its `id` URLs: never keep those fields.
- **401 only** is a refusal (persisted as two 8-bit fingerprints); 403 is the
  plan limit (account pause), 429 a rate pause; 5xx / timeouts pause the
  source only.
- **Decisions on the monotonic clock**; the wall clock only dates /data and
  gives the UK hour of the active window.
- **Keys are forever**: feature keys (`FEATURES`), action keys, external id
  shape `<kind>:<code>[-filters]`.
- **Versions belong to the Release workflow**: never edit `version` by hand
  after 0.1.0; nothing in `src/` or the tests hard-codes it.
- **Tests never touch the network** (fake fetch or the local kit server);
  test credentials are built at run time.
- Bilingual user texts; `docs/en.md` and `docs/fr.md` kept in sync; every
  user-visible change goes under `## [Unreleased]` in CHANGELOG.md.
- Push at most once a day (Actions quota).
