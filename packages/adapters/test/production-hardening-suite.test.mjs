import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { InMemorySessionStore, hmacSha256Hex } from "@travelkit/mock-core";
import {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  AIRALO_DEMO_CLIENT_ID,
  AIRALO_DEMO_CLIENT_SECRET,
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  DUFFEL_DEMO_TOKEN,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  OCTO_DEMO_TOKEN,
  createEanAuthHeader,
  createHotelbedsSignature,
  createUnifiedMockHandler,
  generateSignedWebhookEvent,
  verifyWebhookSignature,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

const PERMISSIVE_JSON = {
  "X-TravelKit-Auth-Mode": "permissive",
  "Content-Type": "application/json",
};

// ============================================================================
// #1 — Atomic Idempotency & Concurrency (OCTO + Airwallex)
// ============================================================================
test("#1 OCTO POST /bookings atomically deduplicates 5 parallel requests via setIfAbsent and returns 409 on payload conflict", async () => {
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });

  const availRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
        "Octo-Capabilities": "octo/pricing",
        "Content-Type": "application/json",
        "X-TravelKit-Session": "octo-atomic-conc",
      },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const makeReq = (unitId = "unit_adult") =>
    handler(
      new Request("https://mock.travelkit.dev/octo/bookings", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
          "Octo-Capabilities": "octo/pricing",
          "Content-Type": "application/json",
          "X-TravelKit-Session": "octo-atomic-conc",
          "Idempotency-Key": "octo-parallel-key-01",
        },
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          availabilityId: availSlots[0].id,
          unitItems: [{ unitId }],
        }),
      }),
    );

  const responses = await Promise.all([makeReq(), makeReq(), makeReq(), makeReq(), makeReq()]);
  for (const r of responses) {
    assert.equal(r.status, 200);
  }
  const bodies = await Promise.all(responses.map((r) => r.json()));
  const uniqueUuids = new Set(bodies.map((b) => b.uuid));
  assert.equal(uniqueUuids.size, 1, "All 5 parallel requests must return the exact same booking uuid");

  const bookingKeys = await store.listKeys("octo-atomic-conc", "octo_bk:");
  assert.equal(bookingKeys.length, 1, "Exactly 1 OCTO booking must be persisted in session storage");

  // Same Idempotency-Key with a DIFFERENT payload -> 409 Conflict
  const conflictRes = await makeReq("unit_child");
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).error, "IDEMPOTENCY_CONFLICT");
});

