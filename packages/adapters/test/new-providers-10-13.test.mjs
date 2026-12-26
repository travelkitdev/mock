import assert from "node:assert/strict";
import test from "node:test";
import {
  AIRALO_DEMO_CLIENT_ID,
  AIRALO_DEMO_CLIENT_SECRET,
  AMADEUS_DEMO_CLIENT_ID,
  AMADEUS_DEMO_CLIENT_SECRET,
  OCTO_DEMO_TOKEN,
  RATEHAWK_DEMO_API_KEY,
  RATEHAWK_DEMO_KEY_ID,
  createUnifiedMockHandler,
} from "../dist/index.js";

const FIXED_NOW = Date.parse("2027-01-15T12:00:00Z");

test("Amadeus Self-Service compatibility mock: OAuth2 -> search -> pricing (+12% fixture) -> order -> get -> delete", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW });

  // Strict auth rejects missing token
  const unauth = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v2/shopping/flight-offers?originLocationCode=IST&destinationLocationCode=LHR&departureDate=2027-06-15"),
  );
  assert.equal(unauth.status, 401);

  // Mint OAuth2 token
  const tokRes = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/security/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=client_credentials&client_id=${AMADEUS_DEMO_CLIENT_ID}&client_secret=${AMADEUS_DEMO_CLIENT_SECRET}`,
    }),
  );
  assert.equal(tokRes.status, 200);
  const tok = await tokRes.json();
  assert.ok(tok.access_token.startsWith("tk_ama_at_"));

  const authHeaders = {
    Authorization: `Bearer ${tok.access_token}`,
    "X-TravelKit-Session": "ama-e2e-1",
    "Content-Type": "application/json",
  };

  // Search
  const searchRes = await handler(
    new Request(
      "https://mock.travelkit.dev/amadeus-self-service/v2/shopping/flight-offers?originLocationCode=IST&destinationLocationCode=LHR&departureDate=2027-06-15&adults=1&currencyCode=EUR",
      { headers: authHeaders },
    ),
  );
  assert.equal(searchRes.status, 200);
  const search = await searchRes.json();
  assert.ok(search.data.length >= 1);

  // Pricing with price-changed scenario
  const priceRes = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/shopping/flight-offers/pricing", {
      method: "POST",
      headers: { ...authHeaders, "X-TravelKit-Scenario": "price-changed" },
      body: JSON.stringify({ data: { type: "flight-offers-pricing", flightOffers: [search.data[0]] } }),
    }),
  );
  assert.equal(priceRes.status, 200);
  const priced = await priceRes.json();
  assert.equal(priced.warnings.length, 1);
  assert.ok(Number(priced.data.flightOffers[0].price.total) > Number(search.data[0].price.total));

  // Create order with idempotency
  const orderBody = JSON.stringify({
    data: {
      type: "flight-order",
      flightOffers: [search.data[0]],
      travelers: [{ id: "1", name: { firstName: "ADA", lastName: "LOVELACE" }, contact: { emailAddress: "ada@example.test" } }],
    },
  });
  const ordRes = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
      method: "POST",
      headers: { ...authHeaders, "Idempotency-Key": "ama-idem-1" },
      body: orderBody,
    }),
  );
  assert.equal(ordRes.status, 201);
  const ord = await ordRes.json();
  assert.ok(ord.data.id);
  assert.ok(ord.data.associatedRecords[0].reference.startsWith("TK"));

  // Replay returns same order
  const replay = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
      method: "POST",
      headers: { ...authHeaders, "Idempotency-Key": "ama-idem-1" },
      body: orderBody,
    }),
  );
  assert.equal((await replay.json()).data.id, ord.data.id);

  // Retrieve & cancel
  const getRes = await handler(
    new Request(`https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders/${encodeURIComponent(ord.data.id)}`, {
      headers: authHeaders,
    }),
  );
  assert.equal(getRes.status, 200);

  const delRes = await handler(
    new Request(`https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders/${encodeURIComponent(ord.data.id)}`, {
      method: "DELETE",
      headers: authHeaders,
    }),
  );
  assert.equal(delRes.status, 204);
});

test("OCTO Standard mock: capabilities -> products -> availability -> hold -> confirm -> cancel", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW });
  const headers = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Octo-Capabilities": "octo/pricing",
    "X-TravelKit-Session": "octo-e2e-1",
    "Content-Type": "application/json",
  };

  const capRes = await handler(new Request("https://mock.travelkit.dev/octo/capabilities", { headers }));
  assert.equal(capRes.status, 200);
  const caps = await capRes.json();
  assert.ok(caps.some((c) => c.id === "octo/pricing"));

  const prodRes = await handler(new Request("https://mock.travelkit.dev/octo/products", { headers }));
  assert.equal(prodRes.status, 200);
  const products = await prodRes.json();
  assert.ok(products.length >= 2);

  const availRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: products[0].id,
        optionId: products[0].options[0].id,
        localDateStart: "2027-06-15",
        localDateEnd: "2027-06-15",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const slots = await availRes.json();
  assert.equal(slots[0].status, "AVAILABLE");

  const holdRes = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: products[0].id,
        optionId: products[0].options[0].id,
        availabilityId: slots[0].id,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(holdRes.status, 200);
  const held = await holdRes.json();
  assert.equal(held.status, "ON_HOLD");

  const confirmRes = await handler(
    new Request(`https://mock.travelkit.dev/octo/bookings/${held.uuid}/confirm`, {
      method: "POST",
      headers,
      body: JSON.stringify({ contact: { fullName: "Ada Lovelace", emailAddress: "ada@example.test" } }),
    }),
  );
  assert.equal(confirmRes.status, 200);
  const confirmed = await confirmRes.json();
  assert.equal(confirmed.status, "CONFIRMED");
  assert.ok(confirmed.voucher.deliveryOptions[0].deliveryValue.startsWith("TK-OCTO-QR-"));

  const cancelRes = await handler(
    new Request(`https://mock.travelkit.dev/octo/bookings/${held.uuid}/cancel`, { method: "POST", headers }),
  );
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).status, "CANCELLED");
});

