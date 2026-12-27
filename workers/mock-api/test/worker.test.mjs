import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { DUFFEL_DEMO_TOKEN } from "@travelkit/mock-adapters/duffel";
import { createEanAuthHeader } from "@travelkit/mock-adapters/expedia-rapid";
import {
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  createHotelbedsSignature,
} from "@travelkit/mock-adapters/hotelbeds";
import { OCTO_DEMO_TOKEN } from "@travelkit/mock-adapters/octo";
import { InMemorySessionStore } from "@travelkit/mock-core";
import { BookingSessionDO, handleWorkerRequest } from "../dist/worker.js";
import {
  DurableObjectSessionStore,
  MAX_KEYS_PER_SESSION,
  MAX_STORAGE_VALUE_BYTES,
} from "../dist/session-do.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

test("Worker root index, health check, CORS preflight, and 404", async () => {
  const rIndex = await handleWorkerRequest(new Request("https://mock.travelkit.dev/"));
  assert.equal(rIndex.status, 200);
  const indexBody = await rIndex.json();
  assert.equal(indexBody.domain, "mock.travelkit.dev");
  assert.equal(indexBody.providers[0].id, "expedia-rapid");

  const rHealth = await handleWorkerRequest(new Request("https://mock.travelkit.dev/health"));
  assert.equal(rHealth.status, 200);
  assert.equal((await rHealth.json()).status, "ok");

  const rCors = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/expedia-rapid/v3/properties/availability", {
      method: "OPTIONS",
    }),
  );
  assert.equal(rCors.status, 204);
  assert.equal(rCors.headers.get("Access-Control-Allow-Origin"), "*");
  assert.match(rCors.headers.get("Access-Control-Allow-Headers") ?? "", /X-TravelKit-Source/);
  assert.match(rCors.headers.get("Access-Control-Expose-Headers") ?? "", /Rate-Limit-Remaining/);

  const r404 = await handleWorkerRequest(new Request("https://mock.travelkit.dev/unknown-provider"));
  assert.equal(r404.status, 404);
});

test("Worker supports BOTH /expedia-rapid/v3/... AND root HATEOAS new URL(href, BASE_URL) resolution", async () => {
  const store = new InMemorySessionStore();
  const auth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", FIXED_TS_SEC);
  const headers = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "198.51.100.7",
  };

  // Call via /expedia-rapid prefix
  const availRes = await handleWorkerRequest(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10007&sales_channel=website&sales_environment=hotel_only",
      { headers },
    ),
    {},
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(availRes.status, 200);
  const avail = await availRes.json();
  const priceCheckHref = Object.values(avail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;

  // Simulate client using `new URL(href, "https://mock.travelkit.dev/expedia-rapid")`
  // which resolves leading-slash href to `https://mock.travelkit.dev/v3/...`!
  const resolvedViaUrlApi = new URL(priceCheckHref, "https://mock.travelkit.dev/expedia-rapid");
  assert.equal(resolvedViaUrlApi.pathname.startsWith("/v3/properties/"), true);

  const pcRes = await handleWorkerRequest(
    new Request(resolvedViaUrlApi.toString(), { headers }),
    {},
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(pcRes.status, 200);
  assert.equal((await pcRes.json()).status, "matched");
});

test("Worker mounts Duffel v2 (/duffel/air/...) and Hotelbeds 1.0 (/hotelbeds/hotel-api/1.0/...)", async () => {
  const store = new InMemorySessionStore();

  // Duffel v2
  const dfRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    {},
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(dfRes.status, 201);
  assert.equal(dfRes.headers.get("X-TravelKit-Provider"), "duffel");

  // Hotelbeds 1.0
  const hbSig = await createHotelbedsSignature(
    HOTELBEDS_DEMO_API_KEY,
    HOTELBEDS_DEMO_SECRET,
    FIXED_TS_SEC,
  );
  const hbRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers: {
        "Api-key": HOTELBEDS_DEMO_API_KEY,
        "X-Signature": hbSig,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2, children: 0 }],
        hotels: { hotel: [10001] },
      }),
    }),
    {},
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(hbRes.status, 200);
  assert.equal(hbRes.headers.get("X-TravelKit-Provider"), "hotelbeds");
});

test("Worker validates X-TravelKit-Session format and bounds distinct sessions per IP", async () => {
  const invalidRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: {
        "CF-Connecting-IP": "198.51.100.42",
        "X-TravelKit-Session": "bad session/with spaces!",
      },
    }),
    {},
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(invalidRes.status, 400);
  assert.equal((await invalidRes.json()).type, "invalid_session_id");

  const ip = "198.51.100.99";
  for (let i = 1; i <= 20; i++) {
    const ok = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/health", {
        headers: {
          "CF-Connecting-IP": ip,
          "X-TravelKit-Session": `sess-${i}`,
        },
      }),
      {},
      { now: () => FIXED_NOW_MS },
    );
    assert.equal(ok.status, 200);
  }

  // Reusing an existing session remains allowed
  const reuse = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: {
        "CF-Connecting-IP": ip,
        "X-TravelKit-Session": "sess-1",
      },
    }),
    {},
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(reuse.status, 200);

  // 21st distinct session in same 60s window is rejected with 429
  const overflow = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: {
        "CF-Connecting-IP": ip,
        "X-TravelKit-Session": "sess-21",
      },
    }),
    {},
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(overflow.status, 429);
  assert.equal((await overflow.json()).type, "session_limit_exceeded");
});

test("Worker enforces Cloudflare MOCK_IP_LIMITER binding and includes non-affiliation disclaimer in /llms.txt and /index.json", async () => {
  const denied = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: { "CF-Connecting-IP": "198.51.100.77" },
    }),
    {
      MOCK_IP_LIMITER: {
        async limit() {
          return { success: false };
        },
      },
    },
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(denied.status, 429);
  assert.equal((await denied.json()).type, "rate_limit_exceeded");

  const llmsRes = await handleWorkerRequest(new Request("https://mock.travelkit.dev/llms.txt"));
  assert.equal(llmsRes.status, 200);
  const llmsText = await llmsRes.text();
  assert.match(llmsText, /not affiliated with/i);

  const idxRes = await handleWorkerRequest(new Request("https://mock.travelkit.dev/index.json"));
  assert.equal(idxRes.status, 200);
  const idxBody = await idxRes.json();
  assert.match(idxBody.disclaimer, /not affiliated with/i);
  assert.equal(idxBody.providers.every((p) => p.tier === "contract-shaped"), true);
});

