import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySessionStore, MAX_IDEMPOTENCY_KEY_LENGTH, MAX_STORAGE_KEY_BYTES } from "@travelkit/mock-core";
import {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_SECRET,
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  DUFFEL_DEMO_TOKEN,
  ERA_DEMO_POS,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  GYG_DEMO_TOKEN,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  createEanAuthHeader,
  createHotelbedsSignature,
  createUnifiedMockHandler,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);
const EXACT_255 = "k".repeat(MAX_IDEMPOTENCY_KEY_LENGTH);
const OVER_255 = "k".repeat(MAX_IDEMPOTENCY_KEY_LENGTH + 1);
const HUGE_3000 = "k".repeat(3000);
const textEncoder = new TextEncoder();

/**
 * Strict store wrapper mimicking Durable Object storage key constraints:
 * throws if any adapter passes an oversized or control-char key to storage.
 */
function createStrictDoLikeStore() {
  const inner = new InMemorySessionStore();
  const assertSafeKey = (key) => {
    if (/[\u0000-\u001F\u007F]/.test(key)) {
      throw new Error(`Unsafe control character reached storage key: ${JSON.stringify(key)}`);
    }
    if (textEncoder.encode(`kv:${key}`).byteLength > MAX_STORAGE_KEY_BYTES) {
      throw new Error(`Oversized key reached storage (${key.length} chars)`);
    }
  };
  return {
    async get(sessionId, key) {
      assertSafeKey(key);
      return inner.get(sessionId, key);
    },
    async set(sessionId, key, value, ttlSeconds) {
      assertSafeKey(key);
      return inner.set(sessionId, key, value, ttlSeconds);
    },
    async setIfAbsent(sessionId, key, value, ttlSeconds) {
      assertSafeKey(key);
      return inner.setIfAbsent(sessionId, key, value, ttlSeconds);
    },
    async delete(sessionId, key) {
      assertSafeKey(key);
      return inner.delete(sessionId, key);
    },
    async listKeys(sessionId, prefix) {
      return inner.listKeys(sessionId, prefix);
    },
    getClockOffsetMs(sessionId) {
      return inner.getClockOffsetMs(sessionId);
    },
    setClockOffsetMs(sessionId, offsetMs) {
      return inner.setClockOffsetMs(sessionId, offsetMs);
    },
    advanceClockMs(sessionId, deltaMs) {
      return inner.advanceClockMs(sessionId, deltaMs);
    },
    checkRateLimit(sessionId, limitPerMinute, nowMs) {
      return inner.checkRateLimit(sessionId, limitPerMinute, nowMs);
    },
  };
}

test("Duffel bounds Idempotency-Key and lookup IDs to <=255 chars and preserves valid 255-char idempotency", async () => {
  const unified = createUnifiedMockHandler({
    sessionStore: createStrictDoLikeStore(),
    now: () => FIXED_NOW_MS,
  });
  const baseHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
  };

  // Create offer first
  const offerReqRes = await unified(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  assert.equal(offerReqRes.status, 201);
  const offer = (await offerReqRes.json()).data.offers[0];

  const orderBody = JSON.stringify({
    data: {
      type: "instant",
      selected_offers: [offer.id],
      passengers: [
        {
          id: offer.passengers[0].id,
          given_name: "Ada",
          family_name: "Lovelace",
          born_on: "1990-01-01",
          email: "ada@example.com",
        },
      ],
      payments: [{ type: "balance", amount: offer.total_amount, currency: offer.total_currency }],
    },
  });

  // >255-char Idempotency-Key returns 400 in Duffel error shape (not 500)
  for (const badKey of [OVER_255, HUGE_3000]) {
    const badRes = await unified(
      new Request("https://mock.travelkit.dev/duffel/air/orders", {
        method: "POST",
        headers: { ...baseHeaders, "Idempotency-Key": badKey },
        body: orderBody,
      }),
    );
    assert.equal(badRes.status, 400);
    const body = await badRes.json();
    assert.equal(body.meta.status, 400);
    assert.equal(body.errors[0].code, "invalid_idempotency_key");
  }

  // >255-char offer/order lookup keys return 400 cleanly
  const badOfferRes = await unified(
    new Request(`https://mock.travelkit.dev/duffel/air/offers/${HUGE_3000}`, { headers: baseHeaders }),
  );
  assert.equal(badOfferRes.status, 400);
  assert.equal((await badOfferRes.json()).errors[0].type, "invalid_request_error");

  const badSelectedOfferRes = await unified(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers: baseHeaders,
      body: JSON.stringify({ data: { selected_offers: [HUGE_3000] } }),
    }),
  );
  assert.equal(badSelectedOfferRes.status, 400);

  // Exact 255-char Idempotency-Key succeeds and replays idempotently
  const ok1 = await unified(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers: { ...baseHeaders, "Idempotency-Key": EXACT_255 },
      body: orderBody,
    }),
  );
  assert.equal(ok1.status, 201);
  const ord1 = (await ok1.json()).data;

  const ok2 = await unified(
    new Request("https://mock.travelkit.dev/duffel/air/orders", {
      method: "POST",
      headers: { ...baseHeaders, "Idempotency-Key": EXACT_255 },
      body: orderBody,
    }),
  );
  assert.equal(ok2.status, 201);
  assert.equal((await ok2.json()).data.id, ord1.id);
});

