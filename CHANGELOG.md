# Changelog

All notable changes to `travelkitdev/mock` (`@travelkit/mock-core`, `@travelkit/mock-adapters`, `@travelkit/mock-cli`, and `travelkit-mock-api` Worker) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.4] - 2026-12-27

### Added
- `@travelkit/mock-core`: `SessionStore.setMany` and `setManyEntries` helper for batched session writes; complete `SYNTHETIC_USD_RATES` table covering all 151 ISO 4217 `CURRENCIES`.

### Fixed
- **Expedia Rapid & multi-offer DO write amplification**: replaced per-offer sequential `session.set()` calls with a single batched `{ op: "setMany" }` Durable Object RPC (chunked at 128 entries for Cloudflare DO `storage.put` limits) across Expedia Rapid, Duffel, Hotelbeds, Booking.com, Avis Budget, Rail Europe, RateHawk, and OCTO.
- **Unpaid booking cancellation refunds**: RateHawk (`form`/`expired`), Rail Europe (`PREBOOKED`), and Duffel (`awaiting_payment === true` / `paid_at === null`) now return zero refund amounts when canceling unpaid bookings.
- **ISO 4217 FX coverage**: all 151 supported currencies now have realistic synthetic USD rates instead of falling back to 1:1 USD for 122 currencies (e.g., `140 USD` → `3,500,000 VND`).
- **OCTO completeness**: exposed `Octo-Capabilities` in CORS `Access-Control-Allow-Headers`, honored multi-day `[localDateStart, localDateEnd]` ranges (capped at 31 days) in `POST /availability`, and enforced atomic body `uuid` idempotency/conflict detection in `POST /bookings`.
- **Prioritized session eviction**: raised `MAX_KEYS_PER_SESSION` from `200` to `500`, purged expired entries first, and evicted ephemeral search/offer quotes before active bookings/orders/itineraries in both `InMemorySessionStore` and `BookingSessionDO`.
- **Release versions**: bumped `@travelkit/mock-core`, `@travelkit/mock-adapters`, `@travelkit/mock-cli`, and `@travelkit/mock-api-worker` (plus OpenAPI & release attestation metadata) to `0.2.4`.

## [0.2.3] - 2026-12-26

### Added
- `@travelkit/mock-core`: `SESSION_LOCK_KEY_PREFIX`, `isSessionLockKey`, `isProtectedSessionKey`, `withSessionLocks` (deadlock-free multi-key locking), `canonicalJsonStringify`, `cryptoRandomDigits`, and optional `SessionStore.listSessions` (implemented on `InMemorySessionStore`).