test("Worker HMAC-hashes anonymous IP sessions and isolates them from client-supplied X-TravelKit-Session", async () => {
  const store = new InMemorySessionStore();
  const auth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", FIXED_TS_SEC);
  const baseHeaders = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "203.0.113.5",
  };
  const env = { SESSION_HASH_SECRET: "unit-test-hmac-secret-1" };

  // 1. Client sending reserved 'ip-' prefix is rejected with 400
  const reservedRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: {
        "CF-Connecting-IP": "203.0.113.99",
        "X-TravelKit-Session": "ip-deadbeef0123456789abcd",
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(reservedRes.status, 400);
  assert.equal((await reservedRes.json()).type, "invalid_session_id");

  // 2. Anonymous visitor from IP A creates a quote
  const availRes = await handleWorkerRequest(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
      { headers: { ...baseHeaders, "CF-Connecting-IP": "203.0.113.5" } },
    ),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(availRes.status, 200);
  const anonHeader = availRes.headers.get("X-TravelKit-Session") ?? "";
  assert.match(anonHeader, /^ip-[a-f0-9]{24}$/);
  const avail = await availRes.json();
  const priceCheckHref = Object.values(avail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;

  // 3. Attacker sending the exact echoed 'ip-<hash>' gets 400
  const hijackWithPrefix = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid${priceCheckHref}`, {
      headers: {
        ...baseHeaders,
        "CF-Connecting-IP": "198.51.100.88",
        "X-TravelKit-Session": anonHeader,
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(hijackWithPrefix.status, 400);

  // 4. Attacker stripping 'ip-' and sending the raw hash lands in 'u:<hash>' and CANNOT read 'ip:<hash>'
  const rawHash = anonHeader.slice(3);
  const hijackWithoutPrefix = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid${priceCheckHref}`, {
      headers: {
        ...baseHeaders,
        "CF-Connecting-IP": "198.51.100.88",
        "X-TravelKit-Session": rawHash,
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(hijackWithoutPrefix.status, 410, "user namespace must not read anonymous IP namespace");

  // 5. Same anonymous IP A CAN still read its own quote
  const ownerPc = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid${priceCheckHref}`, {
      headers: { ...baseHeaders, "CF-Connecting-IP": "203.0.113.5" },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(ownerPc.status, 200);
  assert.equal((await ownerPc.json()).status, "matched");

  // 6. Different SESSION_HASH_SECRET produces a different anonymous IP hash
  const diffSecretRes = await handleWorkerRequest(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
      { headers: { ...baseHeaders, "CF-Connecting-IP": "203.0.113.5" } },
    ),
    { SESSION_HASH_SECRET: "unit-test-hmac-secret-2" },
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(diffSecretRes.status, 200);
  assert.notEqual(diffSecretRes.headers.get("X-TravelKit-Session"), anonHeader);
});

test("Worker enforces streaming UTF-8 byte body limit (413) on POST/PUT/PATCH before dispatch", async () => {
  // Multi-byte UTF-8 body: 25,000 '€' chars = 75,000 bytes (> 65,536) even though .length < 65,536
  const oversizedStream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("€".repeat(25_000)));
      controller.close();
    },
  });
  const res = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: oversizedStream,
      duplex: "half",
    }),
  );
  assert.equal(res.status, 413);
  assert.equal((await res.json()).type, "payload_too_large");
});

function createMockDurableObjectState(options = {}) {
  const kv = new Map();
  let alarmAt = null;
  let putCalls = 0;
  let deleteCalls = 0;
  const delayMs = options.delayMs ?? 0;
  const maybeDelay = () => (delayMs > 0 ? new Promise((r) => setTimeout(r, delayMs)) : Promise.resolve());
  let serialChain = Promise.resolve();
  const blockConcurrencyWhile =
    options.omitBlockConcurrencyWhile === true
      ? undefined
      : (fn) => {
          const prev = serialChain;
          let release;
          serialChain = new Promise((resolve) => {
            release = resolve;
          });
          return prev.then(fn).finally(() => release());
        };

  return {
    kv,
    getAlarm: () => alarmAt,
    getPutCalls: () => putCalls,
    getDeleteCalls: () => deleteCalls,
    resetStats: () => {
      putCalls = 0;
      deleteCalls = 0;
    },
    state: {
      ...(blockConcurrencyWhile ? { blockConcurrencyWhile } : {}),
      storage: {
        async get(key) {
          await maybeDelay();
          return kv.get(key);
        },
        async put(keyOrEntries, value) {
          await maybeDelay();
          putCalls += 1;
          if (typeof keyOrEntries === "string") {
            kv.set(keyOrEntries, structuredClone(value));
          } else if (keyOrEntries && typeof keyOrEntries === "object") {
            for (const [k, v] of Object.entries(keyOrEntries)) {
              kv.set(k, structuredClone(v));
            }
          }
        },
        async delete(keyOrKeys) {
          await maybeDelay();
          deleteCalls += 1;
          if (Array.isArray(keyOrKeys)) {
            let count = 0;
            for (const k of keyOrKeys) {
              if (kv.delete(k)) count += 1;
            }
            return count;
          }
          return kv.delete(keyOrKeys);
        },
        async list(opts) {
          await maybeDelay();
          const prefix = opts?.prefix ?? "";
          const out = new Map();
          for (const [k, v] of kv.entries()) {
            if (k.startsWith(prefix)) out.set(k, structuredClone(v));
          }
          return out;
        },
        async setAlarm(ms) {
          alarmAt = ms;
        },
        async deleteAll() {
          kv.clear();
          alarmAt = null;
        },
      },
    },
  };
}

function createMockDurableObjectNamespace(stateOptions = {}) {
  const instances = new Map();
  const seenNames = [];
  const rpcCalls = [];
  return {
    instances,
    seenNames,
    rpcCalls,
    namespace: {
      idFromName(name) {
        seenNames.push(name);
        return { toString: () => name, name };
      },
      get(id) {
        const key = id.toString();
        let entry = instances.get(key);
        if (!entry) {
          const mock = createMockDurableObjectState(stateOptions);
          entry = { doInstance: new BookingSessionDO(mock.state), mock };
          instances.set(key, entry);
        }
        return {
          fetch(url, init) {
            if (typeof init?.body === "string") {
              try {
                const parsed = JSON.parse(init.body);
                rpcCalls.push({ session: key, op: parsed.op });
              } catch {
                rpcCalls.push({ session: key, op: "invalid" });
              }
            }
            return entry.doInstance.fetch(new Request(url, init));
          },
        };
      },
    },
  };
}

test("BookingSessionDO supports get/set/delete/TTL expiry/cap eviction/alarm cleanup and rejects unknown ops", async () => {
  const mock = createMockDurableObjectState();
  const sessionDo = new BookingSessionDO(mock.state);

  const rpc = async (payload) =>
    sessionDo.fetch(
      new Request("https://session.internal/rpc", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    );

  // Set & Get
  const setRes = await rpc({ op: "set", key: "k1", value: { ok: true }, ttlSeconds: 60 });
  assert.equal(setRes.status, 200);
  assert.ok(mock.getAlarm() !== null, "set must schedule inactivity alarm");

  const getRes = await rpc({ op: "get", key: "k1" });
  assert.deepEqual(await getRes.json(), { found: true, value: { ok: true } });

  // Delete
  const delRes = await rpc({ op: "delete", key: "k1" });
  assert.equal(delRes.status, 200);
  const afterDel = await rpc({ op: "get", key: "k1" });
  assert.deepEqual(await afterDel.json(), { found: false, value: null });

  // TTL expiry cleans up on get
  await rpc({ op: "set", key: "expired", value: "old", ttlSeconds: -1 });
  const expGet = await rpc({ op: "get", key: "expired" });
  assert.deepEqual(await expGet.json(), { found: false, value: null });
  assert.equal(mock.kv.has("kv:expired"), false);

  // Session key cap evicts oldest-expiring entry
  await rpc({ op: "set", key: "soonest", value: 0, ttlSeconds: 10 });
  for (let i = 1; i < MAX_KEYS_PER_SESSION; i++) {
    await rpc({ op: "set", key: `item-${i}`, value: i, ttlSeconds: 600 + i });
  }
  assert.equal(mock.kv.size, MAX_KEYS_PER_SESSION);
  await rpc({ op: "set", key: `item-${MAX_KEYS_PER_SESSION}`, value: MAX_KEYS_PER_SESSION, ttlSeconds: 1200 });
  assert.equal(mock.kv.size, MAX_KEYS_PER_SESSION);
  assert.equal(mock.kv.has("kv:soonest"), false, "oldest-expiring key must be evicted");
  assert.equal(mock.kv.has(`kv:item-${MAX_KEYS_PER_SESSION}`), true);

  // Removed rateLimit op / unknown op returns 400
  const unknownRes = await rpc({ op: "rateLimit", limitPerMinute: 10, nowMs: Date.now() });
  assert.equal(unknownRes.status, 400);

  // Alarm wipes storage
  await sessionDo.alarm();
  assert.equal(mock.kv.size, 0);
});

test("DurableObjectSessionStore + handleWorkerRequest work end-to-end with mocked DO namespace and rate limiter", async () => {
  const { namespace, seenNames } = createMockDurableObjectNamespace();
  const sessionLimiterCalls = [];
  const sessionLimiter = {
    async limit({ key }) {
      sessionLimiterCalls.push(key);
      return { success: true };
    },
  };

  // Direct store RPC error handling when DO returns 500
  const failingNs = {
    idFromName: (name) => ({ toString: () => name }),
    get: () => ({ fetch: async () => new Response("boom", { status: 500 }) }),
  };
  const failingStore = new DurableObjectSessionStore(failingNs);
  await assert.rejects(() => failingStore.get("s", "k"), /HTTP 500/);
  await assert.rejects(() => failingStore.set("s", "k", 1, 60), /HTTP 500/);
  await assert.rejects(() => failingStore.delete("s", "k"), /HTTP 500/);

  // Direct MOCK_SESSION_LIMITER denial
  const denyingStore = new DurableObjectSessionStore(namespace, {
    async limit() {
      return { success: false };
    },
  });
  const rlDenied = await denyingStore.checkRateLimit("u:denied", 120, FIXED_NOW_MS);
  assert.equal(rlDenied.exceeded, true);
  assert.equal(rlDenied.remaining, 0);

  // Full worker flow backed by real BookingSessionDO via mocked DurableObjectNamespace
  const auth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", FIXED_TS_SEC);
  const headers = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "198.51.100.12",
    "CF-Connecting-IP": "198.51.100.12",
    "X-TravelKit-Session": "ci-do-flow",
  };
  const env = {
    BOOKING_SESSIONS: namespace,
    MOCK_SESSION_LIMITER: sessionLimiter,
    SESSION_HASH_SECRET: "do-test-secret",
  };

  const availRes = await handleWorkerRequest(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=EUR&country_code=TR&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
      { headers },
    ),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(availRes.status, 200);
  const avail = await availRes.json();
  const pcHref = Object.values(avail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;

  const pcRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid${pcHref}`, { headers }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(pcRes.status, 200);
  assert.equal((await pcRes.json()).status, "matched");

  assert.ok(seenNames.includes("u:ci-do-flow"), "client sessions must map to u: DO namespace");
  assert.ok(sessionLimiterCalls.includes("sess:u:ci-do-flow"));
});

test("Worker supports HEAD on / and /health and logs safe structured error metadata on unexpected failures", async () => {
  const headRoot = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/", { method: "HEAD" }),
  );
  assert.equal(headRoot.status, 200);
  assert.equal(headRoot.body, null);
  assert.equal(await headRoot.text(), "");
  assert.match(headRoot.headers.get("Content-Type") ?? "", /application\/json/);

  const headHealth = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", { method: "HEAD" }),
  );
  assert.equal(headHealth.status, 200);
  assert.equal(headHealth.body, null);
  assert.equal(await headHealth.text(), "");
  assert.match(headHealth.headers.get("Content-Type") ?? "", /application\/json/);

  const logged = [];
  const originalError = console.error;
  console.error = (...args) => {
    logged.push(args.join(" "));
  };
  try {
    const errRes = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/health?api_key=leak_me_not", {
        method: "GET",
        headers: {
          "CF-Connecting-IP": "203.0.113.77",
          Authorization: "Bearer super_secret_worker_token",
          "X-TravelKit-Session": "worker-secret-session",
        },
      }),
      {
        MOCK_IP_LIMITER: {
          async limit() {
            throw new TypeError("rate limiter binding failed");
          },
        },
      },
      { now: () => FIXED_NOW_MS },
    );
    assert.equal(errRes.status, 500);
    assert.equal((await errRes.json()).type, "internal_error");
  } finally {
    console.error = originalError;
  }

  assert.equal(logged.length, 1);
  assert.doesNotMatch(logged[0], /203\.0\.113\.77/);
  assert.doesNotMatch(logged[0], /super_secret_worker_token/);
  assert.doesNotMatch(logged[0], /worker-secret-session/);
  assert.doesNotMatch(logged[0], /leak_me_not/);
  const parsed = JSON.parse(logged[0]);
  assert.deepEqual(parsed, {
    event: "mock_unhandled_error",
    source: "worker",
    method: "GET",
    pathname: "/health",
    errorName: "TypeError",
    errorMessage: "rate limiter binding failed",
  });
});

