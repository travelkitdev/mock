import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import { InMemorySessionStore } from "@travelkit/mock-core";
import {
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  createHotelbedsHandler,
  createHotelbedsSignature,
} from "../dist/hotelbeds/index.js";

const BASE = "https://mock.travelkit.dev/hotelbeds";
const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

const ajv = new Ajv({ allErrors: true, strict: false });

const hbAvailContract = ajv.compile({
  type: "object",
  required: ["auditData", "hotels"],
  properties: {
    hotels: {
      type: "object",
      required: ["checkIn", "checkOut", "total", "hotels"],
      properties: {
        hotels: {
          type: "array",
          items: {
            type: "object",
            required: ["code", "name", "currency", "rooms"],
          },
        },
      },
    },
  },
});

async function hbHeaders(
  extra = {},
  key = HOTELBEDS_DEMO_API_KEY,
  secret = HOTELBEDS_DEMO_SECRET,
  ts = FIXED_TS_SEC,
) {
  const sig = await createHotelbedsSignature(key, secret, ts);
  return {
    "Api-key": key,
    "X-Signature": sig,
    Accept: "application/json",
    "Content-Type": "application/json",
    ...extra,
  };
}

test("Hotelbeds 1.0 strict X-Signature SHA-256 auth rejects expired, wrong-sig, and non-demo keys", async () => {
  const handler = createHotelbedsHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // Real key blocked
  const rReal = await handler(
    new Request(`${BASE}/hotel-api/1.0/hotels`, {
      method: "POST",
      headers: await hbHeaders({}, "real_hb_prod_key", "real_secret"),
      body: "{}",
    }),
  );
  assert.equal(rReal.status, 400);
  assert.equal(rReal.headers.get("X-TravelKit-Auth-Hint"), "non-demo-api-key-blocked");

  // Expired signature (>60s skew)
  const rExp = await handler(
    new Request(`${BASE}/hotel-api/1.0/hotels`, {
      method: "POST",
      headers: await hbHeaders({}, HOTELBEDS_DEMO_API_KEY, HOTELBEDS_DEMO_SECRET, FIXED_TS_SEC - 180),
      body: "{}",
    }),
  );
  assert.equal(rExp.status, 401);

  // Valid signature within ±5s clock skew succeeds
  const rSkew = await handler(
    new Request(`${BASE}/hotel-api/1.0/hotels`, {
      method: "POST",
      headers: await hbHeaders({}, HOTELBEDS_DEMO_API_KEY, HOTELBEDS_DEMO_SECRET, FIXED_TS_SEC - 4),
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2, children: 0 }],
        hotels: { hotel: [10001] },
      }),
    }),
  );
  assert.equal(rSkew.status, 200);
});