test("#1 Airwallex card creation deduplicates 5 parallel requests and SINGLE_USE / MULTI_USE authorizations block double-spend", async () => {
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });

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
    "X-TravelKit-Session": "awx-atomic-conc",
  };

  // 1. 5 parallel card creates with identical request_id -> exactly 1 card minted
  const createCard = (amount = 200, usage = "SINGLE_USE", reqId = "req-parallel-vcc-1") =>
    handler(
      new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          request_id: reqId,
          usage,
          authorization_controls: {
            transaction_limits: { currency: "EUR", limits: [{ amount }] },
            allowed_currencies: ["EUR"],
          },
        }),
      }),
    );

  const cardResponses = await Promise.all([
    createCard(),
    createCard(),
    createCard(),
    createCard(),
    createCard(),
  ]);
  for (const r of cardResponses) {
    assert.equal(r.status, 201);
  }
  const cards = await Promise.all(cardResponses.map((r) => r.json()));
  const uniqueCardIds = new Set(cards.map((c) => c.card_id));
  assert.equal(uniqueCardIds.size, 1, "All 5 parallel requests must return the exact same card_id");
  const singleCardId = cards[0].card_id;

  const storedCards = await store.listKeys("awx-atomic-conc", "awx_card:");
  assert.equal(storedCards.length, 1, "Exactly 1 virtual card must be created");

  // Reusing same request_id with different parameters -> 409 Conflict
  const conflictRes = await createCard(999);
  assert.equal(conflictRes.status, 409);
  assert.equal((await conflictRes.json()).code, "idempotency_conflict");

  // 2. 5 parallel authorizations on the SINGLE_USE card -> EXACTLY 1 APPROVED (200), 4 DECLINED (402 CARD_CLOSED)
  const authorize = (cardId, amount, pathSuffix = "/api/v1/issuing/authorizations") =>
    handler(
      new Request(`https://mock.travelkit.dev/airwallex${pathSuffix}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ card_id: cardId, amount, currency: "EUR" }),
      }),
    );

  const authResponses = await Promise.all([
    authorize(singleCardId, 150),
    authorize(singleCardId, 150),
    authorize(singleCardId, 150),
    authorize(singleCardId, 150),
    authorize(singleCardId, 150),
  ]);
  const authBodies = await Promise.all(authResponses.map((r) => r.json()));
  const approved = authBodies.filter((b) => b.status === "APPROVED");
  const declined = authBodies.filter((b) => b.status === "DECLINED");
  assert.equal(approved.length, 1, "SINGLE_USE card must approve exactly 1 parallel authorization");
  assert.equal(declined.length, 4, "Remaining 4 parallel authorizations must be declined");
  assert.ok(declined.every((d) => d.decline_reason === "CARD_CLOSED"));

  // 3. 3 parallel EUR 60 charges on a EUR 100 MULTI_USE card -> exactly 1 approved (remaining 40), 2 LIMIT_EXCEEDED
  const multiRes = await createCard(100, "MULTI_USE", "req-parallel-multi-1");
  const multiCard = await multiRes.json();
  const multiAuths = await Promise.all([
    authorize(multiCard.card_id, 60, "/api/v1/simulation/issuing/create"),
    authorize(multiCard.card_id, 60, "/api/v1/simulation/issuing/create"),
    authorize(multiCard.card_id, 60, "/api/v1/simulation/issuing/create"),
  ]);
  const multiBodies = await Promise.all(multiAuths.map((r) => r.json()));
  assert.equal(multiBodies.filter((b) => b.status === "APPROVED").length, 1);
  assert.equal(multiBodies.filter((b) => b.decline_reason === "LIMIT_EXCEEDED").length, 2);
});

// ============================================================================
// #2 — Duffel price-changed loop fix + Avis Budget RATECHG fix
// ============================================================================
test("#2 Duffel price-changed persists repriced +12% offer so GET offer -> re-book succeeds (header & PC1)", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  for (const mode of ["scenario-header", "magic-pc1"]) {
    const session = `df-reprice-${mode}`;
    const baseHeaders = {
      Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
      "Duffel-Version": "v2",
      "Content-Type": "application/json",
      "X-TravelKit-Session": session,
    };
    const destination = mode === "magic-pc1" ? "PC1" : "LHR";

    // 1. Search offers
    const orqRes = await handler(
      new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
        method: "POST",
        headers: baseHeaders,
        body: JSON.stringify({
          data: {
            slices: [{ origin: "IST", destination, departure_date: "2027-06-15" }],
            passengers: [{ type: "adult" }],
            currency: "EUR",
          },
        }),
      }),
    );
    assert.equal(orqRes.status, 201);
    const offer = (await orqRes.json()).data.offers[0];
    const originalTotal = Number(offer.total_amount);

    const buildOrderBody = (amount) =>
      JSON.stringify({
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
          payments: [{ type: "balance", currency: offer.total_currency, amount }],
        },
      });

    // 2. First POST /air/orders triggers 422 offer_price_changed
    const firstOrderRes = await handler(
      new Request("https://mock.travelkit.dev/duffel/air/orders", {
        method: "POST",
        headers:
          mode === "scenario-header"
            ? { ...baseHeaders, "X-TravelKit-Scenario": "price-changed" }
            : baseHeaders,
        body: buildOrderBody(offer.total_amount),
      }),
    );
    assert.equal(firstOrderRes.status, 422);
    assert.equal((await firstOrderRes.json()).errors[0].code, "offer_price_changed");

    // 3. GET /air/offers/{id} now returns the persisted +12% updated price (with base + tax === total)
    const getOfferRes = await handler(
      new Request(`https://mock.travelkit.dev/duffel/air/offers/${offer.id}`, {
        headers: baseHeaders,
      }),
    );
    assert.equal(getOfferRes.status, 200);
    const repricedOffer = (await getOfferRes.json()).data;
    assert.ok(Number(repricedOffer.total_amount) > originalTotal, `Expected repriced total > ${originalTotal}`);
    const baseCents = Math.round(Number(repricedOffer.base_amount) * 100);
    const taxCents = Math.round(Number(repricedOffer.tax_amount) * 100);
    const totalCents = Math.round(Number(repricedOffer.total_amount) * 100);
    assert.equal(baseCents + taxCents, totalCents, "Repriced base + tax must equal total");

    // 4. Retrying with OLD amount fails with payment_amount_mismatch
    const staleRetryRes = await handler(
      new Request("https://mock.travelkit.dev/duffel/air/orders", {
        method: "POST",
        headers: baseHeaders,
        body: buildOrderBody(offer.total_amount),
      }),
    );
    assert.equal(staleRetryRes.status, 422);
    assert.equal((await staleRetryRes.json()).errors[0].code, "payment_amount_mismatch");

    // 5. Retrying with NEW repriced amount succeeds with 201 Created!
    const retryRes = await handler(
      new Request("https://mock.travelkit.dev/duffel/air/orders", {
        method: "POST",
        headers: baseHeaders,
        body: buildOrderBody(repricedOffer.total_amount),
      }),
    );
    assert.equal(retryRes.status, 201);
    const order = (await retryRes.json()).data;
    assert.equal(order.total_amount, repricedOffer.total_amount);
  }
});

test("#2 Avis Budget RATECHG updates persisted quote so retry succeeds with repriced +15% total", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  const tokRes = await handler(
    new Request("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: ABG_DEMO_CLIENT_ID,
        client_secret: ABG_DEMO_CLIENT_SECRET,
      }).toString(),
    }),
  );
  const { access_token } = await tokRes.json();
  const headers = {
    Authorization: `Bearer ${access_token}`,
    client_id: ABG_DEMO_CLIENT_ID,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "abg-ratechg-retry",
  };

  const vehRes = await handler(
    new Request(
      "https://mock.travelkit.dev/avis-budget/cars/catalog/v2/vehicles?brand=Avis&pickup_location=RATECHG&dropoff_location=RATECHG&pickup_date=2027-07-10T10:00:00&dropoff_date=2027-07-12T10:00:00&currency=EUR",
      { headers },
    ),
  );
  const rateCode = (await vehRes.json()).vehicles[0].rate_totals.rate.rate_code;

  const bookBody = JSON.stringify({
    rate_code: rateCode,
    driver: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
  });

  // First attempt -> 409 RATE_CHANGED with updated_total
  const firstRes = await handler(
    new Request("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
      method: "POST",
      headers,
      body: bookBody,
    }),
  );
  assert.equal(firstRes.status, 409);
  const firstErr = (await firstRes.json()).status.errors[0];
  assert.equal(firstErr.code, "RATE_CHANGED");
  const updatedTotal = firstErr.details.updated_total;

  // Retry succeeds with 201 Created at updated_total instead of looping forever!
  const retryRes = await handler(
    new Request("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
      method: "POST",
      headers,
      body: bookBody,
    }),
  );
  assert.equal(retryRes.status, 201);
  const { reservation } = await retryRes.json();
  assert.equal(reservation.status, "Confirmed");
  assert.equal(reservation.total.amount, updatedTotal);
});

