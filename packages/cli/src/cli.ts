#!/usr/bin/env node
import {
  ALL_PROVIDER_IDS,
  WEBHOOK_PROVIDERS,
  generateSignedWebhookEvent,
  getSupportedWebhookEventTypes,
  isSupportedWebhookEventType,
  isWebhookProvider,
} from "@travelkit/mock-adapters";
import { startMockServer } from "./server.js";

function isLocalhostUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (u.hostname === "127.0.0.1" ||
        u.hostname === "localhost" ||
        u.hostname === "::1" ||
        u.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

async function runWebhookSubcommand(argv: string[]) {
  let rawProvider = "duffel";
  let rawEvent: string | undefined;
  let target = "";
  let secret = "whsec_tk_demo";
  let resourceId: string | undefined;
  let duplicate = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--provider") rawProvider = argv[++i] ?? "";
    else if (arg === "--event") rawEvent = argv[++i] ?? "";
    else if (arg === "--target") target = argv[++i] ?? "";
    else if (arg === "--secret") secret = argv[++i] ?? secret;
    else if (arg === "--resource-id") resourceId = argv[++i];
    else if (arg === "--duplicate") duplicate = true;
  }

  if (!isWebhookProvider(rawProvider)) {
    console.error(
      `Unsupported webhook provider '${rawProvider}'. Supported providers: ${WEBHOOK_PROVIDERS.join(", ")}.`,
    );
    process.exit(1);
  }

  const supportedEvents = getSupportedWebhookEventTypes(rawProvider);
  const eventType = rawEvent === undefined ? supportedEvents[0]! : rawEvent;
  if (!isSupportedWebhookEventType(rawProvider, eventType)) {
    console.error(
      `Unsupported webhook event '${eventType}' for provider '${rawProvider}'. Supported events: ${supportedEvents.join(", ")}.`,
    );
    process.exit(1);
  }

  const generated = await generateSignedWebhookEvent({
    provider: rawProvider,
    eventType,
    secret,
    resourceId,
    targetUrlHint: target || undefined,
  });

  if (!target) {
    process.stdout.write(`${JSON.stringify(generated, null, 2)}\n`);
    return;
  }

  if (!isLocalhostUrl(target)) {
    console.error("Refusing non-localhost webhook target for safety (use http://127.0.0.1:... or http://localhost:...).");
    process.exit(1);
  }

  const attempts = duplicate ? 2 : 1;
  for (let n = 1; n <= attempts; n++) {
    const res = await fetch(target, {
      method: "POST",
      headers: generated.headers,
      body: generated.rawBody,
      redirect: "manual",
    });
    process.stdout.write(
      `[delivery ${n}/${attempts}] POST ${target} (${generated.provider}:${generated.eventType}) -> HTTP ${res.status}\n`,
    );
  }
}

function parseStrictNonNegativeInt(raw: string | undefined, flag: string): number {
  if (raw === undefined || !/^\d+$/.test(raw)) {
    console.error(`Invalid value for ${flag}: expected a non-negative integer, received '${raw ?? ""}'.`);
    process.exit(1);
  }
  return Number.parseInt(raw, 10);
}

function parseServerArgs(argv: string[]) {
  let port = 4010;
  let host = "127.0.0.1";
  let rateLimitPerMinute = 1000;
  let quiet = false;
  let noBanner = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") help = true;
    else if (arg === "-q" || arg === "--quiet") quiet = true;
    else if (arg === "--no-banner") noBanner = true;
    else if (arg === "-p" || arg === "--port") {
      const val = parseStrictNonNegativeInt(argv[++i], arg);
      if (val < 0 || val > 65535) {
        console.error(`Invalid value for ${arg}: port must be between 0 and 65535 (received ${val}).`);
        process.exit(1);
      }
      port = val;
    } else if (arg === "--host") {
      const val = argv[++i];
      if (!val) {
        console.error("Missing value for --host.");
        process.exit(1);
      }
      host = val;
    } else if (arg === "--rate-limit") {
      const val = parseStrictNonNegativeInt(argv[++i], arg);
      if (val < 1) {
        console.error(`Invalid value for ${arg}: rate limit must be a positive integer (received ${val}).`);
        process.exit(1);
      }
      rateLimitPerMinute = val;
    }
  }
  return { port, host, rateLimitPerMinute, quiet, noBanner, help };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "webhook") {
    await runWebhookSubcommand(argv.slice(1));
    return;
  }

  const opts = parseServerArgs(argv);
  if (opts.help) {
    process.stdout.write(
      `TravelKit Mock CLI — Local contract-shaped travel API sandboxes & signed webhook simulator\n` +
        `Unofficial independent developer sandboxes — not affiliated with or endorsed by any listed provider.\n\n` +
        `Usage:\n` +
        `  travelkit-mock [--port 4010] [--host 127.0.0.1] [--rate-limit 1000] [--quiet]\n` +
        `  travelkit-mock webhook --provider duffel --event order.airline_initiated_change_detected [--target http://127.0.0.1:3000/webhooks] [--secret whsec_tk_demo] [--resource-id <id>] [--duplicate]\n\n` +
        `Server Options:\n` +
        `  -p, --port <port>       Port to listen on (default: 4010; use 0 for an ephemeral port)\n` +
        `  --host <host>           Host interface to bind (default: 127.0.0.1)\n` +
        `  --rate-limit <n>        Max requests/minute per session or credential (default: 1000)\n` +
        `  -q, --quiet             Suppress per-request access logs\n` +
        `  --no-banner             Suppress startup banner/disclaimer (also CI_QUIET=1 or TRAVELKIT_MOCK_QUIET=1)\n` +
        `  -h, --help              Show this help message\n\n` +
        `Webhook Options:\n` +
        `  --provider <id>         Provider (${WEBHOOK_PROVIDERS.join(", ")})\n` +
        `  --event <type>          Webhook event type (defaults to first supported event for provider)\n` +
        `  --target <url>          Localhost URL to POST to (omit to print signed JSON payload to stdout)\n` +
        `  --secret <secret>       Signing secret (default: whsec_tk_demo)\n` +
        `  --resource-id <id>      Override synthetic booking/order resource ID in the event payload\n` +
        `  --duplicate             Deliver the identical signed event twice to test idempotency\n`,
    );
    return;
  }

  const running = await startMockServer(opts);
  const suppressBanner =
    opts.noBanner ||
    process.env.CI_QUIET === "1" ||
    process.env.TRAVELKIT_MOCK_QUIET === "1";
  process.stdout.write(`\nTravelKit Mock Server listening at ${running.url}\n`);
  if (!suppressBanner) {
    process.stdout.write(
      `Disclaimer: Independent contract-shaped mock server — not affiliated with any listed provider.\n`,
  );
  process.stdout.write(`Mounted contract-shaped providers (${ALL_PROVIDER_IDS.length}):\n`);
  for (const p of ALL_PROVIDER_IDS) {
    process.stdout.write(`  - ${running.url}/${p}\n`);
  }
  process.stdout.write(`Signed Webhooks: ${running.url}/_webhooks/events\n`);
  process.stdout.write(`Health check:    ${running.url}/health\n`);
  process.stdout.write(
    `Docs: https://travelkit.dev/mock · Repo: https://github.com/travelkitdev/mock\n\n`,
    );
  }

  const shutdown = () => {
    void running.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