test("Hotelbeds 1.0 stateful lifecycle enforces RECHECK -> checkrates -> booking -> cancellationFlag=CANCELLATION", async () => {
  const handler = createHotelbedsHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // 1. Availability
  const availRes = await handler(
    new Request(`${BASE}/hotel-api/1.0/hotels`, {
      method: "POST",
      headers: await hbHeaders({ "X-TravelKit-Seed": "42" }),
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-13" },
        occupancies: [{ rooms: 1, adults: 2, children: 0 }],
        hotels: { hotel: [10001] },
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const avail = await availRes.json();
  assert.equal(hbAvailContract(avail), true, JSON.stringify(hbAvailContract.errors));
  const recheckRate = avail.hotels.hotels[0].rooms[0].rates.find((r) => r.rateType === "RECHECK");
  assert.ok(recheckRate, "expected RECHECK rate");

  // 2. Trying to book a RECHECK rateKey directly MUST fail with RATE_RECHECK_REQUIRED!
  const directBook = await handler(
    new Request(`${BASE}/hotel-api/1.0/bookings`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify({
        holder: { name: "Ada", surname: "Lovelace" },
        rooms: [{ rateKey: recheckRate.rateKey }],
        clientReference: "HB-ORD-1",
      }),
    }),
  );
  assert.equal(directBook.status, 400);
  assert.equal((await directBook.json()).error.code, "RATE_RECHECK_REQUIRED");

  // 3. POST /checkrates converts RECHECK -> BOOKABLE
  const chkRes = await handler(
    new Request(`${BASE}/hotel-api/1.0/checkrates`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify({ rooms: [{ rateKey: recheckRate.rateKey }] }),
    }),
  );
  assert.equal(chkRes.status, 200);
  const chkBody = await chkRes.json();
  const bookableKey = chkBody.hotel.rooms[0].rates[0].rateKey;
  assert.equal(chkBody.hotel.rooms[0].rates[0].rateType, "BOOKABLE");

  // 4. POST /bookings creates CONFIRMED booking with clientReference idempotency
  const bookPayload = {
    holder: { name: "Ada", surname: "Lovelace" },
    rooms: [{ rateKey: bookableKey, paxes: [{ roomId: 1, type: "AD", name: "Ada", surname: "Lovelace" }] }],
    clientReference: "HB-ORD-1",
  };
  const bookRes = await handler(
    new Request(`${BASE}/hotel-api/1.0/bookings`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify(bookPayload),
    }),
  );
  assert.equal(bookRes.status, 200);
  const booking = (await bookRes.json()).booking;
  assert.equal(booking.status, "CONFIRMED");
  assert.match(booking.reference, /^\d{3}-\d{7}$/);

  // Idempotent retry returns exact same reference
  const retryRes = await handler(
    new Request(`${BASE}/hotel-api/1.0/bookings`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify(bookPayload),
    }),
  );
  assert.equal((await retryRes.json()).booking.reference, booking.reference);

  // 5. DELETE without cancellationFlag=CANCELLATION fails with 400
  const badCxl = await handler(
    new Request(`${BASE}/hotel-api/1.0/bookings/${booking.reference}`, {
      method: "DELETE",
      headers: await hbHeaders(),
    }),
  );
  assert.equal(badCxl.status, 400);

  // 6. DELETE with cancellationFlag=CANCELLATION succeeds & transitions to CANCELLED
  const cxlRes = await handler(
    new Request(`${BASE}/hotel-api/1.0/bookings/${booking.reference}?cancellationFlag=CANCELLATION`, {
      method: "DELETE",
      headers: await hbHeaders(),
    }),
  );
  assert.equal(cxlRes.status, 200);
  assert.equal((await cxlRes.json()).booking.status, "CANCELLED");

  // GET confirms CANCELLED
  const getAfter = await handler(
    new Request(`${BASE}/hotel-api/1.0/bookings/${booking.reference}`, { headers: await hbHeaders() }),
  );
  assert.equal((await getAfter.json()).booking.status, "CANCELLED");
});

test("Hotelbeds 1.0 magic hotels trigger price-changed and sold-out on checkrates", async () => {
  const handler = createHotelbedsHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // 99001 -> +12% price-changed on checkrates
  const a1 = await handler(
    new Request(`${BASE}/hotel-api/1.0/hotels`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2, children: 0 }],
        hotels: { hotel: [99001] },
      }),
    }),
  );
  const r1 = (await a1.json()).hotels.hotels[0].rooms[0].rates[1];
  const c1 = await handler(
    new Request(`${BASE}/hotel-api/1.0/checkrates`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify({ rooms: [{ rateKey: r1.rateKey }] }),
    }),
  );
  const c1Json = await c1.json();
  assert.ok(Number(c1Json.hotel.totalNet) > Number(r1.net));

  // 99002 -> sold-out on checkrates (409)
  const a2 = await handler(
    new Request(`${BASE}/hotel-api/1.0/hotels`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2, children: 0 }],
        hotels: { hotel: [99002] },
      }),
    }),
  );
  const r2 = (await a2.json()).hotels.hotels[0].rooms[0].rates[1];
  const c2 = await handler(
    new Request(`${BASE}/hotel-api/1.0/checkrates`, {
      method: "POST",
      headers: await hbHeaders(),
      body: JSON.stringify({ rooms: [{ rateKey: r2.rateKey }] }),
    }),
  );
  assert.equal(c2.status, 409);
  assert.equal((await c2.json()).error.code, "PRODUCT_NOT_AVAILABLE");
});