// ============================================================================
// #3 — Airalo multipart/form-data support
// ============================================================================
test("#3 Airalo accepts real multipart/form-data on /v2/token, /v2/orders, and /v2/orders/topups and validates quantity", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // 1. POST /v2/token via multipart/form-data
  const tokenFd = new FormData();
  tokenFd.set("grant_type", "client_credentials");
  tokenFd.set("client_id", AIRALO_DEMO_CLIENT_ID);
  tokenFd.set("client_secret", AIRALO_DEMO_CLIENT_SECRET);
  const tokRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/token", {
      method: "POST",
      body: tokenFd,
    }),
  );
  assert.equal(tokRes.status, 200);
  const { access_token } = (await tokRes.json()).data;
  assert.ok(access_token.startsWith("tk_al_at_"));

  const authHeaders = {
    Authorization: `Bearer ${access_token}`,
    "X-TravelKit-Session": "airalo-multipart-1",
  };

  // 2. POST /v2/orders via multipart/form-data with string quantity "2"
  const orderFd = new FormData();
  orderFd.set("package_id", "moshi-moshi-7days-1gb");
  orderFd.set("quantity", "2");
  orderFd.set("description", "Multipart eSIM test");
  const orderRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: authHeaders,
      body: orderFd,
    }),
  );
  assert.equal(orderRes.status, 201);
  const orderBody = await orderRes.json();
  assert.equal(orderBody.data.quantity, 2);
  assert.equal(orderBody.data.sims.length, 2);
  assert.equal(orderBody.data.description, "Multipart eSIM test");
  const iccid = orderBody.data.sims[0].iccid;

  // 3. POST /v2/orders/topups via multipart/form-data
  const topupFd = new FormData();
  topupFd.set("package_id", "moshi-moshi-topup-5gb");
  topupFd.set("iccid", iccid);
  const topupRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders/topups", {
      method: "POST",
      headers: authHeaders,
      body: topupFd,
    }),
  );
  assert.equal(topupRes.status, 201);
  assert.equal((await topupRes.json()).data.new_total_mb, 1024 + 5120);

  // 4. Invalid multipart quantities ("abc", "0", "-1", "1.5", "11") rejected with 400/422
  for (const badQty of ["abc", "0", "-1", "1.5", "11", ""]) {
    const badFd = new FormData();
    badFd.set("package_id", "moshi-moshi-7days-1gb");
    badFd.set("quantity", badQty);
    const badRes = await handler(
      new Request("https://mock.travelkit.dev/airalo/v2/orders", {
        method: "POST",
        headers: authHeaders,
        body: badFd,
      }),
    );
    assert.ok(
      badRes.status === 400 || badRes.status === 422,
      `Expected 400/422 for quantity=${JSON.stringify(badQty)}, got ${badRes.status}`,
    );
  }
});

