# @travelkit/mock-core

Zero-dependency, Web-Standard travel mock primitives powering the [TravelKit Mock Platform](https://travelkit.dev/mock) (`mock.travelkit.dev`).

## Includes

- Seeded deterministic PRNG (`X-TravelKit-Seed`)
- ISO 4217 integer minor-unit currency and nightly pricing math
- Web Crypto SHA-512, SHA-256 and HMAC-SHA256 signing/verification helpers
- Stateful session store abstraction (in-memory & Cloudflare Durable Objects)
- Bundled TravelKit reference datasets (CC BY 4.0 — see [`LICENSE-DATA.md`](LICENSE-DATA.md))

## Install

```bash
npm install @travelkit/mock-core
```

## Links

- Documentation & playgrounds: [travelkit.dev/mock](https://travelkit.dev/mock)
- Live mock endpoint: [mock.travelkit.dev](https://mock.travelkit.dev)
- Source repository: [github.com/travelkitdev/mock](https://github.com/travelkitdev/mock)

## Disclaimer

Independent developer utilities built by TravelKit — not affiliated with, sponsored by, or endorsed by any travel provider.

## License

Code is licensed under MIT — see [`LICENSE`](LICENSE). Bundled TravelKit reference datasets are licensed under CC BY 4.0 — see [`LICENSE-DATA.md`](LICENSE-DATA.md).
