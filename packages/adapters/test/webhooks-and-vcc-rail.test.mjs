import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySessionStore } from "@travelkit/mock-core";
import {
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  AIRWALLEX_DEMO_TEST_CVV,
  AIRWALLEX_DEMO_TEST_PANS,
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  WEBHOOK_EVENT_SPECS,
  WEBHOOK_PROVIDERS,
  buildProviderCatalogIndex,
  createAirwallexHandler,
  createRailEuropeHandler,
  createUnifiedMockHandler,
  generateSignedWebhookEvent,
  getSupportedWebhookEventTypes,
  isSupportedWebhookEventType,
  verifyWebhookSignature,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");

test("Airwallex Travel VCC lifecycle enforces currency lock, limit ceiling, and single-use auto-close", async () => {
  const handler = createAirwallexHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/airwallex";

  // 1. Authenticate
  const loginRes = await handler(
    new Request(`${BASE}/api/v1/authentication/login`, {
      method: "POST",
      headers: { "x-client-id": AIRWALLEX_DEMO_CLIENT_ID, "x-api-key": AIRWALLEX_DEMO_API_KEY },
    }),
  );
  assert.equal(loginRes.status, 201);
  const { token } = await loginRes.json();

  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  // 2. Issue single-use EUR 350.00 Travel VCC
  const createRes = await handler(
    new Request(`${BASE}/api/v1/issuing/cards/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        request_id: "req-vcc-001",
        usage: "SINGLE_USE",
        authorization_controls: {
          transaction_limits: { currency: "EUR", limits: [{ amount: 350, interval: "ALL_TIME" }] },
          allowed_currencies: ["EUR"],
        },
        metadata: { booking_reference: "EXP-9001" },
      }),
    }),
  );
  assert.equal(createRes.status, 201);
  const card = await createRes.json();
  assert.equal(card.card_status, "ACTIVE");
  assert.equal(card.card_number.length, 16);
  assert.ok(AIRWALLEX_DEMO_TEST_PANS.includes(card.card_number));
  assert.equal(card.last4, card.card_number.slice(-4));
  assert.equal(card.cvv, AIRWALLEX_DEMO_TEST_CVV);

  // 3. Wrong currency charge declined (402 CURRENCY_NOT_ALLOWED) on canonical sandbox path
  const wrongCur = await handler(
    new Request(`${BASE}/api/v1/simulation/issuing/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: card.card_id, amount: 100, currency: "USD" }),
    }),
  );
  assert.equal(wrongCur.status, 402);
  assert.equal((await wrongCur.json()).decline_reason, "CURRENCY_NOT_ALLOWED");

  // 4. Over-limit charge declined (402 LIMIT_EXCEEDED)
  const overLim = await handler(
    new Request(`${BASE}/api/v1/simulation/issuing/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: card.card_id, amount: 400, currency: "EUR" }),
    }),
  );
  assert.equal(overLim.status, 402);
  assert.equal((await overLim.json()).decline_reason, "LIMIT_EXCEEDED");

  // 5. Valid charge approved -> SINGLE_USE card auto-closes!
  const okCharge = await handler(
    new Request(`${BASE}/api/v1/simulation/issuing/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: card.card_id, amount: 320, currency: "EUR" }),
    }),
  );
  assert.equal(okCharge.status, 200);
  const okBody = await okCharge.json();
  assert.equal(okBody.status, "APPROVED");
  assert.equal(okBody.card_status, "CLOSED");

  // 6. Second charge on closed single-use card declined (CARD_CLOSED, also verifies legacy alias)
  const secondCharge = await handler(
    new Request(`${BASE}/api/v1/issuing/authorizations/simulate`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: card.card_id, amount: 10, currency: "EUR" }),
    }),
  );
  assert.equal(secondCharge.status, 402);
  assert.equal((await secondCharge.json()).decline_reason, "CARD_CLOSED");
});

