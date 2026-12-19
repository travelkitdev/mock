# @travelkit/mock-adapters

Contract-shaped, stateful mock adapters for **9 travel API providers** plus a signed HMAC-SHA256 webhook simulator — from [TravelKit](https://travelkit.dev/mock).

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

## Links

- Interactive playgrounds & docs: [travelkit.dev/mock](https://travelkit.dev/mock)
- Live headless endpoint: [mock.travelkit.dev](https://mock.travelkit.dev)
- Travel API directory: [travelkit.dev/apis](https://travelkit.dev/apis)
- Source repository: [github.com/travelkitdev/mock](https://github.com/travelkitdev/mock)

## Disclaimer

Independent developer sandboxes built by TravelKit from publicly accessible documentation and general travel API specifications — **not affiliated with, sponsored by, or endorsed by** any listed travel provider. Provider names and trademarks belong to their respective owners.

## License

MIT — see [`LICENSE`](LICENSE).
