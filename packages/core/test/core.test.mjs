import assert from "node:assert/strict";
import test from "node:test";
import {
  CORS_ALLOW_HEADERS,
  COUNTRIES,
  CURRENCIES,
  DEFAULT_TIMEOUT_SCENARIO_DELAY_MS,
  InMemorySessionStore,
  KNOWN_SCENARIOS,
  MAX_CLOCK_OFFSET_SECONDS,
  MAX_IDEMPOTENCY_KEY_LENGTH,
  MAX_KEYS_PER_SESSION,
  MAX_STORAGE_KEY_BYTES,
  MAX_STORAGE_VALUE_BYTES,
  SYNTHETIC_USD_RATES,
  StorageValueTooLargeError,
  appendVaryHeader,
  applyCorsHeaders,
  asArray,
  asFiniteNumber,
  asNonEmptyString,
  asObject,
  asOptionalString,
  asPositiveInt,
  buildPreflightResponse,
  computeTimeoutExtraDelayMs,
  createPrng,
  diffNights,
  formatIsoDurationMinutes,
  formatMinorUnits,
  formatWallClockInZone,
  getSessionKeyEvictionPriority,
  getTimeZoneOffsetMinutes,
  hashStringToSeed,
  isValidCorsOrigin,
  jsonResponse,
  normalizeIpForRateLimit,
  parseIsoDurationMinutes,
  parseMockControlHeaders,
  readFlexibleBody,
  readLimitedBody,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  safeDecodePathSegment,
  sha512Hex,
  timingSafeEqual,
  usdToMinorUnits,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  withSessionLock,
  zonedWallClockToUtcMs,
} from "../dist/index.js";

test("synced TravelKit reference datasets are populated", () => {
  assert.ok(CURRENCIES.length >= 140, "expected ISO 4217 currencies");
  assert.ok(COUNTRIES.length >= 200, "expected ISO 3166-1 countries");
});

test("mulberry32 PRNG is deterministic for the same seed", () => {
  const seed = hashStringToSeed("travelkit-seed-42");
  const a = createPrng(seed);
  const b = createPrng(seed);
  const seqA = [a(), a(), a(), a()];
  const seqB = [b(), b(), b(), b()];
  assert.deepEqual(seqA, seqB);
});

test("integer minor-unit money formatting respects ISO 4217 minorUnits", () => {
  assert.equal(formatMinorUnits(14500, "USD"), "145.00");
  assert.equal(formatMinorUnits(15200, "JPY"), "15200");
  assert.equal(formatMinorUnits(44515, "KWD"), "44.515");
  assert.ok(usdToMinorUnits(100, "JPY") > 10000);
});

test("calendar date utilities calculate exact stay nights", () => {
  assert.equal(diffNights("2027-06-10", "2027-06-13"), 3);
  assert.equal(diffNights("2027-06-13", "2027-06-10"), -3);
  assert.equal(diffNights("2027-02-30", "2027-03-02"), null);
});

test("Web Crypto SHA-512 and timingSafeEqual work cleanly", async () => {
  const digest = await sha512Hex("abc");
  assert.equal(digest.length, 128);
  assert.equal(timingSafeEqual(digest, digest), true);
  assert.equal(timingSafeEqual(digest, `${digest.slice(0, -1)}0`), false);
});

test("InMemorySessionStore enforces TTL and per-minute rate limit", async () => {
  const store = new InMemorySessionStore();
  await store.set("s1", "k1", { hello: "world" }, 60);
  assert.deepEqual(await store.get("s1", "k1"), { hello: "world" });
  assert.equal(await store.get("s2", "k1"), null);

  const r1 = await store.checkRateLimit("s1", 2, 1_700_000_000_000);
  const r2 = await store.checkRateLimit("s1", 2, 1_700_000_005_000);
  const r3 = await store.checkRateLimit("s1", 2, 1_700_000_010_000);
  assert.equal(r1.exceeded, false);
  assert.equal(r1.remaining, 1);
  assert.equal(r2.exceeded, false);
  assert.equal(r2.remaining, 0);
  assert.equal(r3.exceeded, true);
});