test("Worker fails closed with HTTP 503 and logs one-time error when SESSION_HASH_SECRET is absent for anonymous IP sessions", async () => {
  const store = new InMemorySessionStore();
  const auth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", FIXED_TS_SEC);
  const clientIp = "203.0.113.199";
  const headers = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": clientIp,
    "CF-Connecting-IP": clientIp,
  };

  const logged = [];
  const originalError = console.error;
  console.error = (...args) => {
    logged.push(args.join(" "));
  };
  try {
    // 1. Missing SESSION_HASH_SECRET fails closed with 503 and logs once
    const availRes = await handleWorkerRequest(
      new Request(
        "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
        { headers },
      ),
      {},
      { sessionStore: store, now: () => FIXED_NOW_MS },
    );
    assert.equal(availRes.status, 503);
    assert.equal((await availRes.json()).type, "service_unavailable");

    // 2. Whitespace-only SESSION_HASH_SECRET also fails closed with 503 without logging a second time
    const wsRes = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/health", {
        headers: { "CF-Connecting-IP": clientIp },
      }),
      { SESSION_HASH_SECRET: "   " },
      { sessionStore: store, now: () => FIXED_NOW_MS },
    );
    assert.equal(wsRes.status, 503);
    assert.equal((await wsRes.json()).type, "service_unavailable");

    // 3. Explicit X-TravelKit-Session does not require anonymous IP hashing and still works
    const explicitRes = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/health", {
        headers: { "CF-Connecting-IP": clientIp, "X-TravelKit-Session": "explicit-sess-1" },
      }),
      {},
      { sessionStore: store, now: () => FIXED_NOW_MS },
    );
    assert.equal(explicitRes.status, 200);
  } finally {
    console.error = originalError;
  }

  assert.equal(logged.length, 1, "missing SESSION_HASH_SECRET error must be emitted exactly once per isolate");
  assert.doesNotMatch(logged[0], /203\.0\.113\.199/);
  const parsed = JSON.parse(logged[0]);
  assert.deepEqual(parsed, {
    level: "error",
    event: "mock_missing_session_hash_secret",
    message:
      "SESSION_HASH_SECRET is not configured; refusing anonymous IP session requests with HTTP 503. Set it via wrangler secret put SESSION_HASH_SECRET.",
  });
});

test("Worker redacts sensitive tokens/emails/card numbers from 500 error logs", async () => {
  const throwingStore = {
    async get() {
      throw new Error(
        "upstream boom Bearer secret_tok_999 APIKey=live_k123 ada@example.com 4111111111111111",
      );
    },
    async set() {},
    async delete() {},
    async checkRateLimit() {
      throw new Error(
        "rate limit boom Bearer secret_tok_999 APIKey=live_k123 ada@example.com 4111111111111111",
      );
    },
  };
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const res = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/booking-com/3.1/accommodations/search", {
        method: "POST",
        headers: {
          Authorization: "Bearer tk_bk_demo_token",
          "X-Affiliate-Id": "123456",
          "Content-Type": "application/json",
          "X-TravelKit-Session": "redact-test",
        },
        body: JSON.stringify({
          booker: { country: "nl", platform: "desktop" },
          checkin: "2027-06-10",
          checkout: "2027-06-12",
        }),
      }),
      {},
      { sessionStore: throwingStore, now: () => FIXED_NOW_MS },
    );
    assert.equal(res.status, 500);
  } finally {
    console.error = originalError;
  }
  assert.ok(logged.length >= 1);
  assert.doesNotMatch(logged[0], /secret_tok_999/);
  assert.doesNotMatch(logged[0], /live_k123/);
  assert.doesNotMatch(logged[0], /ada@example\.com/);
  assert.doesNotMatch(logged[0], /4111111111111111/);
});

test("BookingSessionDO and DurableObjectSessionStore reject >1024-byte UTF-8 and control-char keys before touching DO storage", async () => {
  let storageCalls = 0;
  const mock = createMockDurableObjectState();
  const wrappedState = {
    storage: {
      async get(key) {
        storageCalls += 1;
        return mock.state.storage.get(key);
      },
      async put(key, value) {
        storageCalls += 1;
        return mock.state.storage.put(key, value);
      },
      async delete(key) {
        storageCalls += 1;
        return mock.state.storage.delete(key);
      },
      list: mock.state.storage.list,
      setAlarm: mock.state.storage.setAlarm,
      deleteAll: mock.state.storage.deleteAll,
    },
  };
  const sessionDo = new BookingSessionDO(wrappedState);

  const rpc = (payload) =>
    sessionDo.fetch(
      new Request("https://session.internal/rpc", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    );

  // Oversized ASCII key ("kv:" + 1022 = 1025 bytes > 1024)
  const overAscii = "a".repeat(1022);
  assert.equal((await rpc({ op: "set", key: overAscii, value: 1, ttlSeconds: 60 })).status, 400);
  assert.equal((await rpc({ op: "get", key: overAscii })).status, 400);
  assert.equal((await rpc({ op: "delete", key: overAscii })).status, 400);

  // Oversized multi-byte UTF-8 key (341 * 3 = 1023 + 3 = 1026 bytes > 1024)
  const overUtf8 = "€".repeat(341);
  assert.equal((await rpc({ op: "set", key: overUtf8, value: 1, ttlSeconds: 60 })).status, 400);

  // Control characters & empty key
  assert.equal((await rpc({ op: "set", key: "bad\u0000key", value: 1, ttlSeconds: 60 })).status, 400);
  assert.equal((await rpc({ op: "get", key: "" })).status, 400);

  // Malformed JSON RPC payload returns 400
  const badJson = await sessionDo.fetch(
    new Request("https://session.internal/rpc", { method: "POST", body: "not-json" }),
  );
  assert.equal(badJson.status, 400);

  assert.equal(storageCalls, 0, "invalid storage keys must never reach DO storage");

  // Exact 1024-byte UTF-8 key ("kv:" + 1021 = 1024) succeeds
  const exact1024 = "a".repeat(1021);
  assert.equal((await rpc({ op: "set", key: exact1024, value: "ok", ttlSeconds: 60 })).status, 200);
  const exactGet = await rpc({ op: "get", key: exact1024 });
  assert.equal(exactGet.status, 200);
  assert.deepEqual(await exactGet.json(), { found: true, value: "ok" });

  // DurableObjectSessionStore validates keys before instantiating any DO stub
  const { namespace, seenNames } = createMockDurableObjectNamespace();
  const doStore = new DurableObjectSessionStore(namespace);
  await assert.rejects(() => doStore.get("u:test", overAscii), RangeError);
  await assert.rejects(() => doStore.set("u:test", overUtf8, 1, 60), RangeError);
  await assert.rejects(() => doStore.delete("u:test", "bad\u0000key"), RangeError);
  assert.equal(seenNames.length, 0, "oversized keys must not spawn a DO stub");

  // End-to-end Worker + BookingSessionDO returns 400 (never 500) on oversized Idempotency-Key & clientReference
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-bounds-secret" };
  const dfRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
        "Idempotency-Key": "x".repeat(3000),
      },
      body: JSON.stringify({ data: {} }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(dfRes.status, 400);

  const hbSig = await createHotelbedsSignature(
    HOTELBEDS_DEMO_API_KEY,
    HOTELBEDS_DEMO_SECRET,
    FIXED_TS_SEC,
  );
  const hbRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
      method: "POST",
      headers: {
        "Api-key": HOTELBEDS_DEMO_API_KEY,
        "X-Signature": hbSig,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        holder: { name: "Ada", surname: "Lovelace" },
        clientReference: "y".repeat(3000),
        rooms: [{ rateKey: "dummy" }],
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(hbRes.status, 400);
});

test("BookingSessionDO refreshes 30-min inactivity alarm on reads and enforces per-value byte limit", async () => {
  const alarms = [];
  const kv = new Map();
  let putCalls = 0;
  const state = {
    storage: {
      async get(key) {
        return kv.get(key);
      },
      async put(key, value) {
        putCalls += 1;
        kv.set(key, value);
      },
      async delete(key) {
        kv.delete(key);
      },
      async list({ prefix }) {
        const out = new Map();
        for (const [k, v] of kv.entries()) {
          if (!prefix || k.startsWith(prefix)) out.set(k, v);
        }
        return out;
      },
      async setAlarm(ts) {
        alarms.push(ts);
      },
      async deleteAll() {
        kv.clear();
      },
    },
  };
  const sessionDo = new BookingSessionDO(state);
  const rpc = (payload) =>
    sessionDo.fetch(
      new Request("https://session.internal/rpc", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    );

  const originalNow = Date.now;
  let fakeNow = Date.parse("2027-01-15T12:00:00Z");
  Date.now = () => fakeNow;
  try {
    // 1. Initial write sets alarm at +30m
    assert.equal((await rpc({ op: "set", key: "bk:1", value: { ok: true }, ttlSeconds: 3600 })).status, 200);
    assert.equal(alarms.length, 1);
    assert.equal(alarms[0], fakeNow + 30 * 60 * 1000);

    // 2. Read after 10 minutes refreshes the inactivity alarm (+30m from read time)
    fakeNow += 10 * 60 * 1000;
    const hitRes = await rpc({ op: "get", key: "bk:1" });
    assert.equal(hitRes.status, 200);
    assert.deepEqual(await hitRes.json(), { found: true, value: { ok: true } });
    assert.equal(alarms.length, 2);
    assert.equal(alarms[1], fakeNow + 30 * 60 * 1000);

    // 3. Read of missing key after another 10 minutes does NOT refresh alarm
    fakeNow += 10 * 60 * 1000;
    const missRes = await rpc({ op: "get", key: "bk:missing" });
    assert.equal(missRes.status, 200);
    assert.deepEqual(await missRes.json(), { found: false, value: null });
    assert.equal(alarms.length, 2);

    // 4. Oversized value (> MAX_STORAGE_VALUE_BYTES) returns 413 without touching DO storage
    const putsBefore = putCalls;
    const oversized = "x".repeat(MAX_STORAGE_VALUE_BYTES + 1);
    const overRes = await rpc({ op: "set", key: "bk:big", value: oversized, ttlSeconds: 60 });
    assert.equal(overRes.status, 413);
    assert.equal(putCalls, putsBefore);

    // 5. DurableObjectSessionStore also rejects oversized value before instantiating DO stub
    const { namespace, seenNames } = createMockDurableObjectNamespace();
    const doStore = new DurableObjectSessionStore(namespace);
    await assert.rejects(() => doStore.set("u:size-check", "bk:big", oversized, 60), RangeError);
    assert.equal(seenNames.length, 0);
  } finally {
    Date.now = originalNow;
  }
});

test("Oversized stateful booking payload returns HTTP 413 payload_too_large instead of 500", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "oversize-secret" };
  const headers = {
    Authorization: "Bearer duffel_test_tk_demo",
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "CF-Connecting-IP": "198.51.100.77",
    "X-TravelKit-Session": "oversize-order-test",
  };

  // 1. Create a valid Duffel offer request
  const reqRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "LHR", destination: "JFK", departure_date: "2027-07-10" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(reqRes.status, 201);
  const offerReq = await reqRes.json();
  const offer = offerReq.data.offers[0];
  const passengerId = offer.passengers[0].id;

  // 2. Submit an order under the 64 KiB body limit whose stored object exceeds 32 KiB DO limit
  const hugeNote = "A".repeat(36 * 1024);
  const orderRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers,
      body: JSON.stringify({
        data: {
          selected_offers: [offer.id],
          payments: [
            {
              type: "balance",
              amount: offer.total_amount,
              currency: offer.total_currency,
            },
          ],
          passengers: [
            {
              id: passengerId,
              given_name: hugeNote,
              family_name: "Traveler",
              born_on: "1990-01-01",
              email: "traveler@example.com",
              phone_number: "+442079460000",
              gender: "m",
              title: "mr",
            },
          ],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(orderRes.status, 413);
  const body = await orderRes.json();
  assert.equal(body.type, "payload_too_large");
});

test("IPv6 clients in the same /64 share MOCK_IP_LIMITER keys and session cardinality limits", async () => {
  const limiterKeys = [];
  const env = {
    MOCK_IP_LIMITER: {
      async limit({ key }) {
        limiterKeys.push(key);
        return { success: true };
      },
    },
    SESSION_HASH_SECRET: "ipv6-secret",
  };

  for (let i = 1; i <= 20; i++) {
    const res = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/health", {
        headers: {
          "CF-Connecting-IP": `2001:db8:cafe:1234::${i.toString(16)}`,
          "X-TravelKit-Session": `v6-sess-${i}`,
        },
      }),
      env,
      { now: () => FIXED_NOW_MS },
    );
    assert.equal(res.status, 200);
  }

  assert.ok(
    limiterKeys.every((k) => k === "ip:2001:db8:cafe:1234::/64"),
    `expected all keys normalized to /64, got: ${JSON.stringify(limiterKeys.slice(0, 3))}`,
  );

  // 21st distinct session from yet another interface ID in the same /64 is rejected with 429
  const blocked = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: {
        "CF-Connecting-IP": "2001:0db8:cafe:1234:ffff:eeee:dddd:cccc",
        "X-TravelKit-Session": "v6-sess-21",
      },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(blocked.status, 429);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.type, "session_limit_exceeded");
});

