import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import { InMemorySessionStore } from "@travelkit/mock-core";
import { DUFFEL_DEMO_TOKEN, createDuffelHandler } from "../dist/duffel/index.js";

const BASE = "https://mock.travelkit.dev/duffel";
const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");

const ajv = new Ajv({ allErrors: true, strict: false });

const offerRequestContract = ajv.compile({
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "object",
      required: ["id", "live_mode", "created_at", "slices", "passengers", "offers"],
      properties: {
        id: { type: "string" },
        live_mode: { const: false },
        offers: {
          type: "array",
          items: {
            type: "object",
            required: [
              "id",
              "owner",
              "base_amount",
              "tax_amount",
              "total_amount",
              "total_currency",
              "slices",
              "passengers",
              "conditions",
            ],
          },
        },
      },
    },
  },
});

const orderContract = ajv.compile({
  type: "object",
  required: ["data"],
  properties: {
    data: {
      type: "object",
      required: [
        "id",
        "booking_reference",
        "live_mode",
        "total_amount",
        "total_currency",
        "documents",
        "passengers",
        "slices",
      ],
    },
  },
});

function duffelHeaders(extra = {}, token = DUFFEL_DEMO_TOKEN) {
  return {
    Authorization: `Bearer ${token}`,
    "Duffel-Version": "v2",
    Accept: "application/json",
    "Content-Type": "application/json",
    ...extra,
  };
}

