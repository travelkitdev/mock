import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { InMemorySessionStore } from "@travelkit/mock-core";
import {
  AIRALO_DEMO_CLIENT_ID,
  AIRALO_DEMO_CLIENT_SECRET,
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  AMADEUS_DEMO_CLIENT_ID,
  AMADEUS_DEMO_CLIENT_SECRET,
  DUFFEL_DEMO_TOKEN,
  OCTO_DEMO_TOKEN,
  RATEHAWK_DEMO_API_KEY,
  RATEHAWK_DEMO_KEY_ID,
  buildOpenApiDocument,
  createUnifiedMockHandler,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");

// ============================================================================
// Issue #2 — Workspace package versions bumped together beyond 0.2.1
// ============================================================================
test("v0.2.2 release: core, adapters, cli, worker, root package.json, and OpenAPI versions stay synchronized", () => {
  const pkgPaths = [
    "package.json",
    "packages/core/package.json",
    "packages/adapters/package.json",
    "packages/cli/package.json",
    "workers/mock-api/package.json",
  ];
  const versions = pkgPaths.map((rel) => {
    const json = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    return { rel, version: json.version };
  });

  const expected = versions[0].version;
  assert.notEqual(expected, "0.2.1", "Package versions must be bumped beyond 0.2.1 for npm publish");
  assert.equal(expected, "0.2.3");
  for (const entry of versions) {
    assert.equal(entry.version, expected, `${entry.rel} version must match ${expected}`);
  }

  const openapi = buildOpenApiDocument("https://mock.travelkit.dev");
  assert.equal(openapi.info.version, expected);
});

// ============================================================================
// Issue #3 — Duffel atomic order creation & parallel cancellation refund guard
// ============================================================================
test("v0.2.2 Duffel: 4 parallel POST /air/orders with identical Idempotency-Key create exactly 1 order and 1 webhook", async () => {
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });
  const session = "duffel-parallel-idem";
  const headers = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  const orqRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
          currency: "EUR",
        },
      }),
    }),
  );
  assert.equal(orqRes.status, 201);
  const offer = (await orqRes.json()).data.offers[1];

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
          email: "ada@example.com",
        },
      ],
      payments: [{ type: "balance", amount: offer.total_amount, currency: offer.total_currency }],
    },
  });

  const makeOrderReq = (body = orderBody) =>
    handler(
      new Request("https://mock.travelkit.dev/duffel/air/orders", {
        method: "POST",
        headers: { ...headers, "Idempotency-Key": "duffel-atomic-4x" },
        body,
      }),
    );

  const responses = await Promise.all([
    makeOrderReq(),
    makeOrderReq(),
    makeOrderReq(),
    makeOrderReq(),
  ]);
  for (const r of responses) {
    assert.equal(r.status, 201);
  }
  const bodies = await Promise.all(responses.map((r) => r.json()));
  const uniqueOrderIds = new Set(bodies.map((b) => b.data.id));
  assert.equal(uniqueOrderIds.size, 1, "All 4 parallel Duffel orders must return the exact same order ID");

  const orderKeys = await store.listKeys(session, "df_order:");
  assert.equal(orderKeys.length, 1, "Session store must contain exactly 1 Duffel order");

  // Same Idempotency-Key with different payload -> 409 idempotency_conflict
  const differentPayload = JSON.stringify({
    data: {
      type: "instant",
      selected_offers: [offer.id],
      passengers: [
        {
          id: offer.passengers[0].id,
          given_name: "Grace",
          family_name: "Hopper",
          born_on: "1985-12-09",
          email: "grace@example.com",
        },
      ],
      payments: [{ type: "balance", amount: offer.total_amount, currency: offer.total_currency }],
    },
  });
  const conflictRes = await makeOrderReq(differentPayload);
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).errors[0].code, "idempotency_conflict");

  // Exactly 1 order.created webhook was recorded
  const whRes = await handler(
    new Request("https://mock.travelkit.dev/_control/webhooks?provider=duffel&eventType=order.created", {
      headers,
    }),
  );
  const wh = await whRes.json();
  assert.equal(wh.count, 1);
});