// ============================================================================
// #4 — Wrong-type JSON crash elimination across ALL 13 adapters
// ============================================================================
test("#4 Wrong-type JSON fields return 400/422 (NEVER 500) across ALL 13 adapters", async () => {
  const store = new InMemorySessionStore();
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });
  const headers = { ...PERMISSIVE_JSON, "X-TravelKit-Session": "wrong-type-all-13" };

  // Seed stateful tokens for Expedia, Hotelbeds, Duffel, Rail Europe so nested body checks execute!
  const expAvail = await (
    await handler(
      new Request(
        "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
        { headers },
      ),
    )
  ).json();
  const expPcHref = Object.values(expAvail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const expPc = await (
    await handler(new Request(`https://mock.travelkit.dev/expedia-rapid${expPcHref}`, { headers }))
  ).json();
  const expBookHref = expPc.links.book.href;

  const dfOrq = await (
    await handler(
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
    )
  ).json();
  const dfOfferId = dfOrq.data.offers[0].id;

  const hbAvail = await (
    await handler(
      new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
        method: "POST",
        headers,
        body: JSON.stringify({
          stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
          occupancies: [{ rooms: 1, adults: 2, children: 0 }],
          hotels: { hotel: [10001] },
        }),
      }),
    )
  ).json();
  const hbBookableKey = hbAvail.hotels.hotels[0].rooms[0].rates[0].rateKey;

  const eraSearch = await (
    await handler(
      new Request("https://mock.travelkit.dev/rail-europe/offers/point-to-point/searches", {
        method: "POST",
        headers,
        body: JSON.stringify({ legs: [{ origin: { code: "FR:paris" }, destination: { code: "FR:lyon" } }] }),
      }),
    )
  ).json();
  const eraLoc = eraSearch.offers[0].location;

  const cases = [
    // 1. RateHawk
    ["/ratehawk/hotel/order/booking/form", { partner_order_id: 123, book_hash: "h-tk-1" }],
    ["/ratehawk/hotel/order/booking/form", { partner_order_id: "ord-1", book_hash: 123 }],
    ["/ratehawk/hotel/order/booking/finish", { partner: 123, user: 456, rooms: {} }],
    // 2. Avis Budget
    ["/avis-budget/cars/reservation/v2", { rate_code: "TKAVCDAR1234", driver: { first_name: "A", last_name: "B", email: 123 } }],
    ["/avis-budget/cars/reservation/v2", { rate_code: "TKAVCDAR1234", driver: { first_name: "A", last_name: "B", email: "a@b.com", age: "abc" } }],
    // 3. Hotelbeds
    ["/hotelbeds/hotel-api/1.0/hotels", { stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" }, occupancies: [{ rooms: {}, adults: "abc" }] }],
    ["/hotelbeds/hotel-api/1.0/hotels", { stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" }, occupancies: [null] }],
    ["/hotelbeds/hotel-api/1.0/checkrates", { rooms: [null] }],
    ["/hotelbeds/hotel-api/1.0/bookings", { holder: { name: "A", surname: "B" }, clientReference: "ref-1", rooms: [{ rateKey: hbBookableKey, paxes: {} }] }],
    ["/hotelbeds/hotel-api/1.0/bookings", { holder: { name: "A", surname: "B" }, clientReference: "ref-2", rooms: [{ rateKey: hbBookableKey, paxes: [null] }] }],
    // 4. Expedia Rapid
    [`/expedia-rapid${expBookHref}`, { affiliate_reference_id: "ref-e1", email: "ada@example.com", rooms: [{ given_name: "A", family_name: "B" }], payments: [null] }],
    [`/expedia-rapid${expBookHref}`, { affiliate_reference_id: "ref-e2", email: "ada@example.com", rooms: [{ given_name: "A", family_name: "B" }], payments: [{ type: "customer_card", number: 4111111111110002 }] }],
    // 5. Duffel
    ["/duffel/air/offer_requests", { data: { slices: [null], passengers: [{ type: "adult" }] } }],
    ["/duffel/air/offer_requests", { data: { slices: [{ origin: 123, destination: "LHR", departure_date: "2027-06-15" }], passengers: [{ type: "adult" }] } }],
    ["/duffel/air/offer_requests", { data: { slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }], passengers: [null] } }],
    ["/duffel/air/offer_requests", { data: { slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }], passengers: [{ type: "adult" }], cabin_class: 123 } }],
    ["/duffel/air/offer_requests", { data: { slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }], passengers: [{ type: "adult" }], currency: 123 } }],
    ["/duffel/air/orders", { data: { selected_offers: [dfOfferId], passengers: [null], payments: [{ type: "balance", amount: 250, currency: "EUR" }] } }],
    ["/duffel/air/orders", { data: { selected_offers: [dfOfferId], passengers: [{ given_name: "A", family_name: "B", born_on: "1990-01-01" }], payments: [{ type: "balance", amount: 250, currency: "EUR" }] } }],
    ["/duffel/air/orders", { data: { selected_offers: [dfOfferId], passengers: [{ given_name: "A", family_name: "B", born_on: "1990-01-01", email: 123 }], payments: [{ type: "balance", amount: "100.00", currency: 123 }] } }],
    // 6. Amadeus Self-Service
    ["/amadeus-self-service/v1/shopping/flight-offers/pricing", { data: { flightOffers: [{ itineraries: [{ segments: {} }] }] } }],
    ["/amadeus-self-service/v1/shopping/flight-offers/pricing", { data: { flightOffers: [null] } }],
    ["/amadeus-self-service/v1/booking/flight-orders", { data: { flightOffers: [null], travelers: [null] } }],
    ["/amadeus-self-service/v1/booking/flight-orders", { data: { flightOffers: [{ id: "1", itineraries: [{ segments: {} }] }], travelers: [{ contact: { emailAddress: 123 } }] } }],
    // 7. GetYourGuide
    ["/getyourguide/1/carts", { tour_id: {}, start_time: 123, participants: "two" }],
    ["/getyourguide/1/bookings", { cart_id: "tk_gyg_cart_1", traveler: { first_name: "A", last_name: "B", email: 123 } }],
    // 8. Rail Europe
    ["/rail-europe/offers/point-to-point/searches", { legs: [{ origin: { code: 123 }, destination: { code: 456 }, departure: 789 }] }],
    ["/rail-europe/offers/point-to-point/searches", { legs: [null], travelers: {} }],
    ["/rail-europe/bookings", { items: [{ offerLocations: [eraLoc] }], travelers: {} }],
    ["/rail-europe/bookings", { items: [{ offerLocations: [eraLoc] }], travelers: [null] }],
    // 9. OCTO
    ["/octo/bookings", { productId: "prod_tk_bosphorus_cruise", optionId: "opt_standard", availabilityId: "2027-07-01T10:00:00Z", unitItems: [null] }],
    ["/octo/bookings/octo_missing/confirm", { contact: 123 }],
    // 10. Apaleo
    ["/apaleo/booking/v1/bookings", { booker: 123, reservations: [null] }],
    ["/apaleo/booking/v1/bookings", { booker: { lastName: "Lovelace" }, reservations: [{ arrival: "2027-06-10", departure: "2027-06-12", ratePlanId: "MUC-FLEX", primaryGuest: 123 }] }],
    // 11. Airwallex
    ["/airwallex/api/v1/issuing/cards/create", { request_id: "req-wt-1", authorization_controls: { transaction_limits: { currency: "EUR", limits: [null] } } }],
    ["/airwallex/api/v1/simulation/issuing/create", { card_id: "tk_vcc_1", amount: 50, currency: "EUR", merchant_name: 123 }],
    // 12. Airalo
    ["/airalo/v2/orders", { package_id: {}, quantity: {} }],
    ["/airalo/v2/orders/topups", { package_id: "moshi-moshi-topup-5gb", iccid: "8901000012345678901", description: 123 }],
    // 13. Booking.com
    ["/booking-com/3.3/orders/preview", { products: [null] }],
    ["/booking-com/3.3/orders/create", { order_token: "tk_bk_ord_1", booker: [] }],
  ];

  for (const [route, payload] of cases) {
    const res = await handler(
      new Request(`https://mock.travelkit.dev${route}`, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      }),
    );
    assert.ok(
      res.status === 400 || res.status === 422,
      `Expected 400/422 for wrong-type payload on ${route}, got HTTP ${res.status} (${await res.text()})`,
    );
  }
});

