import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySessionStore } from "@travelkit/mock-core";
import {
  DUFFEL_DEMO_TOKEN,
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  OCTO_DEMO_TOKEN,
  RATEHAWK_DEMO_API_KEY,
  RATEHAWK_DEMO_KEY_ID,
  createEanAuthHeader,
  createHotelbedsSignature,
  createUnifiedMockHandler,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

function createInstrumentedStore(options) {
  const inner = new InMemorySessionStore(options);
  let setCalls = 0;
  let setManyCalls = 0;
  let setManyTotalEntries = 0;

  const store = {
    get: (sid, key) => inner.get(sid, key),
    set: async (sid, key, value, ttl) => {
      setCalls += 1;
      return inner.set(sid, key, value, ttl);
    },
    setMany: async (sid, entries) => {
      setManyCalls += 1;
      setManyTotalEntries += entries.length;
      return inner.setMany(sid, entries);
    },
    setIfAbsent: (sid, key, value, ttl) => inner.setIfAbsent(sid, key, value, ttl),
    appendToList: (sid, key, item, ttl, opts) => inner.appendToList(sid, key, item, ttl, opts),
    delete: (sid, key) => inner.delete(sid, key),
    listKeys: (sid, prefix) => inner.listKeys(sid, prefix),
    listSessions: () => inner.listSessions(),
    getClockOffsetMs: (sid) => inner.getClockOffsetMs(sid),
    setClockOffsetMs: (sid, ms) => inner.setClockOffsetMs(sid, ms),
    advanceClockMs: (sid, ms) => inner.advanceClockMs(sid, ms),
    checkRateLimit: (sid, limit, nowMs) => inner.checkRateLimit(sid, limit, nowMs),
  };

  return {
    inner,
    store,
    stats: () => ({ setCalls, setManyCalls, setManyTotalEntries }),
    resetStats: () => {
      setCalls = 0;
      setManyCalls = 0;
      setManyTotalEntries = 0;
    },
  };
}

// ============================================================================
// Item 7 — Batched setMany writes for multi-offer searches
// ============================================================================

test("Item 7: Expedia Rapid 20-hotel search batches all 120 quotes into 1 setMany call (0 sequential set calls)", async () => {
  const { store, stats, resetStats } = createInstrumentedStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });

  const auth = await createEanAuthHeader(EXPEDIA_DEMO_API_KEY, EXPEDIA_DEMO_SHARED_SECRET, FIXED_TS_SEC);
  const propIds = Array.from({ length: 20 }, (_, i) => String(10001 + i));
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
  for (const id of propIds) query.append("property_id", id);

  const availRes = await handler(
    new Request(`https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?${query}`, {
      headers: {
        Authorization: auth,
        Accept: "application/json",
        "Customer-Ip": "198.51.100.10",
        "X-TravelKit-Session": "batch-expedia-20",
      },
    }),
  );
  assert.equal(availRes.status, 200);
  const props = await availRes.json();
  assert.equal(props.length, 20);

  const s = stats();
  assert.equal(s.setCalls, 0, "Expedia search must not perform sequential store.set calls");
  assert.equal(s.setManyCalls, 1, "Expedia 20-hotel search must perform exactly 1 batched setMany call");
  assert.ok(s.setManyTotalEntries >= 40, `Expected batched quotes, got ${s.setManyTotalEntries}`);

  // Verify first and last quotes are readable via price-check
  const firstHref = Object.values(props[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const lastProp = props[props.length - 1];
  const lastRoom = lastProp.rooms[lastProp.rooms.length - 1];
  const lastRate = lastRoom.rates[lastRoom.rates.length - 1];
  const lastHref = Object.values(lastRate.bed_groups)[0].links.price_check.href;

  for (const href of [firstHref, lastHref]) {
    const pcRes = await handler(
      new Request(`https://mock.travelkit.dev/expedia-rapid${href}`, {
        headers: {
          Authorization: auth,
          Accept: "application/json",
          "Customer-Ip": "198.51.100.10",
          "X-TravelKit-Session": "batch-expedia-20",
        },
      }),
    );
    assert.equal(pcRes.status, 200);
    assert.equal((await pcRes.json()).status, "matched");
  }

  // Duffel and Hotelbeds searches also batch offers into 1 setMany call
  resetStats();
  const dfRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
        "X-TravelKit-Session": "batch-duffel",
      },
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  assert.equal(dfRes.status, 201);
  assert.equal(stats().setCalls, 0);
  assert.equal(stats().setManyCalls, 1);
  assert.equal(stats().setManyTotalEntries, 3);

  resetStats();
  const hbSig = await createHotelbedsSignature(HOTELBEDS_DEMO_API_KEY, HOTELBEDS_DEMO_SECRET, FIXED_TS_SEC);
  const hbRes = await handler(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers: {
        "Api-key": HOTELBEDS_DEMO_API_KEY,
        "X-Signature": hbSig,
        "Content-Type": "application/json",
        "X-TravelKit-Session": "batch-hotelbeds",
      },
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2, children: 0 }],
      }),
    }),
  );
  assert.equal(hbRes.status, 200);
  assert.equal(stats().setCalls, 0);
  assert.equal(stats().setManyCalls, 1);
  assert.ok(stats().setManyTotalEntries >= 2);
});