test("Mock HTML landing page includes non-affiliation notice in meta and OG descriptions", async () => {
  const res = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/", { headers: { Accept: "text/html" } }),
  );
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /Unofficial, independent stateful travel API sandboxes \(not affiliated with listed providers\)/);
});

test("IPv6 anonymous sessions hash /64-normalized IP so interface-ID rotation shares session isolation and rate limits", async () => {
  const store = new InMemorySessionStore();
  const env = { SESSION_HASH_SECRET: "ipv6-anon-session-secret" };
  const auth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", FIXED_TS_SEC);
  const headersA = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "2001:db8:abcd:ef01::1",
    "CF-Connecting-IP": "2001:db8:abcd:ef01::1",
  };
  const headersB = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "2001:0db8:abcd:ef01:1234:5678:9abc:def0",
    "CF-Connecting-IP": "2001:0db8:abcd:ef01:1234:5678:9abc:def0",
  };
  const headersOtherSubnet = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "2001:db8:abcd:ef02::1",
    "CF-Connecting-IP": "2001:db8:abcd:ef02::1",
  };

  // 1. First IPv6 address creates a quote
  const availA = await handleWorkerRequest(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
      { headers: headersA },
    ),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(availA.status, 200);
  const sessA = availA.headers.get("X-TravelKit-Session") ?? "";
  assert.match(sessA, /^ip-[a-f0-9]{24}$/);
  const availBody = await availA.json();
  const pcHref = Object.values(availBody[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;

  // 2. Rotated interface ID in the SAME /64 gets the EXACT SAME anonymous session hash & rate-limit counter
  const pcB = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid${pcHref}`, { headers: headersB }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(pcB.status, 200);
  assert.equal(pcB.headers.get("X-TravelKit-Session"), sessA);
  assert.equal(
    Number(pcB.headers.get("Rate-Limit-Remaining")),
    Number(availA.headers.get("Rate-Limit-Remaining")) - 1,
    "rotated IPv6 interface ID in same /64 must share per-session rate-limit bucket",
  );

  // 3. Different /64 subnet gets a DIFFERENT anonymous session hash and stays isolated
  const pcOther = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid${pcHref}`, { headers: headersOtherSubnet }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(pcOther.status, 410, "different IPv6 /64 must not read another /64's quote");
  assert.notEqual(pcOther.headers.get("X-TravelKit-Session"), sessA);

  // 4. IPv4-mapped IPv6 hashes identically to its canonical IPv4 form
  const v4Res = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offers/missing", {
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "CF-Connecting-IP": "203.0.113.55",
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  const v4MappedRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offers/missing", {
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "CF-Connecting-IP": "::ffff:203.0.113.55",
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(v4MappedRes.headers.get("X-TravelKit-Session"), v4Res.headers.get("X-TravelKit-Session"));
});

test("MOCK_ANALYTICS records privacy-first anonymous data points for non-OPTIONS requests and skips OPTIONS", async () => {
  const store = new InMemorySessionStore();
  const points = [];
  const analytics = {
    writeDataPoint(dp) {
      points.push(dp);
    },
  };
  const env = {
    MOCK_ANALYTICS: analytics,
    SESSION_HASH_SECRET: "analytics-test-secret",
  };

  // 1. OPTIONS preflight must NOT write any analytics data point
  const preflightRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "OPTIONS",
      headers: {
        Origin: "https://travelkit.dev",
        "Access-Control-Request-Headers": "X-TravelKit-Source, Authorization",
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(preflightRes.status, 204);
  assert.match(preflightRes.headers.get("Access-Control-Allow-Headers") ?? "", /X-TravelKit-Source/);
  assert.equal(points.length, 0, "OPTIONS preflight must not emit analytics data points");

  // 2. Normal Duffel POST with custom X-TravelKit-Source, permissive auth, and sensitive headers
  const duffelRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: {
        Authorization: "Bearer super_secret_duffel_key_999",
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
        "CF-Connecting-IP": "198.51.100.201",
        "X-TravelKit-Session": "private-user-session-xyz",
        "X-TravelKit-Source": "mcp-sandbox",
        "X-TravelKit-Auth-Mode": "PERMISSIVE",
      },
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(duffelRes.status, 201);
  assert.equal(points.length, 1);
  assert.deepEqual(points[0].blobs, [
    "duffel",
    "/duffel/air/offer_requests",
    "default",
    "permissive",
    "mcp-sandbox",
    "POST",
  ]);
  assert.deepEqual(points[0].indexes, ["duffel"]);
  assert.equal(points[0].doubles.length, 2);
  assert.equal(typeof points[0].doubles[0], "number");
  assert.ok(points[0].doubles[0] >= 0);
  assert.equal(points[0].doubles[1], 201);

  // 3. Expedia itinerary GET with dynamic ID, query secret, scenario, and sensitive headers
  const rapidRes = await handleWorkerRequest(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/itineraries/itin_abc123?token=top_secret_retrieve_tok&email=ada@example.com",
      {
        method: "GET",
        headers: {
          Authorization: "EAN apikey=secret_api_key,signature=deadbeef,timestamp=123",
          "Customer-Ip": "203.0.113.88",
          "CF-Connecting-IP": "203.0.113.88",
          "X-TravelKit-Session": "secret-session-42",
          "X-TravelKit-Auth-Mode": "permissive",
          "X-TravelKit-Scenario": "rate-limit",
          "X-TravelKit-Source": "Playground.Web/v1!",
        },
      },
    ),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(rapidRes.status, 429);
  assert.equal(points.length, 2);
  assert.deepEqual(points[1].blobs, [
    "expedia-rapid",
    "/expedia-rapid/v3/itineraries/{id}",
    "rate-limit",
    "permissive",
    "playground.webv1",
    "GET",
  ]);
  assert.deepEqual(points[1].indexes, ["expedia-rapid"]);
  assert.equal(points[1].doubles[1], 429);

  // 4. Discovery endpoint (/health) defaults scenario/authMode/source cleanly
  const healthRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health?api_key=leak_not"),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(healthRes.status, 200);
  assert.equal(points.length, 3);
  assert.deepEqual(points[2].blobs, [
    "discovery",
    "/health",
    "default",
    "strict",
    "direct",
    "GET",
  ]);
  assert.deepEqual(points[2].indexes, ["discovery"]);
  assert.equal(points[2].doubles[1], 200);

  // Privacy invariant across ALL recorded points: no IP, session, secret, email, or query parameter
  const serialized = JSON.stringify(points);
  for (const forbidden of [
    "198.51.100.201",
    "203.0.113.88",
    "private-user-session-xyz",
    "secret-session-42",
    "super_secret_duffel_key_999",
    "secret_api_key",
    "itin_abc123",
    "top_secret_retrieve_tok",
    "ada@example.com",
    "leak_not",
  ]) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `analytics payload must never contain sensitive value '${forbidden}'`,
    );
  }
});

