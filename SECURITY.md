# Security Policy

This repository follows the organization-wide [TravelKit Security Policy](https://github.com/travelkitdev/.github/blob/main/SECURITY.md).

## Reporting a Vulnerability

Please do **not** open a public GitHub issue for suspected security vulnerabilities (such as rate-limit bypasses, Durable Object exhaustion, signature validation flaws, or XSS on hosted endpoints). Report them privately to **security@travelkit.dev** (general fallback: **hello@travelkit.dev**) or via GitHub Security Advisories on this repository.

## Safety Notice

`mock.travelkit.dev` and `@travelkit/mock-cli` are synthetic developer sandboxes. Never send real provider API keys, OAuth secrets, live payment cards, or passenger PII to any mock endpoint; in the default `strict` auth mode, non-demo credentials are refused by design (`X-TravelKit-Auth-Mode: permissive` disables credential verification for local/CI convenience, so clients must still never pass live credentials).