// ============================================================================
// Item 8 — Zero refund on unpaid/unconfirmed cancellations
// ============================================================================

test("Item 8 (RateHawk): cancelling unpaid 'form' or 'expired' order returns 0 refund; cancelling confirmed order returns full refund", async () => {
  let virtualNow = FIXED_NOW_MS;
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => virtualNow });
  const basic = `Basic ${btoa(`${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}`)}`;
  const headers = {
    Authorization: basic,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "rh-zero-refund",
  };

  // Search in USD and VND (0-decimal currency check!)
  const createFormOrder = async (partnerOrderId, currency) => {
    const serp = await (
      await handler(
        new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
          method: "POST",
          headers,
          body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395, currency }),
        }),
      )
    ).json();
    const pb = await (
      await handler(
        new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
          method: "POST",
          headers,
          body: JSON.stringify({ hash: serp.data.hotels[0].rates[0].book_hash }),
        }),
      )
    ).json();
    const form = await (
      await handler(
        new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/form", {
          method: "POST",
          headers,
          body: JSON.stringify({
            partner_order_id: partnerOrderId,
            book_hash: pb.data.hotels[0].rates[0].book_hash,
          }),
        }),
      )
    ).json();
    return form.data.payment_types[0];
  };

  // 1. Unpaid 'form' order in USD -> amount_refunded is "0.00"
  const unpaidUsdPay = await createFormOrder("rh-unpaid-usd", "USD");
  assert.ok(Number(unpaidUsdPay.amount) > 0);
  const cancelUnpaidUsd = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({ partner_order_id: "rh-unpaid-usd" }),
      }),
    )
  ).json();
  assert.equal(cancelUnpaidUsd.status, "ok");
  assert.equal(cancelUnpaidUsd.data.amount_refunded.amount, "0.00");
  assert.equal(cancelUnpaidUsd.data.amount_refunded.currency_code, "USD");

  // 2. Unpaid 'form' order in VND (0 minor units) -> realistic price (~7,000,000 VND for 2 nights), refund "0"
  const unpaidVndPay = await createFormOrder("rh-unpaid-vnd", "VND");
  assert.ok(Number(unpaidVndPay.amount) >= 6_000_000, `Expected realistic VND total, got ${unpaidVndPay.amount}`);
  const cancelUnpaidVnd = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({ partner_order_id: "rh-unpaid-vnd" }),
      }),
    )
  ).json();
  assert.equal(cancelUnpaidVnd.data.amount_refunded.amount, "0");
  assert.equal(cancelUnpaidVnd.data.amount_payable.amount, "0");
  assert.equal(cancelUnpaidVnd.data.amount_refunded.currency_code, "VND");

  // 3. Expired 'form' order -> amount_refunded is "0.00"
  await createFormOrder("rh-expired-usd", "USD");
  await handler(
    new Request("https://mock.travelkit.dev/_control/advance-time", {
      method: "POST",
      headers,
      body: JSON.stringify({ seconds: 1200 }),
    }),
  );
  const cancelExpired = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({ partner_order_id: "rh-expired-usd" }),
      }),
    )
  ).json();
  assert.equal(cancelExpired.status, "ok");
  assert.equal(cancelExpired.data.amount_refunded.amount, "0.00");

  // 4. Paid/confirmed order -> full refund matching order.amount
  const paidUsdPay = await createFormOrder("rh-paid-usd", "USD");
  const finishRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "rh-paid-usd" },
        payment_type: paidUsdPay,
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(finishRes.status, 200);

  const cancelPaid = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({ partner_order_id: "rh-paid-usd" }),
      }),
    )
  ).json();
  assert.equal(cancelPaid.data.amount_refunded.amount, paidUsdPay.amount);
  assert.equal(cancelPaid.data.amount_refunded.currency_code, "USD");
});

