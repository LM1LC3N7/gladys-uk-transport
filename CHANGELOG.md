# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- First version: live departure boards of UK train stations (3-letter code,
  optional calling point) and bus stops (ATCO code, optional lines) from
  TransportAPI, with the user's own app_id / app_key.
- One device per station or stop: minutes and delay of the next departure,
  next departure, next departures, when the data was read with its
  attribution.
- Reads under the daily budget of the plan (30 requests a day on the free
  one): rolling 24 h counter kept in /data, active hours, interval stretched
  to fit, a reserve for the "Refresh now" and "Search" buttons.
