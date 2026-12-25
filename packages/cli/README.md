# @travelkit/mock-cli

Zero third-party dependency local HTTP mock server CLI running all **13 TravelKit contract-shaped travel API sandboxes** offline for local development and CI/CD pipelines.

## Quick Start

```bash
# Start all 13 contract-shaped travel API sandboxes locally on http://127.0.0.1:4010
npx @travelkit/mock-cli --port 4010

# Deliver a signed webhook event to localhost (with duplicate replay testing)
npx @travelkit/mock-cli webhook \
  --provider expedia-rapid \
  --event itinerary.hotel.cancel \
  --target http://127.0.0.1:3000/webhooks/expedia \
  --duplicate
```

## Server Options

- `-p, --port <port>`: Port to listen on (default: `4010`; pass `0` for an ephemeral port).
- `--host <host>`: Host interface to bind (default: `127.0.0.1`).
- `--rate-limit <n>`: Maximum requests/minute per session or demo credential (default: `1000`).
- `-q, --quiet`: Suppress per-request access logs.
- `-h, --help`: Print CLI usage information.

## Included Sandboxes

Expedia Rapid v3 · Duffel Air v2 · Hotelbeds 1.0 · Booking.com Demand v3.3 / v3.1 · GetYourGuide Partner v1 · Apaleo PMS v1 · Airwallex Issuing v1 · Rail Europe ERA v1 · Avis Budget Cars v2 (ACRISS) · Amadeus Self-Service Compatibility v2 · OCTO Standard Core v1 · RateHawk / ETG v3 · Airalo Partner eSIM v2.

## Links

- Interactive playgrounds & docs: [travelkit.dev/mock](https://travelkit.dev/mock)
- Live hosted endpoint: [mock.travelkit.dev](https://mock.travelkit.dev)
- Source repository: [github.com/travelkitdev/mock](https://github.com/travelkitdev/mock)

## Disclaimer

Independent developer sandboxes built by TravelKit from publicly accessible documentation and general travel API specifications — **not affiliated with, sponsored by, or endorsed by** any listed travel provider. Provider names and trademarks belong to their respective owners.

## License

MIT — see [`LICENSE`](LICENSE).