test("MOCK_ANALYTICS normalizes dynamic path segments across providers and handles throwing writeDataPoint safely", async () => {
  const store = new InMemorySessionStore();
  const points = [];
  const env = {
    MOCK_ANALYTICS: {
      writeDataPoint(dp) {
        points.push(dp);
      },
    },
    SESSION_HASH_SECRET: "analytics-norm-secret",
  };

  const cases = [
    [
      "GET",
      "https://mock.travelkit.dev/v3/properties/123/rooms/r1/rates/rt1?token=secret",
      "expedia-rapid",
      "/v3/properties/{id}/rooms/{id}/rates/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/expedia-rapid/v3/regions/12345",
      "expedia-rapid",
      "/expedia-rapid/v3/regions/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/duffel/air/orders/ord_secret_123",
      "duffel",
      "/duffel/air/orders/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/duffel/air/offers/off_999",
      "duffel",
      "/duffel/air/offers/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings/bk_1",
      "hotelbeds",
      "/hotelbeds/hotel-api/1.0/bookings/{id}",
    ],
    [
      "POST",
      "https://mock.travelkit.dev/booking-com/3.1/orders/preview",
      "booking-com",
      "/booking-com/3.1/orders/preview",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/getyourguide/1/tours/123/availability",
      "getyourguide",
      "/getyourguide/1/tours/{id}/availability",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/apaleo/booking/v1/reservations/res_1",
      "apaleo",
      "/apaleo/booking/v1/reservations/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/apaleo/finance/v1/folios/fol_1",
      "apaleo",
      "/apaleo/finance/v1/folios/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/crd_1",
      "airwallex",
      "/airwallex/api/v1/issuing/cards/{id}",
    ],
    [
      "POST",
      "https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create",
      "airwallex",
      "/airwallex/api/v1/issuing/cards/create",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/avis-budget/cars/reservation/v2/ABG999123",
      "avis-budget",
      "/avis-budget/cars/reservation/v2/{id}",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/duffel/_endpoints",
      "discovery",
      "/duffel/_endpoints",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/og.png",
      "discovery",
      "/og.png",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/copy.js",
      "discovery",
      "/copy.js",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/_webhooks/events",
      "webhooks",
      "/_webhooks/events",
    ],
    [
      "GET",
      "https://mock.travelkit.dev/unknown-scanner/secret_token_abc",
      "other",
      "/{id}/{id}",
    ],
  ];

  for (const [method, url, expectedProvider, expectedOp] of cases) {
    const before = points.length;
    await handleWorkerRequest(
      new Request(url, { method }),
      env,
      { sessionStore: store, now: () => FIXED_NOW_MS },
    );
    assert.equal(points.length, before + 1);
    const dp = points[points.length - 1];
    assert.equal(dp.blobs[0], expectedProvider, `provider mismatch for ${url}`);
    assert.equal(dp.blobs[1], expectedOp, `operation mismatch for ${url}`);
    assert.equal(dp.blobs[5], method);
    assert.ok(dp.blobs[1].length <= 80);
    assert.deepEqual(dp.indexes, [expectedProvider]);
    assert.ok(new TextEncoder().encode(dp.indexes[0]).byteLength <= 96);
  }

  // Throwing writeDataPoint must NEVER break the HTTP response
  const throwingRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health"),
    {
      MOCK_ANALYTICS: {
        writeDataPoint() {
          throw new Error("analytics engine unavailable");
        },
      },
    },
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(throwingRes.status, 200);
  assert.equal((await throwingRes.json()).status, "ok");
});

test("Worker serves GET/HEAD /og.png and GET/HEAD /copy.js and classifies both under discovery analytics", async () => {
  const points = [];
  const env = {
    MOCK_ANALYTICS: {
      writeDataPoint(dp) {
        points.push(dp);
      },
    },
  };

  const ogRes = await handleWorkerRequest(new Request("https://mock.travelkit.dev/og.png"), env);
  assert.equal(ogRes.status, 200);
  assert.equal(ogRes.headers.get("Content-Type"), "image/png");
  const pngBytes = new Uint8Array(await ogRes.arrayBuffer());
  assert.deepEqual(Array.from(pngBytes.slice(0, 4)), [0x89, 0x50, 0x4e, 0x47]);

  const ogHead = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/og.png", { method: "HEAD" }),
    env,
  );
  assert.equal(ogHead.status, 200);
  assert.equal(ogHead.headers.get("Content-Type"), "image/png");
  assert.equal((await ogHead.arrayBuffer()).byteLength, 0);

  const copyRes = await handleWorkerRequest(new Request("https://mock.travelkit.dev/copy.js"), env);
  assert.equal(copyRes.status, 200);
  assert.match(copyRes.headers.get("Content-Type") ?? "", /^text\/javascript/);
  assert.match(await copyRes.text(), /navigator\.clipboard\.writeText/);

  assert.equal(points.length, 3);
  assert.equal(points[0].blobs[0], "discovery");
  assert.equal(points[0].blobs[1], "/og.png");
  assert.equal(points[1].blobs[0], "discovery");
  assert.equal(points[1].blobs[1], "/og.png");
  assert.equal(points[2].blobs[0], "discovery");
  assert.equal(points[2].blobs[1], "/copy.js");
});

test("#1 BookingSessionDO setIfAbsent is atomic under parallel calls and deduplicates concurrent OCTO bookings end-to-end", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const doStore = new DurableObjectSessionStore(namespace);

  // Direct DO setIfAbsent concurrency test
  const claimResults = await Promise.all([
    doStore.setIfAbsent("u:atomic-do", "k:lock", { winner: 1 }, 60),
    doStore.setIfAbsent("u:atomic-do", "k:lock", { winner: 2 }, 60),
    doStore.setIfAbsent("u:atomic-do", "k:lock", { winner: 3 }, 60),
    doStore.setIfAbsent("u:atomic-do", "k:lock", { winner: 4 }, 60),
  ]);
  assert.equal(claimResults.filter(Boolean).length, 1, "Exactly one parallel DO setIfAbsent must win");

  // Full Worker + DO parallel OCTO POST /bookings test
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-conc-secret" };
  const availRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "Content-Type": "application/json",
        "X-TravelKit-Session": "worker-octo-conc",
      },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const makeReq = () =>
    handleWorkerRequest(
      new Request("https://mock.travelkit.dev/octo/bookings", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
          "Content-Type": "application/json",
          "X-TravelKit-Session": "worker-octo-conc",
          "Idempotency-Key": "worker-octo-idem-1",
        },
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          availabilityId: availSlots[0].id,
          unitItems: [{ unitId: "unit_adult" }],
        }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    );

  const responses = await Promise.all([makeReq(), makeReq(), makeReq()]);
  for (const r of responses) assert.equal(r.status, 200);
  const bodies = await Promise.all(responses.map((r) => r.json()));
  assert.equal(bodies[0].uuid, bodies[1].uuid);
  assert.equal(bodies[1].uuid, bodies[2].uuid);

  const keys = await doStore.listKeys("u:worker-octo-conc", "octo_bk:");
  assert.equal(keys.length, 1, "DO must contain exactly 1 OCTO booking");
});

test("#10 Anonymous cookie session isolation keeps two browser clients behind the SAME IP completely isolated", async () => {
  const store = new InMemorySessionStore();
  const env = { SESSION_HASH_SECRET: "cookie-isolation-secret" };
  const sharedIp = "203.0.113.80";

  // 1. Same-origin Browser Client A fetches availability (receives Set-Cookie) and creates an OCTO booking
  const clientAAvailRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "Content-Type": "application/json",
        "CF-Connecting-IP": sharedIp,
        "Sec-Fetch-Site": "same-origin",
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(clientAAvailRes.status, 200);
  assert.equal(clientAAvailRes.headers.get("X-TravelKit-Session-Source"), "cookie-issued");
  const setCookieA = clientAAvailRes.headers.get("Set-Cookie") ?? "";
  assert.match(setCookieA, /^tk_mock_session=anon-[a-zA-Z0-9-]+\.[a-f0-9]{32}; Path=\/; HttpOnly; Secure; SameSite=None; Max-Age=3600$/);
  const cookiePairA = setCookieA.split(";")[0];
  const clientASlots = await clientAAvailRes.json();

  const clientABookRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "Content-Type": "application/json",
        "CF-Connecting-IP": sharedIp,
        "Sec-Fetch-Site": "same-origin",
        Cookie: cookiePairA,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: clientASlots[0].id,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(clientABookRes.status, 200);
  const bookingA = await clientABookRes.json();

  // 2. Same-origin Browser Client B behind the EXACT SAME IP gets a DIFFERENT cookie and CANNOT read Client A's booking
  const clientBReadRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/octo/bookings/${bookingA.uuid}`, {
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "CF-Connecting-IP": sharedIp,
        "Sec-Fetch-Site": "same-origin",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(clientBReadRes.status, 404, "Client B on same IP must not read Client A's cookie session");
  const setCookieB = clientBReadRes.headers.get("Set-Cookie") ?? "";
  assert.notEqual(setCookieB.split(";")[0], cookiePairA);

  // 3. Client A sending its signed Cookie CAN read its own booking
  const clientAReadRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/octo/bookings/${bookingA.uuid}`, {
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "CF-Connecting-IP": sharedIp,
        Cookie: cookiePairA,
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(clientAReadRes.status, 200);
  assert.equal(clientAReadRes.headers.get("X-TravelKit-Session-Source"), "cookie");
  assert.equal((await clientAReadRes.json()).uuid, bookingA.uuid);

  // 4. Forged/tampered cookie signature is rejected and cannot read Client A's booking
  const tamperedCookie = `${cookiePairA.slice(0, -4)}dead`;
  const tamperedRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/octo/bookings/${bookingA.uuid}`, {
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "CF-Connecting-IP": sharedIp,
        Cookie: tamperedCookie,
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(tamperedRes.status, 404, "Tampered cookie must not access Client A's session");

  // 5. Explicit X-TravelKit-Session with reserved 'anon-' prefix is rejected with 400
  const spoofHeader = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/octo/bookings/${bookingA.uuid}`, {
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "CF-Connecting-IP": sharedIp,
        "X-TravelKit-Session": clientABookRes.headers.get("X-TravelKit-Session"),
      },
    }),
    env,
    { sessionStore: store, now: () => FIXED_NOW_MS },
  );
  assert.equal(spoofHeader.status, 400);
});

