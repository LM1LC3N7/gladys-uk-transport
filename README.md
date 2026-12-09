# UK Transport for Gladys (unofficial)

![cover](cover.png)

A [Gladys Assistant](https://gladysassistant.com) external integration: live
departures of UK train stations and bus stops, from
[TransportAPI](https://developer.transportapi.com/), with your own free
account (app_id + app_key), within its 30 requests a day.

- One device per station or stop: minutes and delay of the next departure,
  next departures, when the data was read.
- A rolling 24 h request counter, active hours, an interval stretched to fit
  the budget, a reserve for the "Refresh now" and "Search" buttons.

Guides: [English](docs/en.md) · [Français](docs/fr.md).

Unofficial: not affiliated with nor endorsed by TransportAPI (Placr Ltd) nor
by any operator; TransportAPI is a trade name of Placr Ltd, no logo is used.
Data: source: transportapi.com, and the sources credited on its
[Credits page](https://www.transportapi.com/credits/). Never tested with a
real TransportAPI account (tested against a local fake server built from the
public documentation).

Licence: Apache-2.0 (see LICENSE and THIRD_PARTY_NOTICES.md).