// ============================================================================
// #5 — Airwallex Webhook Timestamp Units (Unix milliseconds)
// ============================================================================
test("#5 Airwallex webhooks emit 13-digit Unix ms x-timestamp and reject 10-digit seconds timestamps as expired", async () => {
  const secret = "whsec_awx_ms_test";
  const evt = await generateSignedWebhookEvent({
    provider: "airwallex",
    eventType: "issuing.card.transaction.authorized",
    secret,
    nowMs: FIXED_NOW_MS,
  });

  const tsHeader = evt.headers["x-timestamp"];
  assert.match(tsHeader, /^\d{13}$/, `Expected 13-digit Unix ms x-timestamp, got '${tsHeader}'`);
  assert.equal(tsHeader, String(FIXED_NOW_MS));
  assert.equal(evt.timestampMs, FIXED_NOW_MS);

  // Valid within 300s tolerance
  assert.equal(
    await verifyWebhookSignature("airwallex", evt.headers, evt.rawBody, secret, {
      nowMs: FIXED_NOW_MS + 299_000,
    }),
    true,
  );
  // Stale (>300s) rejected
  assert.equal(
    await verifyWebhookSignature("airwallex", evt.headers, evt.rawBody, secret, {
      nowMs: FIXED_NOW_MS + 301_000,
    }),
    false,
  );

  // A 10-digit Unix seconds timestamp (even with valid HMAC over those 10 digits) MUST be rejected as expired!
  const secondsTs = String(Math.floor(FIXED_NOW_MS / 1000));
  assert.equal(secondsTs.length, 10);
  const sigForSeconds = await hmacSha256Hex(secret, `${secondsTs}${evt.rawBody}`);
  assert.equal(
    await verifyWebhookSignature(
      "airwallex",
      { "x-timestamp": secondsTs, "x-signature": sigForSeconds },
      evt.rawBody,
      secret,
      { nowMs: FIXED_NOW_MS },
    ),
    false,
    "10-digit Unix seconds timestamp must be rejected as expired",
  );
});