test("Hotelbeds bounds clientReference, rateKey, and booking reference to <=255 chars and rejects control chars", async () => {
  const unified = createUnifiedMockHandler({
    sessionStore: createStrictDoLikeStore(),
    now: () => FIXED_NOW_MS,
  });
  const hbHeaders = {
    "Api-key": HOTELBEDS_DEMO_API_KEY,
    "X-Signature": await createHotelbedsSignature(
      HOTELBEDS_DEMO_API_KEY,
      HOTELBEDS_DEMO_SECRET,
      FIXED_TS_SEC,
    ),
    "Content-Type": "application/json",
  };

  // Search availability to obtain a real BOOKABLE rateKey
  const availRes = await unified(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers: hbHeaders,
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2 }],
        hotels: { hotel: [10001] },
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const rateKey = (await availRes.json()).hotels.hotels[0].rooms[0].rates[0].rateKey;

  // >255-char and control-char clientReference return 400 in Hotelbeds error shape
  for (const badRef of [OVER_255, HUGE_3000, "HB\u0000REF", "HB\nREF"]) {
    const res = await unified(
      new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
        method: "POST",
        headers: hbHeaders,
        body: JSON.stringify({
          holder: { name: "Ada", surname: "Lovelace" },
          clientReference: badRef,
          rooms: [{ rateKey }],
        }),
      }),
    );
    assert.equal(res.status, 400, `expected 400 for clientReference=${JSON.stringify(badRef.slice(0, 20))}`);
    const body = await res.json();
    assert.equal(body.error.code, "INVALID_DATA");
  }

  // >255-char rateKey and booking reference path param return 400 cleanly
  const badCheckRates = await unified(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/checkrates", {
      method: "POST",
      headers: hbHeaders,
      body: JSON.stringify({ rooms: [{ rateKey: HUGE_3000 }] }),
    }),
  );
  assert.equal(badCheckRates.status, 400);
  assert.equal((await badCheckRates.json()).error.code, "INVALID_DATA");

  const badGetBooking = await unified(
    new Request(`https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings/${HUGE_3000}`, {
      headers: hbHeaders,
    }),
  );
  assert.equal(badGetBooking.status, 400);

  // Exact 255-char clientReference succeeds and replays idempotently
  const bookPayload = JSON.stringify({
    holder: { name: "Ada", surname: "Lovelace" },
    clientReference: EXACT_255,
    rooms: [{ rateKey }],
  });
  const ok1 = await unified(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
      method: "POST",
      headers: hbHeaders,
      body: bookPayload,
    }),
  );
  assert.equal(ok1.status, 200);
  const b1 = (await ok1.json()).booking;

  const ok2 = await unified(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
      method: "POST",
      headers: hbHeaders,
      body: bookPayload,
    }),
  );
  assert.equal(ok2.status, 200);
  assert.equal((await ok2.json()).booking.reference, b1.reference);
});