test("v0.2.2 Duffel: 4 parallel orders WITHOUT Idempotency-Key on same offer produce 1 order + 3 conflicts, and parallel cancels cannot double-refund", async () => {
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });
  const session = "duffel-parallel-cancel";
  const headers = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  const bookNewOrder = async () => {
    const orq = await (
      await handler(
        new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
          method: "POST",
          headers,
          body: JSON.stringify({
            data: {
              slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
              passengers: [{ type: "adult" }],
              currency: "EUR",
            },
          }),
        }),
      )
    ).json();
    const offer = orq.data.offers[1];
    return { offer };
  };

  // A. 4 parallel order creations WITHOUT Idempotency-Key on the same offer
  const { offer } = await bookNewOrder();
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
  const noIdemResponses = await Promise.all(
    Array.from({ length: 4 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/duffel/air/orders", {
          method: "POST",
          headers,
          body: orderBody,
        }),
      ),
    ),
  );
  const createdRes = noIdemResponses.filter((r) => r.status === 201);
  const conflictOrderRes = noIdemResponses.filter((r) => r.status === 409);
  assert.equal(createdRes.length, 1, "Exactly 1 parallel order without Idempotency-Key must succeed");
  assert.equal(conflictOrderRes.length, 3, "Remaining 3 must fail with 409 offer_already_booked");
  const orderId1 = (await createdRes[0].json()).data.id;

  // B. 4 parallel confirm calls on the SAME cancellation quote -> exactly 1 refund (200), 3x 409
  const cxlQuote1 = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
          method: "POST",
          headers,
          body: JSON.stringify({ data: { order_id: orderId1 } }),
        }),
      )
    ).json()
  ).data;

  const sameCxlResponses = await Promise.all(
    Array.from({ length: 4 }, () =>
      handler(
        new Request(
          `https://mock.travelkit.dev/duffel/air/order_cancellations/${cxlQuote1.id}/actions/confirm`,
          { method: "POST", headers },
        ),
      ),
    ),
  );
  assert.equal(sameCxlResponses.filter((r) => r.status === 200).length, 1);
  assert.equal(sameCxlResponses.filter((r) => r.status === 409).length, 3);

  // C. 2 distinct cancellation quotes for a SECOND order confirmed in parallel -> exactly 1 refund (200), 1x 409
  const { offer: offer2 } = await bookNewOrder();
  const orderId2 = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/duffel/air/orders", {
          method: "POST",
          headers,
          body: JSON.stringify({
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
          }),
        }),
      )
    ).json()
  ).data.id;

  const [qA, qB] = await Promise.all([
    handler(
      new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
        method: "POST",
        headers,
        body: JSON.stringify({ data: { order_id: orderId2 } }),
      }),
    ).then((r) => r.json()),
    handler(
      new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
        method: "POST",
        headers,
        body: JSON.stringify({ data: { order_id: orderId2 } }),
      }),
    ).then((r) => r.json()),
  ]);

  const dualCancelResponses = await Promise.all([
    handler(
      new Request(
        `https://mock.travelkit.dev/duffel/air/order_cancellations/${qA.data.id}/actions/confirm`,
        { method: "POST", headers },
      ),
    ),
    handler(
      new Request(
        `https://mock.travelkit.dev/duffel/air/order_cancellations/${qB.data.id}/actions/confirm`,
        { method: "POST", headers },
      ),
    ),
  ]);
  assert.equal(dualCancelResponses.filter((r) => r.status === 200).length, 1);
  assert.equal(dualCancelResponses.filter((r) => r.status === 409).length, 1);

  const cancelledWebhooks = await (
    await handler(
      new Request("https://mock.travelkit.dev/_control/webhooks?provider=duffel&eventType=order.cancelled", {
        headers,
      }),
    )
  ).json();
  assert.equal(cancelledWebhooks.count, 2, "Exactly 1 order.cancelled webhook per cancelled order");
});

test("v0.2.2 Amadeus & Airalo parallel Idempotency-Key deduplication", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // Amadeus
  const amaTok = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/amadeus-self-service/v1/security/oauth2/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=client_credentials&client_id=${AMADEUS_DEMO_CLIENT_ID}&client_secret=${AMADEUS_DEMO_CLIENT_SECRET}`,
        }),
      )
    ).json()
  ).access_token;

  const amaPayload = JSON.stringify({
    data: {
      type: "flight-order",
      flightOffers: [{ id: "1", price: { currency: "EUR", total: "200.00" } }],
      travelers: [{ id: "1", name: { firstName: "ADA", lastName: "LOVELACE" } }],
    },
  });
  const amaResponses = await Promise.all(
    Array.from({ length: 4 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${amaTok}`,
            "Content-Type": "application/json",
            "X-TravelKit-Session": "ama-parallel-idem",
            "Idempotency-Key": "ama-4x-key",
          },
          body: amaPayload,
        }),
      ),
    ),
  );
  const amaBodies = await Promise.all(amaResponses.map((r) => r.json()));
  assert.equal(new Set(amaBodies.map((b) => b.data.id)).size, 1);

  // Airalo
  const alTok = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/airalo/v2/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=client_credentials&client_id=${AIRALO_DEMO_CLIENT_ID}&client_secret=${AIRALO_DEMO_CLIENT_SECRET}`,
        }),
      )
    ).json()
  ).data.access_token;

  const alResponses = await Promise.all(
    Array.from({ length: 4 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/airalo/v2/orders", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${alTok}`,
            "Content-Type": "application/json",
            "X-TravelKit-Session": "al-parallel-idem",
            "Idempotency-Key": "al-4x-key",
          },
          body: JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 1 }),
        }),
      ),
    ),
  );
  const alBodies = await Promise.all(alResponses.map((r) => r.json()));
  assert.equal(new Set(alBodies.map((b) => b.data.id)).size, 1);
});

