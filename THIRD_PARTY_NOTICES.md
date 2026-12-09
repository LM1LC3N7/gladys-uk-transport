# Third-party notices

UK Transport for Gladys (gladys-uk-transport)
Copyright 2026 the gladys-uk-transport contributors, Apache License 2.0
(see LICENSE).

## Code

This product includes software adapted from:

- integration-template-js
  (https://github.com/GladysAssistant/integration-template-js), Apache
  License 2.0: the GitHub workflows, the release script, the Dockerfile and
  the lint configuration.
- gladys-york-region-transit and gladys-sncb
  (https://github.com/LM1LC3N7), Apache License 2.0: the structure of the
  app, the pauses, the outage rule, the Retry-After reading, the cover
  generator and the mutation script.
- gladys-testkit, Apache License 2.0: test/kit/ (clocks, fake HTTP server).

The only runtime dependency, @gladysassistant/integration-sdk, is licensed
under the Apache License 2.0.

## Data and marks

The departures are read at run time from TransportAPI with the user's own
account; nothing of it is shipped with this product. Wherever the data is
shown, the attribution "source: transportapi.com" is given, with the sources
TransportAPI credits (https://www.transportapi.com/credits/).

TransportAPI is a trade name of Placr Ltd. This integration is unofficial, not
affiliated with nor endorsed by Placr Ltd / TransportAPI, nor by any train or
bus operator; no logo of theirs is used. The names of train and bus operators
are trade marks of their owners.