test("RateHawk / ETG v3 mock: Basic Auth -> SERP -> HP -> Prebook -> Form -> Finish -> Cancel", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW });
  const basic = `Basic ${btoa(`${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}`)}`;
  const headers = {
    Authorization: basic,
    "X-TravelKit-Session": "rh-e2e-1",
    "Content-Type": "application/json",
  };

  // Reject non-demo credentials
  const badAuth = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
      method: "POST",
      headers: { Authorization: `Basic ${btoa("real_key:real_secret")}`, "Content-Type": "application/json" },
      body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395 }),
    }),
  );
  assert.equal(badAuth.status, 400);

  const serpRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
      method: "POST",
      headers,
      body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395, currency: "EUR" }),
    }),
  );
  assert.equal(serpRes.status, 200);
  const serp = await serpRes.json();
  const bookHash = serp.data.hotels[0].rates[0].book_hash;

  const prebookRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
      method: "POST",
      headers,
      body: JSON.stringify({ hash: bookHash }),
    }),
  );
  assert.equal(prebookRes.status, 200);
  const prebookHash = (await prebookRes.json()).data.hotels[0].rates[0].book_hash;

  const formRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/form", {
      method: "POST",
      headers,
      body: JSON.stringify({ partner_order_id: "etg-ord-1", book_hash: prebookHash, language: "en", user_ip: "203.0.113.10" }),
    }),
  );
  assert.equal(formRes.status, 200);
  const formBody = await formRes.json();
  const paymentType = formBody.data.payment_types[0];

  const finishRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-ord-1" },
        payment_type: paymentType,
        user: { email: "ada@example.test" },
        rooms: [{ guests: [{ first_name: "Ada", last_name: "Lovelace" }] }],
      }),
    }),
  );
  assert.equal(finishRes.status, 200);
  assert.equal((await finishRes.json()).status, "ok");

  const cancelRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
      method: "POST",
      headers,
      body: JSON.stringify({ partner_order_id: "etg-ord-1" }),
    }),
  );
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).data.partner_order_id, "etg-ord-1");
});