test("readLimitedBody enforces Content-Length and streaming UTF-8 byte limits", async () => {
  // 1. Pre-check Content-Length rejects immediately without reading stream
  let pulled = false;
  const streamNeverRead = new ReadableStream({
    pull(controller) {
      pulled = true;
      controller.enqueue(new TextEncoder().encode("small"));
      controller.close();
    },
  });
  const clReq = new Request("https://mock.travelkit.dev/test", {
    method: "POST",
    headers: { "Content-Length": "1024" },
    body: streamNeverRead,
    duplex: "half",
  });
  const clRes = await readLimitedBody(clReq, 64);
  assert.equal(clRes.ok, false);
  assert.equal(clRes.status, 413);
  assert.equal(pulled, false);

  // 2. Multi-byte UTF-8 characters (3 bytes each) are counted by byte length, not JS string length
  let cancelled = false;
  let chunksSent = 0;
  const chunkedUtf8 = new ReadableStream({
    pull(controller) {
      chunksSent += 1;
      // 10 '€' chars = 30 UTF-8 bytes per chunk
      controller.enqueue(new TextEncoder().encode("€".repeat(10)));
      if (chunksSent >= 10) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });
  const utf8Req = new Request("https://mock.travelkit.dev/test", {
    method: "POST",
    body: chunkedUtf8,
    duplex: "half",
  });
  const utf8Res = await readLimitedBody(utf8Req, 50);
  assert.equal(utf8Res.ok, false);
  assert.equal(utf8Res.status, 413);
  assert.equal(cancelled, true);
  assert.equal(chunksSent, 2, "stream must abort as soon as byte limit is crossed");

  // 3. Valid JSON object succeeds; null/array/malformed return 400
  const okJson = await readLimitedJsonBody(
    new Request("https://mock.travelkit.dev/test", {
      method: "POST",
      body: JSON.stringify({ ok: true }),
    }),
    1024,
  );
  assert.equal(okJson.ok, true);
  assert.deepEqual(okJson.data, { ok: true });

  const nullJson = await readLimitedJsonBody(
    new Request("https://mock.travelkit.dev/test", { method: "POST", body: "null" }),
    1024,
  );
  assert.equal(nullJson.ok, false);
  assert.equal(nullJson.status, 400);

  // 4. Null body fallback
  const emptyBodyRes = await readLimitedBody(
    new Request("https://mock.travelkit.dev/test", { method: "POST" }),
    64,
  );
  assert.equal(emptyBodyRes.ok, true);
  assert.equal(emptyBodyRes.text, "");
});

test("safeDecodePathSegment decodes valid segments and returns null on malformed URI sequences", () => {
  assert.equal(safeDecodePathSegment("abc%20123"), "abc 123");
  assert.equal(safeDecodePathSegment("%E0%A4%A"), null);
  assert.equal(safeDecodePathSegment("%"), null);
});

test("InMemorySessionStore bounds total sessions and prunes stale rate-limit buckets", async () => {
  const store = new InMemorySessionStore({ maxSessions: 3, maxKeysPerSession: 5 });
  await store.set("s1", "k", 1, 60);
  await store.set("s2", "k", 2, 60);
  await store.set("s3", "k", 3, 60);
  // Adding 4th session evicts oldest ("s1")
  await store.set("s4", "k", 4, 60);

  assert.equal(await store.get("s1", "k"), null);
  assert.equal(await store.get("s2", "k"), 2);
  assert.equal(await store.get("s4", "k"), 4);

  // Stale rate-limit buckets are pruned across minute windows
  const t0 = 1_700_000_000_000;
  await store.checkRateLimit("b1", 10, t0);
  await store.checkRateLimit("b2", 10, t0);
  await store.checkRateLimit("b3", 10, t0);
  // Advance to next minute window -> old buckets pruned, new bucket works cleanly
  const rNext = await store.checkRateLimit("b4", 10, t0 + 60_000);
  assert.equal(rNext.exceeded, false);
  assert.equal(rNext.remaining, 9);
});

test("validateStorageKeyPart and validateOptionalStorageKeyPart enforce 255-char and control-char bounds", () => {
  assert.equal(MAX_IDEMPOTENCY_KEY_LENGTH, 255);
  assert.equal(MAX_STORAGE_KEY_BYTES, 1024);

  const exact255 = "k".repeat(255);
  assert.deepEqual(validateStorageKeyPart(`  ${exact255}  `, "Idempotency-Key"), {
    ok: true,
    value: exact255,
  });

  const tooLong = validateStorageKeyPart("k".repeat(256), "Idempotency-Key");
  assert.equal(tooLong.ok, false);

  for (const bad of ["abc\u0000def", "abc\ndef", "abc\rdef", "abc\tdef", "abc\u007fdef"]) {
    const res = validateStorageKeyPart(bad, "clientReference");
    assert.equal(res.ok, false, `expected control char rejection for ${JSON.stringify(bad)}`);
  }

  assert.equal(validateStorageKeyPart("   ", "clientReference").ok, false);

  assert.deepEqual(validateOptionalStorageKeyPart(undefined, "Idempotency-Key"), {
    ok: true,
    value: undefined,
  });
  assert.deepEqual(validateOptionalStorageKeyPart(null, "Idempotency-Key"), {
    ok: true,
    value: undefined,
  });
  assert.deepEqual(validateOptionalStorageKeyPart("   ", "Idempotency-Key"), {
    ok: true,
    value: undefined,
  });
  assert.deepEqual(validateOptionalStorageKeyPart(exact255, "Idempotency-Key"), {
    ok: true,
    value: exact255,
  });
  assert.equal(validateOptionalStorageKeyPart("k".repeat(256), "Idempotency-Key").ok, false);
  assert.equal(validateOptionalStorageKeyPart("bad\u0000key", "Idempotency-Key").ok, false);
  assert.equal(validateOptionalStorageKeyPart(12345, "Idempotency-Key").ok, false);
});

test("jsonResponse includes X-Content-Type-Options: nosniff and Cache-Control: no-store", () => {
  const res = jsonResponse({ ok: true });
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.equal(res.headers.get("X-TravelKit-Mock"), "true");
});

test("InMemorySessionStore enforces MAX_STORAGE_VALUE_BYTES with StorageValueTooLargeError", async () => {
  const store = new InMemorySessionStore();
  const oversized = { blob: "x".repeat(MAX_STORAGE_VALUE_BYTES + 1) };
  await assert.rejects(
    () => store.set("s1", "oversized", oversized, 60),
    (err) => err instanceof StorageValueTooLargeError && err.status === 413,
  );
});

test("normalizeIpForRateLimit collapses IPv6 addresses to /64 and IPv4-mapped IPv6 to IPv4", () => {
  assert.equal(normalizeIpForRateLimit("198.51.100.42"), "198.51.100.42");
  assert.equal(
    normalizeIpForRateLimit("2001:0db8:0000:0001:aaaa:bbbb:cccc:dddd"),
    "2001:db8:0:1::/64",
  );
  assert.equal(normalizeIpForRateLimit("2001:db8:0:1::9999"), "2001:db8:0:1::/64");
  assert.equal(normalizeIpForRateLimit("[2001:db8:0:1::42%eth0]"), "2001:db8:0:1::/64");
  assert.equal(normalizeIpForRateLimit("::1"), "0:0:0:0::/64");
  assert.equal(normalizeIpForRateLimit("::ffff:198.51.100.42"), "198.51.100.42");
  assert.equal(normalizeIpForRateLimit("::ffff:c633:642a"), "198.51.100.42");
});

test("parseMockControlHeaders tracks invalidScenario and latencyExplicit, and computeTimeoutExtraDelayMs avoids double-sleep", () => {
  const valid = parseMockControlHeaders(new Headers({ "X-TravelKit-Scenario": "timeout" }));
  assert.equal(valid.scenario, "timeout");
  assert.equal(valid.invalidScenario, null);
  assert.equal(valid.latencyExplicit, false);
  assert.equal(computeTimeoutExtraDelayMs(valid, 0), DEFAULT_TIMEOUT_SCENARIO_DELAY_MS);

  const instant = parseMockControlHeaders(
    new Headers({ "X-TravelKit-Scenario": "timeout", "X-TravelKit-Latency": "0" }),
  );
  assert.equal(instant.latencyExplicit, true);
  assert.equal(instant.latencyMs, 0);
  assert.equal(computeTimeoutExtraDelayMs(instant, 0), 0);

  const custom = parseMockControlHeaders(
    new Headers({ "X-TravelKit-Scenario": "timeout", "X-TravelKit-Latency": "60" }),
  );
  assert.equal(computeTimeoutExtraDelayMs(custom, 60), 0);

  const bad = parseMockControlHeaders(new Headers({ "X-TravelKit-Scenario": "banana" }));
  assert.equal(bad.scenario, null);
  assert.equal(bad.invalidScenario, "banana");
  assert.ok(KNOWN_SCENARIOS.includes("timeout"));
});

test("IANA timezone wall-clock conversion handles DST and overnight rollovers cleanly", () => {
  // Winter IST (+03) -> LHR (+00): 2027-01-15 08:15 IST = 05:15Z, +245m = 09:20Z = 09:20 LHR
  const depWinter = zonedWallClockToUtcMs("2027-01-15", 8, 15, 0, "Europe/Istanbul");
  assert.equal(new Date(depWinter).toISOString(), "2027-01-15T05:15:00.000Z");
  assert.equal(formatWallClockInZone(depWinter + 245 * 60_000, "Europe/London"), "2027-01-15T09:20:00");
  assert.equal(getTimeZoneOffsetMinutes(depWinter, "Europe/London"), 0);

  // Summer IST (+03) -> LHR (+01 BST): 2027-06-15 08:15 IST = 05:15Z, +245m = 09:20Z = 10:20 LHR
  const depSummer = zonedWallClockToUtcMs("2027-06-15", 8, 15, 0, "Europe/Istanbul");
  assert.equal(new Date(depSummer).toISOString(), "2027-06-15T05:15:00.000Z");
  assert.equal(formatWallClockInZone(depSummer + 245 * 60_000, "Europe/London"), "2027-06-15T10:20:00");
  assert.equal(getTimeZoneOffsetMinutes(depSummer, "Europe/London"), 60);

  // Duration helpers round-trip
  assert.equal(formatIsoDurationMinutes(245), "PT4H5M");
  assert.equal(formatIsoDurationMinutes(120), "PT2H");
  assert.equal(formatIsoDurationMinutes(45), "PT45M");
  assert.equal(parseIsoDurationMinutes("PT4H5M"), 245);
  assert.equal(parseIsoDurationMinutes("PT7H10M"), 430);
});

test("InMemorySessionStore setIfAbsent serializes parallel calls atomically and supports listKeys + virtual clock", async () => {
  const store = new InMemorySessionStore();

  const results = await Promise.all([
    store.setIfAbsent("s1", "lock:1", { owner: "a" }, 60),
    store.setIfAbsent("s1", "lock:1", { owner: "b" }, 60),
    store.setIfAbsent("s1", "lock:1", { owner: "c" }, 60),
  ]);
  assert.equal(results.filter(Boolean).length, 1);
  assert.deepEqual(await store.get("s1", "lock:1"), { owner: "a" });

  // Expired key can be re-claimed via setIfAbsent
  await store.set("s1", "exp:1", "old", -1);
  assert.equal(await store.setIfAbsent("s1", "exp:1", "new", 60), true);
  assert.equal(await store.get("s1", "exp:1"), "new");

  // listKeys filters by prefix
  const lockKeys = await store.listKeys("s1", "lock:");
  assert.deepEqual(lockKeys, ["lock:1"]);

  // Virtual clock advances and clamps safely to 365 days
  assert.equal(await store.getClockOffsetMs("s1"), 0);
  await store.advanceClockMs("s1", 3_600_000);
  const resolved = await resolveVirtualNowMs(store, "s1", 1_000_000_000_000, 600);
  assert.equal(resolved.sessionOffsetMs, 3_600_000);
  assert.equal(resolved.headerOffsetMs, 600_000);
  assert.equal(resolved.nowMs, 1_000_004_200_000);

  const clamped = await store.advanceClockMs("s1", MAX_CLOCK_OFFSET_SECONDS * 2000);
  assert.equal(clamped, MAX_CLOCK_OFFSET_SECONDS * 1000);
  assert.equal(await store.setClockOffsetMs("s1", 0), 0);
});

test("readFlexibleBody supports JSON, urlencoded, and multipart/form-data with strict size bounds, and type helpers guard inputs", async () => {
  const fd = new FormData();
  fd.set("package_id", "moshi-moshi-7days-1gb");
  fd.set("quantity", "2");
  const mpRes = await readFlexibleBody(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", { method: "POST", body: fd }),
  );
  assert.equal(mpRes.ok, true);
  assert.equal(mpRes.format, "multipart");
  assert.equal(mpRes.data.package_id, "moshi-moshi-7days-1gb");
  assert.equal(mpRes.data.quantity, "2");

  const formRes = await readFlexibleBody(
    new Request("https://mock.travelkit.dev/airalo/v2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "grant_type=client_credentials&client_id=tk_test",
    }),
  );
  assert.equal(formRes.ok, true);
  assert.equal(formRes.format, "urlencoded");
  assert.equal(formRes.data.client_id, "tk_test");

  const bigFd = new FormData();
  bigFd.set("blob", "a".repeat(2048));
  const overRes = await readFlexibleBody(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", { method: "POST", body: bigFd }),
    512,
  );
  assert.equal(overRes.ok, false);
  assert.equal(overRes.status, 413);

  assert.deepEqual(asObject({ a: 1 }), { a: 1 });
  assert.equal(asObject([1]), null);
  assert.equal(asObject(null), null);
  assert.deepEqual(asArray([1, 2]), [1, 2]);
  assert.equal(asArray({}), null);
  assert.equal(asNonEmptyString(" hi "), "hi");
  assert.equal(asNonEmptyString(123), null);
  assert.deepEqual(asOptionalString(undefined), { ok: true, value: undefined });
  assert.deepEqual(asOptionalString(123), { ok: false });
  assert.equal(asFiniteNumber(42.5), 42.5);
  assert.equal(asFiniteNumber(Number.NaN), null);
  assert.equal(asPositiveInt(3, 10), 3);
  assert.equal(asPositiveInt(0, 10), null);
  assert.equal(asPositiveInt("3", 10), null);
});

