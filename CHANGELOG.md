# Changelog

All notable changes to `travelkitdev/mock` (`@travelkit/mock-core`, `@travelkit/mock-adapters`, `@travelkit/mock-cli`, and `travelkit-mock-api` Worker) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.1.0] - 2026-12-15

### Added
- `@travelkit/mock-core`: zero-dependency seeded PRNG, ISO 4217 integer minor-unit pricing, Web Crypto helpers (including stateless HMAC-SHA256 demo tokens), embedded TravelKit reference datasets, and session store abstraction.
- `@travelkit/mock-adapters`: 9 contract-shaped stateful travel API sandboxes (Expedia Rapid v3, Duffel Air v2, Hotelbeds 1.0, Booking.com Demand v3.1 `/3.1/*`, GetYourGuide Partner v1, Apaleo PMS v1, Airwallex Issuing v1, Rail Europe ERA v1, Avis Budget Cars v2) + signed HMAC-SHA256 webhook simulator.
- `@travelkit/mock-cli`: offline local mock server (`travelkit-mock`) and signed localhost webhook delivery CLI.
- `workers/mock-api`: Cloudflare Worker + `BookingSessionDO` + Cloudflare Rate Limiting bindings serving `mock.travelkit.dev`.