test("Airalo Partner eSIM v2 mock: OAuth2 -> packages -> order -> instructions -> usage -> topup", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW });

  const tokRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=client_credentials&client_id=${AIRALO_DEMO_CLIENT_ID}&client_secret=${AIRALO_DEMO_CLIENT_SECRET}`,
    }),
  );
  assert.equal(tokRes.status, 200);
  const tok = await tokRes.json();
  assert.ok(tok.data.access_token.startsWith("tk_al_at_"));

  const headers = {
    Authorization: `Bearer ${tok.data.access_token}`,
    "X-TravelKit-Session": "airalo-e2e-1",
    "Content-Type": "application/json",
  };

  const pkgRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/packages?filter[country]=JP&filter[type]=local", { headers }),
  );
  assert.equal(pkgRes.status, 200);
  const pkgs = await pkgRes.json();
  assert.equal(pkgs.data[0].country_code, "JP");
  const pkgId = pkgs.data[0].operators[0].packages[0].id;

  const ordRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": "al-idem-1" },
      body: JSON.stringify({ package_id: pkgId, quantity: 1 }),
    }),
  );
  assert.equal(ordRes.status, 201);
  const ord = await ordRes.json();
  const iccid = ord.data.sims[0].iccid;
  assert.ok(iccid.startsWith("89010000"));
  assert.ok(ord.data.sims[0].lpa.startsWith("LPA:1$mock.smdp.travelkit.dev$"));

  const instrRes = await handler(
    new Request(`https://mock.travelkit.dev/airalo/v2/sims/${iccid}/instructions`, { headers }),
  );
  assert.equal(instrRes.status, 200);

  const usageBefore = await (
    await handler(new Request(`https://mock.travelkit.dev/airalo/v2/sims/${iccid}/usage`, { headers }))
  ).json();
  assert.equal(usageBefore.data.total, 1024);

  const topupRes = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders/topups", {
      method: "POST",
      headers,
      body: JSON.stringify({ package_id: "moshi-moshi-topup-5gb", iccid }),
    }),
  );
  assert.equal(topupRes.status, 201);

  const usageAfter = await (
    await handler(new Request(`https://mock.travelkit.dev/airalo/v2/sims/${iccid}/usage`, { headers }))
  ).json();
  assert.equal(usageAfter.data.total, 1024 + 5120);
  assert.equal(usageAfter.data.status, "ACTIVE");
});

test("OCTO preserves €54 Colosseum product pricing and rejects confirming an expired hold", async () => {
  let clockMs = FIXED_NOW;
  const handler = createUnifiedMockHandler({ now: () => clockMs });
  const headers = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Octo-Capabilities": "octo/pricing",
    "X-TravelKit-Session": "octo-price-expire-1",
    "Content-Type": "application/json",
  };

  const availRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_colosseum_guided",
        optionId: "opt_morning",
        localDateStart: "2027-06-15",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const availSlots = await availRes.json();

  const holdRes = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_colosseum_guided",
        optionId: "opt_morning",
        availabilityId: availSlots[0].id,
        unitItems: [{ unitId: "unit_adult" }, { unitId: "unit_child" }],
      }),
    }),
  );
  assert.equal(holdRes.status, 200);
  const held = await holdRes.json();
  // Adult 5400 + Child 3200 = 8600 retail, 4050 + 2400 = 6450 net
  assert.equal(held.pricing.retail, 8600);
  assert.equal(held.pricing.net, 6450);

  // Advance clock 16 minutes past the 15-minute hold expiry
  clockMs += 16 * 60 * 1000;
  const expiredConfirm = await handler(
    new Request(`https://mock.travelkit.dev/octo/bookings/${held.uuid}/confirm`, {
      method: "POST",
      headers,
      body: JSON.stringify({ contact: { fullName: "Ada", emailAddress: "ada@example.test" } }),
    }),
  );
  assert.equal(expiredConfirm.status, 409);
  assert.equal((await expiredConfirm.json()).error, "BOOKING_EXPIRED");
});