test("Rail Europe ERA API lifecycle: OAuth2 -> UIC Station Search -> Prebook -> Confirm -> Refund", async () => {
  const handler = createRailEuropeHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/rail-europe";

  const tokRes = await handler(
    new Request(`${BASE}/oauth20/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: ERA_DEMO_CLIENT_ID,
        client_secret: ERA_DEMO_CLIENT_SECRET,
      }).toString(),
    }),
  );
  assert.equal(tokRes.status, 200);
  const { access_token } = await tokRes.json();

  const headers = {
    Authorization: `Bearer ${access_token}`,
    "X-Point-Of-Sale": ERA_DEMO_POS,
    "Content-Type": "application/json",
  };

  // Search Paris (FR:paris -> 8727100 Paris Gare du Nord) -> Lyon (FR:lyon -> 8772319)
  const searchRes = await handler(
    new Request(`${BASE}/offers/point-to-point/searches`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        legs: [{ origin: { code: "FR:paris" }, destination: { code: "FR:lyon" }, departure: "2027-06-15T09:00:00" }],
        travelers: [{ age: 30 }],
      }),
    }),
  );
  assert.equal(searchRes.status, 200);
  const searchBody = await searchRes.json();
  assert.equal(searchBody.offers[0].origin.label, "Paris Gare du Nord");
  const offerLoc = searchBody.offers[0].location;

  // Prebook -> Confirm -> Refund
  const preRes = await handler(
    new Request(`${BASE}/bookings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [{ offerLocations: [offerLoc] }] }),
    }),
  );
  assert.equal(preRes.status, 201);
  const pre = await preRes.json();
  assert.equal(pre.bookingStatus, "PREBOOKED");

  const confRes = await handler(
    new Request(`${BASE}/bookings/${pre.id}/checkout/confirm`, { method: "POST", headers }),
  );
  const conf = await confRes.json();
  assert.equal(conf.bookingStatus, "INVOICED");
  assert.match(conf.tickets[0].ticketNumber, /^TK-RAIL-/);

  const refRes = await handler(
    new Request(`${BASE}/bookings/${pre.id}/refunds`, { method: "POST", headers }),
  );
  assert.equal(refRes.status, 201);
  assert.equal((await refRes.json()).status, "CONFIRMED");
});

test("Signed Webhook Simulator generates and cryptographically verifies HMAC-SHA256 for all webhook specs", async () => {
  const secret = "whsec_tk_test_99";
  for (const spec of WEBHOOK_EVENT_SPECS) {
    const evt = await generateSignedWebhookEvent({
      provider: spec.provider,
      eventType: spec.eventType,
      secret,
      nowMs: FIXED_NOW_MS,
    });
    assert.equal(
      await verifyWebhookSignature(spec.provider, evt.headers, evt.rawBody, secret, {
        nowMs: FIXED_NOW_MS,
      }),
      true,
      `valid signature must pass for ${spec.provider}:${spec.eventType}`,
    );
    assert.equal(
      await verifyWebhookSignature(spec.provider, evt.headers, `${evt.rawBody} `, secret, {
        nowMs: FIXED_NOW_MS,
      }),
      false,
      `tampered body must fail for ${spec.provider}:${spec.eventType}`,
    );
  }

  // Public Worker /_webhooks/preview endpoint works without outbound calls
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const prevRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "duffel",
        eventType: "order.airline_initiated_change_detected",
        secret,
      }),
    }),
  );
  assert.equal(prevRes.status, 200);
  const prevBody = await prevRes.json();
  assert.match(prevBody.headers["X-Duffel-Signature"], /^t=\d+,v1=[a-f0-9]{64}$/);
  assert.match(prevBody.curlReplayCommand, /curl -X POST/);

  // Expedia Rapid webhook specs explicitly mark signingFormula as simulated
  const expediaSpecs = WEBHOOK_EVENT_SPECS.filter((s) => s.provider === "expedia-rapid");
  assert.ok(expediaSpecs.length > 0);
  for (const spec of expediaSpecs) {
    assert.match(spec.signingFormula, /simulated/i);
    assert.match(spec.signingFormula, /HTTP MAC/i);
  }
});