test("InMemorySessionStore.appendToList preserves all parallel appends with FIFO bounds and withSessionLock serializes critical sections", async () => {
  const store = new InMemorySessionStore();

  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      store.appendToList("s1", "events", { id: i + 1 }, 60, { maxItems: 25, maxBytes: 16 * 1024 }),
    ),
  );
  const items = await store.get("s1", "events");
  assert.equal(items.length, 20);
  assert.deepEqual(
    items.map((x) => x.id).sort((a, b) => a - b),
    Array.from({ length: 20 }, (_, i) => i + 1),
  );

  // maxItems FIFO cap
  for (let i = 21; i <= 30; i++) {
    await store.appendToList("s1", "events", { id: i }, 60, { maxItems: 25 });
  }
  const trimmed = await store.get("s1", "events");
  assert.equal(trimmed.length, 25);
  assert.equal(trimmed[0].id, 6);
  assert.equal(trimmed[24].id, 30);

  // Oversized single item throws StorageValueTooLargeError
  await assert.rejects(
    () => store.appendToList("s1", "oversize", "x".repeat(MAX_STORAGE_VALUE_BYTES + 1), 60),
    StorageValueTooLargeError,
  );

  // withSessionLock serializes async read-modify-write counters cleanly
  await store.set("s1", "counter", 0, 60);
  await Promise.all(
    Array.from({ length: 10 }, () =>
      withSessionLock(store, "s1", "counter_lk", async () => {
        const cur = await store.get("s1", "counter");
        await new Promise((r) => setTimeout(r, 1));
        await store.set("s1", "counter", cur + 1, 60);
      }),
    ),
  );
  assert.equal(await store.get("s1", "counter"), 10);

  // Contention callback fires when lock cannot be acquired
  await store.setIfAbsent("s1", "held_lk", { held: true }, 60);
  const contended = await withSessionLock(
    store,
    "s1",
    "held_lk",
    async () => "should-not-run",
    { maxAttempts: 2, pollDelayMs: 1, onContention: () => "contended" },
  );
  assert.equal(contended, "contended");
});

