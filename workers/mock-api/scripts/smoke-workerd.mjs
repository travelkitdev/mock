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
        "Sec-Fetch-Site": "same-origin",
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

    // Issue #1: Cross-origin browser request with Origin header keeps stable session (201 -> 200, not 404)
    // and echoes Access-Control-Allow-Origin + Access-Control-Allow-Credentials: true.
    const browserOrigin = "https://travelkit.dev";
    const duffelOriginHeaders = {
      Authorization: "Bearer duffel_test_tk_demo",
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
      Origin: browserOrigin,
      "Sec-Fetch-Site": "same-site",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      "CF-Connecting-IP": "203.0.113.55",
    };
    const dfSearchRes = await fetch(`${baseUrl}/duffel/air/offer_requests`, {
      method: "POST",
      headers: duffelOriginHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: checkin }],
          passengers: [{ type: "adult" }],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (dfSearchRes.status !== 201) {
      throw new Error(`Expected 201 from Origin Duffel search, got ${dfSearchRes.status}: ${await dfSearchRes.text()}`);
    }
    if (
      dfSearchRes.headers.get("Access-Control-Allow-Origin") !== browserOrigin ||
      dfSearchRes.headers.get("Access-Control-Allow-Credentials") !== "true"
    ) {
      throw new Error(
        `Expected credentialed CORS headers for Origin=${browserOrigin}, got ACAO=${dfSearchRes.headers.get("Access-Control-Allow-Origin")} ACAC=${dfSearchRes.headers.get("Access-Control-Allow-Credentials")}`,
      );
    }
    const dfSearchBody = await dfSearchRes.json();
    const dfOffer = dfSearchBody?.data?.offers?.[1];
    if (!dfOffer?.id) {
      throw new Error(`Missing offer in Duffel search response: ${JSON.stringify(dfSearchBody)}`);
    }
    const dfReadRes = await fetch(`${baseUrl}/duffel/air/offers/${dfOffer.id}`, {
      headers: duffelOriginHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (dfReadRes.status !== 200) {
      throw new Error(`Expected 200 reading Duffel offer with Origin header (not 404), got ${dfReadRes.status}: ${await dfReadRes.text()}`);
    }

    // v0.2.3 Mock-1: Different Origin from the same IP must NOT see the first Origin's offer (404)
    const otherOriginRead = await fetch(`${baseUrl}/duffel/air/offers/${dfOffer.id}`, {
      headers: { ...duffelOriginHeaders, Origin: "https://other-site.example" },
      signal: AbortSignal.timeout(10_000),
    });
    if (otherOriginRead.status !== 404) {
      throw new Error(`Expected 404 for different Origin sharing same IP, got ${otherOriginRead.status}`);
    }

    // v0.2.3 Mock-2: Cookieless non-Origin client with Mozilla/5.0 UA keeps stable HMAC-IP session (201 -> 200)
    const mozillaNoOriginHeaders = {
      Authorization: "Bearer duffel_test_tk_demo",
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
      "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      "CF-Connecting-IP": "203.0.113.56",
    };
    const mozSearch = await fetch(`${baseUrl}/duffel/air/offer_requests`, {
      method: "POST",
      headers: mozillaNoOriginHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: checkin }],
          passengers: [{ type: "adult" }],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (mozSearch.status !== 201) {
      throw new Error(`Expected 201 for non-Origin Mozilla/5.0 search, got ${mozSearch.status}`);
    }
    const mozOfferId = (await mozSearch.json())?.data?.offers?.[0]?.id;
    const mozRead = await fetch(`${baseUrl}/duffel/air/offers/${mozOfferId}`, {
      headers: mozillaNoOriginHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (mozRead.status !== 200) {
      throw new Error(`Expected 200 for non-Origin Mozilla/5.0 cookieless read, got ${mozRead.status}`);
    }

    // Issue #3: 4 parallel Duffel orders with identical Idempotency-Key in real workerd DO -> 1 unique order ID,
    // and 2 parallel cancellation confirms -> 1x 200 + 1x 409 (no double refund).
    const dfOrderHeaders = {
      Authorization: "Bearer duffel_test_tk_demo",
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
      "X-TravelKit-Session": "workerd-duffel-atomic",
    };
    const dfOrq2 = await (
      await fetch(`${baseUrl}/duffel/air/offer_requests`, {
        method: "POST",
        headers: dfOrderHeaders,
        body: JSON.stringify({
          data: {
            slices: [{ origin: "IST", destination: "LHR", departure_date: checkin }],
            passengers: [{ type: "adult" }],
          },
        }),
        signal: AbortSignal.timeout(10_000),
      })
    ).json();
    const offer2 = dfOrq2.data.offers[1];
    const orderPayload = JSON.stringify({
      data: {
        type: "instant",
        selected_offers: [offer2.id],
        passengers: [
          {
            id: offer2.passengers[0].id,
            given_name: "Ada",
            family_name: "Lovelace",
            born_on: "1990-05-10",
          },
        ],
        payments: [{ type: "balance", amount: offer2.total_amount, currency: offer2.total_currency }],
      },
    });
    const parallelOrderResponses = await Promise.all(
      Array.from({ length: 4 }, () =>
        fetch(`${baseUrl}/duffel/air/orders`, {
          method: "POST",
          headers: { ...dfOrderHeaders, "Idempotency-Key": "workerd-4x-idem" },
          body: orderPayload,
          signal: AbortSignal.timeout(10_000),
        }),
      ),
    );
    for (const r of parallelOrderResponses) {
      if (r.status !== 201) {
        throw new Error(`Expected 201 from parallel Duffel order in workerd, got ${r.status}: ${await r.text()}`);
      }
    }
    const parallelOrderBodies = await Promise.all(parallelOrderResponses.map((r) => r.json()));
    const uniqueOrderIds = new Set(parallelOrderBodies.map((b) => b.data.id));
    if (uniqueOrderIds.size !== 1) {
      throw new Error(`Expected 1 unique Duffel order ID across 4 parallel requests in workerd, got ${uniqueOrderIds.size}: ${JSON.stringify([...uniqueOrderIds])}`);
    }
    const workerdOrderId = parallelOrderBodies[0].data.id;

    const [cxlA, cxlB] = await Promise.all([
      fetch(`${baseUrl}/duffel/air/order_cancellations`, {
        method: "POST",
        headers: dfOrderHeaders,
        body: JSON.stringify({ data: { order_id: workerdOrderId } }),
        signal: AbortSignal.timeout(10_000),
      }).then((r) => r.json()),
      fetch(`${baseUrl}/duffel/air/order_cancellations`, {
        method: "POST",
        headers: dfOrderHeaders,
        body: JSON.stringify({ data: { order_id: workerdOrderId } }),
        signal: AbortSignal.timeout(10_000),
      }).then((r) => r.json()),
    ]);
    const parallelCancelConfirms = await Promise.all([
      fetch(`${baseUrl}/duffel/air/order_cancellations/${cxlA.data.id}/actions/confirm`, {
        method: "POST",
        headers: dfOrderHeaders,
        signal: AbortSignal.timeout(10_000),
      }),
      fetch(`${baseUrl}/duffel/air/order_cancellations/${cxlB.data.id}/actions/confirm`, {
        method: "POST",
        headers: dfOrderHeaders,
        signal: AbortSignal.timeout(10_000),
      }),
    ]);
    const okCancels = parallelCancelConfirms.filter((r) => r.status === 200).length;
    const conflictCancels = parallelCancelConfirms.filter((r) => r.status === 409).length;
    if (okCancels !== 1 || conflictCancels !== 1) {
      throw new Error(`Expected 1x 200 and 1x 409 for parallel Duffel cancels in workerd, got 200=${okCancels}, 409=${conflictCancels}`);
    }

    // Issue #4: 10 parallel OCTO bookings in real workerd DO -> all 10 webhook events recorded!
    const octoWhHeaders = {
      Authorization: "Bearer tk_octo_demo_token",
      "Content-Type": "application/json",
      "X-TravelKit-Session": "workerd-10-webhooks",
    };
    const octoAvailRes = await fetch(`${baseUrl}/octo/availability`, {
      method: "POST",
      headers: octoWhHeaders,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: checkin,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (octoAvailRes.status !== 200) {
      throw new Error(`Expected 200 from OCTO availability in workerd, got ${octoAvailRes.status}: ${await octoAvailRes.text()}`);
    }
    const octoAvailSlots = await octoAvailRes.json();

    const tenOctoRes = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        fetch(`${baseUrl}/octo/bookings`, {
          method: "POST",
          headers: octoWhHeaders,
          body: JSON.stringify({
            productId: "prod_tk_bosphorus_cruise",
            optionId: "opt_standard",
            availabilityId: octoAvailSlots[0].id,
            unitItems: [{ unitId: "unit_adult" }],
            resellerReference: `workerd-wh-${i + 1}`,
          }),
          signal: AbortSignal.timeout(10_000),
        }),
      ),
    );
    for (const r of tenOctoRes) {
      if (r.status !== 200) {
        throw new Error(`Expected 200 from parallel OCTO booking in workerd, got ${r.status}: ${await r.text()}`);
      }
    }
    const workerdWhRes = await fetch(`${baseUrl}/_control/webhooks?provider=octo`, {
      headers: octoWhHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    const workerdWh = await workerdWhRes.json();
    if (workerdWh.count !== 10) {
      throw new Error(`Expected all 10 parallel webhooks recorded in workerd DO, got ${workerdWh.count}`);
    }

    // Item 7 + 26: Batched DO setMany (20-hotel Expedia search), Octo-Capabilities CORS, OCTO multi-day + uuid idempotency
    const octoCorsRes = await fetch(`${baseUrl}/octo/products`, {
      method: "OPTIONS",
      headers: {
        Origin: browserOrigin,
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "Authorization, Octo-Capabilities",
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (
      octoCorsRes.status !== 204 ||
      !(octoCorsRes.headers.get("Access-Control-Allow-Headers") ?? "").includes("Octo-Capabilities")
    ) {
      throw new Error(
        `Expected 204 with Octo-Capabilities in Access-Control-Allow-Headers, got ${octoCorsRes.status}: ${octoCorsRes.headers.get("Access-Control-Allow-Headers")}`,
      );
    }

    const octoRangeHeaders = {
      Authorization: "Bearer tk_octo_demo_token",
      "Octo-Capabilities": "octo/pricing",
      "Content-Type": "application/json",
      "X-TravelKit-Session": "workerd-octo-range-uuid",
    };
    const octoRangeRes = await fetch(`${baseUrl}/octo/availability`, {
      method: "POST",
      headers: octoRangeHeaders,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: checkin,
        localDateEnd: checkout,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const octoRangeSlots = await octoRangeRes.json();
    if (octoRangeRes.status !== 200 || octoRangeSlots.length !== 6) {
      throw new Error(`Expected 6 slots across 3-day OCTO range in workerd, got status=${octoRangeRes.status} count=${octoRangeSlots?.length}`);
    }
    const clientUuid = "550e8400-e29b-41d4-a716-446655440099";
    const uuidPayload = {
      uuid: clientUuid,
      productId: "prod_tk_bosphorus_cruise",
      optionId: "opt_standard",
      availabilityId: octoRangeSlots[5].id,
      unitItems: [{ unitId: "unit_adult" }],
    };
    const octoUuid1 = await fetch(`${baseUrl}/octo/bookings`, {
      method: "POST",
      headers: octoRangeHeaders,
      body: JSON.stringify(uuidPayload),
      signal: AbortSignal.timeout(10_000),
    });
    const octoUuid2 = await fetch(`${baseUrl}/octo/bookings`, {
      method: "POST",
      headers: octoRangeHeaders,
      body: JSON.stringify(uuidPayload),
      signal: AbortSignal.timeout(10_000),
    });
    const octoUuidConflict = await fetch(`${baseUrl}/octo/bookings`, {
      method: "POST",
      headers: octoRangeHeaders,
      body: JSON.stringify({ ...uuidPayload, unitItems: [{ unitId: "unit_adult" }, { unitId: "unit_child" }] }),
      signal: AbortSignal.timeout(10_000),
    });
    const uuidBody1 = await octoUuid1.json();
    const uuidBody2 = await octoUuid2.json();
    if (
      octoUuid1.status !== 200 ||
      octoUuid2.status !== 200 ||
      uuidBody1.uuid !== clientUuid ||
      uuidBody2.supplierReference !== uuidBody1.supplierReference ||
      octoUuidConflict.status !== 409
    ) {
      throw new Error(`OCTO body uuid idempotency failed in workerd: s1=${octoUuid1.status} s2=${octoUuid2.status} conflict=${octoUuidConflict.status}`);
    }

    const expQuery = new URLSearchParams({
      checkin,
      checkout,
      currency: "VND",
      country_code: "US",
      language: "en-US",
      occupancy: "2",
      sales_channel: "website",
      sales_environment: "hotel_only",
    });
    for (let i = 10001; i <= 10020; i++) expQuery.append("property_id", String(i));
    const expHeaders = {
      "X-TravelKit-Auth-Mode": "permissive",
      "X-TravelKit-Session": "workerd-expedia-setmany",
      Accept: "application/json",
    };
    const expAvailRes = await fetch(`${baseUrl}/expedia-rapid/v3/properties/availability?${expQuery}`, {
      headers: expHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (expAvailRes.status !== 200) {
      throw new Error(`Expected 200 from 20-hotel Expedia search in workerd, got ${expAvailRes.status}: ${await expAvailRes.text()}`);
    }
    const expAvail = await expAvailRes.json();
    if (expAvail.length !== 20) {
      throw new Error(`Expected 20 Expedia properties in workerd, got ${expAvail.length}`);
    }
    const lastProp = expAvail[expAvail.length - 1];
    const lastRoom = lastProp.rooms[lastProp.rooms.length - 1];
    const lastRate = lastRoom.rates[lastRoom.rates.length - 1];
    const lastPriceHref = Object.values(lastRate.bed_groups)[0].links.price_check.href;
    const expPcRes = await fetch(`${baseUrl}/expedia-rapid${lastPriceHref}`, {
      headers: expHeaders,
      signal: AbortSignal.timeout(10_000),
    });
    if (expPcRes.status !== 200) {
      throw new Error(`Expected 200 from Expedia price check after setMany in workerd, got ${expPcRes.status}: ${await expPcRes.text()}`);
    }

    process.stdout.write(
      `workerd smoke test passed on ${baseUrl}: /health OK, signed anon cookie (${sessionHeader}) + DO roundtrip + Origin CORS + 4x atomic Duffel orders + parallel cancel guard + 10x parallel webhooks + OCTO CORS/range/uuid + 20-hotel Expedia setMany + stateless IP HMAC (${statelessSessionHeader}) OK.\n`,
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
