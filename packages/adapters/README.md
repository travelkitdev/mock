# @travelkit/mock-adapters

Contract-shaped, stateful mock adapters for **13 travel API providers** plus a signed HMAC-SHA256 webhook simulator — from [TravelKit](https://travelkit.dev/mock).

## Supported Sandboxes

- **Expedia Group Rapid API v3** (`@travelkit/mock-adapters/expedia-rapid`)
- **Duffel Air API v2** (`@travelkit/mock-adapters/duffel`)
- **Hotelbeds Hotel API 1.0** (`@travelkit/mock-adapters/hotelbeds`)
- **Booking.com Demand API v3.3 / v3.1** (`@travelkit/mock-adapters/booking-com`)
- **GetYourGuide Partner API v1** (`@travelkit/mock-adapters/getyourguide`)
- **Apaleo PMS API v1** (`@travelkit/mock-adapters/apaleo`)
- **Airwallex Issuing API v1 (Travel Virtual Cards)** (`@travelkit/mock-adapters/airwallex`)
- **Rail Europe ERA API v1** (`@travelkit/mock-adapters/rail-europe`)
- **Avis Budget Group Cars API v2 (ACRISS)** (`@travelkit/mock-adapters/avis-budget`)
- **Amadeus Self-Service Flight API v2** (`@travelkit/mock-adapters/amadeus-self-service`)
- **OCTO Open Connectivity API v1** (`@travelkit/mock-adapters/octo`)
- **RateHawk / ETG B2B Hotel API v3** (`@travelkit/mock-adapters/ratehawk`)
- **Airalo Partner eSIM API v2** (`@travelkit/mock-adapters/airalo`)
- **Signed Webhook Simulator** (`@travelkit/mock-adapters/webhooks`)

## Usage (Zero-Network CI Testing)

```ts
import { createMockFetch } from "@travelkit/mock-adapters";

const mockFetch = createMockFetch("duffel");
const res = await mockFetch("https://mock.travelkit.dev/duffel/air/offer_requests", {
  method: "POST",
  headers: {
    Authorization: "Bearer duffel_test_tk_demo",
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ data: { slices: [{ origin: "LHR", destination: "JFK", departure_date: "2027-06-10" }], passengers: [{ type: "adult" }] } }),
});
```

## Apaleo cancellation fee fixture

Request offers with `propertyId=TKCF` for two or more nights, then book the returned
rate plan (e.g. `TKCF-FLEX-BB`). Cancel the reservation with
`PUT /booking/v1/reservation-actions/{id}/cancel` and read `GET /finance/v1/folios/{folioId}`.
The closed folio retains the original accommodation charge, reverses it with an
`Adjustment`, and adds a one-night `CancellationFee`. The balance is zero. For
three nights the synthetic charges are EUR 455.40, −455.40 and 151.80 respectively.

Single-night stays and other properties use the standard cancellation behavior.
This fixture models a reconciliation scenario for offline tests.

## Links

- Interactive playgrounds & docs: [travelkit.dev/mock](https://travelkit.dev/mock)
- Live headless endpoint: [mock.travelkit.dev](https://mock.travelkit.dev)
- Travel API directory: [travelkit.dev/apis](https://travelkit.dev/apis)
- Source repository: [github.com/travelkitdev/mock](https://github.com/travelkitdev/mock)

## Disclaimer

Independent developer sandboxes built by TravelKit from publicly accessible documentation and general travel API specifications — **not affiliated with, sponsored by, or endorsed by** any listed travel provider. Provider names and trademarks belong to their respective owners.

## License

MIT — see [`LICENSE`](LICENSE).