test("Item 8 (Rail Europe): refunding PREBOOKED (unpaid) booking returns 0 refund; refunding INVOICED booking returns full refund", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  const tok = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/rail-europe/oauth20/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=client_credentials&client_id=${ERA_DEMO_CLIENT_ID}&client_secret=${ERA_DEMO_CLIENT_SECRET}`,
        }),
      )
    ).json()
  ).access_token;

  const headers = {
    Authorization: `Bearer ${tok}`,
    "X-Point-Of-Sale": ERA_DEMO_POS,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "era-zero-refund",
  };

  const searchOffers = async () => {
    const res = await handler(
      new Request("https://mock.travelkit.dev/rail-europe/offers/point-to-point/searches", {
        method: "POST",
        headers,
        body: JSON.stringify({
          legs: [{ origin: { code: "FR:paris" }, destination: { code: "FR:lyon" }, departure: "2027-06-15T09:00:00" }],
        }),
      }),
    );
    return (await res.json()).offers;
  };

  const offers = await searchOffers();

  // 1. Unpaid PREBOOKED booking -> refundAmount.amount === 0
  const preUnpaid = await (
    await handler(
      new Request("https://mock.travelkit.dev/rail-europe/bookings", {
        method: "POST",
        headers,
        body: JSON.stringify({ items: [{ offerLocations: [offers[0].location] }] }),
      }),
    )
  ).json();
  assert.equal(preUnpaid.bookingStatus, "PREBOOKED");
  assert.ok(preUnpaid.totalPrice.amount > 0);

  const unpaidRefundRes = await handler(
    new Request(`https://mock.travelkit.dev/rail-europe/bookings/${preUnpaid.id}/refunds`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(unpaidRefundRes.status, 201);
  const unpaidRefund = await unpaidRefundRes.json();
  assert.equal(unpaidRefund.refundAmount.amount, 0);
  assert.equal(unpaidRefund.refundAmount.currency, preUnpaid.totalPrice.currency);

  // 2. Paid INVOICED booking -> full refund matching totalPrice
  const prePaid = await (
    await handler(
      new Request("https://mock.travelkit.dev/rail-europe/bookings", {
        method: "POST",
        headers,
        body: JSON.stringify({ items: [{ offerLocations: [offers[1].location] }] }),
      }),
    )
  ).json();
  const confirmRes = await handler(
    new Request(`https://mock.travelkit.dev/rail-europe/bookings/${prePaid.id}/checkout/confirm`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(confirmRes.status, 200);
  assert.equal((await confirmRes.json()).bookingStatus, "INVOICED");

  const paidRefundRes = await handler(
    new Request(`https://mock.travelkit.dev/rail-europe/bookings/${prePaid.id}/refunds`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(paidRefundRes.status, 201);
  const paidRefund = await paidRefundRes.json();
  assert.equal(paidRefund.refundAmount.amount, prePaid.totalPrice.amount);
  assert.ok(paidRefund.refundAmount.amount > 0);
});

test("Item 8 (Duffel): cancelling unpaid refundable hold order returns 0.00 refund; cancelling paid refundable instant order returns full refund", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const headers = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": "df-zero-refund",
  };

  const searchRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  const offers = (await searchRes.json()).data.offers;
  // Offer 1 (Standard Flex) and Offer 2 (Plus) are refundable
  const refundableOffer1 = offers[1];
  const refundableOffer2 = offers[2];
  assert.equal(refundableOffer1.conditions.refund_before_departure.allowed, true);
  assert.equal(refundableOffer2.conditions.refund_before_departure.allowed, true);

  // 1. Unpaid HOLD order on refundable offer -> cancellation refund_amount MUST be "0.00"
  const holdRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers,
      body: JSON.stringify({
        data: {
          type: "hold",
          selected_offers: [refundableOffer1.id],
          passengers: [
            {
              id: refundableOffer1.passengers[0].id,
              given_name: "Ada",
              family_name: "Lovelace",
              born_on: "1990-05-10",
            },
          ],
        },
      }),
    }),
  );
  assert.equal(holdRes.status, 201);
  const holdOrder = (await holdRes.json()).data;
  assert.equal(holdOrder.payment_status.awaiting_payment, true);
  assert.equal(holdOrder.payment_status.paid_at, null);

  const holdCxlRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
      method: "POST",
      headers,
      body: JSON.stringify({ data: { order_id: holdOrder.id } }),
    }),
  );
  assert.equal(holdCxlRes.status, 201);
  const holdCxl = (await holdCxlRes.json()).data;
  assert.equal(holdCxl.refund_amount, "0.00", "Unpaid hold order must NEVER produce a non-zero refund");

  const confirmHoldCxl = await handler(
    new Request(`https://mock.travelkit.dev/duffel/air/order_cancellations/${holdCxl.id}/actions/confirm`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(confirmHoldCxl.status, 200);
  assert.equal((await confirmHoldCxl.json()).data.refund_amount, "0.00");

  // 2. Paid INSTANT order on refundable offer -> full refund
  const paidRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers,
      body: JSON.stringify({
        data: {
          type: "instant",
          selected_offers: [refundableOffer2.id],
          passengers: [
            {
              id: refundableOffer2.passengers[0].id,
              given_name: "Grace",
              family_name: "Hopper",
              born_on: "1985-12-09",
            },
          ],
          payments: [
            {
              type: "balance",
              amount: refundableOffer2.total_amount,
              currency: refundableOffer2.total_currency,
            },
          ],
        },
      }),
    }),
  );
  assert.equal(paidRes.status, 201);
  const paidOrder = (await paidRes.json()).data;
  assert.equal(paidOrder.payment_status.awaiting_payment, false);
  assert.ok(paidOrder.payment_status.paid_at);

  const paidCxlRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
      method: "POST",
      headers,
      body: JSON.stringify({ data: { order_id: paidOrder.id } }),
    }),
  );
  assert.equal(paidCxlRes.status, 201);
  const paidCxl = (await paidCxlRes.json()).data;
  assert.equal(paidCxl.refund_amount, refundableOffer2.total_amount);
});

