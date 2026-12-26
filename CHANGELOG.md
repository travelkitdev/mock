# Changelog

All notable changes to `travelkitdev/mock` (`@travelkit/mock-core`, `@travelkit/mock-adapters`, `@travelkit/mock-cli`, and `travelkit-mock-api` Worker) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.1] - 2026-12-26

### Added
- `providers.json`: single source of truth provider manifest verified by tests and consumed by `deploy.yml` smoke checks (eliminates hardcoded provider count drift).
- `@travelkit/mock-core`: `convertAmountToMinorUnits` for deterministic cross-currency minor-unit conversion.

### Fixed
- **Apaleo**: `POST /booking/v1/bookings` now computes the exact same gross amount as `GET /booking/v1/offers` (including extra adults and `TKPC` / `price-changed` repricing).
- **Amadeus Self-Service**: `/v1/shopping/flight-offers/pricing` now respects ISO 4217 currency minor units (`getCurrencyMinorUnits`) instead of assuming 2 decimal places (fixes JPY and KWD repricing).
- **OCTO**: concurrent `POST /bookings` requests sharing an `Idempotency-Key` are now serialized in-flight so parallel retries return the exact same single booking.
- **RateHawk**: `POST /search/hp` now uses hotel-specific nightly rates (`110 USD` for Galata, `140 USD` default) matching `/search/serp/region` and `/hotel/prebook`.
- **Airalo**: idempotent `POST /v2/orders` replays now preserve the original `quantity` and full `sims` list instead of truncating to `quantity: 1`.
- **Airwallex**: virtual card authorization limit checks and deductions now convert foreign-currency amounts into the card's limit currency minor units.
- **Input validation**: wrong-type JSON body fields across Airalo, Apaleo, Avis Budget, Booking.com, Expedia Rapid, Hotelbeds, OCTO, and RateHawk now return HTTP `400` instead of `500`.
- Updated `deploy.yml` root JSON smoke check and package/README descriptions from 9 to 13 providers.

## [0.2.0] - 2026-12-26

### Added
- 4 new contract-shaped travel API mock adapters bringing the platform to **13 providers**:
  - **Amadeus Self-Service Flight API v2** (`/amadeus-self-service`)
  - **OCTO Open Connectivity API v1** (`/octo`)
  - **RateHawk / ETG B2B Hotel API v3** (`/ratehawk`)
  - **Airalo Partner eSIM API v2** (`/airalo`)
- Apaleo `TKCF` cancellation-fee folio fixture (`mock#4`).

### Fixed
- OCTO pricing for `prod_tk_bosphorus` (€54) and HTTP `409` rejection for expired holds.
- RateHawk hotel/rate preservation across `prebook` -> `booking/form` -> `booking/finish` and HTTP `409` rejection for re-finishing cancelled orders.
- Apaleo sequential booking ID collision handling within the same session.

## [0.1.0] - 2026-12-15

### Added
- `@travelkit/mock-core`: zero-dependency seeded PRNG, ISO 4217 integer minor-unit pricing, Web Crypto helpers (including stateless HMAC-SHA256 demo tokens), embedded TravelKit reference datasets, and session store abstraction.
- `@travelkit/mock-adapters`: 9 contract-shaped stateful travel API sandboxes (Expedia Rapid v3, Duffel Air v2, Hotelbeds 1.0, Booking.com Demand v3.1 `/3.1/*`, GetYourGuide Partner v1, Apaleo PMS v1, Airwallex Issuing v1, Rail Europe ERA v1, Avis Budget Cars v2) + signed HMAC-SHA256 webhook simulator.
- `@travelkit/mock-cli`: offline local mock server (`travelkit-mock`) and signed localhost webhook delivery CLI.
- `workers/mock-api`: Cloudflare Worker + `BookingSessionDO` + Cloudflare Rate Limiting bindings serving `mock.travelkit.dev`.
