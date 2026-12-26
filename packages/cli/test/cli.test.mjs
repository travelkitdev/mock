import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createUnifiedMockHandler } from "@travelkit/mock-adapters";
import { formatHostForUrl, startMockServer } from "../dist/server.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("CLI unified handler serves all 13 contract-shaped providers and health endpoint", async () => {
  const handler = createUnifiedMockHandler({ baseOrigin: "http://127.0.0.1:4010" });

  const health = await handler(new Request("http://127.0.0.1:4010/health"));
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.status, "ok");
  assert.equal(body.providers.length, 13);
  assert.equal(body.webhooks, true);

  const index = await handler(new Request("http://127.0.0.1:4010/"));
  assert.equal(index.status, 200);
  const idx = await index.json();
  assert.equal(idx.providers[0].baseUrl, "http://127.0.0.1:4010/expedia-rapid");
});

test("startMockServer with port 0 resolves real ephemeral port in baseOrigin", async () => {
  const running = await startMockServer({ port: 0, quiet: true });
  try {
    assert.ok(running.port > 0, "ephemeral port must be > 0");
    assert.equal(running.url, `http://127.0.0.1:${running.port}`);

    let idx;
    try {
      const res = await fetch(`${running.url}/`);
      assert.equal(res.status, 200);
      idx = await res.json();
    } catch (err) {
      const code = err?.cause?.code ?? err?.code;
      if (code !== "EPERM" && code !== "EACCES") throw err;
      // Fallback for sandboxed environments that allow bind() but block loopback connect():
      // dispatch directly through the bound http.Server request listener.
      const { EventEmitter } = await import("node:events");
      const req = Object.assign(new EventEmitter(), { method: "GET", url: "/", headers: {} });
      let status = 0;
      const chunks = [];
      await new Promise((resolve) => {
        const res = {
          headersSent: false,
          writeHead(codeNum) {
            status = codeNum;
            this.headersSent = true;
          },
          end(chunk) {
            if (chunk) chunks.push(Buffer.from(chunk));
            resolve();
          },
        };
        running.server.emit("request", req, res);
      });
      assert.equal(status, 200);
      idx = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    }

    assert.equal(idx.providers[0].baseUrl, `${running.url}/expedia-rapid`);
    assert.doesNotMatch(idx.providers[0].baseUrl, /:0\//);
  } finally {
    await running.close();
  }
});

test("formatHostForUrl wraps IPv6 hosts in brackets and startMockServer supports ::1", async () => {
  assert.equal(formatHostForUrl("127.0.0.1"), "127.0.0.1");
  assert.equal(formatHostForUrl("localhost"), "localhost");
  assert.equal(formatHostForUrl("::1"), "[::1]");
  assert.equal(formatHostForUrl("[::1]"), "[::1]");

  let running;
  try {
    running = await startMockServer({ host: "::1", port: 0, quiet: true });
  } catch (err) {
    if (err?.code === "EAFNOSUPPORT" || err?.code === "EADDRNOTAVAIL") {
      return;
    }
    throw err;
  }
  try {
    assert.equal(running.url, `http://[::1]:${running.port}`);
    // Verify URL parsing works cleanly with bracketed IPv6 host
    const parsed = new URL("/health", running.url);
    assert.equal(parsed.hostname, "[::1]");
  } finally {
    await running.close();
  }
});

test("startMockServer enforces streaming byte body limit and returns 413 on oversized bodies", async () => {
  const running = await startMockServer({ port: 0, quiet: true, maxBodyBytes: 64 });
  try {
    // 1. Oversized Content-Length header rejected immediately with 413
    const dispatchRaw = async (headers, chunksToEmit) => {
      let destroyed = false;
      const req = Object.assign(new EventEmitter(), {
        method: "POST",
        url: "/_webhooks/preview",
        headers,
        resume() {},
        destroy() {
          destroyed = true;
        },
        async *[Symbol.asyncIterator]() {
          for (const chunk of chunksToEmit) {
            yield chunk;
            if (destroyed) break;
          }
        },
      });
      let status = 0;
      const out = [];
      await new Promise((resolve) => {
        const res = {
          headersSent: false,
          writeHead(codeNum) {
            status = codeNum;
            this.headersSent = true;
          },
          end(chunk) {
            if (chunk) out.push(Buffer.from(chunk));
            resolve();
          },
        };
        running.server.emit("request", req, res);
      });
      return { status, body: JSON.parse(Buffer.concat(out).toString("utf8")), destroyed };
    };

    const clRes = await dispatchRaw({ "content-length": "999999" }, []);
    assert.equal(clRes.status, 413);
    assert.equal(clRes.body.type, "payload_too_large");

    // 2. Chunked stream without Content-Length exceeding byte cap aborts & returns 413
    const chunkRes = await dispatchRaw({}, [
      Buffer.from("€".repeat(15), "utf8"), // 45 bytes
      Buffer.from("€".repeat(15), "utf8"), // +45 = 90 bytes > 64
      Buffer.from("should-not-matter", "utf8"),
    ]);
    assert.equal(chunkRes.status, 413);
    assert.equal(chunkRes.body.type, "payload_too_large");
    assert.equal(chunkRes.destroyed, true);
  } finally {
    await running.close();
  }
});

test("CLI webhook subcommand rejects unknown --provider with non-zero exit code", async () => {
  const cliPath = path.resolve(__dirname, "../dist/cli.js");
  await assert.rejects(
    () => execFileAsync(process.execPath, [cliPath, "webhook", "--provider", "unknown-provider"]),
    (err) => {
      assert.notEqual(err.code, 0);
      assert.match(err.stderr, /Unsupported webhook provider/i);
      return true;
    },
  );
});

test("CLI --help documents --rate-limit flag with default 1000 and non-affiliation notice", async () => {
  const cliPath = path.resolve(__dirname, "../dist/cli.js");
  const { stdout } = await execFileAsync(process.execPath, [cliPath, "--help"]);
  assert.match(stdout, /--rate-limit/);
  assert.match(stdout, /1000/);
  assert.match(stdout, /not affiliated with or endorsed by any listed provider/i);
});

test("CLI webhook subcommand defaults --event per provider and rejects unsupported --event", async () => {
  const cliPath = path.resolve(__dirname, "../dist/cli.js");

  // Passing --provider without --event picks that provider's first supported event
  const { stdout } = await execFileAsync(process.execPath, [
    cliPath,
    "webhook",
    "--provider",
    "expedia-rapid",
  ]);
  const generated = JSON.parse(stdout);
  assert.equal(generated.provider, "expedia-rapid");
  assert.equal(generated.eventType, "itinerary.hotel.cancel");

  // Passing an unknown --event exits non-zero and lists valid events for the provider
  await assert.rejects(
    () =>
      execFileAsync(process.execPath, [
        cliPath,
        "webhook",
        "--provider",
        "duffel",
        "--event",
        "bogus.event",
      ]),
    (err) => {
      assert.notEqual(err.code, 0);
      assert.match(err.stderr, /Unsupported webhook event 'bogus\.event'/i);
      assert.match(err.stderr, /order\.airline_initiated_change_detected/);
      assert.match(err.stderr, /order\.cancelled/);
      return true;
    },
  );

  // Passing another provider's event exits non-zero and lists valid events for the chosen provider
  await assert.rejects(
    () =>
      execFileAsync(process.execPath, [
        cliPath,
        "webhook",
        "--provider",
        "expedia-rapid",
        "--event",
        "order.cancelled",
      ]),
    (err) => {
      assert.notEqual(err.code, 0);
      assert.match(err.stderr, /Unsupported webhook event 'order\.cancelled'/i);
      assert.match(err.stderr, /itinerary\.hotel\.cancel/);
      assert.match(err.stderr, /itinerary\.hotel\.modify/);
      return true;
    },
  );
});

test("CLI startup prints non-affiliation disclaimer banner", async () => {
  const cliPath = path.resolve(__dirname, "../dist/cli.js");
  const child = spawn(process.execPath, [cliPath, "--port", "0", "--quiet"], {
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Timed out waiting for CLI banner.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      }, 10_000);

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
        if (stdout.includes("Health check:")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`CLI exited early with code ${code}.\nstdout:\n${stdout}\nstderr:\n${stderr}`));
      });
    });

    assert.match(
      stdout,
      /Disclaimer: Independent contract-shaped mock server — not affiliated with any listed provider\./,
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3_000))]);
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
  }
});