// ============================================================================
// #6 — Duffel Double Refund & Cancellation Expiry + Apaleo & Hotelbeds Multi-Room
// ============================================================================
test("#6 Duffel blocks double refund across two cancellation quotes (409 already_cancelled) and expired quotes (422 cancellation_expired)", async () => {
  let clockMs = FIXED_NOW_MS;
  const handler = createUnifiedMockHandler({ now: () => clockMs });
  const headers = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": "df-double-refund",
  };

  // Helper to book an order
  const bookOrder = async () => {
    const orq = await (
      await handler(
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
      )
    ).json();
    const offer = orq.data.offers[1];
    const ord = await (
      await handler(
        new Request("https://mock.travelkit.dev/duffel/air/orders", {
          method: "POST",
          headers,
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
              payments: [{ type: "balance", currency: offer.total_currency, amount: offer.total_amount }],
            },
          }),
        }),
      )
    ).json();
    return ord.data.id;
  };

  // Case A: Double refund via 2 pending cancellation quotes on the SAME order
  const orderId1 = await bookOrder();
  const cxl1 = (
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
  const cxl2 = (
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

  const confirm1 = await handler(
    new Request(`https://mock.travelkit.dev/duffel/air/order_cancellations/${cxl1.id}/actions/confirm`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(confirm1.status, 200);

  const confirm2 = await handler(
    new Request(`https://mock.travelkit.dev/duffel/air/order_cancellations/${cxl2.id}/actions/confirm`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(confirm2.status, 409);
  assert.equal((await confirm2.json()).errors[0].code, "already_cancelled");

  // Case B: Expired cancellation quote -> 422 cancellation_expired
  const orderId2 = await bookOrder();
  const cxlExp = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/duffel/air/order_cancellations", {
          method: "POST",
          headers,
          body: JSON.stringify({ data: { order_id: orderId2 } }),
        }),
      )
    ).json()
  ).data;

  clockMs += 16 * 60 * 1000; // past 15-min expiry
  const confirmExp = await handler(
    new Request(`https://mock.travelkit.dev/duffel/air/order_cancellations/${cxlExp.id}/actions/confirm`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(confirmExp.status, 422);
  assert.equal((await confirmExp.json()).errors[0].code, "cancellation_expired");
});

test("#6 Apaleo POST /booking/v1/bookings persists, prices, and returns ALL multi-room reservations", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const headers = {
    ...PERMISSIVE_JSON,
    "X-TravelKit-Session": "apaleo-multi-room",
    "Idempotency-Key": "ap-multi-room-idem-1",
  };

  const payload = JSON.stringify({
    booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
    reservations: [
      {
        arrival: "2027-07-01",
        departure: "2027-07-03",
        adults: 2,
        ratePlanId: "MUC-FLEX-BB",
        primaryGuest: { firstName: "Ada", lastName: "Lovelace" },
      },
      {
        arrival: "2027-07-01",
        departure: "2027-07-04",
        adults: 3,
        ratePlanId: "MUC-FLEX-BB",
        primaryGuest: { firstName: "Grace", lastName: "Hopper" },
      },
      {
        arrival: "2027-07-02",
        departure: "2027-07-03",
        adults: 1,
        ratePlanId: "BER-FLEX-BB",
      },
    ],
  });

  const bookRes = await handler(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers,
      body: payload,
    }),
  );
  assert.equal(bookRes.status, 201);
  const created = await bookRes.json();
  assert.equal(created.reservationIds.length, 3);
  assert.equal(created.reservationIds[0].id, `${created.id}-1`);
  assert.equal(created.reservationIds[1].id, `${created.id}-2`);
  assert.equal(created.reservationIds[2].id, `${created.id}-3`);

  // Verify every reservation is persisted with its distinct guest, property, and pricing
  const [r1, r2, r3] = await Promise.all(
    created.reservationIds.map(async ({ id }) =>
      (await handler(new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservations/${id}`, { headers }))).json(),
    ),
  );
  assert.equal(r1.primaryGuest.firstName, "Ada");
  assert.equal(r2.primaryGuest.firstName, "Grace");
  assert.equal(r2.adults, 3);
  assert.ok(r2.totalGrossAmount.amount > r1.totalGrossAmount.amount);
  assert.equal(r3.propertyId, "BER");

  // Idempotent replay preserves all 3 reservationIds
  const replay = await (
    await handler(
      new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
        method: "POST",
        headers,
        body: payload,
      }),
    )
  ).json();
  assert.deepEqual(replay.reservationIds, created.reservationIds);
});

test("#6 Hotelbeds multi-room availability -> checkrates -> booking persists all rooms and sums totalNet", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const sig = await createHotelbedsSignature(HOTELBEDS_DEMO_API_KEY, HOTELBEDS_DEMO_SECRET, FIXED_TS_SEC);
  const headers = {
    "Api-key": HOTELBEDS_DEMO_API_KEY,
    "X-Signature": sig,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "hb-multi-room",
  };

  // 1. Multi-occupancy availability
  const availRes = await handler(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers,
      body: JSON.stringify({
        stay: { checkIn: "2027-07-10", checkOut: "2027-07-12" },
        occupancies: [
          { rooms: 1, adults: 2, children: 0 },
          { rooms: 1, adults: 3, children: 1 },
        ],
        hotels: { hotel: [10001] },
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const hotel = (await availRes.json()).hotels.hotels[0];
  assert.equal(hotel.rooms.length, 2, "Expected 2 room blocks matching 2 occupancies");
  const rk1 = hotel.rooms[0].rates.find((r) => r.rateType === "RECHECK").rateKey;
  const rk2 = hotel.rooms[1].rates.find((r) => r.rateType === "RECHECK").rateKey;

  // 2. Multi-room checkrates
  const chkRes = await handler(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/checkrates", {
      method: "POST",
      headers,
      body: JSON.stringify({ rooms: [{ rateKey: rk1 }, { rateKey: rk2 }] }),
    }),
  );
  assert.equal(chkRes.status, 200);
  const chkHotel = (await chkRes.json()).hotel;
  assert.equal(chkHotel.rooms.length, 2);
  const sumChecked =
    Number(chkHotel.rooms[0].rates[0].net) + Number(chkHotel.rooms[1].rates[0].net);
  assert.equal(Number(chkHotel.totalNet).toFixed(2), sumChecked.toFixed(2));

  // 3. Multi-room booking
  const bkRes = await handler(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        holder: { name: "Ada", surname: "Lovelace" },
        clientReference: "HB-MULTI-01",
        rooms: [
          {
            rateKey: chkHotel.rooms[0].rates[0].rateKey,
            paxes: [{ roomId: 1, type: "AD", name: "Ada", surname: "Lovelace" }],
          },
          {
            rateKey: chkHotel.rooms[1].rates[0].rateKey,
            paxes: [{ roomId: 2, type: "AD", name: "Grace", surname: "Hopper" }],
          },
        ],
      }),
    }),
  );
  assert.equal(bkRes.status, 200);
  const booking = (await bkRes.json()).booking;
  assert.equal(booking.hotel.rooms.length, 2);
  assert.equal(booking.hotel.rooms[0].paxes[0].name, "Ada");
  assert.equal(booking.hotel.rooms[1].paxes[0].name, "Grace");
  assert.equal(booking.totalNet, chkHotel.totalNet);
});

// ============================================================================
// #7 — Subpath Exports for ALL 13 Providers + #8 README Date
// ============================================================================
test("#7 Every provider in providers.json has a valid subpath export in packages/adapters/package.json and imports cleanly", async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "providers.json"), "utf8"));
  const adaptersPkg = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "packages/adapters/package.json"), "utf8"),
  );

  for (const provider of manifest.providers) {
    const subpath = `./${provider.id}`;
    const exportEntry = adaptersPkg.exports[subpath];
    assert.ok(exportEntry, `Missing subpath export '${subpath}' in packages/adapters/package.json`);
    assert.equal(exportEntry.default, `./dist/${provider.id}/index.js`);
    assert.equal(exportEntry.types, `./dist/${provider.id}/index.d.ts`);

    const mod = await import(`@travelkit/mock-adapters/${provider.id}`);
    assert.ok(
      Object.keys(mod).length > 0,
      `Dynamic import of @travelkit/mock-adapters/${provider.id} must export symbols`,
    );
  }
});

test("#8 README.md quickstart uses future date 2027-06-15 instead of 2026-12-28", () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  assert.equal(readme.includes("2026-12-28"), false, "README must not contain hardcoded 2026-12-28");
  assert.equal(readme.includes("2027-06-15"), true, "README quickstart must use 2027-06-15");
});

// ============================================================================
// #9 — Strict Unknown IDs in OCTO & Airalo
// ============================================================================
test("#9 OCTO rejects unknown productId/optionId/unitId and Airalo rejects unknown/mismatched package_id", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // OCTO unknown productId on availability & bookings -> 400 INVALID_PRODUCT_ID
  const octoHeaders = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "strict-ids-1",
  };
  const badAvailProd = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({ productId: "prod_does_not_exist", localDateStart: "2027-06-15" }),
    }),
  );
  assert.equal(badAvailProd.status, 400);
  assert.equal((await badAvailProd.json()).error, "INVALID_PRODUCT_ID");

  const badAvailOpt = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_nonexistent",
        localDateStart: "2027-06-15",
      }),
    }),
  );
  assert.equal(badAvailOpt.status, 400);
  assert.equal((await badAvailOpt.json()).error, "INVALID_OPTION_ID");

  const badBookProd = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({
        productId: "prod_fake",
        optionId: "opt_standard",
        availabilityId: "2027-06-15T10:00:00Z",
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(badBookProd.status, 400);
  assert.equal((await badBookProd.json()).error, "INVALID_PRODUCT_ID");

  const badBookOpt = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_fake",
        availabilityId: "2027-06-15T10:00:00Z",
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(badBookOpt.status, 400);
  assert.equal((await badBookOpt.json()).error, "INVALID_OPTION_ID");

  const badBookUnit = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: "2027-06-15T10:00:00Z",
        unitItems: [{ unitId: "unit_vip_fake" }],
      }),
    }),
  );
  assert.equal(badBookUnit.status, 400);
  assert.equal((await badBookUnit.json()).error, "INVALID_UNIT_ID");

  // Magic fixture prod_tk_pricechange still works when booked from /availability!
  const magicAvail = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({
        productId: "prod_tk_pricechange",
        optionId: "opt_standard",
        localDateStart: "2027-06-15",
      }),
    }),
  );
  assert.equal(magicAvail.status, 200);
  const magicSlots = await magicAvail.json();

  const magicPc = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers: octoHeaders,
      body: JSON.stringify({
        productId: "prod_tk_pricechange",
        optionId: "opt_standard",
        availabilityId: magicSlots[0].id,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(magicPc.status, 200);

  // Airalo unknown package_id on orders & topups -> 422
  const alHeaders = { ...PERMISSIVE_JSON, "X-TravelKit-Session": "strict-ids-1" };
  const badOrderPkg = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: alHeaders,
      body: JSON.stringify({ package_id: "fake-esim-99gb", quantity: 1 }),
    }),
  );
  assert.equal(badOrderPkg.status, 422);

  // Airalo topup package on /v2/orders -> 422
  const topupOnOrders = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: alHeaders,
      body: JSON.stringify({ package_id: "moshi-moshi-topup-5gb", quantity: 1 }),
    }),
  );
  assert.equal(topupOnOrders.status, 422);

  // Airalo unknown package_id on /v2/orders/topups -> 422
  const badTopupPkg = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders/topups", {
      method: "POST",
      headers: alHeaders,
      body: JSON.stringify({ package_id: "fake-topup-pkg", iccid: "8901000012345678901" }),
    }),
  );
  assert.equal(badTopupPkg.status, 422);
});

// ============================================================================
// #11 — Virtual Clock Advancement & State-Driven Webhooks
// ============================================================================
test("#11 Virtual clock advance-time expires OCTO hold and Duffel hold order and records signed state-driven webhooks", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const session = "vclock-webhooks-1";
  const baseHeaders = {
    "X-TravelKit-Session": session,
    "Content-Type": "application/json",
  };

  // 1. Check initial clock
  const clk0 = await (
    await handler(new Request("https://mock.travelkit.dev/_control/clock", { headers: baseHeaders }))
  ).json();
  assert.equal(clk0.offsetSeconds, 0);
  assert.equal(clk0.virtualNow, new Date(FIXED_NOW_MS).toISOString());

  // 2. Fetch availability & create OCTO ON_HOLD booking (15-min TTL)
  const availRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers: { ...baseHeaders, Authorization: `Bearer ${OCTO_DEMO_TOKEN}` },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-07-01",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const holdRes = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers: { ...baseHeaders, Authorization: `Bearer ${OCTO_DEMO_TOKEN}` },
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: availSlots[0].id,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(holdRes.status, 200);
  const held = await holdRes.json();
  assert.equal(held.status, "ON_HOLD");

  // 3. Advance virtual clock by 1800s (30 min > 15-min hold TTL)
  const advRes = await handler(
    new Request("https://mock.travelkit.dev/_control/advance-time", {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ seconds: 1800 }),
    }),
  );
  assert.equal(advRes.status, 200);
  const adv = await advRes.json();
  assert.equal(adv.offsetSeconds, 1800);
  assert.equal(adv.flushedExpirations, 1);
  assert.equal(adv.virtualNow, new Date(FIXED_NOW_MS + 1800 * 1000).toISOString());

  // 4. Confirming the expired OCTO hold now fails with 409 BOOKING_EXPIRED
  const expConfirm = await handler(
    new Request(`https://mock.travelkit.dev/octo/bookings/${held.uuid}/confirm`, {
      method: "POST",
      headers: { ...baseHeaders, Authorization: `Bearer ${OCTO_DEMO_TOKEN}` },
      body: JSON.stringify({ contact: { fullName: "Ada", emailAddress: "ada@example.com" } }),
    }),
  );
  assert.equal(expConfirm.status, 409);
  assert.equal((await expConfirm.json()).error, "BOOKING_EXPIRED");

  // 5. GET /_control/webhooks contains signed booking.on_hold + booking.expired events with virtual timestamp
  const whRes = await handler(
    new Request("https://mock.travelkit.dev/_control/webhooks?provider=octo", { headers: baseHeaders }),
  );
  assert.equal(whRes.status, 200);
  const whBody = await whRes.json();
  const expiredEvt = whBody.events.find((e) => e.eventType === "booking.expired");
  assert.ok(expiredEvt, "Expected booking.expired webhook event in /_control/webhooks");
  assert.equal(expiredEvt.resourceId, held.uuid);
  assert.equal(expiredEvt.virtualTimestamp, new Date(FIXED_NOW_MS + 1800 * 1000).toISOString());
  assert.match(expiredEvt.headers["X-TravelKit-Webhook-Signature"], /^t=\d+,v1=[a-f0-9]{64}$/);

  // 6. Reset virtual clock back to 0
  const resetRes = await handler(
    new Request("https://mock.travelkit.dev/_control/reset-time", {
      method: "POST",
      headers: baseHeaders,
    }),
  );
  assert.equal(resetRes.status, 200);
  assert.equal((await resetRes.json()).offsetSeconds, 0);

  // 7. Create a Duffel hold order (24h payment_required_by) and flush expirations using per-request X-TravelKit-Clock-Offset-Seconds
  const dfHeaders = {
    ...baseHeaders,
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
  };
  const orq = await (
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
  const dfOffer = orq.data.offers[0];
  const holdOrder = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/duffel/air/orders", {
          method: "POST",
          headers: dfHeaders,
          body: JSON.stringify({
            data: {
              type: "hold",
              selected_offers: [dfOffer.id],
              passengers: [
                {
                  id: dfOffer.passengers[0].id,
                  given_name: "Ada",
                  family_name: "Lovelace",
                  born_on: "1990-05-10",
                },
              ],
            },
          }),
        }),
      )
    ).json()
  ).data;
  assert.equal(holdOrder.payment_status.awaiting_payment, true);

  // Flush expirations with +25 hours via header X-TravelKit-Clock-Offset-Seconds
  const offsetSec = 25 * 3600;
  const flushRes = await handler(
    new Request("https://mock.travelkit.dev/_control/webhooks/flush-expirations", {
      method: "POST",
      headers: { ...baseHeaders, "X-TravelKit-Clock-Offset-Seconds": String(offsetSec) },
    }),
  );
  assert.equal(flushRes.status, 200);
  const flushed = await flushRes.json();
  assert.equal(flushed.flushedCount, 1);
  const dfCancelEvt = flushed.events[0];
  assert.equal(dfCancelEvt.provider, "duffel");
  assert.equal(dfCancelEvt.eventType, "order.cancelled");
  assert.equal(
    await verifyWebhookSignature("duffel", dfCancelEvt.headers, dfCancelEvt.rawBody, "whsec_tk_demo", {
      nowMs: FIXED_NOW_MS + offsetSec * 1000,
    }),
    true,
    "State-driven Duffel webhook signature must verify cryptographically at the virtual timestamp",
  );

  // Verify Expedia Rapid auth still works cleanly with virtual clock offset
  const eanAuth = await createEanAuthHeader(EXPEDIA_DEMO_API_KEY, EXPEDIA_DEMO_SHARED_SECRET, FIXED_TS_SEC);
  const expRes = await handler(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=USD&country_code=US&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
      {
        headers: {
          Authorization: eanAuth,
          Accept: "application/json",
          "Customer-Ip": "203.0.113.10",
          "X-TravelKit-Session": session,
          "X-TravelKit-Clock-Offset-Seconds": "3600",
        },
      },
    ),
  );
  assert.equal(expRes.status, 200);
});
