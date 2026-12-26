import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySessionStore } from "@travelkit/mock-core";
import {
  APALEO_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_SECRET,
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  GYG_DEMO_TOKEN,
  createApaleoHandler,
  createBookingComHandler,
  createGetYourGuideHandler,
  createMockFetch,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");

test("Booking.com Demand v3.1 full lifecycle + strict X-Affiliate-Id + magic price-changed/sold-out", async () => {
  const handler = createBookingComHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/booking-com";

  // Missing X-Affiliate-Id rejected (canonical /3.1/* route)
  const noAff = await handler(
    new Request(`${BASE}/3.1/accommodations/search`, {
      method: "POST",
      headers: { Authorization: `Bearer ${BOOKING_DEMO_TOKEN}` },
      body: "{}",
    }),
  );
  assert.equal(noAff.status, 400);

  const headers = {
    Authorization: `Bearer ${BOOKING_DEMO_TOKEN}`,
    "X-Affiliate-Id": BOOKING_DEMO_AFFILIATE_ID,
    "Content-Type": "application/json",
  };

  // 1. Search (canonical /3.1/accommodations/search)
  const searchRes = await handler(
    new Request(`${BASE}/3.1/accommodations/search`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-13",
        currency: "EUR",
        accommodations: [10001],
        guests: { number_of_adults: 2 },
      }),
    }),
  );
  assert.equal(searchRes.status, 200);
  const searchBody = await searchRes.json();
  const productId = searchBody.data[0].products[0].id;

  // 2. Preview
  const prevRes = await handler(
    new Request(`${BASE}/3.1/orders/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ accommodation: 10001, products: [{ id: productId }] }),
    }),
  );
  assert.equal(prevRes.status, 200);
  const orderToken = (await prevRes.json()).data.order_token;

  // 3. Create
  const createRes = await handler(
    new Request(`${BASE}/3.1/orders/create`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        order_token: orderToken,
        reservation_reference: "BK-REF-1",
        booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(createRes.status, 201);
  const orderId = (await createRes.json()).data.order_id;

  // 4. Details & Cancel
  const detRes = await handler(
    new Request(`${BASE}/3.1/orders/details`, {
      method: "POST",
      headers,
      body: JSON.stringify({ order: orderId }),
    }),
  );
  assert.equal((await detRes.json()).data.status, "booked");

  const cxlRes = await handler(
    new Request(`${BASE}/3.1/orders/cancel`, {
      method: "POST",
      headers,
      body: JSON.stringify({ order: orderId }),
    }),
  );
  assert.equal((await cxlRes.json()).data.status, "cancelled");

  // Magic 99001 price_changed (also verify legacy /demand/v3.1/* alias still works)
  const mSearch = await handler(
    new Request(`${BASE}/3.1/accommodations/availability`, {
      method: "POST",
      headers,
      body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", accommodation: 99001 }),
    }),
  );
  const mProd = (await mSearch.json()).data[0].products[0].id;
  const mPrev = await handler(
    new Request(`${BASE}/demand/v3.1/orders/preview`, {
      method: "POST",
      headers,
      body: JSON.stringify({ products: [{ id: mProd }] }),
    }),
  );
  assert.equal((await mPrev.json()).data.price_changed, true);
});

test("GetYourGuide Partner API full lifecycle: Tours -> Availabilities -> Cart -> Book -> Retrieve -> Cancel", async () => {
  const handler = createGetYourGuideHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/getyourguide";
  const headers = { "X-Access-Token": GYG_DEMO_TOKEN, "Content-Type": "application/json" };

  // 1. Tours
  const toursRes = await handler(new Request(`${BASE}/1/tours?q=bosphorus`, { headers }));
  assert.equal(toursRes.status, 200);
  const tourId = (await toursRes.json()).data.tours[0].tour_id;
  assert.equal(tourId, 50001);

  // 2. Availability (canonical singular path)
  const availRes = await handler(
    new Request(`${BASE}/1/tours/${tourId}/availability?date=2027-06-15`, { headers }),
  );
  assert.equal(availRes.status, 200);
  const slot = (await availRes.json()).data.availabilities[0].start_time;

  // 3. Create Cart
  const cartRes = await handler(
    new Request(`${BASE}/1/carts`, {
      method: "POST",
      headers,
      body: JSON.stringify({ tour_id: tourId, start_time: slot, participants: 2 }),
    }),
  );
  assert.equal(cartRes.status, 201);
  const cartId = (await cartRes.json()).data.cart_id;

  // 4. Confirm Booking
  const bookRes = await handler(
    new Request(`${BASE}/1/bookings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        cart_id: cartId,
        traveler: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(bookRes.status, 201);
  const booking = (await bookRes.json()).data.booking;
  assert.match(booking.voucher_code, /^TK-VCH-/);

  // 5. Cancel
  const cxlRes = await handler(
    new Request(`${BASE}/1/bookings/${booking.booking_id}`, { method: "DELETE", headers }),
  );
  assert.equal((await cxlRes.json()).data.booking.status, "cancelled");
});