test("Webhook verification enforces provider allowlist, timestamp freshness, and non-string preview validation", async () => {
  const secret = "whsec_freshness_test";

  // 1. Unknown providers throw in both generateSignedWebhookEvent & verifyWebhookSignature
  await assert.rejects(
    () =>
      generateSignedWebhookEvent({
        provider: "unknown-provider",
        eventType: "test.event",
        secret,
        nowMs: FIXED_NOW_MS,
      }),
    /Unsupported webhook provider/i,
  );
  await assert.rejects(
    () => verifyWebhookSignature("unknown-provider", {}, "{}", secret, { nowMs: FIXED_NOW_MS }),
    /Unsupported webhook provider/i,
  );

  // 2. Timestamp freshness window enforced for expedia-rapid, duffel, and airwallex
  for (const [provider, eventType] of [
    ["expedia-rapid", "itinerary.hotel.cancel"],
    ["duffel", "order.cancelled"],
    ["airwallex", "issuing.card.transaction.authorized"],
  ]) {
    const evt = await generateSignedWebhookEvent({
      provider,
      eventType,
      secret,
      nowMs: FIXED_NOW_MS,
    });
    assert.equal(
      await verifyWebhookSignature(provider, evt.headers, evt.rawBody, secret, {
        nowMs: FIXED_NOW_MS + 299_000,
      }),
      true,
      `${provider} within 300s tolerance must pass`,
    );
    assert.equal(
      await verifyWebhookSignature(provider, evt.headers, evt.rawBody, secret, {
        nowMs: FIXED_NOW_MS + 301_000,
      }),
      false,
      `${provider} stale timestamp (>300s) must fail`,
    );
    assert.equal(
      await verifyWebhookSignature(provider, evt.headers, evt.rawBody, secret, {
        nowMs: FIXED_NOW_MS - 301_000,
      }),
      false,
      `${provider} future timestamp (>300s) must fail`,
    );
  }

  // 3. Airwallex rejects non-digit x-timestamp
  const awxEvt = await generateSignedWebhookEvent({
    provider: "airwallex",
    eventType: "issuing.card.transaction.authorized",
    secret,
    nowMs: FIXED_NOW_MS,
  });
  assert.equal(
    await verifyWebhookSignature(
      "airwallex",
      { ...awxEvt.headers, "x-timestamp": "not-a-timestamp" },
      awxEvt.rawBody,
      secret,
      { nowMs: FIXED_NOW_MS },
    ),
    false,
  );

  // 4. POST /_webhooks/preview rejects non-string optional fields with 400 (not 500)
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS, rateLimitPerMinute: 2 });
  const badSecretRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "duffel",
        eventType: "order.cancelled",
        secret: 12345,
      }),
    }),
  );
  assert.equal(badSecretRes.status, 400);

  const badTargetRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: "duffel",
        eventType: "order.cancelled",
        targetUrl: { nested: true },
      }),
    }),
  );
  assert.equal(badTargetRes.status, 400);

  // 5. Webhook endpoint enforces session rate limit (3rd request exceeds limit of 2)
  const rlRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/events", { method: "GET" }),
  );
  assert.equal(rlRes.status, 429);
});

test("Webhook helpers and endpoints strictly validate event types per provider", async () => {
  // 1. getSupportedWebhookEventTypes & isSupportedWebhookEventType match WEBHOOK_EVENT_SPECS
  for (const provider of WEBHOOK_PROVIDERS) {
    const events = getSupportedWebhookEventTypes(provider);
    assert.ok(events.length > 0, `expected at least one event for ${provider}`);
    for (const evt of events) {
      assert.equal(isSupportedWebhookEventType(provider, evt), true);
    }
    assert.equal(isSupportedWebhookEventType(provider, "not.a.real.event"), false);
  }
  assert.equal(isSupportedWebhookEventType("expedia-rapid", "order.cancelled"), false);
  assert.equal(isSupportedWebhookEventType("duffel", "itinerary.hotel.cancel"), false);

  // 2. generateSignedWebhookEvent rejects unknown or cross-provider eventType with supported events list
  await assert.rejects(
    () =>
      generateSignedWebhookEvent({
        provider: "duffel",
        eventType: "bogus.event",
        nowMs: FIXED_NOW_MS,
      }),
    /Unsupported webhook eventType 'bogus\.event'.*order\.airline_initiated_change_detected.*order\.cancelled/i,
  );
  await assert.rejects(
    () =>
      generateSignedWebhookEvent({
        provider: "expedia-rapid",
        eventType: "order.cancelled",
        nowMs: FIXED_NOW_MS,
      }),
    /Unsupported webhook eventType 'order\.cancelled'.*itinerary\.hotel\.cancel/i,
  );

  // 3. POST /_webhooks/preview returns 400 with supportedEvents for invalid or empty eventType
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const badEvtRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "duffel", eventType: "bogus.event" }),
    }),
  );
  assert.equal(badEvtRes.status, 400);
  const badEvtBody = await badEvtRes.json();
  assert.equal(badEvtBody.provider, "duffel");
  assert.deepEqual(badEvtBody.supportedEvents, getSupportedWebhookEventTypes("duffel"));

  const emptyEvtRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "duffel", eventType: "" }),
    }),
  );
  assert.equal(emptyEvtRes.status, 400);
  assert.deepEqual((await emptyEvtRes.json()).supportedEvents, getSupportedWebhookEventTypes("duffel"));

  // 4. POST /_webhooks/preview defaults to first supported event when eventType is omitted
  const defaultEvtRes = await unified(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "expedia-rapid" }),
    }),
  );
  assert.equal(defaultEvtRes.status, 200);
  const defaultEvtBody = await defaultEvtRes.json();
  assert.equal(defaultEvtBody.provider, "expedia-rapid");
  assert.equal(defaultEvtBody.eventType, "itinerary.hotel.cancel");
});