test("CLI --help documents --resource-id and rejects invalid --port or --rate-limit values", async () => {
  const cliPath = path.resolve(__dirname, "../dist/cli.js");

  const { stdout } = await execFileAsync(process.execPath, [cliPath, "--help"]);
  assert.match(stdout, /--resource-id/);
  assert.match(stdout, /Unofficial independent developer sandboxes/i);

  for (const badArgs of [
    ["--port", "abc"],
    ["--port", "70000"],
    ["--port", "-1"],
    ["--rate-limit", "0"],
    ["--rate-limit", "nope"],
  ]) {
    await assert.rejects(
      () => execFileAsync(process.execPath, [cliPath, ...badArgs]),
      (err) => {
        assert.notEqual(err.code, 0);
        assert.match(err.stderr, /Invalid value for/i);
        return true;
      },
    );
  }
});

async function startupOutput(args, env = {}) {
  const child = spawn(
    process.execPath,
    [path.join(__dirname, "../dist/cli.js"), "--port", "0", "--quiet", ...args],
    { env: { ...process.env, ...env } },
  );
  let out = "";
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out: ${out}`)), 5000);
      child.stdout.on("data", (chunk) => {
        out += chunk;
        if (out.includes("TravelKit Mock Server listening at")) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.on("error", reject);
    });
    // Give any banner lines a chance to flush after the listening line.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return out;
  } finally {
    child.kill("SIGTERM");
  }
}

test("--help documents --no-banner", async () => {
  const { stdout } = await execFileAsync(
    process.execPath,
    [path.join(__dirname, "../dist/cli.js"), "--help"],
  );
  assert.match(stdout, /--no-banner/);
  assert.match(stdout, /CI_QUIET=1/);
});

test("startup banner prints by default", async () => {
  const out = await startupOutput([]);
  assert.match(out, /Disclaimer:/);
});

test("--no-banner suppresses the startup banner", async () => {
  const out = await startupOutput(["--no-banner"]);
  assert.match(out, /TravelKit Mock Server listening at/);
  assert.doesNotMatch(out, /Disclaimer:/);
});

test("CI_QUIET=1 suppresses the startup banner", async () => {
  const out = await startupOutput([], { CI_QUIET: "1" });
  assert.doesNotMatch(out, /Disclaimer:/);
});

test("TRAVELKIT_MOCK_QUIET=1 suppresses the startup banner", async () => {
  const out = await startupOutput([], { TRAVELKIT_MOCK_QUIET: "1" });
  assert.doesNotMatch(out, /Disclaimer:/);
});

test("v0.2.3 #9 CLI virtual clock updates OCTO, RateHawk, and Duffel reservations when X-TravelKit-Session header is absent", async () => {
  const running = await startMockServer({ port: 0, quiet: true });

  const dispatchServer = async (method, reqPath, headers = {}, bodyStr = undefined) => {
    try {
      const res = await fetch(`${running.url}${reqPath}`, {
        method,
        headers,
        body: bodyStr,
      });
      return { status: res.status, json: await res.json() };
    } catch (err) {
      const code = err?.cause?.code ?? err?.code;
      if (code !== "EPERM" && code !== "EACCES") throw err;
      // Fallback for sandboxes blocking loopback connect(): invoke the live CLI server listener directly.
      const lowerHeaders = {};
      for (const [k, v] of Object.entries(headers)) lowerHeaders[k.toLowerCase()] = v;
      const bodyBuf = bodyStr !== undefined ? Buffer.from(bodyStr, "utf8") : null;
      const req = Object.assign(new EventEmitter(), {
        method,
        url: reqPath,
        headers: lowerHeaders,
        resume() {},
        destroy() {},
        async *[Symbol.asyncIterator]() {
          if (bodyBuf) yield bodyBuf;
        },
      });
      let status = 0;
      const chunks = [];
      await new Promise((resolve) => {
        const res = {
          headersSent: false,
          writeHead(codeNum) {
            status = codeNum;
            this.headersSent = true;
          },
          end(chunk) {
            if (chunk) chunks.push(Buffer.from(chunk));
            resolve();
          },
        };
        running.server.emit("request", req, res);
      });
      return { status, json: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
    }
  };

  try {
    const futureDate = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const checkoutDate = new Date(Date.now() + 32 * 86_400_000).toISOString().slice(0, 10);

    // 1. Create OCTO ON_HOLD booking WITHOUT X-TravelKit-Session
    const octoHeaders = {
      Authorization: "Bearer tk_octo_demo_token",
      "Content-Type": "application/json",
    };
    const octoAvail = await dispatchServer(
      "POST",
      "/octo/availability",
      octoHeaders,
      JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: futureDate,
      }),
    );
    assert.equal(octoAvail.status, 200);
    const octoHold = await dispatchServer(
      "POST",
      "/octo/bookings",
      octoHeaders,
      JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: octoAvail.json[0].id,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    );
    assert.equal(octoHold.status, 200);
    assert.equal(octoHold.json.status, "ON_HOLD");
    const octoUuid = octoHold.json.uuid;

    // 2. Create RateHawk booking form (15-min hold) WITHOUT X-TravelKit-Session
    const rhHeaders = {
      Authorization: `Basic ${btoa("tk_etg_key_id:tk_etg_demo_secret")}`,
      "Content-Type": "application/json",
    };
    const rhSerp = await dispatchServer(
      "POST",
      "/ratehawk/search/serp/region",
      rhHeaders,
      JSON.stringify({ checkin: futureDate, checkout: checkoutDate, region_id: 2395, currency: "EUR" }),
    );
    const rhPb = await dispatchServer(
      "POST",
      "/ratehawk/hotel/prebook",
      rhHeaders,
      JSON.stringify({ hash: rhSerp.json.data.hotels[0].rates[0].book_hash }),
    );
    const rhForm = await dispatchServer(
      "POST",
      "/ratehawk/hotel/order/booking/form",
      rhHeaders,
      JSON.stringify({
        partner_order_id: "cli-vclock-rh-1",
        book_hash: rhPb.json.data.hotels[0].rates[0].book_hash,
      }),
    );
    assert.equal(rhForm.status, 200);
    const rhPayment = rhForm.json.data.payment_types[0];

    // 3. Create Duffel hold order (24h expiry) WITHOUT X-TravelKit-Session
    const dfHeaders = {
      Authorization: "Bearer duffel_test_tk_demo",
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
    };
    const dfOrq = await dispatchServer(
      "POST",
      "/duffel/air/offer_requests",
      dfHeaders,
      JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: futureDate }],
          passengers: [{ type: "adult" }],
        },
      }),
    );
    const dfOffer = dfOrq.json.data.offers[0];
    const dfHold = await dispatchServer(
      "POST",
      "/duffel/air/orders",
      dfHeaders,
      JSON.stringify({
        data: {
          type: "hold",
          selected_offers: [dfOffer.id],
          passengers: [
            { id: dfOffer.passengers[0].id, given_name: "Ada", family_name: "Lovelace", born_on: "1990-05-10" },
          ],
        },
      }),
    );
    assert.equal(dfHold.status, 201);
    const dfOrderId = dfHold.json.data.id;
    assert.equal(dfHold.json.data.cancelled_at, null);

    // 4. Advance virtual clock by 30 minutes WITHOUT X-TravelKit-Session -> OCTO & RateHawk expire immediately!
    const adv30m = await dispatchServer(
      "POST",
      "/_control/advance-time",
      { "Content-Type": "application/json" },
      JSON.stringify({ seconds: 1800 }),
    );
    assert.equal(adv30m.status, 200);
    assert.equal(adv30m.json.flushedExpirations, 2, "Expected both OCTO hold and RateHawk form to expire");

    const octoAfter = await dispatchServer("GET", `/octo/bookings/${octoUuid}`, octoHeaders);
    assert.equal(octoAfter.status, 200);
    assert.equal(octoAfter.json.status, "EXPIRED");

    const octoConfirmAfter = await dispatchServer(
      "POST",
      `/octo/bookings/${octoUuid}/confirm`,
      octoHeaders,
      JSON.stringify({ contact: { fullName: "Ada", emailAddress: "ada@example.com" } }),
    );
    assert.equal(octoConfirmAfter.status, 409);
    assert.equal(octoConfirmAfter.json.error, "BOOKING_EXPIRED");

    const rhFinishAfter = await dispatchServer(
      "POST",
      "/ratehawk/hotel/order/booking/finish",
      rhHeaders,
      JSON.stringify({
        partner: { partner_order_id: "cli-vclock-rh-1" },
        payment_type: rhPayment,
        user: { email: "ada@example.com" },
      }),
    );
    assert.equal(rhFinishAfter.status, 410);
    assert.equal(rhFinishAfter.json.error, "order_expired");

    // 5. Advance virtual clock another 25 hours WITHOUT X-TravelKit-Session -> Duffel hold order cancels!
    const adv25h = await dispatchServer(
      "POST",
      "/_control/advance-time",
      { "Content-Type": "application/json" },
      JSON.stringify({ seconds: 90000 }),
    );
    assert.equal(adv25h.status, 200);
    assert.equal(adv25h.json.flushedExpirations, 1, "Expected Duffel hold order to expire");

    const dfAfter = await dispatchServer("GET", `/duffel/air/orders/${dfOrderId}`, dfHeaders);
    assert.equal(dfAfter.status, 200);
    assert.notEqual(dfAfter.json.data.cancelled_at, null);
    assert.equal(dfAfter.json.data.payment_status.awaiting_payment, false);

    // 6. Control webhooks log (without X-TravelKit-Session) recorded all three expiry events
    const wh = await dispatchServer("GET", "/_control/webhooks");
    assert.equal(wh.status, 200);
    assert.ok(wh.json.events.some((e) => e.provider === "octo" && e.eventType === "booking.expired" && e.resourceId === octoUuid));
    assert.ok(wh.json.events.some((e) => e.provider === "ratehawk" && e.eventType === "order.expired" && e.resourceId === "cli-vclock-rh-1"));
    assert.ok(wh.json.events.some((e) => e.provider === "duffel" && e.eventType === "order.cancelled" && e.resourceId === dfOrderId));
  } finally {
    await running.close();
  }
});