// ============================================================================
// Issue #4 — Parallel operations must not lose webhook records
// ============================================================================
test("v0.2.2 Webhooks: 10 parallel bookings record ALL 10 webhook events (both atomic appendToList and lock fallback)", async () => {
  // 1. Default InMemorySessionStore (atomic appendToList)
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });
  const session = "parallel-10-webhooks";
  const headers = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  const availRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const bookings = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      handler(
        new Request("https://mock.travelkit.dev/octo/bookings", {
          method: "POST",
          headers,
          body: JSON.stringify({
            productId: "prod_tk_bosphorus_cruise",
            optionId: "opt_standard",
            availabilityId: availSlots[0].id,
            unitItems: [{ unitId: "unit_adult" }],
            resellerReference: `parallel-ref-${i + 1}`,
          }),
        }),
      ).then(async (r) => {
        assert.equal(r.status, 200);
        return r.json();
      }),
    ),
  );
  assert.equal(bookings.length, 10);

  const whRes = await handler(
    new Request("https://mock.travelkit.dev/_control/webhooks?provider=octo&eventType=booking.on_hold", {
      headers,
    }),
  );
  assert.equal(whRes.status, 200);
  const whBody = await whRes.json();
  assert.equal(whBody.count, 10, `Expected all 10 parallel webhooks recorded, got ${whBody.count}`);
  const recordedIds = new Set(whBody.events.map((e) => e.resourceId));
  for (const bk of bookings) {
    assert.ok(recordedIds.has(bk.uuid), `Missing webhook event for booking ${bk.uuid}`);
  }

  // 2. Custom SessionStore WITHOUT appendToList (simulates async get/set latency -> verifies lock fallback)
  const inner = new InMemorySessionStore();
  const delay = () => new Promise((r) => setTimeout(r, 2));
  const legacyStore = {
    async get(sid, key) {
      await delay();
      return inner.get(sid, key);
    },
    async set(sid, key, value, ttl) {
      await delay();
      return inner.set(sid, key, value, ttl);
    },
    async setIfAbsent(sid, key, value, ttl) {
      return inner.setIfAbsent(sid, key, value, ttl);
    },
    async delete(sid, key) {
      return inner.delete(sid, key);
    },
    checkRateLimit(sid, limit, nowMs) {
      return inner.checkRateLimit(sid, limit, nowMs);
    },
  };
  const fallbackHandler = createUnifiedMockHandler({
    sessionStore: legacyStore,
    now: () => FIXED_NOW_MS,
  });
  const fallbackSession = "parallel-10-webhooks-fallback";
  const fallbackHeaders = { ...headers, "X-TravelKit-Session": fallbackSession };

  const fallbackAvail = await fallbackHandler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: fallbackHeaders,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
  );
  assert.equal(fallbackAvail.status, 200);
  const fallbackSlots = await fallbackAvail.json();

  const fallbackBookings = await Promise.all(
    Array.from({ length: 10 }, (_, i) =>
      fallbackHandler(
        new Request("https://mock.travelkit.dev/octo/bookings", {
          method: "POST",
          headers: fallbackHeaders,
          body: JSON.stringify({
            productId: "prod_tk_bosphorus_cruise",
            optionId: "opt_standard",
            availabilityId: fallbackSlots[0].id,
            unitItems: [{ unitId: "unit_adult" }],
            resellerReference: `fallback-ref-${i + 1}`,
          }),
        }),
      ).then((r) => r.json()),
    ),
  );
  const fallbackWh = await (
    await fallbackHandler(
      new Request("https://mock.travelkit.dev/_control/webhooks?provider=octo", {
        headers: fallbackHeaders,
      }),
    )
  ).json();
  assert.equal(fallbackWh.count, 10);
  const fallbackIds = new Set(fallbackWh.events.map((e) => e.resourceId));
  for (const bk of fallbackBookings) {
    assert.ok(fallbackIds.has(bk.uuid));
  }
});

