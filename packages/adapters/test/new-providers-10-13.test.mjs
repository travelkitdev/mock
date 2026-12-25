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

  const finishRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-ord-1" },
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