// ============================================================================
// Item 26 — OCTO CORS, body uuid idempotency, and multi-day availability range
// ============================================================================

test("Item 26 (OCTO): CORS preflight allows Octo-Capabilities, multi-day availability returns all dates (capped at 31d), and body uuid enforces idempotency", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // 1. CORS preflight allows Octo-Capabilities
  const preflight = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "OPTIONS",
      headers: {
        Origin: "https://travelkit.dev",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization, Octo-Capabilities, Content-Type",
      },
    }),
  );
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers") ?? "", /\bOcto-Capabilities\b/);

  const headers = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Octo-Capabilities": "octo/pricing",
    "Content-Type": "application/json",
    "X-TravelKit-Session": "octo-v024-fixes",
  };

  // 2. Multi-day availability range: 2027-06-15 through 2027-06-18 (4 days inclusive -> 8 slots)
  const rangeRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-06-15",
        localDateEnd: "2027-06-18",
      }),
    }),
  );
  assert.equal(rangeRes.status, 200);
  const rangeSlots = await rangeRes.json();
  assert.equal(rangeSlots.length, 8);
  const uniqueDates = Array.from(new Set(rangeSlots.map((s) => s.id.slice(0, 10))));
  assert.deepEqual(uniqueDates, ["2027-06-15", "2027-06-16", "2027-06-17", "2027-06-18"]);

  // 3. Large date range (90 days) is safely capped at 31 days (62 slots)
  const cappedRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
        localDateEnd: "2027-09-30",
      }),
    }),
  );
  assert.equal(cappedRes.status, 200);
  const cappedSlots = await cappedRes.json();
  assert.equal(cappedSlots.length, 62, "Multi-day range must be capped safely at 31 days (62 slots)");
  assert.equal(cappedSlots[0].id.slice(0, 10), "2027-07-01");
  assert.equal(cappedSlots[cappedSlots.length - 1].id.slice(0, 10), "2027-07-31");

  // 4. Client-supplied body `uuid` is preserved and enforces OCTO idempotency (without Idempotency-Key header)
  const day4Slot = rangeSlots.find((s) => s.id === "2027-06-18T10:00:00Z");
  assert.ok(day4Slot, "Day 4 slot must be present and bookable");
  const clientUuid = "550e8400-e29b-41d4-a716-446655440000";

  const createPayload = {
    uuid: clientUuid,
    productId: "prod_tk_bosphorus_cruise",
    optionId: "opt_standard",
    availabilityId: day4Slot.id,
    unitItems: [{ unitId: "unit_adult" }],
  };

  // Parallel 5x bookings with identical body uuid -> strictly 1 booking created, vacancies decremented once!
  const parallelReqs = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/octo/bookings", {
          method: "POST",
          headers,
          body: JSON.stringify(createPayload),
        }),
      ),
    ),
  );
  for (const r of parallelReqs) assert.equal(r.status, 200);
  const parallelBodies = await Promise.all(parallelReqs.map((r) => r.json()));
  for (const b of parallelBodies) {
    assert.equal(b.uuid, clientUuid);
    assert.equal(b.id, clientUuid);
    assert.equal(b.supplierReference, parallelBodies[0].supplierReference);
  }

  // Verify vacancies decremented strictly by 1 (14 -> 13)
  const postAvail = await (
    await handler(
      new Request("https://mock.travelkit.dev/octo/availability", {
        method: "POST",
        headers,
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          localDateStart: "2027-06-18",
        }),
      }),
    )
  ).json();
  assert.equal(postAvail[0].vacancies, 13);

  // Readable by client-supplied uuid via GET /bookings/{uuid}
  const getRes = await handler(
    new Request(`https://mock.travelkit.dev/octo/bookings/${clientUuid}`, { headers }),
  );
  assert.equal(getRes.status, 200);
  assert.equal((await getRes.json()).uuid, clientUuid);

  // Reusing same body uuid with a DIFFERENT payload returns 409 IDEMPOTENCY_CONFLICT
  const conflictRes = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...createPayload,
        unitItems: [{ unitId: "unit_adult" }, { unitId: "unit_child" }],
      }),
    }),
  );
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).error, "IDEMPOTENCY_CONFLICT");

  // Invalid uuid (contains slash or control char) returns 400
  const badUuidRes = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({ ...createPayload, uuid: "bad/uuid" }),
    }),
  );
  assert.equal(badUuidRes.status, 400);
});