// ============================================================================
// Issue #5 — Airwallex must not reopen a CLOSED card
// ============================================================================
test("v0.2.2 Airwallex: CLOSED cards (manual close or SINGLE_USE auto-close) cannot be reopened to ACTIVE or INACTIVE", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  const loginRes = await handler(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/authentication/login", {
      method: "POST",
      headers: { "x-client-id": AIRWALLEX_DEMO_CLIENT_ID, "x-api-key": AIRWALLEX_DEMO_API_KEY },
    }),
  );
  const { token } = await loginRes.json();
  const headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "awx-closed-terminal",
  };

  // 1. MULTI_USE card: ACTIVE -> INACTIVE -> ACTIVE allowed, then CLOSED is permanent
  const multiCard = await (
    await handler(
      new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: "req-close-multi-1",
          usage: "MULTI_USE",
          authorization_controls: {
            transaction_limits: { currency: "EUR", limits: [{ amount: 500 }] },
            allowed_currencies: ["EUR"],
          },
        }),
      }),
    )
  ).json();

  const freezeRes = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "INACTIVE" }),
    }),
  );
  assert.equal(freezeRes.status, 200);
  assert.equal((await freezeRes.json()).card_status, "INACTIVE");

  const unfreezeRes = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "ACTIVE" }),
    }),
  );
  assert.equal(unfreezeRes.status, 200);
  assert.equal((await unfreezeRes.json()).card_status, "ACTIVE");

  const closeRes = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "CLOSED" }),
    }),
  );
  assert.equal(closeRes.status, 200);
  assert.equal((await closeRes.json()).card_status, "CLOSED");

  // Reopening CLOSED -> ACTIVE must fail with 409
  const reopenActive = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "ACTIVE" }),
    }),
  );
  assert.equal(reopenActive.status, 409);
  assert.equal((await reopenActive.json()).code, "card_closed");

  // Transitioning CLOSED -> INACTIVE must fail with 409
  const reopenInactive = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "INACTIVE" }),
    }),
  );
  assert.equal(reopenInactive.status, 409);
  assert.equal((await reopenInactive.json()).code, "card_closed");

  // Re-closing already CLOSED card returns 409
  const reclose = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "CLOSED" }),
    }),
  );
  assert.equal(reclose.status, 409);
  assert.equal((await reclose.json()).code, "card_already_closed");

  // Verify persisted status is still CLOSED
  const fetched = await (
    await handler(
      new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${multiCard.card_id}`, {
        headers,
      }),
    )
  ).json();
  assert.equal(fetched.card_status, "CLOSED");

  // 2. SINGLE_USE card auto-closed after authorization cannot be reopened either
  const singleCard = await (
    await handler(
      new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: "req-close-single-1",
          usage: "SINGLE_USE",
          authorization_controls: {
            transaction_limits: { currency: "EUR", limits: [{ amount: 200 }] },
            allowed_currencies: ["EUR"],
          },
        }),
      }),
    )
  ).json();

  const authOk = await handler(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/simulation/issuing/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: singleCard.card_id, amount: 120, currency: "EUR" }),
    }),
  );
  assert.equal(authOk.status, 200);
  assert.equal((await authOk.json()).card_status, "CLOSED");

  const reopenSingle = await handler(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${singleCard.card_id}/update`, {
      method: "POST",
      headers,
      body: JSON.stringify({ card_status: "ACTIVE" }),
    }),
  );
  assert.equal(reopenSingle.status, 409);
  assert.equal((await reopenSingle.json()).code, "card_closed");

  // Subsequent charge must still be declined as CARD_CLOSED
  const secondAuth = await handler(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/simulation/issuing/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: singleCard.card_id, amount: 10, currency: "EUR" }),
    }),
  );
  assert.equal(secondAuth.status, 402);
  assert.equal((await secondAuth.json()).decline_reason, "CARD_CLOSED");
});

