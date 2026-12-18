# Contributing to TravelKit Mock Platform

Thank you for contributing! This repository follows the organization-wide [TravelKit Contributing Guide](https://github.com/travelkitdev/.github/blob/main/CONTRIBUTING.md) and [Code of Conduct](https://github.com/travelkitdev/.github/blob/main/CODE_OF_CONDUCT.md).

## Development Workflow

```bash
pnpm install
pnpm check
```

- `packages/core/src/datasets.generated.ts` is pre-committed; only run `pnpm sync:datasets` if you are updating embedded datasets from a sibling checkout of `travelkitdev/examples` (or `TRAVELKIT_DATASETS_DIR`).
- All provider adapters must remain zero-dependency, Web-Standard compatible (Cloudflare Workers + Node 22+), refuse real production credentials, and include automated tests under `packages/adapters/test/`.
- Do not copy proprietary or NDA-protected partner payloads into mock fixtures.