test("Apaleo bounds Idempotency-Key and path IDs to <=255 chars and preserves valid 255-char idempotency", async () => {
  const unified = createUnifiedMockHandler({
    sessionStore: createStrictDoLikeStore(),
    now: () => FIXED_NOW_MS,
  });

  const tokRes = await unified(
    new Request("https://mock.travelkit.dev/apaleo/connect/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: APALEO_DEMO_CLIENT_ID,
        client_secret: APALEO_DEMO_CLIENT_SECRET,
      }).toString(),
    }),
  );
  const { access_token } = await tokRes.json();
  const authHeaders = {
    Authorization: `Bearer ${access_token}`,
    "Content-Type": "application/json",
  };
  const bookingBody = JSON.stringify({
    booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
    reservations: [{ arrival: "2027-06-10", departure: "2027-06-12", adults: 2, ratePlanId: "MUC-FLEX-BB" }],
  });

  // >255-char Idempotency-Key returns 400 in Apaleo error shape
  for (const badKey of [OVER_255, HUGE_3000]) {
    const res = await unified(
      new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
        method: "POST",
        headers: { ...authHeaders, "Idempotency-Key": badKey },
        body: bookingBody,
      }),
    );
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.title, "Validation Error");
    assert.ok(Array.isArray(body.messages) && body.messages.length > 0);
  }

  // >255-char path IDs return 400
  const badResGet = await unified(
    new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservations/${HUGE_3000}`, {
      headers: authHeaders,
    }),
  );
  assert.equal(badResGet.status, 400);

  const badFolioGet = await unified(
    new Request(`https://mock.travelkit.dev/apaleo/finance/v1/folios/${HUGE_3000}`, {
      headers: authHeaders,
    }),
  );
  assert.equal(badFolioGet.status, 400);

  // Exact 255-char Idempotency-Key succeeds and replays idempotently
  const ok1 = await unified(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers: { ...authHeaders, "Idempotency-Key": EXACT_255 },
      body: bookingBody,
    }),
  );
  assert.equal(ok1.status, 201);
  const res1 = await ok1.json();

  const ok2 = await unified(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers: { ...authHeaders, "Idempotency-Key": EXACT_255 },
      body: bookingBody,
    }),
  );
  assert.equal(ok2.status, 201);
  assert.equal((await ok2.json()).reservationIds[0].id, res1.reservationIds[0].id);
});

test("Booking.com bounds reservation_reference, Idempotency-Key, order_token, and order IDs to <=255 chars", async () => {
  const unified = createUnifiedMockHandler({
    sessionStore: createStrictDoLikeStore(),
    now: () => FIXED_NOW_MS,
  });
  const headers = {
    Authorization: `Bearer ${BOOKING_DEMO_TOKEN}`,
    "X-Affiliate-Id": BOOKING_DEMO_AFFILIATE_ID,
    "Content-Type": "application/json",
  };

  // Search -> Preview
  const searchRes = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/accommodations/search", {
      method: "POST",
      headers,
      body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", accommodations: [10001] }),
    }),
  );
  const productId = (await searchRes.json()).data[0].products[0].id;
  const prevRes = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/orders/preview", {
      method: "POST",
      headers,
      body: JSON.stringify({ accommodation: 10001, products: [{ id: productId }] }),
    }),
  );
  const orderToken = (await prevRes.json()).data.order_token;

  // >255-char Idempotency-Key header returns 400 in Booking.com error shape
  const badIdemHeader = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/orders/create", {
      method: "POST",
      headers: { ...headers, "Idempotency-Key": OVER_255 },
      body: JSON.stringify({
        order_token: orderToken,
        booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(badIdemHeader.status, 400);
  assert.equal((await badIdemHeader.json()).error.code, "invalid_input");

  // >255-char and control-char reservation_reference return 400
  for (const badRef of [OVER_255, HUGE_3000, "BK\u0000REF", "BK\nREF"]) {
    const res = await unified(
      new Request("https://mock.travelkit.dev/booking-com/3.1/orders/create", {
        method: "POST",
        headers,
        body: JSON.stringify({
          order_token: orderToken,
          reservation_reference: badRef,
          booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
        }),
      }),
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "invalid_input");
  }

  // >255-char blockId / orderToken / orderId return 400
  const badPreview = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/orders/preview", {
      method: "POST",
      headers,
      body: JSON.stringify({ products: [{ id: HUGE_3000 }] }),
    }),
  );
  assert.equal(badPreview.status, 400);

  const badDetails = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/orders/details", {
      method: "POST",
      headers,
      body: JSON.stringify({ order: HUGE_3000 }),
    }),
  );
  assert.equal(badDetails.status, 400);

  // Exact 255-char reservation_reference succeeds and replays idempotently
  const okBody = JSON.stringify({
    order_token: orderToken,
    reservation_reference: EXACT_255,
    booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
  });
  const ok1 = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/orders/create", {
      method: "POST",
      headers,
      body: okBody,
    }),
  );
  assert.equal(ok1.status, 201);
  const ord1 = (await ok1.json()).data;

  const ok2 = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.1/orders/create", {
      method: "POST",
      headers,
      body: okBody,
    }),
  );
  assert.equal(ok2.status, 201);
  assert.equal((await ok2.json()).data.order_id, ord1.order_id);
});