### Fixed
- **Full-suite concurrency & double-booking/double-refund elimination**: serialized create, confirm, cancel, refund, and top-up mutations across Expedia Rapid, Hotelbeds, Rail Europe, Booking.com, GetYourGuide, Avis Budget, Apaleo, Amadeus Self-Service, Airalo, OCTO, RateHawk, Airwallex, and Duffel using `withSessionLock` / `withSessionLocks` so parallel bursts produce strictly 1 booking and strictly 1 cancel/refund.
- **Non-evictable session locks**: routed session lock keys into a dedicated `lock:` namespace in `BookingSessionDO` and a separate lock map in `InMemorySessionStore` (plus skipping protected system keys in capacity eviction) so locks can never be evicted when a session hits its 200-entry cap.
- **Cross-origin cookieless session isolation**: scoped cookieless cross-origin Worker fallback sessions to `origin:<hmac(ip + "|" + normalizedOrigin)>` (`origin-<hash>`) so two sites sharing a client IP cannot read each other's bookings or passenger PII while each site remains consistent across requests.
- **Cookieless non-Origin client stability**: removed the brittle `Mozilla/5.0` User-Agent heuristic from `isCookieCapableClient()` so non-Origin API clients without cookies fall back cleanly to deterministic HMAC-IP isolation (`POST 201 -> GET 200`) instead of minting fresh random cookies per request, while preserving same-origin browser cookie isolation.
- **OCTO availability & capacity enforcement**: persisted generated availability slots during `POST /availability`, rejected fabricated/unknown `availabilityId` and past dates (`400`/`422`), enforced remaining slot vacancies atomically under lock (`409` on over-capacity/oversell), and restored vacancies on cancellation or expiry.
- **RateHawk required `payment_type`**: `POST /hotel/order/booking/finish` now strictly requires a valid `payment_type` object (`type`, `amount`, `currency_code`) matching the formed order instead of confirming orders when `payment_type` is omitted.
- **Idempotency-Key payload conflict detection**: Amadeus Self-Service, Airalo, and Apaleo (along with Expedia Rapid, Hotelbeds, Booking.com, Rail Europe, and Avis Budget) now hash canonical request payloads and return HTTP `409` (`idempotency_conflict`) when an `Idempotency-Key` is reused with a different payload.
- **Airalo unique ICCID generation**: replaced timestamp-seeded PRNG ICCID generation with CSPRNG + Luhn check-digit generation backed by atomic `setIfAbsent` reservation so every SIM across sequential and parallel orders receives a guaranteed unique valid 19-digit ICCID.
- **CLI virtual clock without `X-TravelKit-Session`**: `/_control/advance-time` and `/_control/webhooks/flush-expirations` now flush expirations across active provider-credential default sessions when `X-TravelKit-Session` is omitted (and Duffel `GET /air/orders/{id}` lazily expires overdue hold orders), updating reservations cleanly in the local CLI.
- **Release versions**: bumped `@travelkit/mock-core`, `@travelkit/mock-adapters`, `@travelkit/mock-cli`, and `@travelkit/mock-api-worker` (plus OpenAPI & release attestation metadata) to `0.2.3`.

## [0.2.2] - 2026-12-26

### Added
- `@travelkit/mock-core`: atomic `SessionStore.appendToList`, `appendItemToBoundedList`, `withSessionLock`, and origin-aware CORS helpers (`isValidCorsOrigin`, `appendVaryHeader`, `applyCorsHeaders`).

### Fixed
- **Cloudflare Worker CORS & browser sessions**: cross-origin requests carrying an `Origin` header no longer mint a fresh ephemeral cookie session on every request (preventing 404s on subsequent offer/booking lookups); responses with a valid `Origin` header now echo `Access-Control-Allow-Origin`, set `Access-Control-Allow-Credentials: true`, append `Vary: Origin`, and issue `SameSite=None; Secure` cookies over HTTPS while preserving `undici` / non-browser HMAC-IP isolation.
- **Durable Object & Duffel atomicity**: serialized all mutating `BookingSessionDO` operations (`set`, `setIfAbsent`, `appendToList`, `delete`, `setClock`, `advanceClock`, `alarm`) via `blockConcurrencyWhile`, added atomic `setIfAbsent` idempotency + per-offer locking on Duffel `POST /air/orders`, and added atomic per-order locking on Duffel cancellation confirmation (plus OCTO, RateHawk, Expedia Rapid, Hotelbeds, Apaleo, Amadeus, and Airalo locks) so parallel orders deduplicate to one order and parallel cancellations cannot double-refund.
- **Parallel webhook persistence**: replaced read-modify-write webhook array logging with atomic `SessionStore.appendToList` / DO `appendToList` RPC so concurrent bookings never lose webhook records.
- **Airwallex Issuing**: `POST /api/v1/issuing/cards/{card_id}/update` now enforces terminal `CLOSED` state and rejects reopening or modifying closed virtual cards with HTTP `409`.
- **RateHawk / ETG v3**: persisted quotes from `/search/serp/region` and `/search/hp`, rejected fabricated/unknown `book_hash` values on `/hotel/prebook` and `/hotel/order/booking/form` with HTTP `422`, and strictly validated `payment_type` (`type`, `currency_code`, `amount`) against the stored booking total on `/hotel/order/booking/finish`.
- **Release versions**: bumped `@travelkit/mock-core`, `@travelkit/mock-adapters`, `@travelkit/mock-cli`, and `@travelkit/mock-api-worker` together to `0.2.2`.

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
