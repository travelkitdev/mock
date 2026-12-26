# TravelKit.dev Mock Platform (`mock.travelkit.dev`)

[![License: MIT](https://img.shields.io/badge/License-MIT-0f766e.svg)](./LICENSE)
[![Node.js >= 22.12](https://img.shields.io/badge/Node.js-%3E%3D22.12-339933.svg)](https://nodejs.org/)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1-0f766e.svg)](https://mock.travelkit.dev/openapi.json)

Open-source travel integration hub & contract-shaped, stateful travel API mock sandboxes maintained independently by **[TravelKit.dev](https://travelkit.dev)** (Bobin Technology) — **not a booking broker or OTA**.
Build and CI-test your integration before commercial contracts close — then certify against each provider's live/sandbox environment (adjusting base URLs, separate OAuth identity hosts where applicable, and full production payloads).

### 10-Second Quick Start (Zero API Key)

```bash
# 1) Test Duffel Air v2 live right now (no NDA, no signup):
curl -s -X POST "https://mock.travelkit.dev/duffel/air/offer_requests" \
  -H "Authorization: Bearer duffel_test_tk_demo" -H "Duffel-Version: v2" -H "Content-Type: application/json" \
  -d '{"data":{"slices":[{"origin":"LHR","destination":"IST","departure_date":"2027-06-15"}],"passengers":[{"type":"adult"}]}}'
# -> 201 Created { "data": { "id": "orq_tk_...", "offers": [ ... ] } }

# 2) Or run all 13 sandboxes offline locally (Node.js >= 22.12.0):
npx @travelkit/mock-cli --port 4010
```

> **Also available:** [Postman v2.1 Collection (all 13 sandboxes + auto-signing scripts)](https://travelkit.dev/postman/travelkit-catalog-and-mocks.postman_collection.json) · [Browser Signature Debugger](https://travelkit.dev/tools/webhook-signature) · [13 Per-Provider Sandbox Guides](https://travelkit.dev/mock)

> **Independent developer sandboxes:** These unofficial simulations are built independently by TravelKit from publicly accessible documentation and general travel-industry API specifications (without redistributing partner-gated or NDA-protected materials) and are **not affiliated with, sponsored by, or endorsed by** Expedia Group, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, Avis Budget Group, Amadeus IT Group, OCTO, Emerging Travel Group (RateHawk), or Airalo. Provider names and trademarks belong to their respective owners. Always verify against each provider's official certification environment before production launch.

- **Runtime Requirement:** **Node.js >= 22.12.0** (for `@travelkit/mock-cli`, local development, and offline tests)
- Interactive playgrounds & documentation: [travelkit.dev/mock](https://travelkit.dev/mock)
- Live headless endpoint: [mock.travelkit.dev](https://mock.travelkit.dev) ([`openapi.json`](https://mock.travelkit.dev/openapi.json) · [`index.json`](https://mock.travelkit.dev/index.json) · [`llms.txt`](https://mock.travelkit.dev/llms.txt))
- Travel API directory: [travelkit.dev/apis](https://travelkit.dev/apis)
- Sibling repos: [`travelkitdev/mcp`](https://github.com/travelkitdev/mcp) · [`travelkitdev/skills`](https://github.com/travelkitdev/skills) · [`travelkitdev/examples`](https://github.com/travelkitdev/examples) · [`travelkitdev/community`](https://github.com/travelkitdev/community)

## Architecture

- **`packages/core` (`@travelkit/mock-core`)**: Zero-dependency Web-Standard primitives (seeded PRNG, ISO 4217 integer minor-unit pricing, Web Crypto SHA-512/SHA-256/HMAC-SHA256, TravelKit reference datasets, session store abstraction).
- **`packages/adapters` (`@travelkit/mock-adapters`)**: 13 contract-shaped provider sandboxes with cryptographic auth verification, stateless HMAC demo OAuth tokens, HATEOAS link chains, stateful booking lifecycles, signed webhook simulator (`/_webhooks/*`), and contract tests.
- **`packages/cli` (`@travelkit/mock-cli`)**: Zero-config local HTTP mock server (`travelkit-mock --port 4010`) and signed localhost webhook delivery CLI (`travelkit-mock webhook`).
- **`workers/mock-api`**: Headless Cloudflare Worker + Durable Objects (`BookingSessionDO`, ~25–30 minute inactivity TTL) + Cloudflare Rate Limiting bindings serving `https://mock.travelkit.dev`.

## Active Provider Sandboxes (13 Providers)

| Provider | Category | Mock Base URL | Strict Auth |
|---|---|---|---|
| **Expedia Rapid v3** | Lodging OTA | `https://mock.travelkit.dev/expedia-rapid` | `Authorization: EAN apikey=tk_demo_key,signature=SHA512(...),timestamp=...` |
| **Duffel Air v2** | Flights NDC | `https://mock.travelkit.dev/duffel` | `Authorization: Bearer duffel_test_tk_demo` + `Duffel-Version: v2` |
| **Hotelbeds 1.0** | Bedbank B2B | `https://mock.travelkit.dev/hotelbeds` | `Api-key: tk_hb_demo_key` + `X-Signature: SHA256(...)` |
| **Booking.com Demand v3.1 / v3.3** | Lodging Affiliate | `https://mock.travelkit.dev/booking-com` (`/3.1/*`, `/3.3/*`, `/demand/v3.{1,3}/*`) | `Authorization: Bearer tk_bk_demo_token` + `X-Affiliate-Id: 123456` |
| **GetYourGuide Partner v1** | Tours & Activities | `https://mock.travelkit.dev/getyourguide` | `X-Access-Token: tk_gyg_demo_token` |
| **Apaleo PMS v1** | Hospitality PMS | `https://mock.travelkit.dev/apaleo` | OAuth2 `client_credentials` (`POST /connect/token`; live uses `identity.apaleo.com`) → Bearer token |
| **Airwallex Issuing v1** | Travel VCC Payments | `https://mock.travelkit.dev/airwallex` | `POST /api/v1/authentication/login` → Bearer token |
| **Rail Europe ERA v1** | Rail Distribution | `https://mock.travelkit.dev/rail-europe` | OAuth2 `POST /oauth20/token` (live uses `auth.era.raileurope.com`) → Bearer + `X-Point-Of-Sale: tk_pos_demo` |
| **Avis Budget Cars v2** | Car Rental (ACRISS) | `https://mock.travelkit.dev/avis-budget` | OAuth2 `POST /oauth/token/v2` → Bearer + `client_id: tk_abg_demo_client` |
| **Amadeus Self-Service Compatibility (v2/v1)** | Flights (Migration) | `https://mock.travelkit.dev/amadeus-self-service` | OAuth2 `POST /v1/security/oauth2/token` → Bearer token |
| **OCTO Standard Core v1** | Tours & Activities | `https://mock.travelkit.dev/octo` | `Authorization: Bearer tk_octo_demo_token` + `Octo-Capabilities: octo/pricing` |
| **RateHawk / ETG B2B Hotel v3** | Bedbank B2B | `https://mock.travelkit.dev/ratehawk` | HTTP Basic (`tk_etg_key_id:tk_etg_demo_secret`) |
| **Airalo Partner eSIM v2** | Travel eSIM | `https://mock.travelkit.dev/airalo` | OAuth2 `POST /v2/token` → Bearer token |

Plus **Signed Webhook Simulator** (`GET /_webhooks/events`, `POST /_webhooks/preview`) with HMAC-SHA256 verification, duplicate-delivery idempotency testing (`--duplicate` across all 6 webhook providers), and 300-second cryptographic timestamp replay checks for timestamped signing schemes (`expedia-rapid`, `duffel`, `airwallex`; `hotelbeds`, `apaleo`, and `avis-budget` sign the raw body without a timestamp header). **Never send real production webhook secrets to `POST /_webhooks/preview`** — use synthetic demo secrets only.

### Static Discovery & OpenAPI 3.1.0 (Unauthenticated)

Every deployed instance (`https://mock.travelkit.dev` and local `@travelkit/mock-cli`) exposes unauthenticated machine-readable discovery endpoints:

- **`GET /openapi.json`**: Full OpenAPI 3.1.0 specification covering all 13 mock providers, paths, methods, auth schemes, control headers, and status codes.
- **`GET /{provider}/_endpoints`** (for example `/duffel/_endpoints`, `/expedia-rapid/_endpoints`, `/booking-com/_endpoints`): Unauthenticated per-provider discovery returning supported version(s), auth scheme, demo credentials, supported endpoints, magic fixtures, control headers, and coverage/limitations notes.
- **`GET /index.json`** (and `GET /` with `Accept: application/json`): Enriched catalog manifest including `openapiUrl`, session TTL/isolation metadata, rate limits, `controlHeaders`, `validScenarios`, and per-provider `docsUrl`, `playgroundUrl`, `endpointsUrl`, `authScheme`, `demoAuthHint`, and `supportedOperations`.
- **`GET /llms.txt`**: Concise Markdown discovery summary for LLM agents.

### Offline Unit / CI Testing (Zero Network)

```ts
import { createMockFetch } from "@travelkit/mock-adapters";

const mockFetch = createMockFetch("expedia-rapid"); // or "duffel" | "hotelbeds" | "booking-com" | "getyourguide" | "apaleo" | "airwallex" | "rail-europe" | "avis-budget"
const res = await mockFetch("https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?...", { headers });
```

### Local CLI (`@travelkit/mock-cli`)

Requires **Node.js >= 22.12.0**.

```bash
# Start all 13 contract-shaped sandboxes locally on http://127.0.0.1:4010
# Optional flags: --host 127.0.0.1, --rate-limit <n> (default: 1000 req/min per session/credential), --quiet
npx @travelkit/mock-cli --port 4010

# Deliver a signed webhook event (with optional --duplicate replay test) to localhost
npx @travelkit/mock-cli webhook \
  --provider expedia-rapid \
  --event itinerary.hotel.cancel \
  --target http://127.0.0.1:3000/webhooks/expedia \
  --duplicate
```

## Quick Start: Expedia Rapid v3 Sandbox

- **Mock Base URL:** `https://mock.travelkit.dev/expedia-rapid`
- **Production Base URL:** `https://api.ean.com`
- **Demo Credentials:** `apikey=tk_demo_key`, `secret=tk_demo_secret` (or any `tk_<name>` with secret `tk_<name>_secret`). In the default `strict` auth mode, non-demo keys are refused by design (`X-TravelKit-Auth-Mode: permissive` bypasses credential checks for local/CI convenience — never send real provider keys in either mode).
- **Idempotent Booking Replay:** Replaying `POST /v3/itineraries` with the exact same booking `token` and the same `affiliate_reference_id` returns HTTP `201` with the original `itinerary_id` and `retrieve`/`cancel` links (safe network-retry idempotency). Reusing an existing `affiliate_reference_id` with a different booking token returns `409 duplicate_affiliate_reference_id`; reusing a consumed booking token with a different `affiliate_reference_id` returns `409 token_already_used`.
- **Deterministic Seeded Tokens:** Passing `X-TravelKit-Seed: <int>` derives `price_check`, `book`, and `retrieve` tokens deterministically from the seed and shopping/booking parameters so repeated runs produce identical payloads and links. Omit `X-TravelKit-Seed` for random per-call tokens.
- **Booking.com v3.1 & v3.3 Compatibility:** Booking.com routes accept `/3.1/*`, `/3.3/*`, `/demand/v3.1/*`, and `/demand/v3.3/*` and validate optional `booker` (`country`, `platform`) and `guests.number_of_rooms` fields when provided, scaling synthetic availability/order pricing by room count.

```bash
TS=$(date +%s)
SIG=$(printf "%s" "tk_demo_keytk_demo_secret${TS}" | openssl dgst -sha512 -hex | awk '{print $2}')

curl -G "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability" \
  -H "Authorization: EAN apikey=tk_demo_key,signature=${SIG},timestamp=${TS}" \
  -H "Accept: application/json" \
  -H "Customer-Ip: 203.0.113.10" \
  --data-urlencode "checkin=2027-06-10" \
  --data-urlencode "checkout=2027-06-13" \
  --data-urlencode "currency=EUR" \
  --data-urlencode "country_code=TR" \
  --data-urlencode "language=en-US" \
  --data-urlencode "occupancy=2-9" \
  --data-urlencode "property_id=10001" \
  --data-urlencode "sales_channel=website" \
  --data-urlencode "sales_environment=hotel_only"
```

### Magic Test Fixtures (Works With Standard HTTP Clients & Configurable SDKs)

| Input | Simulated Behavior |
|---|---|
| `property_id=10001..10020` | Synthetic global hotels (happy path) |
| `property_id=99001` | `price_changed` (+12%) on Price Check |
| `property_id=99002` | `sold_out` on Price Check |
| `property_id=99003` | `429 Too Many Requests` with `Retry-After` & `Rate-Limit-*` headers |
| `property_id=99004` | Simulated upstream timeout (`504`) |
| `property_id=99005` | `200 OK` with empty availability (`[]`) |
| `email=decline@mock.travelkit.dev` or card ending `0002` | `402 payment_failed` on `POST /v3/itineraries` |

### Control Headers (CI/CD)

- `X-TravelKit-Scenario`:
  - **All 13 providers (global short-circuits):** `rate-limit` (`429`), `timeout` (`504`, applies a realistic `3500`ms default delay unless `X-TravelKit-Latency` is explicitly set — pass `X-TravelKit-Latency: 0` for instant CI tests), `upstream-500` (`500`)
  - **Flow-specific scenarios:** `happy-path`, `empty-result` (search/availability), `price-changed` & `sold-out` (reprice/book), `token-expired` (quote/cart/offer lookup), `payment-failed` (checkout/authorization)
  - **Validation:** Unrecognized `X-TravelKit-Scenario` values are rejected with HTTP `400` (`type: "invalid_scenario"`) listing `validScenarios`.
- `X-TravelKit-Seed`: deterministic integer seed (produces repeatable pricing and deterministic Expedia `price_check`/`book`/`retrieve` tokens)
- `X-TravelKit-Latency`: simulated delay in ms (`0–5000`, applied after authentication and rate-limit checks; total artificial delay per request is capped at `5000` ms; pass `0` to skip the default 3500ms timeout delay)
- `X-TravelKit-Session`: stateful session ID (`1–64` chars matching `[a-zA-Z0-9._-]`, cannot start with reserved prefix `ip-`; defaults to an HMAC-scoped anonymous session per IP on `mock.travelkit.dev`, with IPv6 normalized to `/64`). **Session IDs are not authentication and never carry real PII or production credentials.** Sessions are keyed by the exact ID string — callers reusing common names such as `test` share both the same Durable Object state and the 120 req/min per-session rate-limit bucket, so generate a unique random UUID or CI run prefix (for example `ci-run-8421-<uuid>`) per test run. Note that omitted headers fall back to an HMAC-scoped per-IP session, which may be shared by callers behind the same corporate NAT.
- `X-TravelKit-Auth-Mode`: `strict` (default; enforces provider cryptographic signatures/tokens and refuses non-demo credentials) | `permissive` (bypasses auth signature/token checks for quick local/CI prototyping without constructing provider signatures — never send real provider keys in either mode)

### Rate Limits on `mock.travelkit.dev`

To protect the public shared sandbox and Durable Object quotas, `https://mock.travelkit.dev` enforces:

- **300 requests/minute per IP** (Cloudflare edge `ratelimits` binding, IPv6 normalized to `/64`)
- **120 requests/minute per session** (Cloudflare edge `ratelimits` binding; note that `Rate-Limit-Remaining` response headers reflect the local isolate counter)
- **20 distinct `X-TravelKit-Session` IDs/minute per IP** (per-isolate cardinality guard for parallel CI jobs — not globally synchronized across PoPs; sessions auto-expire after ~25–30 minutes of inactivity)
- **64 KiB maximum request body size** (`413 Payload Too Large` on oversized POST/PUT/PATCH payloads)

For high-throughput CI test suites, run all 13 sandboxes locally with `npx @travelkit/mock-cli --port 4010 --rate-limit 10000` (defaults to `1000` requests/minute per session or demo credential) or offline in-process with `createMockFetch(...)`.

## Local Development

Requires **Node.js >= 22.12.0** and `pnpm`. `packages/core/src/datasets.generated.ts` is pre-committed, so a clean clone builds and tests with zero sibling repositories:

```bash
pnpm install
pnpm check
pnpm dev:worker
```

To refresh embedded reference datasets from a sibling checkout of [`travelkitdev/examples`](https://github.com/travelkitdev/examples) (or a custom `TRAVELKIT_DATASETS_DIR`):

```bash
pnpm sync:datasets
```

## License

Code is licensed under MIT — see [`LICENSE`](LICENSE). Bundled TravelKit reference datasets (`packages/core/src/datasets.generated.ts`) are licensed under CC BY 4.0 — see [`LICENSE-DATA.md`](LICENSE-DATA.md).