test("CORS origin validation and origin-aware headers echo valid origins with credentials and preserve Vary", () => {
  assert.equal(isValidCorsOrigin("https://travelkit.dev"), "https://travelkit.dev");
  assert.equal(isValidCorsOrigin("http://localhost:3000"), "http://localhost:3000");
  assert.equal(isValidCorsOrigin("null"), null);
  assert.equal(isValidCorsOrigin("https://travelkit.dev/path"), null);
  assert.equal(isValidCorsOrigin("javascript:alert(1)"), null);

  const withOrigin = new Headers({ Vary: "Accept, User-Agent" });
  applyCorsHeaders(withOrigin, "https://travelkit.dev");
  assert.equal(withOrigin.get("Access-Control-Allow-Origin"), "https://travelkit.dev");
  assert.equal(withOrigin.get("Access-Control-Allow-Credentials"), "true");
  assert.equal(withOrigin.get("Vary"), "Accept, User-Agent, Origin");
  appendVaryHeader(withOrigin, "origin");
  assert.equal(withOrigin.get("Vary"), "Accept, User-Agent, Origin");

  const withoutOrigin = new Headers();
  applyCorsHeaders(withoutOrigin, null);
  assert.equal(withoutOrigin.get("Access-Control-Allow-Origin"), "*");
  assert.equal(withoutOrigin.get("Access-Control-Allow-Credentials"), null);
});