// ============================================================================
// Issue #6 — RateHawk rejects fabricated book_hash and mismatched/invalid payments
// ============================================================================
test("v0.2.2 RateHawk: rejects fabricated book_hash on prebook/form and rejects 0.01 XXX or mismatched payment on finish", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const basic = `Basic ${btoa(`${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}`)}`;
  const headers = {
    Authorization: basic,
    "X-TravelKit-Session": "rh-strict-validation",
    "Content-Type": "application/json",
  };

  // 1. Fabricated book_hash on /hotel/prebook (both random and forged h-tk-... pattern) -> 422
  for (const fakeHash of ["fabricated-book-hash-xyz", "h-tk-bosphorus-2-EUR", "p-h-tk-bosphorus-2-EUR"]) {
    const res = await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
        method: "POST",
        headers,
        body: JSON.stringify({ hash: fakeHash }),
      }),
    );
    assert.equal(res.status, 422, `Expected 422 for fabricated prebook hash '${fakeHash}'`);
    assert.equal((await res.json()).error, "book_hash_not_found");
  }

  // 2. Fabricated book_hash on /hotel/order/booking/form -> 422
  for (const fakeHash of ["fabricated-book-hash-xyz", "p-h-tk-bosphorus-2-EUR"]) {
    const res = await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/form", {
        method: "POST",
        headers,
        body: JSON.stringify({
          partner_order_id: `fake-ord-${fakeHash.slice(0, 6)}`,
          book_hash: fakeHash,
          language: "en",
          user_ip: "203.0.113.10",
        }),
      }),
    );
    assert.equal(res.status, 422, `Expected 422 for fabricated form book_hash '${fakeHash}'`);
    assert.equal((await res.json()).error, "book_hash_not_found");
  }

  // 3. Invalid currency XXX rejected on search endpoints
  const badSerpCur = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
      method: "POST",
      headers,
      body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395, currency: "XXX" }),
    }),
  );
  assert.equal(badSerpCur.status, 400);

  // 4. Legitimate Search -> Prebook -> Form flow
  const serp = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
        method: "POST",
        headers,
        body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395, currency: "EUR" }),
      }),
    )
  ).json();
  const bookHash = serp.data.hotels[0].rates[0].book_hash;

  const prebook = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
        method: "POST",
        headers,
        body: JSON.stringify({ hash: bookHash }),
      }),
    )
  ).json();
  const prebookHash = prebook.data.hotels[0].rates[0].book_hash;

  const formRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/form", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner_order_id: "etg-strict-pay-1",
        book_hash: prebookHash,
        language: "en",
        user_ip: "203.0.113.10",
      }),
    }),
  );
  assert.equal(formRes.status, 200);
  const formBody = await formRes.json();
  const expectedPayment = formBody.data.payment_types[0];

  // 5. Reject 0.01 XXX payment on /hotel/order/booking/finish
  const bogusXxx = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-strict-pay-1" },
        payment_type: { type: "deposit", amount: "0.01", currency_code: "XXX" },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(bogusXxx.status, 422);
  assert.equal((await bogusXxx.json()).error, "invalid_currency");

  // 6. Reject wrong valid currency (USD instead of EUR)
  const wrongCur = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-strict-pay-1" },
        payment_type: { type: "deposit", amount: expectedPayment.amount, currency_code: "USD" },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(wrongCur.status, 422);
  assert.equal((await wrongCur.json()).error, "payment_currency_mismatch");

  // 7. Reject wrong amount (0.01 EUR instead of expected amount)
  const wrongAmt = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-strict-pay-1" },
        payment_type: { type: "deposit", amount: "0.01", currency_code: "EUR" },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(wrongAmt.status, 422);
  assert.equal((await wrongAmt.json()).error, "payment_amount_mismatch");

  // 8. Reject wrong payment_type.type
  const wrongType = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-strict-pay-1" },
        payment_type: { type: "hotel", amount: expectedPayment.amount, currency_code: "EUR" },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(wrongType.status, 422);
  assert.equal((await wrongType.json()).error, "invalid_payment_type");

  // 9. Reject null/empty payment_type
  const emptyPay = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-strict-pay-1" },
        payment_type: {},
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(emptyPay.status, 400);

  // 10. Exact matching payment_type succeeds with 200
  const okFinish = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-strict-pay-1" },
        payment_type: {
          type: expectedPayment.type,
          amount: expectedPayment.amount,
          currency_code: expectedPayment.currency_code,
        },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(okFinish.status, 200);
  assert.equal((await okFinish.json()).status, "ok");

  // 11. Parallel cancellations on the same confirmed RateHawk order -> 1x 200, 3x 409
  const cancelResList = await Promise.all(
    Array.from({ length: 4 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
          method: "POST",
          headers,
          body: JSON.stringify({ partner_order_id: "etg-strict-pay-1" }),
        }),
      ),
    ),
  );
  assert.equal(cancelResList.filter((r) => r.status === 200).length, 1);
  assert.equal(cancelResList.filter((r) => r.status === 409).length, 3);
});