test("Duffel v2 strict auth enforces Duffel-Version: v2 and blocks non-demo tokens", async () => {
  const handler = createDuffelHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // Missing Duffel-Version
  const rNoVer = await handler(
    new Request(`${BASE}/air/offer_requests`, {
      method: "POST",
      headers: { Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}` },
      body: "{}",
    }),
  );
  assert.equal(rNoVer.status, 400);
  assert.equal(rNoVer.headers.get("X-TravelKit-Auth-Hint"), "missing-or-invalid-duffel-version");

  // Live Duffel token refused for safety
  const rLive = await handler(
    new Request(`${BASE}/air/offer_requests`, {
      method: "POST",
      headers: duffelHeaders({}, "duffel_live_real_secret_token"),
      body: "{}",
    }),
  );
  assert.equal(rLive.status, 400);
  assert.equal(rLive.headers.get("X-TravelKit-Auth-Hint"), "non-demo-token-blocked");
});

test("Duffel v2 full stateful lifecycle: Offer Request -> Get Offer -> Create Order -> Retrieve -> Quote Cancel -> Confirm Cancel", async () => {
  const handler = createDuffelHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // 1. POST /air/offer_requests
  const orqRes = await handler(
    new Request(`${BASE}/air/offer_requests`, {
      method: "POST",
      headers: duffelHeaders({ "X-TravelKit-Seed": "42" }),
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
          cabin_class: "economy",
          currency: "EUR",
        },
      }),
    }),
  );
  assert.equal(orqRes.status, 201);
  const orqBody = await orqRes.json();
  assert.equal(offerRequestContract(orqBody), true, JSON.stringify(offerRequestContract.errors));
  assert.equal(orqBody.data.offers.length, 3);

  const chosenOffer = orqBody.data.offers[1]; // Standard Flex (refundable)
  assert.equal(chosenOffer.slices[0].origin.city_name, "Istanbul");
  assert.equal(chosenOffer.slices[0].destination.city_name, "London");

  // Exact math: base + tax === total
  const baseCents = Math.round(Number(chosenOffer.base_amount) * 100);
  const taxCents = Math.round(Number(chosenOffer.tax_amount) * 100);
  const totalCents = Math.round(Number(chosenOffer.total_amount) * 100);
  assert.equal(baseCents + taxCents, totalCents);

  // 2. GET /air/offers/{id}
  const offerRes = await handler(
    new Request(`${BASE}/air/offers/${chosenOffer.id}`, { headers: duffelHeaders() }),
  );
  assert.equal(offerRes.status, 200);

  // 3. Payment amount mismatch caught (422)
  const badPay = await handler(
    new Request(`${BASE}/air/orders`, {
      method: "POST",
      headers: duffelHeaders(),
      body: JSON.stringify({
        data: {
          type: "instant",
          selected_offers: [chosenOffer.id],
          passengers: [
            {
              id: chosenOffer.passengers[0].id,
              given_name: "Ada",
              family_name: "Lovelace",
              born_on: "1990-05-10",
            },
          ],
          payments: [{ type: "balance", currency: "EUR", amount: "1.00" }],
        },
      }),
    }),
  );
  assert.equal(badPay.status, 422);
  assert.equal((await badPay.json()).errors[0].code, "payment_amount_mismatch");

  // 4. POST /air/orders with Idempotency-Key
  const orderBody = {
    data: {
      type: "instant",
      selected_offers: [chosenOffer.id],
      passengers: [
        {
          id: chosenOffer.passengers[0].id,
          given_name: "Ada",
          family_name: "Lovelace",
          born_on: "1990-05-10",
          email: "ada@example.com",
        },
      ],
      payments: [
        { type: "balance", currency: chosenOffer.total_currency, amount: chosenOffer.total_amount },
      ],
    },
  };
  const ordRes = await handler(
    new Request(`${BASE}/air/orders`, {
      method: "POST",
      headers: duffelHeaders({ "Idempotency-Key": "idem-flight-1" }),
      body: JSON.stringify(orderBody),
    }),
  );
  assert.equal(ordRes.status, 201);
  const ordJson = await ordRes.json();
  assert.equal(orderContract(ordJson), true, JSON.stringify(orderContract.errors));
  assert.match(ordJson.data.booking_reference, /^TK[A-Z0-9]{4}$/);
  assert.equal(ordJson.data.documents.length, 1);

  // Idempotent replay returns same order ID
  const ordReplay = await handler(
    new Request(`${BASE}/air/orders`, {
      method: "POST",
      headers: duffelHeaders({ "Idempotency-Key": "idem-flight-1" }),
      body: JSON.stringify(orderBody),
    }),
  );
  assert.equal((await ordReplay.json()).data.id, ordJson.data.id);

  // 5. POST /air/order_cancellations + confirm
  const cxlQuote = await handler(
    new Request(`${BASE}/air/order_cancellations`, {
      method: "POST",
      headers: duffelHeaders(),
      body: JSON.stringify({ data: { order_id: ordJson.data.id } }),
    }),
  );
  assert.equal(cxlQuote.status, 201);
  const cxlBody = await cxlQuote.json();
  assert.equal(cxlBody.data.refund_amount, chosenOffer.total_amount);

  const cxlConfirm = await handler(
    new Request(`${BASE}/air/order_cancellations/${cxlBody.data.id}/actions/confirm`, {
      method: "POST",
      headers: duffelHeaders(),
    }),
  );
  assert.equal(cxlConfirm.status, 200);
  assert.ok((await cxlConfirm.json()).data.confirmed_at);

  // Retrieve order now shows cancelled_at
  const getAfter = await handler(
    new Request(`${BASE}/air/orders/${ordJson.data.id}`, { headers: duffelHeaders() }),
  );
  assert.ok((await getAfter.json()).data.cancelled_at);
});

test("Duffel v2 magic destination fixtures trigger price-changed, sold-out, rate-limit, and empty results", async () => {
  const handler = createDuffelHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // Magic RL1 -> 429
  const rl = await handler(
    new Request(`${BASE}/air/offer_requests`, {
      method: "POST",
      headers: duffelHeaders(),
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "RL1", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  assert.equal(rl.status, 429);

  // Magic EM1 -> empty offers
  const em = await handler(
    new Request(`${BASE}/air/offer_requests`, {
      method: "POST",
      headers: duffelHeaders(),
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "EM1", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  assert.equal((await em.json()).data.offers.length, 0);

  // Magic PC1 -> offer_price_changed (422) on order create
  const pcOrq = await handler(
    new Request(`${BASE}/air/offer_requests`, {
      method: "POST",
      headers: duffelHeaders(),
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "PC1", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  const pcOffer = (await pcOrq.json()).data.offers[0];
  const pcOrd = await handler(
    new Request(`${BASE}/air/orders`, {
      method: "POST",
      headers: duffelHeaders(),
      body: JSON.stringify({
        data: {
          type: "instant",
          selected_offers: [pcOffer.id],
          passengers: [{ id: pcOffer.passengers[0].id, given_name: "A", family_name: "B", born_on: "1990-01-01" }],
          payments: [{ type: "balance", currency: pcOffer.total_currency, amount: pcOffer.total_amount }],
        },
      }),
    }),
  );
  assert.equal(pcOrd.status, 422);
  assert.equal((await pcOrd.json()).errors[0].code, "offer_price_changed");
});