test("InMemorySessionStore isolates lock keys from 200-entry capacity eviction and protects webhook logs", async () => {
  const store = new InMemorySessionStore({ maxKeysPerSession: 200 });
  const sid = "full-session-lock-test";

  // Seed webhook log and fill session to 200 entries
  await store.appendToList(sid, "tk_webhook_log", { id: "evt_1" }, 1800);
  for (let i = 1; i <= 200; i++) {
    await store.set(sid, `item:${i}`, { n: i }, 1800);
  }

  // Acquire a short-TTL lock and perform additional data writes at 200 capacity
  const acquired = await store.setIfAbsent(sid, "rh_ord_lk:order-1", { lockToken: "t1" }, 5);
  assert.equal(acquired, true);

  for (let i = 201; i <= 215; i++) {
    await store.set(sid, `item:${i}`, { n: i }, 1800);
  }

  // Lock must still be held (NOT evicted) and re-acquiring must fail
  assert.deepEqual(await store.get(sid, "rh_ord_lk:order-1"), { lockToken: "t1" });
  assert.equal(await store.setIfAbsent(sid, "rh_ord_lk:order-1", { lockToken: "t2" }, 5), false);

  // Webhook log must also have been spared while evictable keys existed
  const whLog = await store.get(sid, "tk_webhook_log");
  assert.equal(Array.isArray(whLog) && whLog.length, 1);

  await store.delete(sid, "rh_ord_lk:order-1");
  assert.equal(await store.setIfAbsent(sid, "rh_ord_lk:order-1", { lockToken: "t3" }, 5), true);
});

