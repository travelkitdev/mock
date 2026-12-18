# TravelKit Mock Platform (`mock.travelkit.dev`)

Contract-shaped, stateful, travel-aware mock API sandboxes for Traveltech engineers, built and maintained independently by [TravelKit](https://travelkit.dev) (Bobin Technology).
Build and CI-test your integration before commercial contracts close — then certify against each provider's live/sandbox environment (adjusting base URLs, separate OAuth identity hosts where applicable, and full production payloads).

> **Independent developer sandboxes:** These unofficial simulations are built independently by TravelKit from publicly accessible documentation and general travel-industry API specifications (without redistributing partner-gated or NDA-protected materials) and are **not affiliated with, sponsored by, or endorsed by** Expedia Group, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, or Avis Budget Group. Provider names and trademarks belong to their respective owners. Always verify against each provider's official certification environment before production launch.

- Interactive playgrounds & documentation: [travelkit.dev/mock](https://travelkit.dev/mock)
- Live headless endpoint: [mock.travelkit.dev](https://mock.travelkit.dev) ([`llms.txt`](https://mock.travelkit.dev/llms.txt))
- Travel API directory: [travelkit.dev/apis](https://travelkit.dev/apis)
- Sibling repos: [`travelkitdev/mcp`](https://github.com/travelkitdev/mcp) · [`travelkitdev/skills`](https://github.com/travelkitdev/skills) · [`travelkitdev/examples`](https://github.com/travelkitdev/examples) · [`travelkitdev/community`](https://github.com/travelkitdev/community)

## Architecture

- **`packages/core` (`@travelkit/mock-core`)**: Zero-dependency Web-Standard primitives (seeded PRNG, ISO 4217 integer minor-unit pricing, Web Crypto SHA-512/SHA-256/HMAC-SHA256, TravelKit reference datasets, session store abstraction).
- **`packages/adapters` (`@travelkit/mock-adapters`)**: 9 contract-shaped provider sandboxes with cryptographic auth verification, stateless HMAC demo OAuth tokens, HATEOAS link chains, stateful booking lifecycles, signed webhook simulator (`/_webhooks/*`), and contract tests.
- **`packages/cli` (`@travelkit/mock-cli`)**: Zero-config local HTTP mock server (`travelkit-mock --port 4010`) and signed localhost webhook delivery CLI (`travelkit-mock webhook`).
- **`workers/mock-api`**: Headless Cloudflare Worker + Durable Objects (`BookingSessionDO`, ~25–30 minute inactivity TTL) + Cloudflare Rate Limiting bindings serving `https://mock.travelkit.dev`.

## Active Provider Sandboxes (9 Providers)

| Provider | Category | Mock Base URL | Strict Auth |
|---|---|---|---|
| **Expedia Rapid v3** | Lodging OTA | `https://mock.travelkit.dev/expedia-rapid` | `Authorization: EAN apikey=tk_demo_key,signature=SHA512(...),timestamp=...` |
| **Duffel Air v2** | Flights NDC | `https://mock.travelkit.dev/duffel` | `Authorization: Bearer duffel_test_tk_demo` + `Duffel-Version: v2` |
| **Hotelbeds 1.0** | Bedbank B2B | `https://mock.travelkit.dev/hotelbeds` | `Api-key: tk_hb_demo_key` + `X-Signature: SHA256(...)` |
| **Booking.com Demand v3.1 (legacy contract-shaped)** (live API is v3.3; official sandbox docs reference 3.2/3.3) | Lodging Affiliate | `https://mock.travelkit.dev/booking-com` (`/3.1/*`) | `Authorization: Bearer tk_bk_demo_token` + `X-Affiliate-Id: 123456` |
| **GetYourGuide Partner v1** | Tours & Activities | `https://mock.travelkit.dev/getyourguide` | `X-Access-Token: tk_gyg_demo_token` |
| **Apaleo PMS v1** | Hospitality PMS | `https://mock.travelkit.dev/apaleo` | OAuth2 `client_credentials` (`POST /connect/token`; live uses `identity.apaleo.com`) → Bearer token |
| **Airwallex Issuing v1** | Travel VCC Payments | `https://mock.travelkit.dev/airwallex` | `POST /api/v1/authentication/login` → Bearer token |
| **Rail Europe ERA v1** | Rail Distribution | `https://mock.travelkit.dev/rail-europe` | OAuth2 `POST /oauth20/token` (live uses `auth.era.raileurope.com`) → Bearer + `X-Point-Of-Sale: tk_pos_demo` |
| **Avis Budget Cars v2** | Car Rental (ACRISS) | `https://mock.travelkit.dev/avis-budget` | OAuth2 `POST /oauth/token/v2` → Bearer + `client_id: tk_abg_demo_client` |

Plus **Signed Webhook Simulator** (`GET /_webhooks/events`, `POST /_webhooks/preview`) with HMAC-SHA256 verification, duplicate-delivery idempotency testing (`--duplicate` across all 6 webhook providers), and 300-second cryptographic timestamp replay checks for timestamped signing schemes (`expedia-rapid`, `duffel`, `airwallex`; `hotelbeds`, `apaleo`, and `avis-budget` sign the raw body without a timestamp header). **Never send real production webhook secrets to `POST /_webhooks/preview`** — use synthetic demo secrets only.

### Offline Unit / CI Testing (Zero Network)

```ts
import { createMockFetch } from "@travelkit/mock-adapters";

const mockFetch = createMockFetch("expedia-rapid"); // or "duffel" | "hotelbeds" | "booking-com" | "getyourguide" | "apaleo" | "airwallex" | "rail-europe" | "avis-budget"
const res = await mockFetch("https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?...", { headers });
```

### Local CLI (`@travelkit/mock-cli`)

```bash
# Start all 9 contract-shaped sandboxes locally on http://127.0.0.1:4010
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
  - **All 9 providers (global short-circuits):** `rate-limit` (`429`), `timeout` (`504`), `upstream-500` (`500`)
  - **Flow-specific scenarios:** `happy-path`, `empty-result` (search/availability), `price-changed` & `sold-out` (reprice/book), `token-expired` (quote/cart/offer lookup), `payment-failed` (checkout/authorization)
- `X-TravelKit-Seed`: deterministic integer seed
- `X-TravelKit-Latency`: simulated delay in ms (`0–5000`, applied after authentication and rate-limit checks; total artificial delay per request is capped at `5000` ms)
- `X-TravelKit-Session`: stateful session ID (`1–64` chars matching `[a-zA-Z0-9._-]`, cannot start with reserved prefix `ip-`; defaults to an HMAC-scoped anonymous session per IP on `mock.travelkit.dev`). **Session IDs are not authentication and never carry real PII or production credentials.** Sessions are keyed by the exact ID string — callers reusing common names such as `test` share both the same Durable Object state and the 120 req/min per-session rate-limit bucket, so generate a unique random UUID or CI run prefix (for example `ci-run-8421-<uuid>`) per test run. Note that omitted headers fall back to an HMAC-scoped per-IP session, which may be shared by callers behind the same corporate NAT.
- `X-TravelKit-Auth-Mode`: `strict` (default; refuses non-demo credentials) | `permissive` (bypasses auth signature/token checks for local/CI convenience; never send real provider keys)

### Rate Limits on `mock.travelkit.dev`

To protect the public shared sandbox and Durable Object quotas, `https://mock.travelkit.dev` enforces:

- **300 requests/minute per IP** (Cloudflare edge `ratelimits` binding, IPv6 normalized to `/64`)
- **120 requests/minute per session** (Cloudflare edge `ratelimits` binding; note that `Rate-Limit-Remaining` response headers reflect the local isolate counter)
- **20 distinct `X-TravelKit-Session` IDs/minute per IP** (per-isolate cardinality guard for parallel CI jobs — not globally synchronized across PoPs; sessions auto-expire after ~25–30 minutes of inactivity)
- **64 KiB maximum request body size** (`413 Payload Too Large` on oversized POST/PUT/PATCH payloads)

For high-throughput CI test suites, run all 9 sandboxes locally with `npx @travelkit/mock-cli --port 4010 --rate-limit 10000` (defaults to `1000` requests/minute per session or demo credential) or offline in-process with `createMockFetch(...)`.

## Local Development

`packages/core/src/datasets.generated.ts` is pre-committed, so a clean clone builds and tests with zero sibling repositories:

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
