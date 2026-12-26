#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKER_DIR = path.resolve(__dirname, "..");
const STARTUP_TIMEOUT_MS = 25_000;
const POLL_INTERVAL_MS = 250;

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Failed to resolve an ephemeral TCP port.")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function resolveWranglerBin() {
  const candidates = [
    path.resolve(WORKER_DIR, "node_modules/.bin/wrangler"),
    path.resolve(WORKER_DIR, "../../node_modules/.bin/wrangler"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return "wrangler";
}

function formatIsoDateUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function terminateProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  const exitPromise = new Promise((resolve) => {
    child.once("exit", resolve);
  });

  const sendSignal = (signal) => {
    try {
      if (process.platform !== "win32" && typeof child.pid === "number") {
        process.kill(-child.pid, signal);
      } else {
        child.kill(signal);
      }
    } catch {
      // Process already exited.
    }
  };

  sendSignal("SIGTERM");
  await Promise.race([exitPromise, sleep(3_000)]);

  if (child.exitCode === null && child.signalCode === null) {
    sendSignal("SIGKILL");
    await Promise.race([exitPromise, sleep(2_000)]);
  }
}

async function main() {
  const distWorkerPath = path.resolve(WORKER_DIR, "dist/worker.js");
  if (!fs.existsSync(distWorkerPath)) {
    throw new Error(
      `Missing built Worker bundle at ${distWorkerPath}. Run 'pnpm build' before 'test:workerd'.`,
    );
  }

  const port = await getFreePort();
  const inspectorPort = await getFreePort();
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), "travelkit-workerd-smoke-"));
  const wranglerBin = resolveWranglerBin();

  let stdoutBuf = "";
  let stderrBuf = "";
  let earlyExit = null;

  const child = spawn(
    wranglerBin,
    [
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(port),
      "--inspector-port",
      String(inspectorPort),
      "--persist-to",
      persistDir,
      "--var",
      "SESSION_HASH_SECRET:workerd-smoke-test-secret",
      "--show-interactive-dev-session=false",
      "--log-level",
      "error",
    ],
    {
      cwd: WORKER_DIR,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        CI: "true",
        WRANGLER_SEND_METRICS: "false",
      },
    },
  );

  child.stdout?.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk) => {
    stderrBuf += chunk.toString("utf8");
  });
  child.once("exit", (code, signal) => {
    earlyExit = { code, signal };
  });
  child.once("error", (err) => {
    earlyExit = { code: -1, signal: null, error: err };
  });

  const formatLogs = () =>
    [
      stdoutBuf.trim() ? `--- wrangler stdout ---\n${stdoutBuf.trim()}` : "",
      stderrBuf.trim() ? `--- wrangler stderr ---\n${stderrBuf.trim()}` : "",
    ]
      .filter(Boolean)
      .join("\n");

  try {
    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    let healthOk = false;
    let lastPollError = "";

    while (Date.now() < deadline) {
      if (earlyExit) {
        const detail = earlyExit.error
          ? earlyExit.error.message
          : `code=${earlyExit.code} signal=${earlyExit.signal}`;
        throw new Error(
          `wrangler dev exited before /health became ready (${detail}).\n${formatLogs()}`,
        );
      }

      try {
        const res = await fetch(`${baseUrl}/health`, {
          signal: AbortSignal.timeout(2_000),
        });
        if (res.status === 200) {
          const health = await res.json();
          if (health?.status === "ok") {
            healthOk = true;
            break;
          }
          lastPollError = `HTTP 200 with unexpected body: ${JSON.stringify(health)}`;
        } else {
          lastPollError = `HTTP ${res.status}: ${await res.text()}`;
        }
      } catch (err) {
        const code = err?.cause?.code ?? err?.code;
        lastPollError = `${err instanceof Error ? err.message : String(err)}${code ? ` (${code})` : ""}`;
      }
      await sleep(POLL_INTERVAL_MS);
    }

    if (!healthOk) {
      const pollNote = lastPollError ? ` Last poll error: ${lastPollError}` : "";
      throw new Error(
        `Timed out after ${STARTUP_TIMEOUT_MS}ms waiting for ${baseUrl}/health to return HTTP 200.${pollNote}\n${formatLogs()}`,
      );
    }

    // Verify dedicated OG PNG and CSP-safe copy helper inside workerd.
    const ogRes = await fetch(`${baseUrl}/og.png`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (ogRes.status !== 200 || !(ogRes.headers.get("Content-Type") ?? "").startsWith("image/png")) {
      throw new Error(
        `Expected HTTP 200 image/png from GET /og.png, got ${ogRes.status} (${ogRes.headers.get("Content-Type")}).`,
      );
    }
    const ogBytes = new Uint8Array(await ogRes.arrayBuffer());
    if (
      ogBytes.length < 8 ||
      ogBytes[0] !== 0x89 ||
      ogBytes[1] !== 0x50 ||
      ogBytes[2] !== 0x4e ||
      ogBytes[3] !== 0x47
    ) {
      throw new Error("GET /og.png did not return valid PNG magic bytes.");
    }

    const copyRes = await fetch(`${baseUrl}/copy.js`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (
      copyRes.status !== 200 ||
      !(copyRes.headers.get("Content-Type") ?? "").startsWith("text/javascript")
    ) {
      throw new Error(
        `Expected HTTP 200 text/javascript from GET /copy.js, got ${copyRes.status} (${copyRes.headers.get("Content-Type")}).`,
      );
    }
    const copyText = await copyRes.text();
    if (!copyText.includes("data-copy")) {
      throw new Error("GET /copy.js did not return expected copy script content.");
    }

    // Exercise IP-session HMAC hashing (getSessionHmacKey) + BookingSessionDO persistence inside real workerd.
    const nowMs = Date.now();
    const checkin = formatIsoDateUtc(nowMs + 14 * 86_400_000);
    const checkout = formatIsoDateUtc(nowMs + 16 * 86_400_000);
    const commonHeaders = {
      Authorization: "Bearer tk_bk_demo_token",
      "X-Affiliate-Id": "123456",
      "CF-Connecting-IP": "203.0.113.10",
      "Content-Type": "application/json",
    };

    const searchRes = await fetch(`${baseUrl}/booking-com/3.1/accommodations/search`, {
      method: "POST",
      headers: {
        ...commonHeaders,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      },
      body: JSON.stringify({
        checkin,
        checkout,
        currency: "EUR",
        guests: { number_of_adults: 2 },
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (searchRes.status !== 200) {
      const bodyText = await searchRes.text();
      throw new Error(
        `Expected HTTP 200 from POST /booking-com/3.1/accommodations/search, got ${searchRes.status}: ${bodyText}\n${formatLogs()}`,
      );
    }

    const sessionHeader = searchRes.headers.get("X-TravelKit-Session") ?? "";
    const setCookieHeader = searchRes.headers.get("Set-Cookie") ?? "";
    const cookiePairMatch = /(?:^|,\s*)(tk_mock_session=[^;,\s]+)/.exec(setCookieHeader);
    const isAnonCookieSession = /^anon-[a-zA-Z0-9-]{8,48}$/.test(sessionHeader);
    if (!isAnonCookieSession || !cookiePairMatch) {
      throw new Error(
        `Expected signed anonymous cookie session (X-TravelKit-Session matching /^anon-.../ + Set-Cookie: tk_mock_session=...), got session='${sessionHeader}', Set-Cookie='${setCookieHeader}'.\n${formatLogs()}`,
      );
    }

    const searchBody = await searchRes.json();
    const blockId = searchBody?.data?.[0]?.products?.[0]?.id;
    if (typeof blockId !== "string" || !blockId) {
      throw new Error(
        `Expected non-empty product block ID from Booking.com search, got: ${JSON.stringify(searchBody)}`,
      );
    }

    // Follow-up request passing the signed anonymous cookie verifies DO read/write roundtrip inside workerd.
    const previewRes = await fetch(`${baseUrl}/booking-com/3.1/orders/preview`, {
      method: "POST",
      headers: {
        ...commonHeaders,
        Cookie: cookiePairMatch[1],
      },
      body: JSON.stringify({
        products: [{ id: blockId }],
      }),
      signal: AbortSignal.timeout(10_000),
    });

    if (previewRes.status !== 200) {
      const bodyText = await previewRes.text();
      throw new Error(
        `Expected HTTP 200 from POST /booking-com/3.1/orders/preview (DO roundtrip), got ${previewRes.status}: ${bodyText}\n${formatLogs()}`,
      );
    }

    const previewSessionHeader = previewRes.headers.get("X-TravelKit-Session") ?? "";
    if (previewSessionHeader !== sessionHeader) {
      throw new Error(
        `Expected stable signed anonymous cookie session header '${sessionHeader}', got '${previewSessionHeader}'.`,
      );
    }

    const previewBody = await previewRes.json();
    if (typeof previewBody?.data?.order_token !== "string" || !previewBody.data.order_token) {
      throw new Error(
        `Expected non-empty order_token from Booking.com preview, got: ${JSON.stringify(previewBody)}`,
      );
    }

    // Also exercise stateless non-cookie client HMAC-IP fallback (getSessionHmacKey) inside real workerd.
    const statelessRes = await fetch(`${baseUrl}/booking-com/3.1/accommodations/search`, {
      method: "POST",
      headers: {
        ...commonHeaders,
        "User-Agent": "curl/8.7.1",
      },
      body: JSON.stringify({
        checkin,
        checkout,
        currency: "EUR",
        guests: { number_of_adults: 2 },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (statelessRes.status !== 200) {
      throw new Error(
        `Expected HTTP 200 for stateless curl fallback, got ${statelessRes.status}: ${await statelessRes.text()}`,
      );
    }
    const statelessSessionHeader = statelessRes.headers.get("X-TravelKit-Session") ?? "";
    if (!/^ip-[a-f0-9]{24}$/.test(statelessSessionHeader)) {
      throw new Error(
        `Expected stateless curl client to fall back to /^ip-[a-f0-9]{24}$/, got '${statelessSessionHeader}'.\n${formatLogs()}`,
      );
    }

    process.stdout.write(
      `workerd smoke test passed on ${baseUrl}: /health OK, signed anon cookie (${sessionHeader}) + DO roundtrip + stateless IP HMAC (${statelessSessionHeader}) OK.\n`,
    );
  } finally {
    await terminateProcessTree(child);
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