test("SYNTHETIC_USD_RATES covers 100% of all 151 ISO 4217 currencies and converts VND realistically", () => {
  assert.equal(CURRENCIES.length, 151);
  const rateKeys = new Set(Object.keys(SYNTHETIC_USD_RATES));
  const missing = CURRENCIES.filter((c) => !rateKeys.has(c.code)).map((c) => c.code);
  assert.deepEqual(missing, [], `Missing synthetic FX rates for: ${missing.join(", ")}`);

  for (const c of CURRENCIES) {
    const rate = SYNTHETIC_USD_RATES[c.code];
    assert.ok(
      typeof rate === "number" && Number.isFinite(rate) && rate > 0,
      `Expected positive finite rate for ${c.code}, got ${rate}`,
    );
  }

  // Only genuinely 1:1 USD-pegged currencies should have rate 1.0
  const oneToOne = CURRENCIES.filter((c) => SYNTHETIC_USD_RATES[c.code] === 1.0)
    .map((c) => c.code)
    .sort();
  assert.deepEqual(oneToOne, ["BMD", "BSD", "PAB", "USD"]);

  // 140 USD in VND must be ~3,500,000 VND (0 minor units), never 140!
  const vndMinor = usdToMinorUnits(140, "VND");
  assert.ok(vndMinor >= 3_000_000 && vndMinor <= 4_000_000, `Expected ~3,500,000 VND, got ${vndMinor}`);
  assert.equal(formatMinorUnits(vndMinor, "VND"), "3500000");

  // Spot check additional previously-unmapped currencies
  assert.ok(usdToMinorUnits(100, "IDR") > 100_000_000);
  assert.ok(usdToMinorUnits(100, "COP") > 30_000_000);
  assert.equal(usdToMinorUnits(100, "BZD"), 20000);
  assert.equal(formatMinorUnits(usdToMinorUnits(100, "JOD"), "JOD"), "70.900");
});