test("#11 BookingSessionDO persists virtual clock offset and flushes expired holds + webhooks through Worker", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-clock-secret" };
  const headers = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Content-Type": "application/json",
    "CF-Connecting-IP": "198.51.100.44",
    "X-TravelKit-Session": "do-clock-e2e",
  };

  // Fetch availability & create hold
  const availRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const holdRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: availSlots[0].id,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(holdRes.status, 200);
  const held = await holdRes.json();

  // Advance virtual clock via Worker -> DO
  const advRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/_control/advance-time", {
      method: "POST",
      headers,
      body: JSON.stringify({ seconds: 1200 }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(advRes.status, 200);
  const adv = await advRes.json();
  assert.equal(adv.offsetSeconds, 1200);
  assert.equal(adv.flushedExpirations, 1);

  // Confirming now returns 409 BOOKING_EXPIRED
  const confRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/octo/bookings/${held.uuid}/confirm`, {
      method: "POST",
      headers,
      body: JSON.stringify({ contact: { fullName: "Ada", emailAddress: "ada@example.com" } }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(confRes.status, 409);

  // Webhook log contains booking.expired
  const whRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/_control/webhooks", { headers }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  const wh = await whRes.json();
  assert.ok(wh.events.some((e) => e.eventType === "booking.expired" && e.resourceId === held.uuid));
});

test("#12 GET /health includes release attestation (version, buildSha, buildTimestamp, providerCount, providersManifestDigest)", async () => {
  const manifestBytes = fs.readFileSync(path.join(REPO_ROOT, "providers.json"));
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  const expectedDigest = crypto.createHash("sha256").update(manifestBytes).digest("hex");
  const workerPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "workers/mock-api/package.json"), "utf8"),
  );

  // Default dev env
  const devHealth = await (
    await handleWorkerRequest(new Request("https://mock.travelkit.dev/health"))
  ).json();
  assert.equal(devHealth.status, "ok");
  assert.equal(devHealth.version, workerPkg.version);
  assert.equal(devHealth.buildSha, "dev");
  assert.equal(devHealth.buildTimestamp, null);
  assert.equal(devHealth.providerCount, manifest.providers.length);
  assert.equal(devHealth.providersManifestDigest, expectedDigest);

  // Explicit BUILD_SHA & BUILD_TIMESTAMP
  const prodHealth = await (
    await handleWorkerRequest(new Request("https://mock.travelkit.dev/health"), {
      BUILD_SHA: "abc123def4567890",
      BUILD_TIMESTAMP: "2027-01-15T12:00:00Z",
    })
  ).json();
  assert.equal(prodHealth.buildSha, "abc123def4567890");
  assert.equal(prodHealth.buildTimestamp, "2027-01-15T12:00:00Z");

  // CF_VERSION_METADATA fallback
  const cfHealth = await (
    await handleWorkerRequest(new Request("https://mock.travelkit.dev/health"), {
      CF_VERSION_METADATA: { id: "cf-ver-999", timestamp: "2027-01-15T12:34:56Z" },
    })
  ).json();
  assert.equal(cfHealth.buildSha, "cf-ver-999");
  assert.equal(cfHealth.buildTimestamp, "2027-01-15T12:34:56Z");
});

test("v0.2.2 Issue #1: Cross-origin browser requests with Origin keep stable sessions, emit credentialed CORS, and support cookie + header + undici flows", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "cors-origin-test-secret" };
  const clientIp = "203.0.113.140";
  const browserOrigin = "https://travelkit.dev";
  const browserUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

  // 1. OPTIONS preflight with Origin echoes exact Origin, Access-Control-Allow-Credentials: true, Vary: Origin
  const preflight = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "OPTIONS",
      headers: {
        Origin: browserOrigin,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Duffel-Version, Content-Type, X-TravelKit-Session",
      },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), browserOrigin);
  assert.equal(preflight.headers.get("Access-Control-Allow-Credentials"), "true");
  assert.match(preflight.headers.get("Vary") ?? "", /\bOrigin\b/);
  assert.match(preflight.headers.get("Access-Control-Expose-Headers") ?? "", /X-TravelKit-Session/);

  // 2. Default cross-origin browser fetch (Origin + Sec-Fetch-Site + Mozilla UA, NO Cookie, NO X-TravelKit-Session):
  //    Search returns 201 and follow-up GET offer returns 200 (NOT 404 from minting a new session every request!)
  const crossOriginHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    Origin: browserOrigin,
    "Sec-Fetch-Site": "same-site",
    "User-Agent": browserUa,
    "CF-Connecting-IP": clientIp,
  };
  const searchRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: crossOriginHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(searchRes.status, 201);
  assert.equal(searchRes.headers.get("Access-Control-Allow-Origin"), browserOrigin);
  assert.equal(searchRes.headers.get("Access-Control-Allow-Credentials"), "true");
  assert.match(searchRes.headers.get("Vary") ?? "", /\bOrigin\b/);
  assert.equal(searchRes.headers.get("Set-Cookie"), null, "Cookieless cross-origin fetch must not mint ephemeral cookie");
  assert.equal(searchRes.headers.get("X-TravelKit-Session-Source"), "origin-ip-fallback");
  const session1 = searchRes.headers.get("X-TravelKit-Session");
  assert.match(session1 ?? "", /^origin-[a-f0-9]{24}$/);
  const offerId = (await searchRes.json()).data.offers[0].id;

  const getOfferRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/offers/${offerId}`, {
      headers: crossOriginHeaders,
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(getOfferRes.status, 200, "Follow-up GET offer with Origin header must find the offer (not 404)");
  assert.equal(getOfferRes.headers.get("X-TravelKit-Session"), session1);
  assert.equal(getOfferRes.headers.get("Access-Control-Allow-Origin"), browserOrigin);
  assert.equal(getOfferRes.headers.get("Access-Control-Allow-Credentials"), "true");
  assert.equal((await getOfferRes.json()).data.id, offerId);

  // 3. Cookie-based cross-origin browser flow (cookie issued same-origin on HTTPS with SameSite=None; Secure,
  //    then sent cross-origin with Origin header + Cookie)
  const bootstrapRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/", {
      headers: {
        Accept: "text/html",
        "User-Agent": browserUa,
        "CF-Connecting-IP": clientIp,
      },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  const setCookie = bootstrapRes.headers.get("Set-Cookie") ?? "";
  assert.match(setCookie, /; Secure; SameSite=None;/);
  const cookiePair = setCookie.split(";")[0];

  const cookieSearchRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: { ...crossOriginHeaders, Cookie: cookiePair },
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "CDG", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(cookieSearchRes.status, 201);
  assert.equal(cookieSearchRes.headers.get("X-TravelKit-Session-Source"), "cookie");
  const cookieOfferId = (await cookieSearchRes.json()).data.offers[0].id;

  const cookieReadRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/offers/${cookieOfferId}`, {
      headers: { ...crossOriginHeaders, Cookie: cookiePair },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(cookieReadRes.status, 200);
  assert.equal(cookieReadRes.headers.get("Access-Control-Allow-Origin"), browserOrigin);
  assert.equal(cookieReadRes.headers.get("Access-Control-Allow-Credentials"), "true");

  // IP-fallback visitor behind same IP cannot read the cookie-isolated offer
  const isolatedReadRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/offers/${cookieOfferId}`, {
      headers: crossOriginHeaders,
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(isolatedReadRes.status, 404);

  // 4. Explicit X-TravelKit-Session header with Origin works cleanly
  const headerFlowHeaders = { ...crossOriginHeaders, "X-TravelKit-Session": "browser-explicit-1" };
  const hdrSearch = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: headerFlowHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "AMS", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(hdrSearch.status, 201);
  assert.equal(hdrSearch.headers.get("X-TravelKit-Session-Source"), "header");
  const hdrOfferId = (await hdrSearch.json()).data.offers[0].id;
  const hdrRead = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/offers/${hdrOfferId}`, {
      headers: headerFlowHeaders,
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(hdrRead.status, 200);
  assert.equal(hdrRead.headers.get("Access-Control-Allow-Origin"), browserOrigin);
  assert.equal(hdrRead.headers.get("Access-Control-Allow-Credentials"), "true");

  // 5. Non-browser undici client (no Origin, Sec-Fetch-Mode: cors, User-Agent: node) uses ip-fallback & wildcard CORS
  const undiciRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: {
        "Sec-Fetch-Mode": "cors",
        "User-Agent": "node",
        "CF-Connecting-IP": clientIp,
      },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(undiciRes.status, 200);
  assert.equal(undiciRes.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(undiciRes.headers.get("Access-Control-Allow-Credentials"), null);
  assert.equal(undiciRes.headers.get("X-TravelKit-Session-Source"), "ip-fallback");

  // 6. Plain HTTP localhost same-origin browser gets SameSite=Lax (no Secure)
  const localHttpRes = await handleWorkerRequest(
    new Request("http://127.0.0.1:8787/health", {
      headers: { "Sec-Fetch-Site": "same-origin", "User-Agent": browserUa, "CF-Connecting-IP": clientIp },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.match(localHttpRes.headers.get("Set-Cookie") ?? "", /; SameSite=Lax;/);
  assert.doesNotMatch(localHttpRes.headers.get("Set-Cookie") ?? "", /; Secure;/);

  // 7. Origin: null must NOT be echoed with Allow-Credentials
  const nullOriginRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/health", {
      headers: { Origin: "null", "CF-Connecting-IP": clientIp },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(nullOriginRes.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(nullOriginRes.headers.get("Access-Control-Allow-Credentials"), null);
});

test("v0.2.2 Issues #3 & #4: Worker + BookingSessionDO serializes 4 parallel Duffel orders, parallel cancellations, and 10 parallel booking webhooks under async storage delay", async () => {
  for (const omitBlockConcurrencyWhile of [false, true]) {
    const { namespace } = createMockDurableObjectNamespace({
      delayMs: 2,
      omitBlockConcurrencyWhile,
    });
    const doStore = new DurableObjectSessionStore(namespace);
    const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-concurrency-v022" };
    const session = omitBlockConcurrencyWhile ? "do-conc-fallback" : "do-conc-bcw";
    const dfHeaders = {
      Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
      "X-TravelKit-Session": session,
    };

    // 1. 4 parallel Duffel orders with identical Idempotency-Key -> 1 unique order ID
    const orq = await (
      await handleWorkerRequest(
        new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
          method: "POST",
          headers: dfHeaders,
          body: JSON.stringify({
            data: {
              slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
              passengers: [{ type: "adult" }],
            },
          }),
        }),
        env,
        { now: () => FIXED_NOW_MS },
      )
    ).json();
    const offer = orq.data.offers[1];
    const orderBody = JSON.stringify({
      data: {
        type: "instant",
        selected_offers: [offer.id],
        passengers: [
          {
            id: offer.passengers[0].id,
            given_name: "Ada",
            family_name: "Lovelace",
            born_on: "1990-05-10",
          },
        ],
        payments: [{ type: "balance", amount: offer.total_amount, currency: offer.total_currency }],
      },
    });

    const parallelOrders = await Promise.all(
      Array.from({ length: 4 }, () =>
        handleWorkerRequest(
          new Request("https://mock.travelkit.dev/duffel/air/orders", {
            method: "POST",
            headers: { ...dfHeaders, "Idempotency-Key": "do-duffel-4x" },
            body: orderBody,
          }),
          env,
          { now: () => FIXED_NOW_MS },
        ),
      ),
    );
    for (const r of parallelOrders) assert.equal(r.status, 201);
    const orderBodies = await Promise.all(parallelOrders.map((r) => r.json()));
    assert.equal(new Set(orderBodies.map((b) => b.data.id)).size, 1);
    const orderId = orderBodies[0].data.id;
    assert.equal((await doStore.listKeys(`u:${session}`, "df_order:")).length, 1);

    // 2. Parallel confirmation of 2 distinct cancellation quotes for the same order -> 1x 200, 1x 409
    const [cxl1, cxl2] = await Promise.all([
      handleWorkerRequest(
        new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
          method: "POST",
          headers: dfHeaders,
          body: JSON.stringify({ data: { order_id: orderId } }),
        }),
        env,
        { now: () => FIXED_NOW_MS },
      ).then((r) => r.json()),
      handleWorkerRequest(
        new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
          method: "POST",
          headers: dfHeaders,
          body: JSON.stringify({ data: { order_id: orderId } }),
        }),
        env,
        { now: () => FIXED_NOW_MS },
      ).then((r) => r.json()),
    ]);

    const cancelConfirms = await Promise.all([
      handleWorkerRequest(
        new Request(
          `https://mock.travelkit.dev/duffel/air/order_cancellations/${cxl1.data.id}/actions/confirm`,
          { method: "POST", headers: dfHeaders },
        ),
        env,
        { now: () => FIXED_NOW_MS },
      ),
      handleWorkerRequest(
        new Request(
          `https://mock.travelkit.dev/duffel/air/order_cancellations/${cxl2.data.id}/actions/confirm`,
          { method: "POST", headers: dfHeaders },
        ),
        env,
        { now: () => FIXED_NOW_MS },
      ),
    ]);
    assert.equal(cancelConfirms.filter((r) => r.status === 200).length, 1);
    assert.equal(cancelConfirms.filter((r) => r.status === 409).length, 1);

    // 3. 10 parallel OCTO bookings -> ALL 10 webhook events recorded in DO without lost updates!
    const whSession = `${session}-10wh`;
    const octoHeaders = {
      Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
      "Content-Type": "application/json",
      "X-TravelKit-Session": whSession,
    };
    const octoAvail = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/octo/availability", {
        method: "POST",
        headers: octoHeaders,
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          localDateStart: "2027-07-01",
        }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    );
    assert.equal(octoAvail.status, 200);
    const octoSlots = await octoAvail.json();

    const tenBookings = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        handleWorkerRequest(
          new Request("https://mock.travelkit.dev/octo/bookings", {
            method: "POST",
            headers: octoHeaders,
            body: JSON.stringify({
              productId: "prod_tk_bosphorus_cruise",
              optionId: "opt_standard",
              availabilityId: octoSlots[0].id,
              unitItems: [{ unitId: "unit_adult" }],
              resellerReference: `do-wh-${i + 1}`,
            }),
          }),
          env,
          { now: () => FIXED_NOW_MS },
        ).then(async (r) => {
          assert.equal(r.status, 200);
          return r.json();
        }),
      ),
    );
    const whRes = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/_control/webhooks?provider=octo", {
        headers: octoHeaders,
      }),
      env,
      { now: () => FIXED_NOW_MS },
    );
    const whBody = await whRes.json();
    assert.equal(
      whBody.count,
      10,
      `Expected all 10 parallel DO webhook records preserved (omitBlockConcurrencyWhile=${omitBlockConcurrencyWhile}), got ${whBody.count}`,
    );
    const recordedIds = new Set(whBody.events.map((e) => e.resourceId));
    for (const bk of tenBookings) {
      assert.ok(recordedIds.has(bk.uuid), `Missing DO webhook for ${bk.uuid}`);
    }
  }
});

