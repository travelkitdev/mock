import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  ALL_PROVIDER_IDS,
  createUnifiedMockHandler as createMockPlatformHandler,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const PERMISSIVE = {
  "X-TravelKit-Auth-Mode": "permissive",
  "Content-Type": "application/json",
};

test("providers.json single source of truth matches ALL_PROVIDER_IDS exactly", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "providers.json"), "utf8"));
  assert.equal(manifest.count, ALL_PROVIDER_IDS.length);
  assert.deepEqual(
    manifest.providers.map((p) => p.id),
    [...ALL_PROVIDER_IDS],
  );
});

test("Apaleo booking gross amount matches /booking/v1/offers for extra adults and TKPC price-changed", async () => {
  const platform = createMockPlatformHandler();
  const headers = { ...PERMISSIVE, "X-TravelKit-Session": "ap-price-parity" };

  // 3 adults, 3 nights, TKPC (+12%)
  const offerRes = await platform(
    new Request(
      "https://mock.travelkit.dev/apaleo/booking/v1/offers?propertyId=TKPC&arrival=2027-07-01&departure=2027-07-04&adults=3",
      { headers },
    ),
  );
  assert.equal(offerRes.status, 200);
  const offer = (await offerRes.json()).offers[0];

  const bookRes = await platform(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
        reservations: [
          {
            arrival: "2027-07-01",
            departure: "2027-07-04",
            adults: 3,
            ratePlanId: offer.ratePlan.id,
          },
        ],
      }),
    }),
  );
  assert.equal(bookRes.status, 201);
  const resId = (await bookRes.json()).reservationIds[0].id;

  const getRes = await platform(
    new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservations/${resId}`, { headers }),
  );
  const booked = await getRes.json();
  assert.equal(booked.totalGrossAmount.amount, offer.totalGrossAmount.amount);
});

test("Amadeus price-changed respects 0-decimal JPY and 3-decimal KWD minor units", async () => {
  const platform = createMockPlatformHandler();
  const headers = {
    ...PERMISSIVE,
    "X-TravelKit-Session": "ama-currency-decimals",
    "X-TravelKit-Scenario": "price-changed",
  };

  for (const [currency, total, expected] of [
    ["JPY", "30248", "33878"],
    ["KWD", "100.000", "112.000"],
    ["EUR", "200.00", "224.00"],
  ]) {
    const res = await platform(
      new Request("https://mock.travelkit.dev/amadeus-self-service/v1/shopping/flight-offers/pricing", {
        method: "POST",
        headers,
        body: JSON.stringify({
          data: {
            type: "flight-offers-pricing",
            flightOffers: [{ id: "1", price: { currency, total, grandTotal: total } }],
          },
        }),
      }),
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.flightOffers[0].price.total, expected, `Currency ${currency} +12%`);
  }
});

test("OCTO serializes concurrent POST /bookings sharing the same Idempotency-Key", async () => {
  const platform = createMockPlatformHandler();
  const availRes = await platform(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: { ...PERMISSIVE, "X-TravelKit-Session": "octo-concurrent-idem" },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const makeReq = () =>
    platform(
      new Request("https://mock.travelkit.dev/octo/bookings", {
        method: "POST",
        headers: {
          ...PERMISSIVE,
          "X-TravelKit-Session": "octo-concurrent-idem",
          "Idempotency-Key": "same-key-123",
        },
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          availabilityId: availSlots[0].id,
          unitItems: [{ unitId: "unit_adult" }],
        }),
      }),
    );

  const [r1, r2, r3] = await Promise.all([makeReq(), makeReq(), makeReq()]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.equal(r3.status, 200);
  const [b1, b2, b3] = await Promise.all([r1.json(), r2.json(), r3.json()]);
  assert.ok(b1.uuid);
  assert.equal(b1.uuid, b2.uuid);
  assert.equal(b2.uuid, b3.uuid);
});

test("RateHawk /search/hp matches prebook Galata price without silent discrepancy", async () => {
  const platform = createMockPlatformHandler();
  const headers = { ...PERMISSIVE, "X-TravelKit-Session": "rh-galata-parity" };

  const hpRes = await platform(
    new Request("https://mock.travelkit.dev/ratehawk/search/hp", {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "tk_etg_galata_boutique",
        checkin: "2027-07-01",
        checkout: "2027-07-03",
        currency: "USD",
      }),
    }),
  );
  assert.equal(hpRes.status, 200);
  const hpRate = (await hpRes.json()).data.hotels[0].rates[0];
  assert.equal(hpRate.payment_options.payment_types[0].amount, "220.00");

  const pbRes = await platform(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
      method: "POST",
      headers,
      body: JSON.stringify({ hash: hpRate.book_hash }),
    }),
  );
  assert.equal(pbRes.status, 200);
  const pb = await pbRes.json();
  assert.equal(pb.data.hotels[0].rates[0].payment_options.payment_types[0].amount, "220.00");
  assert.equal(pb.data.changes.price_changed, false);
});

test("Airalo idempotent replay preserves multi-SIM quantity and all SIMs", async () => {
  const platform = createMockPlatformHandler();
  const headers = {
    ...PERMISSIVE,
    "X-TravelKit-Session": "airalo-qty-replay",
    "Idempotency-Key": "order-3-sims",
  };
  const body = JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 3 });

  const first = await (
    await platform(new Request("https://mock.travelkit.dev/airalo/v2/orders", { method: "POST", headers, body }))
  ).json();
  assert.equal(first.data.quantity, 3);
  assert.equal(first.data.sims.length, 3);

  const replay = await (
    await platform(new Request("https://mock.travelkit.dev/airalo/v2/orders", { method: "POST", headers, body }))
  ).json();
  assert.equal(replay.data.quantity, 3);
  assert.equal(replay.data.sims.length, 3);
  assert.deepEqual(
    replay.data.sims.map((s) => s.iccid),
    first.data.sims.map((s) => s.iccid),
  );
});

test("Airwallex card limit converts cross-currency authorization amounts into card currency", async () => {
  const platform = createMockPlatformHandler();
  const headers = { ...PERMISSIVE, "X-TravelKit-Session": "awx-fx-limit" };

  // Create a 100 EUR card allowing EUR and JPY
  const cardRes = await platform(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
      method: "POST",
      headers,
      body: JSON.stringify({
        request_id: "req_awx_fx_1",
        authorization_controls: {
          allowed_currencies: ["EUR", "JPY"],
          transaction_limits: { currency: "EUR", limits: [{ amount: 100, interval: "ALL_TIME" }] },
        },
      }),
    }),
  );
  assert.equal(cardRes.status, 201);
  const card = await cardRes.json();

  // 15,200 JPY ~= 100 USD ~= 92 EUR -> MUST BE APPROVED under 100 EUR limit (old code compared 15200 > 10000 and declined!)
  const authRes = await platform(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/simulation/issuing/create", {
      method: "POST",
      headers,
      body: JSON.stringify({ card_id: card.card_id, amount: 15200, currency: "JPY" }),
    }),
  );
  assert.equal(authRes.status, 200);
  const tx = await authRes.json();
  assert.equal(tx.status, "APPROVED");
  assert.equal(tx.billing_currency, "EUR");
  assert.ok(tx.remaining_limit > 0 && tx.remaining_limit < 20, `Remaining EUR limit should be ~8, got ${tx.remaining_limit}`);
});

test("Wrong-type JSON fields return 400 instead of 500 across providers", async () => {
  const platform = createMockPlatformHandler();
  const headers = { ...PERMISSIVE, "X-TravelKit-Session": "wrong-type-json" };

  const badRequests = [
    ["POST", "/airalo/v2/orders", { package_id: 12345, quantity: 1 }],
    ["POST", "/airalo/v2/orders/topups", { package_id: ["x"], iccid: 999 }],
    ["POST", "/apaleo/booking/v1/bookings", { booker: { lastName: 123, email: 456 }, reservations: [{ arrival: 1, departure: 2, ratePlanId: 3 }] }],
    ["POST", "/booking-com/3.3/accommodations/search", { checkin: 20270701, checkout: 20270703, currency: ["EUR"] }],
    ["POST", "/hotelbeds/hotel-api/1.0/hotels", { stay: { checkIn: 123, checkOut: 456 }, destination: { code: 789 } }],
    ["POST", "/octo/availability", { productId: 123, localDateStart: 456, currency: 789 }],
    ["POST", "/octo/bookings", { productId: 123, optionId: 456, availabilityId: 789, unitItems: [{}] }],
    ["POST", "/ratehawk/search/hp", { id: 123, checkin: 456, checkout: 789, currency: 111 }],
    ["POST", "/ratehawk/hotel/prebook", { hash: 12345 }],
    ["POST", "/ratehawk/hotel/order/cancel", { partner_order_id: 999 }],
  ];

  for (const [method, p, payload] of badRequests) {
    const res = await platform(
      new Request(`https://mock.travelkit.dev${p}`, {
        method,
        headers,
        body: JSON.stringify(payload),
      }),
    );
    assert.ok(
      res.status >= 400 && res.status < 500,
      `Expected 4xx for wrong-type payload on ${p}, got HTTP ${res.status}`,
    );
  }
});