test("CORS_ALLOW_HEADERS and buildPreflightResponse allow Octo-Capabilities", () => {
  assert.match(CORS_ALLOW_HEADERS, /\bOcto-Capabilities\b/);
  const preflight = buildPreflightResponse("https://travelkit.dev");
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers") ?? "", /\bOcto-Capabilities\b/);
});

test("InMemorySessionStore.setMany validates atomically and prioritized eviction spares stateful bookings over ephemeral caches", async () => {
  assert.equal(MAX_KEYS_PER_SESSION, 500);
  assert.equal(getSessionKeyEvictionPriority("quote:q1"), 0);
  assert.equal(getSessionKeyEvictionPriority("df_offer:o1"), 0);
  assert.equal(getSessionKeyEvictionPriority("filler:1"), 1);
  assert.equal(getSessionKeyEvictionPriority("df_order:ord1"), 2);
  assert.equal(getSessionKeyEvictionPriority("itinerary:it1"), 2);
  assert.equal(getSessionKeyEvictionPriority("tk_webhook_log"), 3);

  const store = new InMemorySessionStore({ maxKeysPerSession: 10 });
  const sid = "prio-evict-sess";

  // Atomic validation: oversized entry rejects the whole setMany batch without partial writes
  await assert.rejects(
    () =>
      store.setMany(sid, [
        { key: "quote:good", value: { ok: true }, ttlSeconds: 60 },
        { key: "quote:bad", value: "x".repeat(MAX_STORAGE_VALUE_BYTES + 1), ttlSeconds: 60 },
      ]),
    StorageValueTooLargeError,
  );
  assert.equal(await store.get(sid, "quote:good"), null);

  // Store 2 stateful bookings + 1 expired ephemeral key + 7 active ephemeral keys = 10 keys
  await store.set(sid, "df_order:keep-1", { id: "keep-1" }, 1800);
  await store.set(sid, "itinerary:keep-2", { id: "keep-2" }, 1800);
  await store.set(sid, "quote:expired-0", { exp: true }, -5);
  await store.setMany(
    sid,
    Array.from({ length: 7 }, (_, i) => ({
      key: `quote:q-${i + 1}`,
      value: { i: i + 1 },
      ttlSeconds: 900,
    })),
  );

  // Write 12 more ephemeral keys in a batch -> expired purged first, older quotes evicted, bookings SPARED!
  await store.setMany(
    sid,
    Array.from({ length: 8 }, (_, i) => ({
      key: `df_offer:off-${i + 1}`,
      value: { i: i + 1 },
      ttlSeconds: 900,
    })),
  );

  assert.deepEqual(await store.get(sid, "df_order:keep-1"), { id: "keep-1" });
  assert.deepEqual(await store.get(sid, "itinerary:keep-2"), { id: "keep-2" });
  assert.equal(await store.get(sid, "quote:q-1"), null, "ephemeral quote must be evicted before active orders");
  assert.equal((await store.listKeys(sid)).length, 10);
});