test("Airwallex minor units (JPY/KWD), status validation, finite amounts, and 50-tx cap", async () => {
  const handler = createAirwallexHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/airwallex";
  const loginRes = await handler(
    new Request(`${BASE}/api/v1/authentication/login`, {
      method: "POST",
      headers: { "x-client-id": AIRWALLEX_DEMO_CLIENT_ID, "x-api-key": AIRWALLEX_DEMO_API_KEY },
    }),
  );
  const { token } = await loginRes.json();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  // 1. JPY (0 minor units) card limit = 10000 JPY -> limit_minor = 10000
  const jpyCardRes = await handler(
    new Request(`${BASE}/api/v1/issuing/cards/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        request_id: "req-jpy-1",
        usage: "MULTI_USE",
        authorization_controls: {
          transaction_limits: { currency: "JPY", limits: [{ amount: 10000 }] },
          allowed_currencies: ["JPY"],
        },
      }),
    }),
  );
  assert.equal(jpyCardRes.status, 201);
  const jpyCard = await jpyCardRes.json();
  assert.equal(jpyCard.limit_minor, 10000);

  const jpyCharge = await handler(
    new Request(`${BASE}/api/v1/simulation/issuing/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: jpyCard.card_id, amount: 2500, currency: "JPY" }),
    }),
  );
  assert.equal(jpyCharge.status, 200);
  assert.equal((await jpyCharge.json()).remaining_limit, 7500);

  // 2. KWD (3 minor units) card limit = 50.125 KWD -> limit_minor = 50125
  const kwdCardRes = await handler(
    new Request(`${BASE}/api/v1/issuing/cards/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        request_id: "req-kwd-1",
        usage: "MULTI_USE",
        authorization_controls: {
          transaction_limits: { currency: "KWD", limits: [{ amount: 50.125 }] },
          allowed_currencies: ["KWD"],
        },
      }),
    }),
  );
  assert.equal(kwdCardRes.status, 201);
  const kwdCard = await kwdCardRes.json();
  assert.equal(kwdCard.limit_minor, 50125);

  // 3. Invalid card_status rejected with 400
  const badStatus = await handler(
    new Request(`${BASE}/api/v1/issuing/cards/${jpyCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "INVALID_STATE" }),
    }),
  );
  assert.equal(badStatus.status, 400);

  // 4. Non-numeric / non-positive limitAmount rejected with 400
  const badLimit = await handler(
    new Request(`${BASE}/api/v1/issuing/cards/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        request_id: "req-bad-limit",
        authorization_controls: {
          transaction_limits: { currency: "EUR", limits: [{ amount: "500" }] },
        },
      }),
    }),
  );
  assert.equal(badLimit.status, 400);

  // 5. Card transactions capped at 50 most recent
  for (let i = 0; i < 55; i++) {
    await handler(
      new Request(`${BASE}/api/v1/simulation/issuing/create`, {
        method: "POST",
        headers,
        body: JSON.stringify({ card_id: jpyCard.card_id, amount: 1, currency: "JPY" }),
      }),
    );
  }
  const fetched = await (
    await handler(new Request(`${BASE}/api/v1/issuing/cards/${jpyCard.card_id}`, { headers }))
  ).json();
  assert.equal(fetched.transactions.length, 50);
});

test("Airwallex Issuing API uses only static documentation test PANs/CVV and exposes official provider name", async () => {
  const catalog = buildProviderCatalogIndex("https://mock.travelkit.dev");
  const awxProvider = catalog.providers.find((p) => p.id === "airwallex");
  assert.ok(awxProvider);
  assert.equal(awxProvider.name, "Airwallex Issuing API");
  assert.equal(awxProvider.vertical, "payments-vcc");

  const handler = createAirwallexHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/airwallex";
  const loginRes = await handler(
    new Request(`${BASE}/api/v1/authentication/login`, {
      method: "POST",
      headers: { "x-client-id": AIRWALLEX_DEMO_CLIENT_ID, "x-api-key": AIRWALLEX_DEMO_API_KEY },
    }),
  );
  assert.equal(loginRes.status, 201);
  const { token } = await loginRes.json();
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const allowedPans = new Set(["4242424242424242", "4111111111111111"]);
  assert.deepEqual([...AIRWALLEX_DEMO_TEST_PANS], [...allowedPans]);
  assert.equal(AIRWALLEX_DEMO_TEST_CVV, "000");

  const seenPans = new Set();
  for (let i = 0; i < 20; i++) {
    const res = await handler(
      new Request(`${BASE}/api/v1/issuing/cards/create`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: `req-fixed-pan-${i}`,
          usage: "SINGLE_USE",
          authorization_controls: {
            transaction_limits: { currency: "EUR", limits: [{ amount: 100 }] },
          },
        }),
      }),
    );
    assert.equal(res.status, 201);
    const card = await res.json();
    assert.ok(allowedPans.has(card.card_number), `unexpected PAN: ${card.card_number}`);
    assert.equal(card.last4, card.card_number.slice(-4));
    assert.equal(card.cvv, "000");
    seenPans.add(card.card_number);
  }
  assert.ok(seenPans.size >= 1);
});

test("Rail Europe computes arrival via Date math, blocks double-booking offers, and blocks confirming refunded bookings", async () => {
  const handler = createRailEuropeHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/rail-europe";

  const tokRes = await handler(
    new Request(`${BASE}/oauth20/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: ERA_DEMO_CLIENT_ID,
        client_secret: ERA_DEMO_CLIENT_SECRET,
      }).toString(),
    }),
  );
  const { access_token } = await tokRes.json();
  const headers = {
    Authorization: `Bearer ${access_token}`,
    "X-Point-Of-Sale": ERA_DEMO_POS,
    "Content-Type": "application/json",
  };

  // Non-09:00 departure adds +2h 15m accurately (including midnight rollover)
  const searchRes = await handler(
    new Request(`${BASE}/offers/point-to-point/searches`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        legs: [{ origin: { code: "FR:paris" }, destination: { code: "FR:lyon" }, departure: "2027-06-15T23:00:00" }],
      }),
    }),
  );
  const searchBody = await searchRes.json();
  assert.equal(searchBody.offers[0].arrival, "2027-06-16T01:15:00");
  const offerLoc = searchBody.offers[0].location;

  // First prebook succeeds, second prebook of same offer returns 409
  const pre1 = await handler(
    new Request(`${BASE}/bookings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [{ offerLocations: [offerLoc] }] }),
    }),
  );
  assert.equal(pre1.status, 201);
  const booking = await pre1.json();

  const pre2 = await handler(
    new Request(`${BASE}/bookings`, {
      method: "POST",
      headers,
      body: JSON.stringify({ items: [{ offerLocations: [offerLoc] }] }),
    }),
  );
  assert.equal(pre2.status, 409);
  assert.equal((await pre2.json()).code, "offer_already_booked");

  // Refund then try to confirm -> 409 booking_refunded
  const refRes = await handler(
    new Request(`${BASE}/bookings/${booking.id}/refunds`, { method: "POST", headers }),
  );
  assert.equal(refRes.status, 201);

  const confAfterRefund = await handler(
    new Request(`${BASE}/bookings/${booking.id}/checkout/confirm`, { method: "POST", headers }),
  );
  assert.equal(confAfterRefund.status, 409);
  assert.equal((await confAfterRefund.json()).code, "booking_refunded");
});