test("Expedia Rapid, Airwallex, GetYourGuide, Rail Europe, and Avis Budget bound all user storage keys to <=255 chars", async () => {
  const unified = createUnifiedMockHandler({
    sessionStore: createStrictDoLikeStore(),
    now: () => FIXED_NOW_MS,
  });

  // 1. Expedia Rapid: affiliate_reference_id, token, itinerary_id
  const eanHeaders = {
    Authorization: await createEanAuthHeader(
      EXPEDIA_DEMO_API_KEY,
      EXPEDIA_DEMO_SHARED_SECRET,
      FIXED_TS_SEC,
    ),
    Accept: "application/json",
    "Customer-Ip": "203.0.113.10",
    "Content-Type": "application/json",
  };
  const availRes = await unified(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=EUR&country_code=TR&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
      { headers: eanHeaders },
    ),
  );
  const avail = await availRes.json();
  const pcHref = Object.values(avail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const pcRes = await unified(
    new Request(`https://mock.travelkit.dev/expedia-rapid${pcHref}`, { headers: eanHeaders }),
  );
  const bookHref = (await pcRes.json()).links.book.href;

  for (const badRef of [OVER_255, HUGE_3000, "ER\u0000REF"]) {
    const res = await unified(
      new Request(`https://mock.travelkit.dev/expedia-rapid${bookHref}`, {
        method: "POST",
        headers: eanHeaders,
        body: JSON.stringify({
          affiliate_reference_id: badRef,
          email: "ada@example.com",
          rooms: [{ given_name: "Ada", family_name: "Lovelace" }],
          payments: [{ type: "affiliate_collect" }],
        }),
      }),
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).type, "invalid_input");
  }

  const badErToken = await unified(
    new Request(
      `https://mock.travelkit.dev/expedia-rapid/v3/properties/10001/rooms/r1/rates/201?token=${HUGE_3000}`,
      { headers: eanHeaders },
    ),
  );
  assert.equal(badErToken.status, 400);

  const badErItin = await unified(
    new Request(`https://mock.travelkit.dev/expedia-rapid/v3/itineraries/${HUGE_3000}?token=abc`, {
      headers: eanHeaders,
    }),
  );
  assert.equal(badErItin.status, 400);

  // Valid 255-char affiliate_reference_id works and replays idempotently
  const erValidBody = JSON.stringify({
    affiliate_reference_id: EXACT_255,
    email: "ada@example.com",
    rooms: [{ given_name: "Ada", family_name: "Lovelace" }],
    payments: [{ type: "affiliate_collect" }],
  });
  const erOk1 = await unified(
    new Request(`https://mock.travelkit.dev/expedia-rapid${bookHref}`, {
      method: "POST",
      headers: eanHeaders,
      body: erValidBody,
    }),
  );
  assert.equal(erOk1.status, 201);
  const erItin1 = (await erOk1.json()).itinerary_id;

  const erOk2 = await unified(
    new Request(`https://mock.travelkit.dev/expedia-rapid${bookHref}`, {
      method: "POST",
      headers: eanHeaders,
      body: erValidBody,
    }),
  );
  assert.equal(erOk2.status, 201);
  assert.equal((await erOk2.json()).itinerary_id, erItin1);

  // 2. Airwallex: request_id and card_id
  const awxLogin = await unified(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/authentication/login", {
      method: "POST",
      headers: { "x-client-id": AIRWALLEX_DEMO_CLIENT_ID, "x-api-key": AIRWALLEX_DEMO_API_KEY },
    }),
  );
  const { token: awxToken } = await awxLogin.json();
  const awxHeaders = { Authorization: `Bearer ${awxToken}`, "Content-Type": "application/json" };

  for (const badReqId of [OVER_255, HUGE_3000, "REQ\u0000ID"]) {
    const res = await unified(
      new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
        method: "POST",
        headers: awxHeaders,
        body: JSON.stringify({ request_id: badReqId }),
      }),
    );
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, "invalid_argument");
  }

  const awxBadCard = await unified(
    new Request(`https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/${HUGE_3000}`, {
      headers: awxHeaders,
    }),
  );
  assert.equal(awxBadCard.status, 400);

  const awxOk1 = await unified(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
      method: "POST",
      headers: awxHeaders,
      body: JSON.stringify({ request_id: EXACT_255 }),
    }),
  );
  assert.equal(awxOk1.status, 201);
  const card1 = await awxOk1.json();

  const awxOk2 = await unified(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/create", {
      method: "POST",
      headers: awxHeaders,
      body: JSON.stringify({ request_id: EXACT_255 }),
    }),
  );
  assert.equal(awxOk2.status, 201);
  assert.equal((await awxOk2.json()).card_id, card1.card_id);

  // 3. GetYourGuide: cart_id and booking_id
  const gygHeaders = { "X-Access-Token": GYG_DEMO_TOKEN, "Content-Type": "application/json" };
  const gygBadCart = await unified(
    new Request("https://mock.travelkit.dev/getyourguide/1/bookings", {
      method: "POST",
      headers: gygHeaders,
      body: JSON.stringify({
        cart_id: HUGE_3000,
        traveler: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(gygBadCart.status, 400);
  assert.equal((await gygBadCart.json()).errors[0].errorCode, "INVALID_INPUT");

  const gygBadBook = await unified(
    new Request(`https://mock.travelkit.dev/getyourguide/1/bookings/${HUGE_3000}`, {
      headers: gygHeaders,
    }),
  );
  assert.equal(gygBadBook.status, 400);

  // 4. Rail Europe: offerLocations[0] and booking id
  const eraHeaders = {
    "X-TravelKit-Auth-Mode": "permissive",
    "X-Point-Of-Sale": ERA_DEMO_POS,
    "Content-Type": "application/json",
  };
  const eraBadOffer = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/bookings", {
      method: "POST",
      headers: eraHeaders,
      body: JSON.stringify({ items: [{ offerLocations: [HUGE_3000] }] }),
    }),
  );
  assert.equal(eraBadOffer.status, 400);
  assert.equal((await eraBadOffer.json()).code, "invalid_input");

  const eraBadBooking = await unified(
    new Request(`https://mock.travelkit.dev/rail-europe/bookings/${HUGE_3000}`, {
      headers: eraHeaders,
    }),
  );
  assert.equal(eraBadBooking.status, 400);

  // 5. Avis Budget: rate_code, idempotency_key, Idempotency-Key header, confirmation_number
  const abgTokRes = await unified(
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
  const { access_token: abgTok } = await abgTokRes.json();
  const abgHeaders = {
    Authorization: `Bearer ${abgTok}`,
    client_id: ABG_DEMO_CLIENT_ID,
    "Content-Type": "application/json",
  };

  const abgBadIdemHeader = await unified(
    new Request("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
      method: "POST",
      headers: { ...abgHeaders, "Idempotency-Key": OVER_255 },
      body: JSON.stringify({
        rate_code: "TKAVCDAR1234",
        driver: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(abgBadIdemHeader.status, 400);
  assert.equal((await abgBadIdemHeader.json()).status.errors[0].code, "INVALID_IDEMPOTENCY_KEY");

  const abgBadRate = await unified(
    new Request("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
      method: "POST",
      headers: abgHeaders,
      body: JSON.stringify({
        rate_code: HUGE_3000,
        driver: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(abgBadRate.status, 400);
  assert.equal((await abgBadRate.json()).status.errors[0].code, "INVALID_RATE_CODE");

  const abgBadConf = await unified(
    new Request(`https://mock.travelkit.dev/avis-budget/cars/reservation/v2/${HUGE_3000}`, {
      headers: abgHeaders,
    }),
  );
  assert.equal(abgBadConf.status, 400);
});