test("v0.2.3 #2: Full BookingSessionDO session NEVER evicts lock keys during 5 parallel RateHawk cancellations", async () => {
  const { namespace, instances } = createMockDurableObjectNamespace({ delayMs: 2 });
  const doStore = new DurableObjectSessionStore(namespace);
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-lock-evict-secret" };
  const session = "rh-full-cap-session";
  const basic = `Basic ${btoa("tk_etg_key_id:tk_etg_demo_secret")}`;
  const rhHeaders = {
    Authorization: basic,
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  // 1. Pre-fill the DO session to MAX_KEYS_PER_SESSION entries so the session is at full capacity
  await doStore.setMany(
    `u:${session}`,
    Array.from({ length: MAX_KEYS_PER_SESSION }, (_, i) => ({
      key: `filler:${i + 1}`,
      value: { idx: i + 1 },
      ttlSeconds: 1200 + i + 1,
    })),
  );

  // 2. Create and confirm a RateHawk order on the full session (1800s TTL)
  const serp = await (
    await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
        method: "POST",
        headers: rhHeaders,
        body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395, currency: "EUR" }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    )
  ).json();
  const pb = await (
    await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
        method: "POST",
        headers: rhHeaders,
        body: JSON.stringify({ hash: serp.data.hotels[0].rates[0].book_hash }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    )
  ).json();
  const form = await (
    await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/form", {
        method: "POST",
        headers: rhHeaders,
        body: JSON.stringify({
          partner_order_id: "rh-full-sess-ord-1",
          book_hash: pb.data.hotels[0].rates[0].book_hash,
        }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    )
  ).json();
  const finishRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers: rhHeaders,
      body: JSON.stringify({
        partner: { partner_order_id: "rh-full-sess-ord-1" },
        payment_type: form.data.payment_types[0],
        user: { email: "ada@example.test" },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(finishRes.status, 200);

  // Confirm DO session is at exact MAX_KEYS_PER_SESSION capacity and RateHawk order is intact
  const kvKeysBefore = await doStore.listKeys(`u:${session}`);
  assert.equal(kvKeysBefore.length, MAX_KEYS_PER_SESSION, `DO session must be full at ${MAX_KEYS_PER_SESSION} kv entries`);
  const ordVal = await doStore.get(`u:${session}`, "rh_ord:rh-full-sess-ord-1");
  assert.ok(ordVal, "RateHawk order must exist before parallel cancel burst");

  // Direct verification: a 5s lock cannot be evicted by 10 writes into a full 200-entry DO session
  assert.equal(await doStore.setIfAbsent(`u:${session}`, "rh_ord_lk:probe", { t: 1 }, 5), true);
  for (let i = 1; i <= 10; i++) {
    await doStore.set(`u:${session}`, `filler:post-${i}`, { idx: i }, 7200);
  }
  assert.deepEqual(await doStore.get(`u:${session}`, "rh_ord_lk:probe"), { t: 1 });
  assert.equal(await doStore.setIfAbsent(`u:${session}`, "rh_ord_lk:probe", { t: 2 }, 5), false);
  await doStore.delete(`u:${session}`, "rh_ord_lk:probe");

  // 3. Fire 5 parallel RateHawk cancellations AND concurrent filler writes that trigger capacity eviction
  const cancelPromises = Array.from({ length: 5 }, () =>
    handleWorkerRequest(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
        method: "POST",
        headers: rhHeaders,
        body: JSON.stringify({ partner_order_id: "rh-full-sess-ord-1" }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    ),
  );
  const fillerWrites = Array.from({ length: 5 }, (_, i) =>
    doStore.set(`u:${session}`, `filler:burst-${i}`, { burst: i }, 7200),
  );
  const [cancelResponses] = await Promise.all([Promise.all(cancelPromises), Promise.all(fillerWrites)]);

  assert.equal(
    cancelResponses.filter((r) => r.status === 200).length,
    1,
    "Strictly 1 of 5 parallel RateHawk cancellations must succeed in a 200-entry full DO session",
  );
  assert.equal(
    cancelResponses.filter((r) => r.status === 409).length,
    4,
    "Remaining 4 parallel cancellations must return 409 conflict",
  );

  // Verify lock keys were stored outside kv: and cleaned up properly
  const doEntry = instances.get(`u:${session}`);
  const remainingLocks = Array.from(doEntry.mock.kv.keys()).filter((k) => k.startsWith("lock:"));
  assert.equal(remainingLocks.length, 0, "Released lock keys should be cleaned up");
});

test("v0.2.3 #3: Cookieless cross-origin sites sharing an IP are isolated by Origin and cannot read each other's passenger data", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "cross-origin-iso-secret" };
  const sharedIp = "203.0.113.210";
  const browserUa =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

  const siteAHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    Origin: "https://site-a.example",
    "Sec-Fetch-Site": "cross-site",
    "User-Agent": browserUa,
    "CF-Connecting-IP": sharedIp,
  };
  const siteBHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    Origin: "https://site-b.example",
    "Sec-Fetch-Site": "cross-site",
    "User-Agent": browserUa,
    "CF-Connecting-IP": sharedIp,
  };

  // 1. Site A creates a Duffel offer request & books an order with sensitive passenger name
  const orqRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: siteAHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(orqRes.status, 201);
  assert.equal(orqRes.headers.get("X-TravelKit-Session-Source"), "origin-ip-fallback");
  const siteASession = orqRes.headers.get("X-TravelKit-Session") ?? "";
  assert.match(siteASession, /^origin-[a-f0-9]{24}$/);
  const offer = (await orqRes.json()).data.offers[0];

  const ordRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers: siteAHeaders,
      body: JSON.stringify({
        data: {
          type: "instant",
          selected_offers: [offer.id],
          passengers: [
            {
              id: offer.passengers[0].id,
              given_name: "SecretPassenger",
              family_name: "Lovelace",
              born_on: "1990-05-10",
            },
          ],
          payments: [{ type: "balance", amount: offer.total_amount, currency: offer.total_currency }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(ordRes.status, 201);
  const orderId = (await ordRes.json()).data.id;

  // 2. Site A CAN read its own order (200) across cookieless requests
  const siteARead = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/orders/${orderId}`, {
      headers: siteAHeaders,
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(siteARead.status, 200);
  assert.equal(siteARead.headers.get("X-TravelKit-Session"), siteASession);
  assert.equal((await siteARead.json()).data.passengers[0].given_name, "SecretPassenger");

  // 3. Site B on the EXACT SAME IP gets 404 and CANNOT read Site A's order or passenger PII!
  const siteBRead = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/orders/${orderId}`, {
      headers: siteBHeaders,
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(siteBRead.status, 404, "Site B sharing IP must NOT read Site A's Duffel order");
  const siteBSession = siteBRead.headers.get("X-TravelKit-Session") ?? "";
  assert.match(siteBSession, /^origin-[a-f0-9]{24}$/);
  assert.notEqual(siteBSession, siteASession);

  // 4. Explicit X-TravelKit-Session with reserved 'origin-' prefix is rejected with 400
  const spoofOrigin = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/orders/${orderId}`, {
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "CF-Connecting-IP": sharedIp,
        "X-TravelKit-Session": siteASession,
      },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(spoofOrigin.status, 400);
});

test("v0.2.3 #4: Cookieless non-Origin clients with User-Agent: Mozilla/5.0 (without Sec-Fetch-Site: same-origin) keep stable HMAC-IP session (POST 201 -> GET 200)", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "non-origin-ua-secret" };
  const clientIp = "203.0.113.225";
  const spoofedUaHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0",
    Accept: "*/*",
    "CF-Connecting-IP": clientIp,
  };

  // 1. POST without Origin, without Cookie, without Sec-Fetch-Site -> uses ip-fallback (NO Set-Cookie)
  const searchRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: spoofedUaHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(searchRes.status, 201);
  assert.equal(searchRes.headers.get("Set-Cookie"), null);
  assert.equal(searchRes.headers.get("X-TravelKit-Session-Source"), "ip-fallback");
  const sessionId = searchRes.headers.get("X-TravelKit-Session");
  assert.match(sessionId ?? "", /^ip-[a-f0-9]{24}$/);
  const offerId = (await searchRes.json()).data.offers[0].id;

  // 2. Follow-up GET with NO cookie jar and even with browser-like Accept: text/html, */* -> 200 (NOT 404!)
  const getRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/offers/${offerId}`, {
      headers: {
        ...spoofedUaHeaders,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(getRes.status, 200, "Cookieless non-Origin client with Mozilla/5.0 UA must get 200 (not 404)");
  assert.equal(getRes.headers.get("X-TravelKit-Session"), sessionId);
  assert.equal(getRes.headers.get("Set-Cookie"), null);
  assert.equal((await getRes.json()).data.id, offerId);
});

test("Item 7: Expedia Rapid 20-hotel search through Worker + BookingSessionDO performs 1 batched setMany DO RPC and 1 storage.put", async () => {
  const { namespace, instances, rpcCalls } = createMockDurableObjectNamespace();
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-batch-secret" };
  const auth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", FIXED_TS_SEC);
  const session = "worker-expedia-batch-20";
  const headers = {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "198.51.100.77",
    "X-TravelKit-Session": session,
  };

  const query = new URLSearchParams({
    checkin: "2027-06-10",
    checkout: "2027-06-12",
    currency: "USD",
    country_code: "US",
    language: "en-US",
    occupancy: "2",
    sales_channel: "website",
    sales_environment: "hotel_only",
  });
  for (let i = 10001; i <= 10020; i++) query.append("property_id", String(i));

  const availRes = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?${query}`, {
      headers,
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(availRes.status, 200);
  const avail = await availRes.json();
  assert.equal(avail.length, 20);

  const writeRpcs = rpcCalls.filter((c) => c.op === "set" || c.op === "setMany");
  assert.deepEqual(
    writeRpcs,
    [{ session: `u:${session}`, op: "setMany" }],
    `Expected strictly 1 setMany DO RPC (not 120 sequential set RPCs), got ${JSON.stringify(writeRpcs)}`,
  );

  const doEntry = instances.get(`u:${session}`);
  assert.ok(doEntry);
  assert.equal(
    doEntry.mock.getPutCalls(),
    1,
    `Expected strictly 1 batched storage.put call, got ${doEntry.mock.getPutCalls()}`,
  );
  const storedQuotes = Array.from(doEntry.mock.kv.keys()).filter((k) => k.startsWith("kv:quote:"));
  assert.ok(storedQuotes.length >= 40 && storedQuotes.length <= 120);

  // Follow-up price check on first and last quotes succeeds
  const firstHref = Object.values(avail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const lastProp = avail[avail.length - 1];
  const lastRoom = lastProp.rooms[lastProp.rooms.length - 1];
  const lastRate = lastRoom.rates[lastRoom.rates.length - 1];
  const lastHref = Object.values(lastRate.bed_groups)[0].links.price_check.href;

  for (const href of [firstHref, lastHref]) {
    const pcRes = await handleWorkerRequest(
      new Request(`https://mock.travelkit.dev/expedia-rapid${href}`, { headers }),
      env,
      { now: () => FIXED_NOW_MS },
    );
    assert.equal(pcRes.status, 200);
    assert.equal((await pcRes.json()).status, "matched");
  }
});

test("Item 26: Worker CORS preflight and origin responses allow Octo-Capabilities", async () => {
  const preflight = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/products", {
      method: "OPTIONS",
      headers: {
        Origin: "https://travelkit.dev",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "Authorization, Octo-Capabilities",
      },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "https://travelkit.dev");
  assert.match(preflight.headers.get("Access-Control-Allow-Headers") ?? "", /\bOcto-Capabilities\b/);

  const productsRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/octo/products", {
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "Octo-Capabilities": "octo/pricing",
        Origin: "https://travelkit.dev",
      },
    }),
  );
  assert.equal(productsRes.status, 200);
  assert.match(productsRes.headers.get("Access-Control-Allow-Headers") ?? "", /\bOcto-Capabilities\b/);
});