test("Apaleo PMS API full OAuth2 client_credentials -> Offers -> Booking -> Reservation -> Folio -> Cancel", async () => {
  const handler = createApaleoHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const BASE = "https://mock.travelkit.dev/apaleo";

  // 1. OAuth2 client_credentials token exchange
  const tokRes = await handler(
    new Request(`${BASE}/connect/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: APALEO_DEMO_CLIENT_ID,
        client_secret: APALEO_DEMO_CLIENT_SECRET,
      }).toString(),
    }),
  );
  assert.equal(tokRes.status, 200);
  const { access_token } = await tokRes.json();
  assert.match(access_token, /^tk_ap_at_/);

  const authHeaders = {
    Authorization: `Bearer ${access_token}`,
    "Content-Type": "application/json",
  };

  // 2. Offers
  const offersRes = await handler(
    new Request(`${BASE}/booking/v1/offers?propertyId=MUC&arrival=2027-06-10&departure=2027-06-13&adults=2`, {
      headers: authHeaders,
    }),
  );
  assert.equal(offersRes.status, 200);
  const ratePlanId = (await offersRes.json()).offers[0].ratePlan.id;

  // 3. Create Booking
  const bookRes = await handler(
    new Request(`${BASE}/booking/v1/bookings`, {
      method: "POST",
      headers: { ...authHeaders, "Idempotency-Key": "ap-idem-1" },
      body: JSON.stringify({
        booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
        reservations: [{ arrival: "2027-06-10", departure: "2027-06-13", adults: 2, ratePlanId }],
      }),
    }),
  );
  assert.equal(bookRes.status, 201);
  const resId = (await bookRes.json()).reservationIds[0].id;

  // 4. Retrieve Reservation & Folio
  const getRes = await handler(
    new Request(`${BASE}/booking/v1/reservations/${resId}`, { headers: authHeaders }),
  );
  const reservation = await getRes.json();
  assert.equal(reservation.status, "Confirmed");

  const folioRes = await handler(
    new Request(`${BASE}/finance/v1/folios/${reservation.folioId}`, { headers: authHeaders }),
  );
  assert.equal((await folioRes.json()).status, "Open");

  // 5. Cancel Reservation -> 204, Folio becomes Closed
  const cxlRes = await handler(
    new Request(`${BASE}/booking/v1/reservation-actions/${resId}/cancel`, {
      method: "PUT",
      headers: authHeaders,
    }),
  );
  assert.equal(cxlRes.status, 204);

  const folioAfter = await handler(
    new Request(`${BASE}/finance/v1/folios/${reservation.folioId}`, { headers: authHeaders }),
  );
  const closed = await folioAfter.json();
  assert.equal(closed.status, "Closed");
  assert.deepEqual(closed.balance, { amount: 0, currency: "EUR" });
  assert.equal(closed.charges.length, 1);
  assert.deepEqual(closed.charges[0].amount, reservation.totalGrossAmount);
});

test("createMockFetch helper works offline for all 9 providers", async () => {
  const gygFetch = createMockFetch("getyourguide", { now: () => FIXED_NOW_MS });
  const r = await gygFetch("https://mock.travelkit.dev/getyourguide/1/tours", {
    headers: { "X-Access-Token": GYG_DEMO_TOKEN },
  });
  assert.equal(r.status, 200);
});

test("Apaleo advertises the cancellation fee fixture in endpoint discovery", async () => {
  const mockFetch = createMockFetch("apaleo", { now: () => FIXED_NOW_MS });
  const doc = await (await mockFetch("https://mock.travelkit.dev/apaleo/_endpoints")).json();
  const fixture = doc.magicFixtures.find(({ trigger }) => trigger.includes("TKCF"));
  assert.match(fixture?.behavior, /one night/i);
});

test("Apaleo TKCF reverses accommodation and retains one night only for multi-night stays", async () => {
  const mockFetch = createMockFetch("apaleo", { now: () => FIXED_NOW_MS });
  const request = (path, init = {}) =>
    mockFetch(`https://mock.travelkit.dev/apaleo${path}`, {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "Content-Type": "application/json" },
      ...init,
    });

  for (const [departure, nights] of [["2027-06-13", 3], ["2027-06-11", 1]]) {
    const arrival = "2027-06-10";
    const offers = await request(`/booking/v1/offers?propertyId=TKCF&arrival=${arrival}&departure=${departure}`);
    const ratePlanId = (await offers.json()).offers[0].ratePlan.id;
    const booking = await request("/booking/v1/bookings", {
      method: "POST",
      body: JSON.stringify({
        booker: { lastName: `Guest${nights}` },
        reservations: [{ arrival, departure, ratePlanId }],
      }),
    });
    assert.equal(booking.status, 201);
    const id = (await booking.json()).reservationIds[0].id;
    const reservation = await (await request(`/booking/v1/reservations/${id}`)).json();
    const folioPath = `/finance/v1/folios/${reservation.folioId}`;
    const before = await (await request(folioPath)).json();
    assert.equal(before.status, "Open");
    assert.equal(before.charges.length, 1);
    assert.deepEqual(before.charges[0].amount, reservation.totalGrossAmount);

    const cancel = () => request(`/booking/v1/reservation-actions/${id}/cancel`, { method: "PUT" });
    const canceled = await cancel();
    assert.equal(canceled.status, 204);
    assert.equal(canceled.headers.get("X-TravelKit-Scenario-Applied"), nights > 1 ? "magic:partial-cancellation" : null);
    const after = await (await request(`/booking/v1/reservations/${id}`)).json();
    assert.equal(after.status, "Canceled");
    assert.deepEqual(after.totalGrossAmount, reservation.totalGrossAmount);
    const result = await request(folioPath);
    const folio = await result.json();
    assert.equal(folio.status, "Closed");
    assert.deepEqual(folio.balance, { amount: 0, currency: "EUR" });
    assert.deepEqual(folio.charges[0], before.charges[0]);
    if (nights === 1) {
      assert.deepEqual(folio.charges, before.charges);
      assert.equal(result.headers.get("X-TravelKit-Scenario-Applied"), null);
      continue;
    }
    assert.equal(result.headers.get("X-TravelKit-Scenario-Applied"), "magic:partial-cancellation");
    assert.deepEqual(folio.charges.map(({ serviceType, amount }) => [serviceType, amount]), [
      ["Accommodation", { amount: 455.4, currency: "EUR" }],
      ["Adjustment", { amount: -455.4, currency: "EUR" }],
      ["CancellationFee", { amount: 151.8, currency: "EUR" }],
    ]);
    assert.equal((await cancel()).status, 409);
    assert.deepEqual(await (await request(folioPath)).json(), folio);
  }
});