test("RateHawk preserves Galata hotel & price through prebook/form and blocks re-confirming cancelled orders", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW });
  const basic = `Basic ${btoa(`${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}`)}`;
  const headers = {
    Authorization: basic,
    "X-TravelKit-Session": "rh-regression-1",
    "Content-Type": "application/json",
  };

  const serp = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
        method: "POST",
        headers,
        body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-13", region_id: 2395, currency: "USD" }),
      }),
    )
  ).json();
  const galata = serp.data.hotels[1];
  assert.equal(galata.id, "tk_etg_galata_boutique");
  const expectedAmount = galata.rates[0].payment_options.payment_types[0].amount;

  const prebook = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/prebook", {
        method: "POST",
        headers,
        body: JSON.stringify({ hash: galata.rates[0].book_hash }),
      }),
    )
  ).json();
  assert.equal(prebook.data.hotels[0].id, "tk_etg_galata_boutique");
  assert.equal(prebook.data.hotels[0].rates[0].payment_options.payment_types[0].amount, expectedAmount);
  assert.equal(prebook.data.hotels[0].rates[0].payment_options.payment_types[0].currency_code, "USD");

  const form = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/form", {
        method: "POST",
        headers,
        body: JSON.stringify({
          partner_order_id: "etg-galata-1",
          book_hash: prebook.data.hotels[0].rates[0].book_hash,
        }),
      }),
    )
  ).json();
  assert.equal(form.data.payment_types[0].amount, expectedAmount);
  assert.equal(form.data.payment_types[0].currency_code, "USD");

  const finish1 = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-galata-1" },
        payment_type: form.data.payment_types[0],
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(finish1.status, 200);

  const cancel = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/hotel/order/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({ partner_order_id: "etg-galata-1" }),
      }),
    )
  ).json();
  assert.equal(cancel.data.amount_refunded.amount, expectedAmount);
  assert.equal(cancel.data.amount_refunded.currency_code, "USD");

  // Re-confirming a cancelled order must fail with 409
  const finishAfterCancel = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-galata-1" },
        payment_type: form.data.payment_types[0],
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(finishAfterCancel.status, 409);
  assert.equal((await finishAfterCancel.json()).error, "order_already_cancelled");
});

test("Apaleo creates distinct reservations for sequential bookings in the same session without overwriting", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW });
  const headers = {
    "X-TravelKit-Auth-Mode": "permissive",
    "X-TravelKit-Session": "apaleo-multi-1",
    "Content-Type": "application/json",
  };
  const body = JSON.stringify({
    booker: { lastName: "Lovelace" },
    reservations: [{ arrival: "2027-06-10", departure: "2027-06-13", ratePlanId: "TKCF-FLEX-BB" }],
  });

  const first = await (
    await handler(new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", { method: "POST", headers, body }))
  ).json();
  const second = await (
    await handler(new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", { method: "POST", headers, body }))
  ).json();

  assert.notEqual(first.reservationIds[0].id, second.reservationIds[0].id);

  // Cancel only the first; the second must remain Confirmed
  const cancelFirst = await handler(
    new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservation-actions/${first.reservationIds[0].id}/cancel`, {
      method: "PUT",
      headers,
    }),
  );
  assert.equal(cancelFirst.status, 204);

  const firstAfter = await (
    await handler(new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservations/${first.reservationIds[0].id}`, { headers }))
  ).json();
  const secondAfter = await (
    await handler(new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservations/${second.reservationIds[0].id}`, { headers }))
  ).json();
  assert.equal(firstAfter.status, "Canceled");
  assert.equal(secondAfter.status, "Confirmed");
});