test("Item 27: BookingSessionDO purges expired keys first and spares active Duffel orders across 70+ searches exceeding session cap", async () => {
  const { namespace } = createMockDurableObjectNamespace();
  const doStore = new DurableObjectSessionStore(namespace);
  const env = { BOOKING_SESSIONS: namespace, SESSION_HASH_SECRET: "do-evict-order-secret" };
  const session = "do-order-survives-searches";
  const dfHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  // Seed some expired ephemeral entries to verify expired purge runs first
  await doStore.setMany(
    `u:${session}`,
    Array.from({ length: 10 }, (_, i) => ({
      key: `quote:already-expired-${i}`,
      value: { i },
      ttlSeconds: -10,
    })),
  );

  // 1. Create a Duffel order in the DO session
  const firstSearch = await (
    await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
        method: "POST",
        headers: dfHeaders,
        body: JSON.stringify({
          data: {
            slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
            passengers: [{ type: "adult" }],
          },
        }),
      }),
      env,
      { now: () => FIXED_NOW_MS },
    )
  ).json();
  const offer = firstSearch.data.offers[1];

  const ordRes = await handleWorkerRequest(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers: dfHeaders,
      body: JSON.stringify({
        data: {
          type: "instant",
          selected_offers: [offer.id],
          passengers: [
            {
              id: offer.passengers[0].id,
              given_name: "Ada",
              family_name: "Lovelace",
              born_on: "1990-05-10",
            },
          ],
          payments: [{ type: "balance", amount: offer.total_amount, currency: offer.total_currency }],
        },
      }),
    }),
    env,
    { now: () => FIXED_NOW_MS },
  );
  assert.equal(ordRes.status, 201);
  const orderId = (await ordRes.json()).data.id;

  // 2. Flood the DO session with 70 Duffel searches (210 offers) + 6 full 20-hotel Expedia searches (> 500 cap!)
  //    using advancing mock timestamps so rate limit resets cleanly across minutes.
  let nowCursor = FIXED_NOW_MS;
  for (let i = 0; i < 70; i++) {
    if (i > 0 && i % 50 === 0) nowCursor += 61_000;
    const res = await handleWorkerRequest(
      new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
        method: "POST",
        headers: dfHeaders,
        body: JSON.stringify({
          data: {
            slices: [{ origin: "IST", destination: "AMS", departure_date: "2027-07-01" }],
            passengers: [{ type: "adult" }],
          },
        }),
      }),
      env,
      { now: () => nowCursor },
    );
    assert.equal(res.status, 201);
  }

  const eanAuth = await createEanAuthHeader("tk_demo_key", "tk_demo_secret", Math.floor(nowCursor / 1000));
  const expQuery = new URLSearchParams({
    checkin: "2027-06-10",
    checkout: "2027-06-12",
    currency: "USD",
    country_code: "US",
    language: "en-US",
    occupancy: "2",
    sales_channel: "website",
    sales_environment: "hotel_only",
  });
  for (let i = 10001; i <= 10020; i++) expQuery.append("property_id", String(i));
  for (let i = 0; i < 6; i++) {
    const res = await handleWorkerRequest(
      new Request(`https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?${expQuery}`, {
        headers: {
          Authorization: eanAuth,
          Accept: "application/json",
          "Customer-Ip": "198.51.100.78",
          "X-TravelKit-Session": session,
        },
      }),
      env,
      { now: () => nowCursor },
    );
    assert.equal(res.status, 200);
  }

  // Session cap is enforced at MAX_KEYS_PER_SESSION
  const remainingKeys = await doStore.listKeys(`u:${session}`);
  assert.ok(remainingKeys.length <= MAX_KEYS_PER_SESSION);

  // 3. The Duffel order MUST STILL BE READABLE (200 OK)!
  const readOrder = await handleWorkerRequest(
    new Request(`https://mock.travelkit.dev/duffel/air/orders/${orderId}`, {
      headers: dfHeaders,
    }),
    env,
    { now: () => nowCursor },
  );
  assert.equal(readOrder.status, 200, "Active Duffel order in DO must survive heavy search traffic");
  assert.equal((await readOrder.json()).data.id, orderId);
});