// ============================================================================
// Item 27 — Active bookings survive 70+ searches without silent eviction
// ============================================================================

test("Item 27: Duffel order survives 75+ Duffel searches and multiple 20-hotel Expedia searches in the same session", async () => {
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({
    sessionStore: store,
    rateLimitPerMinute: 1000,
    now: () => FIXED_NOW_MS,
  });

  const session = "survive-eviction-sess";
  const dfHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  // 1. Create a Duffel flight order
  const firstSearch = await (
    await handler(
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
    )
  ).json();
  const offer = firstSearch.data.offers[1];
  const orderRes = await handler(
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
  );
  assert.equal(orderRes.status, 201);
  const orderId = (await orderRes.json()).data.id;

  // 2. Run 75 Duffel searches (225 offers) + 5 full 20-hotel Expedia searches (600 quotes -> 825+ ephemeral keys > 500 cap!)
  for (let i = 0; i < 75; i++) {
    const res = await handler(
      new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
        method: "POST",
        headers: dfHeaders,
        body: JSON.stringify({
          data: {
            slices: [{ origin: "IST", destination: "CDG", departure_date: "2027-07-01" }],
            passengers: [{ type: "adult" }],
          },
        }),
      }),
    );
    assert.equal(res.status, 201);
  }

  const eanAuth = await createEanAuthHeader(EXPEDIA_DEMO_API_KEY, EXPEDIA_DEMO_SHARED_SECRET, FIXED_TS_SEC);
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
  for (let i = 0; i < 5; i++) {
    const res = await handler(
      new Request(`https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?${expQuery}`, {
        headers: {
          Authorization: eanAuth,
          Accept: "application/json",
          "Customer-Ip": "198.51.100.11",
          "X-TravelKit-Session": session,
        },
      }),
    );
    assert.equal(res.status, 200);
  }

  // 3. The original Duffel order MUST still be readable (200 OK)!
  const getOrderRes = await handler(
    new Request(`https://mock.travelkit.dev/duffel/air/orders/${orderId}`, {
      headers: dfHeaders,
    }),
  );
  assert.equal(getOrderRes.status, 200, "Active Duffel order must NOT be evicted by subsequent searches");
  const fetchedOrder = (await getOrderRes.json()).data;
  assert.equal(fetchedOrder.id, orderId);
  assert.equal(fetchedOrder.passengers[0].given_name, "Ada");
});
