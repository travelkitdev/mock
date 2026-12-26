import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { InMemorySessionStore } from "@travelkit/mock-core";
import {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  AIRALO_DEMO_CLIENT_ID,
  AIRALO_DEMO_CLIENT_SECRET,
  AMADEUS_DEMO_CLIENT_ID,
  AMADEUS_DEMO_CLIENT_SECRET,
  APALEO_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_SECRET,
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  GYG_DEMO_TOKEN,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  OCTO_DEMO_TOKEN,
  RATEHAWK_DEMO_API_KEY,
  RATEHAWK_DEMO_KEY_ID,
  buildOpenApiDocument,
  createEanAuthHeader,
  createHotelbedsSignature,
  createUnifiedMockHandler,
} from "../dist/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

/**
 * Wraps InMemorySessionStore with realistic async storage delay so Promise.all
 * requests genuinely interleave across microtasks and timers (mirroring DO RPC latency).
 */
function createDelayedStore(delayMs = 2) {
  const inner = new InMemorySessionStore();
  const wait = () => new Promise((r) => setTimeout(r, delayMs));
  return {
    inner,
    store: {
      async get(sid, key) {
        await wait();
        return inner.get(sid, key);
      },
      async set(sid, key, value, ttl) {
        await wait();
        return inner.set(sid, key, value, ttl);
      },
      async setIfAbsent(sid, key, value, ttl) {
        await wait();
        return inner.setIfAbsent(sid, key, value, ttl);
      },
      async appendToList(sid, key, item, ttl, opts) {
        await wait();
        return inner.appendToList(sid, key, item, ttl, opts);
      },
      async delete(sid, key) {
        await wait();
        return inner.delete(sid, key);
      },
      async listKeys(sid, prefix) {
        return inner.listKeys(sid, prefix);
      },
      async listSessions() {
        return inner.listSessions();
      },
      checkRateLimit(sid, limit, nowMs) {
        return inner.checkRateLimit(sid, limit, nowMs);
      },
    },
  };
}

function isValidLuhn(digits) {
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

// ============================================================================
// Issue #10 — v0.2.3 Version Synchronization
// ============================================================================
test("v0.2.3 release: all package.json files, OpenAPI, release-meta, and CHANGELOG are synchronized at 0.2.3", () => {
  const pkgPaths = [
    "package.json",
    "packages/core/package.json",
    "packages/adapters/package.json",
    "packages/cli/package.json",
    "workers/mock-api/package.json",
  ];
  for (const rel of pkgPaths) {
    const json = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, rel), "utf8"));
    assert.equal(json.version, "0.2.3", `${rel} version must be 0.2.3`);
  }
  const openapi = buildOpenApiDocument("https://mock.travelkit.dev");
  assert.equal(openapi.info.version, "0.2.3");

  const releaseMeta = fs.readFileSync(
    path.join(REPO_ROOT, "workers/mock-api/src/release-meta.generated.ts"),
    "utf8",
  );
  assert.match(releaseMeta, /MOCK_PLATFORM_VERSION = "0\.2\.3"/);

  const changelog = fs.readFileSync(path.join(REPO_ROOT, "CHANGELOG.md"), "utf8");
  assert.match(changelog, /^## \[0\.2\.3\]/m);
});

// ============================================================================
// Issue #1 — 5-way Parallel Double-Booking / Double-Refund Serialization
// ============================================================================
test("v0.2.3 #1 Expedia Rapid: 5 parallel bookings create strictly 1 itinerary, and 5 parallel cancels succeed strictly once", async () => {
  const { inner, store } = createDelayedStore(2);
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });
  const auth = await createEanAuthHeader(EXPEDIA_DEMO_API_KEY, EXPEDIA_DEMO_SHARED_SECRET, FIXED_TS_SEC);
  const session = "exp-5x-conc";
  const headers = {
    Authorization: auth,
    Accept: "application/json",
    "Content-Type": "application/json",
    "Customer-Ip": "203.0.113.10",
    "X-TravelKit-Session": session,
  };

  const getBookHref = async () => {
    const avail = await (
      await handler(
        new Request(
          "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability?checkin=2027-06-10&checkout=2027-06-12&currency=EUR&country_code=TR&language=en-US&occupancy=2&property_id=10001&sales_channel=website&sales_environment=hotel_only",
          { headers },
        ),
      )
    ).json();
    const pcHref = Object.values(avail[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
    const pc = await (
      await handler(new Request(`https://mock.travelkit.dev/expedia-rapid${pcHref}`, { headers }))
    ).json();
    return pc.links.book.href;
  };

  // A. 5 parallel identical requests (same token + same affiliate_reference_id) -> strictly 1 itinerary
  const bookHref1 = await getBookHref();
  const payload1 = JSON.stringify({
    affiliate_reference_id: "EXP-5X-IDEM-1",
    email: "ada@example.com",
    rooms: [{ given_name: "Ada", family_name: "Lovelace" }],
    payments: [{ type: "affiliate_collect" }],
  });
  const idemRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(`https://mock.travelkit.dev/expedia-rapid${bookHref1}`, {
          method: "POST",
          headers,
          body: payload1,
        }),
      ),
    ),
  );
  for (const r of idemRes) assert.equal(r.status, 201);
  const idemBodies = await Promise.all(idemRes.map((r) => r.json()));
  assert.equal(new Set(idemBodies.map((b) => b.itinerary_id)).size, 1);
  assert.equal((await inner.listKeys(session, "itinerary:")).length, 1);

  // B. 5 parallel requests with SAME book token + DIFFERENT affiliate_reference_id -> 1x 201, 4x 409
  const bookHref2 = await getBookHref();
  const diffRefRes = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      handler(
        new Request(`https://mock.travelkit.dev/expedia-rapid${bookHref2}`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            affiliate_reference_id: `EXP-5X-DIFF-${i + 1}`,
            email: "ada@example.com",
            rooms: [{ given_name: "Ada", family_name: "Lovelace" }],
            payments: [{ type: "affiliate_collect" }],
          }),
        }),
      ),
    ),
  );
  assert.equal(diffRefRes.filter((r) => r.status === 201).length, 1);
  assert.equal(diffRefRes.filter((r) => r.status === 409).length, 4);
  assert.equal((await inner.listKeys(session, "itinerary:")).length, 2);

  // C. 5 parallel cancellations on the first itinerary -> 1x 204, 4x 409
  const cancelHref = idemBodies[0].links.cancel.href;
  const cancelRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(`https://mock.travelkit.dev/expedia-rapid${cancelHref}`, {
          method: "DELETE",
          headers,
        }),
      ),
    ),
  );
  assert.equal(cancelRes.filter((r) => r.status === 204).length, 1);
  assert.equal(cancelRes.filter((r) => r.status === 409).length, 4);
});

test("v0.2.3 #1 Hotelbeds: 5 parallel bookings create strictly 1 booking, and 5 parallel cancels succeed strictly once", async () => {
  const { inner, store } = createDelayedStore(2);
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });
  const sig = await createHotelbedsSignature(HOTELBEDS_DEMO_API_KEY, HOTELBEDS_DEMO_SECRET, FIXED_TS_SEC);
  const session = "hb-5x-conc";
  const headers = {
    "Api-key": HOTELBEDS_DEMO_API_KEY,
    "X-Signature": sig,
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  const getBookableRateKey = async () => {
    const avail = await (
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
    return avail.hotels.hotels[0].rooms[0].rates.find((r) => r.rateType === "BOOKABLE").rateKey;
  };

  // A. 5 parallel identical bookings (same clientReference + rateKey) -> strictly 1 booking
  const rk1 = await getBookableRateKey();
  const body1 = JSON.stringify({
    holder: { name: "Ada", surname: "Lovelace" },
    clientReference: "HB-5X-IDEM-1",
    rooms: [{ rateKey: rk1 }],
  });
  const idemRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
          method: "POST",
          headers,
          body: body1,
        }),
      ),
    ),
  );
  for (const r of idemRes) assert.equal(r.status, 200);
  const idemBodies = await Promise.all(idemRes.map((r) => r.json()));
  assert.equal(new Set(idemBodies.map((b) => b.booking.reference)).size, 1);
  assert.equal((await inner.listKeys(session, "hb_book:")).length, 1);

  // B. 5 parallel bookings with SAME rateKey + DIFFERENT clientReference -> 1x 200, 4x 409
  const rk2 = await getBookableRateKey();
  const diffRefRes = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      handler(
        new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings", {
          method: "POST",
          headers,
          body: JSON.stringify({
            holder: { name: "Ada", surname: "Lovelace" },
            clientReference: `HB-5X-DIFF-${i + 1}`,
            rooms: [{ rateKey: rk2 }],
          }),
        }),
      ),
    ),
  );
  assert.equal(diffRefRes.filter((r) => r.status === 200).length, 1);
  assert.equal(diffRefRes.filter((r) => r.status === 409).length, 4);
  assert.equal((await inner.listKeys(session, "hb_book:")).length, 2);

  // C. 5 parallel cancellations -> 1x 200, 4x 409
  const ref1 = idemBodies[0].booking.reference;
  const cxlRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(
          `https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings/${ref1}?cancellationFlag=CANCELLATION`,
          { method: "DELETE", headers },
        ),
      ),
    ),
  );
  assert.equal(cxlRes.filter((r) => r.status === 200).length, 1);
  assert.equal(cxlRes.filter((r) => r.status === 409).length, 4);
});

test("v0.2.3 #1 Rail Europe: 5 parallel bookings create strictly 1 booking, and 5 parallel refunds issue strictly 1 refund", async () => {
  const { inner, store } = createDelayedStore(2);
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });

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

  const session = "era-5x-conc";
  const headers = {
    Authorization: `Bearer ${tok}`,
    "X-Point-Of-Sale": ERA_DEMO_POS,
    "Content-Type": "application/json",
    "X-TravelKit-Session": session,
  };

  const getOfferLocation = async () => {
    const search = await (
      await handler(
        new Request("https://mock.travelkit.dev/rail-europe/offers/point-to-point/searches", {
          method: "POST",
          headers,
          body: JSON.stringify({
            legs: [{ origin: { code: "FR:paris" }, destination: { code: "FR:lyon" }, departure: "2027-06-15T09:00:00" }],
          }),
        }),
      )
    ).json();
    return search.offers[0].location;
  };

  // A. 5 parallel prebooks on the SAME offer (without Idempotency-Key) -> 1x 201, 4x 409
  const loc1 = await getOfferLocation();
  const preRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/rail-europe/bookings", {
          method: "POST",
          headers,
          body: JSON.stringify({ items: [{ offerLocations: [loc1] }] }),
        }),
      ),
    ),
  );
  assert.equal(preRes.filter((r) => r.status === 201).length, 1);
  assert.equal(preRes.filter((r) => r.status === 409).length, 4);
  assert.equal((await inner.listKeys(session, "era_bk:")).length, 1);

  const winner = await preRes.find((r) => r.status === 201).json();

  // Confirm booking
  const confRes = await handler(
    new Request(`https://mock.travelkit.dev/rail-europe/bookings/${winner.id}/checkout/confirm`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(confRes.status, 200);

  // B. 5 parallel refunds on the SAME booking -> strictly 1x 201, 4x 409!
  const refRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(`https://mock.travelkit.dev/rail-europe/bookings/${winner.id}/refunds`, {
          method: "POST",
          headers,
        }),
      ),
    ),
  );
  assert.equal(refRes.filter((r) => r.status === 201).length, 1);
  assert.equal(refRes.filter((r) => r.status === 409).length, 4);

  // C. 5 parallel prebooks with identical Idempotency-Key -> all 5 return same booking ID, 1 stored
  const loc2 = await getOfferLocation();
  const idemPreRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/rail-europe/bookings", {
          method: "POST",
          headers: { ...headers, "Idempotency-Key": "era-5x-idem" },
          body: JSON.stringify({ items: [{ offerLocations: [loc2] }] }),
        }),
      ),
    ),
  );
  for (const r of idemPreRes) assert.equal(r.status, 201);
  const idemBodies = await Promise.all(idemPreRes.map((r) => r.json()));
  assert.equal(new Set(idemBodies.map((b) => b.id)).size, 1);
  assert.equal((await inner.listKeys(session, "era_bk:")).length, 2);
});

test("v0.2.3 #1 Booking.com, GetYourGuide, Avis Budget, Apaleo, Amadeus, and Airalo serialize 5-way parallel mutations", async () => {
  const { inner, store } = createDelayedStore(2);
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => FIXED_NOW_MS });

  // 1. Booking.com: 5 parallel creates on same order_token -> 1x 201 + 4x 409; 5 parallel cancels -> 1x 200 + 4x 409
  const bkHeaders = {
    Authorization: `Bearer ${BOOKING_DEMO_TOKEN}`,
    "X-Affiliate-Id": BOOKING_DEMO_AFFILIATE_ID,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "bk-5x-conc",
  };
  const bkSearch = await (
    await handler(
      new Request("https://mock.travelkit.dev/booking-com/3.1/accommodations/search", {
        method: "POST",
        headers: bkHeaders,
        body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", currency: "EUR" }),
      }),
    )
  ).json();
  const bkPrev = await (
    await handler(
      new Request("https://mock.travelkit.dev/booking-com/3.1/orders/preview", {
        method: "POST",
        headers: bkHeaders,
        body: JSON.stringify({ products: [{ id: bkSearch.data[0].products[0].id }] }),
      }),
    )
  ).json();
  const bkCreateRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/booking-com/3.1/orders/create", {
          method: "POST",
          headers: bkHeaders,
          body: JSON.stringify({
            order_token: bkPrev.data.order_token,
            booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
          }),
        }),
      ),
    ),
  );
  assert.equal(bkCreateRes.filter((r) => r.status === 201).length, 1);
  assert.equal(bkCreateRes.filter((r) => r.status === 409).length, 4);
  const bkOrderId = (await bkCreateRes.find((r) => r.status === 201).json()).data.order_id;
  const bkCancelRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/booking-com/3.1/orders/cancel", {
          method: "POST",
          headers: bkHeaders,
          body: JSON.stringify({ order: bkOrderId }),
        }),
      ),
    ),
  );
  assert.equal(bkCancelRes.filter((r) => r.status === 200).length, 1);
  assert.equal(bkCancelRes.filter((r) => r.status === 409).length, 4);

  // 2. GetYourGuide: 5 parallel bookings on same cart_id -> 1x 201 + 4x 409; 5 parallel cancels -> 1x 200 + 4x 409
  const gygHeaders = {
    "X-Access-Token": GYG_DEMO_TOKEN,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "gyg-5x-conc",
  };
  const cart = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/getyourguide/1/carts", {
          method: "POST",
          headers: gygHeaders,
          body: JSON.stringify({ tour_id: 50001, start_time: "2027-06-15T10:00:00Z", participants: 2 }),
        }),
      )
    ).json()
  ).data;
  const gygBookRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/getyourguide/1/bookings", {
          method: "POST",
          headers: gygHeaders,
          body: JSON.stringify({
            cart_id: cart.cart_id,
            traveler: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
          }),
        }),
      ),
    ),
  );
  assert.equal(gygBookRes.filter((r) => r.status === 201).length, 1);
  assert.equal(gygBookRes.filter((r) => r.status === 409).length, 4);
  const gygBookingId = (await gygBookRes.find((r) => r.status === 201).json()).data.booking.booking_id;
  const gygCancelRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(`https://mock.travelkit.dev/getyourguide/1/bookings/${gygBookingId}`, {
          method: "DELETE",
          headers: gygHeaders,
        }),
      ),
    ),
  );
  assert.equal(gygCancelRes.filter((r) => r.status === 200).length, 1);
  assert.equal(gygCancelRes.filter((r) => r.status === 409).length, 4);

  // 3. Avis Budget: 5 parallel creates on same rate_code -> strictly 1 stored; 5 parallel cancels -> 1x 200 + 4x 409
  const abgTok = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=client_credentials&client_id=${ABG_DEMO_CLIENT_ID}&client_secret=${ABG_DEMO_CLIENT_SECRET}`,
        }),
      )
    ).json()
  ).access_token;
  const abgHeaders = {
    Authorization: `Bearer ${abgTok}`,
    client_id: ABG_DEMO_CLIENT_ID,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "abg-5x-conc",
  };
  const veh = await (
    await handler(
      new Request(
        "https://mock.travelkit.dev/avis-budget/cars/catalog/v2/vehicles?brand=Avis&pickup_location=IST&dropoff_location=IST&pickup_date=2027-07-10T10:00:00&dropoff_date=2027-07-12T10:00:00&currency=EUR",
        { headers: abgHeaders },
      ),
    )
  ).json();
  const rateCode = veh.vehicles[0].rate_totals.rate.rate_code;
  const abgCreateRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
          method: "POST",
          headers: abgHeaders,
          body: JSON.stringify({
            rate_code: rateCode,
            driver: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
          }),
        }),
      ),
    ),
  );
  const abgBodies = await Promise.all(abgCreateRes.map((r) => r.json()));
  assert.equal(new Set(abgBodies.map((b) => b.reservation.confirmationNumber)).size, 1);
  assert.equal((await inner.listKeys("abg-5x-conc", "abg_res:")).length, 1);
  const confNo = abgBodies[0].reservation.confirmationNumber;
  const abgCancelRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(`https://mock.travelkit.dev/avis-budget/cars/reservation/v2/${confNo}`, {
          method: "DELETE",
          headers: abgHeaders,
        }),
      ),
    ),
  );
  assert.equal(abgCancelRes.filter((r) => r.status === 200).length, 1);
  assert.equal(abgCancelRes.filter((r) => r.status === 409).length, 4);

  // 4. Apaleo: 5 parallel bookings with same Idempotency-Key -> 1 booking; 5 parallel cancels -> 1x 204 + 4x 409
  const apTok = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/apaleo/connect/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=client_credentials&client_id=${APALEO_DEMO_CLIENT_ID}&client_secret=${APALEO_DEMO_CLIENT_SECRET}`,
        }),
      )
    ).json()
  ).access_token;
  const apHeaders = {
    Authorization: `Bearer ${apTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "ap-5x-conc",
  };
  const apBody = JSON.stringify({
    booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
    reservations: [{ arrival: "2027-07-01", departure: "2027-07-03", ratePlanId: "MUC-FLEX-BB" }],
  });
  const apRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
          method: "POST",
          headers: { ...apHeaders, "Idempotency-Key": "ap-5x-idem" },
          body: apBody,
        }),
      ),
    ),
  );
  for (const r of apRes) assert.equal(r.status, 201);
  const apBodies = await Promise.all(apRes.map((r) => r.json()));
  assert.equal(new Set(apBodies.map((b) => b.id)).size, 1);
  assert.equal((await inner.listKeys("ap-5x-conc", "ap_res:")).length, 1);
  const apResId = apBodies[0].reservationIds[0].id;
  const apCancelRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(`https://mock.travelkit.dev/apaleo/booking/v1/reservation-actions/${apResId}/cancel`, {
          method: "PUT",
          headers: apHeaders,
        }),
      ),
    ),
  );
  assert.equal(apCancelRes.filter((r) => r.status === 204).length, 1);
  assert.equal(apCancelRes.filter((r) => r.status === 409).length, 4);

  // 5. Amadeus: 5 parallel deletes -> 1x 204 + 4x 409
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
  const amaHeaders = {
    Authorization: `Bearer ${amaTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "ama-5x-del",
  };
  const amaOrd = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
          method: "POST",
          headers: amaHeaders,
          body: JSON.stringify({
            data: {
              type: "flight-order",
              flightOffers: [{ id: "1", price: { currency: "EUR", total: "210.00" } }],
              travelers: [{ id: "1", name: { firstName: "ADA", lastName: "LOVELACE" } }],
            },
          }),
        }),
      )
    ).json()
  ).data;
  const amaDelRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request(
          `https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders/${encodeURIComponent(amaOrd.id)}`,
          { method: "DELETE", headers: amaHeaders },
        ),
      ),
    ),
  );
  assert.equal(amaDelRes.filter((r) => r.status === 204).length, 1);
  assert.equal(amaDelRes.filter((r) => r.status === 409).length, 4);

  // 6. Airalo: 5 parallel top-ups on same ICCID preserve all 5 * 5120 MB without lost updates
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
  const alHeaders = {
    Authorization: `Bearer ${alTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "al-5x-topup",
  };
  const alOrd = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/airalo/v2/orders", {
          method: "POST",
          headers: alHeaders,
          body: JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 1 }),
        }),
      )
    ).json()
  ).data;
  const iccid = alOrd.sims[0].iccid;
  const topupRes = await Promise.all(
    Array.from({ length: 5 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/airalo/v2/orders/topups", {
          method: "POST",
          headers: alHeaders,
          body: JSON.stringify({ package_id: "moshi-moshi-topup-5gb", iccid }),
        }),
      ),
    ),
  );
  for (const r of topupRes) assert.equal(r.status, 201);
  const usage = (
    await (
      await handler(
        new Request(`https://mock.travelkit.dev/airalo/v2/sims/${iccid}/usage`, { headers: alHeaders }),
      )
    ).json()
  ).data;
  assert.equal(usage.total, 1024 + 5 * 5120);
});

// ============================================================================
// Issue #5 — OCTO fabricated availabilityId, past dates, and over-capacity
// ============================================================================
test("v0.2.3 #5 OCTO: rejects fabricated availabilityId, past dates, over-capacity, and prevents concurrent oversell", async () => {
  const { store } = createDelayedStore(2);
  let clockMs = FIXED_NOW_MS;
  const handler = createUnifiedMockHandler({ sessionStore: store, now: () => clockMs });
  const headers = {
    Authorization: `Bearer ${OCTO_DEMO_TOKEN}`,
    "Octo-Capabilities": "octo/pricing",
    "Content-Type": "application/json",
    "X-TravelKit-Session": "octo-strict-avail",
  };

  // 1. Fabricated / unknown availabilityId (never fetched from /availability) -> 400 INVALID_AVAILABILITY_ID
  for (const fakeAvail of ["fabricated-slot-id", "2027-07-01T10:00:00Z", "2027-07-01T99:00:00Z"]) {
    const res = await handler(
      new Request("https://mock.travelkit.dev/octo/bookings", {
        method: "POST",
        headers,
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          availabilityId: fakeAvail,
          unitItems: [{ unitId: "unit_adult" }],
        }),
      }),
    );
    assert.equal(res.status, 400, `Expected 400 for fabricated availabilityId '${fakeAvail}'`);
    assert.equal((await res.json()).error, "INVALID_AVAILABILITY_ID");
  }

  // 2. Past date on /availability and /bookings -> 400
  const pastAvail = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2026-12-01",
      }),
    }),
  );
  assert.equal(pastAvail.status, 400);

  const pastBook = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: "2026-12-01T10:00:00Z",
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(pastBook.status, 400);
  assert.equal((await pastBook.json()).error, "INVALID_AVAILABILITY_ID");

  // 3. Fetch valid future availability (14 vacancies)
  const availRes = await handler(
    new Request("https://mock.travelkit.dev/octo/availability", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        localDateStart: "2027-01-16",
      }),
    }),
  );
  assert.equal(availRes.status, 200);
  const slots = await availRes.json();
  assert.equal(slots[0].vacancies, 14);
  const slotId = slots[0].id;

  // 4. Single booking exceeding capacity (15 units > 14 vacancies) -> 409 AVAILABILITY_NOT_AVAILABLE
  const overCap = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: slotId,
        unitItems: Array.from({ length: 15 }, () => ({ unitId: "unit_adult" })),
      }),
    }),
  );
  assert.equal(overCap.status, 409);
  assert.equal((await overCap.json()).error, "AVAILABILITY_NOT_AVAILABLE");

  // 5. 5 parallel 4-unit bookings against 14 vacancies -> strictly 3 succeed (12 units) + 2 fail with 409!
  const parallelCapRes = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      handler(
        new Request("https://mock.travelkit.dev/octo/bookings", {
          method: "POST",
          headers,
          body: JSON.stringify({
            productId: "prod_tk_bosphorus_cruise",
            optionId: "opt_standard",
            availabilityId: slotId,
            resellerReference: `cap-race-${i + 1}`,
            unitItems: Array.from({ length: 4 }, () => ({ unitId: "unit_adult" })),
          }),
        }),
      ),
    ),
  );
  const okBookings = parallelCapRes.filter((r) => r.status === 200);
  const failedBookings = parallelCapRes.filter((r) => r.status === 409);
  assert.equal(okBookings.length, 3, "Strictly 3x 4-unit bookings (12/14) must succeed");
  assert.equal(failedBookings.length, 2, "Remaining 2x 4-unit bookings must fail with 409");

  // Re-querying availability reflects remaining 2 vacancies (does NOT reset to 14)
  const availAfter = await (
    await handler(
      new Request("https://mock.travelkit.dev/octo/availability", {
        method: "POST",
        headers,
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          localDateStart: "2027-01-16",
        }),
      }),
    )
  ).json();
  assert.equal(availAfter[0].vacancies, 2);

  // Cancelling 1 booking restores 4 vacancies -> 6 vacancies
  const firstBk = await okBookings[0].json();
  const cxlRes = await handler(
    new Request(`https://mock.travelkit.dev/octo/bookings/${firstBk.uuid}/cancel`, {
      method: "POST",
      headers,
    }),
  );
  assert.equal(cxlRes.status, 200);
  const availRestored = await (
    await handler(
      new Request("https://mock.travelkit.dev/octo/availability", {
        method: "POST",
        headers,
        body: JSON.stringify({
          productId: "prod_tk_bosphorus_cruise",
          optionId: "opt_standard",
          localDateStart: "2027-01-16",
        }),
      }),
    )
  ).json();
  assert.equal(availRestored[0].vacancies, 6);

  // 6. Advancing clock past 2027-01-16 rejects booking that previously-fetched slot as past date
  clockMs = Date.parse("2027-01-18T12:00:00Z");
  const bookAfterDatePassed = await handler(
    new Request("https://mock.travelkit.dev/octo/bookings", {
      method: "POST",
      headers,
      body: JSON.stringify({
        productId: "prod_tk_bosphorus_cruise",
        optionId: "opt_standard",
        availabilityId: slotId,
        unitItems: [{ unitId: "unit_adult" }],
      }),
    }),
  );
  assert.equal(bookAfterDatePassed.status, 400);
  assert.equal((await bookAfterDatePassed.json()).error, "INVALID_AVAILABILITY_ID");
});

// ============================================================================
// Issue #6 — RateHawk requires payment_type on /hotel/order/booking/finish
// ============================================================================
test("v0.2.3 #6 RateHawk: rejects /hotel/order/booking/finish when payment_type is omitted or incomplete", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  const basic = `Basic ${btoa(`${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}`)}`;
  const headers = {
    Authorization: basic,
    "X-TravelKit-Session": "rh-require-payment-type",
    "Content-Type": "application/json",
  };

  const serp = await (
    await handler(
      new Request("https://mock.travelkit.dev/ratehawk/search/serp/region", {
        method: "POST",
        headers,
        body: JSON.stringify({ checkin: "2027-06-10", checkout: "2027-06-12", region_id: 2395, currency: "EUR" }),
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
          partner_order_id: "etg-no-pay-1",
          book_hash: pb.data.hotels[0].rates[0].book_hash,
          language: "en",
          user_ip: "203.0.113.10",
        }),
      }),
    )
  ).json();
  const validPayment = form.data.payment_types[0];

  // 1. Omitted payment_type -> 400 invalid_params
  const missingPayRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-no-pay-1" },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(missingPayRes.status, 400);
  assert.equal((await missingPayRes.json()).error, "invalid_params");

  // 2. Null payment_type -> 400 invalid_params
  const nullPayRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-no-pay-1" },
        payment_type: null,
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(nullPayRes.status, 400);

  // 3. Omitted payment_type.type -> 400 invalid_params
  const missingTypeRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-no-pay-1" },
        payment_type: { amount: validPayment.amount, currency_code: validPayment.currency_code },
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(missingTypeRes.status, 400);

  // 4. Valid payment_type succeeds with 200
  const okRes = await handler(
    new Request("https://mock.travelkit.dev/ratehawk/hotel/order/booking/finish", {
      method: "POST",
      headers,
      body: JSON.stringify({
        partner: { partner_order_id: "etg-no-pay-1" },
        payment_type: validPayment,
        user: { email: "ada@example.test" },
      }),
    }),
  );
  assert.equal(okRes.status, 200);
});

// ============================================================================
// Issue #7 — Idempotency-Key payload conflict across Amadeus, Airalo, Apaleo
// ============================================================================
test("v0.2.3 #7 Amadeus, Airalo, and Apaleo return 409 idempotency_conflict when Idempotency-Key is reused with a different payload", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // 1. Amadeus Self-Service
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
  const amaHeaders = {
    Authorization: `Bearer ${amaTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "idem-conflict-suite",
    "Idempotency-Key": "ama-conflict-key",
  };
  const amaPayloadA = JSON.stringify({
    data: {
      type: "flight-order",
      flightOffers: [{ id: "1", price: { currency: "EUR", total: "210.00" } }],
      travelers: [{ id: "1", name: { firstName: "ADA", lastName: "LOVELACE" } }],
    },
  });
  const amaPayloadB = JSON.stringify({
    data: {
      type: "flight-order",
      flightOffers: [{ id: "2", price: { currency: "EUR", total: "390.00" } }],
      travelers: [{ id: "1", name: { firstName: "GRACE", lastName: "HOPPER" } }],
    },
  });
  const amaFirst = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
      method: "POST",
      headers: amaHeaders,
      body: amaPayloadA,
    }),
  );
  assert.equal(amaFirst.status, 201);
  const amaFirstBody = await amaFirst.json();

  const amaSameReplay = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
      method: "POST",
      headers: amaHeaders,
      body: amaPayloadA,
    }),
  );
  assert.equal(amaSameReplay.status, 201);
  assert.equal((await amaSameReplay.json()).data.id, amaFirstBody.data.id);

  const amaConflict = await handler(
    new Request("https://mock.travelkit.dev/amadeus-self-service/v1/booking/flight-orders", {
      method: "POST",
      headers: amaHeaders,
      body: amaPayloadB,
    }),
  );
  assert.equal(amaConflict.status, 409);
  assert.equal((await amaConflict.json()).errors[0].title, "idempotency_conflict");

  // 2. Airalo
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
  const alHeaders = {
    Authorization: `Bearer ${alTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "idem-conflict-suite",
    "Idempotency-Key": "al-conflict-key",
  };
  const alFirst = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: alHeaders,
      body: JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 1 }),
    }),
  );
  assert.equal(alFirst.status, 201);
  const alFirstBody = await alFirst.json();

  const alReplay = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: alHeaders,
      body: JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 1 }),
    }),
  );
  assert.equal(alReplay.status, 201);
  assert.equal((await alReplay.json()).data.id, alFirstBody.data.id);

  const alConflict = await handler(
    new Request("https://mock.travelkit.dev/airalo/v2/orders", {
      method: "POST",
      headers: alHeaders,
      body: JSON.stringify({ package_id: "merhaba-30days-10gb", quantity: 2 }),
    }),
  );
  assert.equal(alConflict.status, 409);
  assert.match((await alConflict.json()).meta.message, /idempotency_conflict/);

  // 3. Apaleo
  const apTok = (
    await (
      await handler(
        new Request("https://mock.travelkit.dev/apaleo/connect/token", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: `grant_type=client_credentials&client_id=${APALEO_DEMO_CLIENT_ID}&client_secret=${APALEO_DEMO_CLIENT_SECRET}`,
        }),
      )
    ).json()
  ).access_token;
  const apHeaders = {
    Authorization: `Bearer ${apTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "idem-conflict-suite",
    "Idempotency-Key": "ap-conflict-key",
  };
  const apPayloadA = JSON.stringify({
    booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
    reservations: [{ arrival: "2027-07-01", departure: "2027-07-03", ratePlanId: "MUC-FLEX-BB" }],
  });
  const apPayloadB = JSON.stringify({
    booker: { firstName: "Grace", lastName: "Hopper", email: "grace@example.com" },
    reservations: [{ arrival: "2027-08-01", departure: "2027-08-05", ratePlanId: "BER-FLEX-BB" }],
  });
  const apFirst = await handler(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers: apHeaders,
      body: apPayloadA,
    }),
  );
  assert.equal(apFirst.status, 201);
  const apFirstBody = await apFirst.json();

  const apReplay = await handler(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers: apHeaders,
      body: apPayloadA,
    }),
  );
  assert.equal(apReplay.status, 201);
  assert.equal((await apReplay.json()).id, apFirstBody.id);

  const apConflict = await handler(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/bookings", {
      method: "POST",
      headers: apHeaders,
      body: apPayloadB,
    }),
  );
  assert.equal(apConflict.status, 409);
  assert.equal((await apConflict.json()).title, "idempotency_conflict");
});

// ============================================================================
// Issue #8 — Airalo generates guaranteed unique valid ICCIDs across 6+ orders
// ============================================================================
test("v0.2.3 #8 Airalo: 6 sequential + 6 parallel orders at identical timestamp produce 12 distinct Luhn-valid ICCIDs", async () => {
  const handler = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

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
  const headers = {
    Authorization: `Bearer ${alTok}`,
    "Content-Type": "application/json",
    "X-TravelKit-Session": "airalo-unique-iccids",
  };

  const iccids = [];
  // 6 sequential orders with fixed clock (exact same nowMs!)
  for (let i = 0; i < 6; i++) {
    const res = await handler(
      new Request("https://mock.travelkit.dev/airalo/v2/orders", {
        method: "POST",
        headers,
        body: JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 1 }),
      }),
    );
    assert.equal(res.status, 201);
    const body = await res.json();
    iccids.push(body.data.sims[0].iccid);
  }
  assert.equal(new Set(iccids).size, 6, `Expected 6 distinct ICCIDs across 6 orders, got: ${JSON.stringify(iccids)}`);

  // 6 parallel orders in the same millisecond
  const parallelOrders = await Promise.all(
    Array.from({ length: 6 }, () =>
      handler(
        new Request("https://mock.travelkit.dev/airalo/v2/orders", {
          method: "POST",
          headers,
          body: JSON.stringify({ package_id: "moshi-moshi-7days-1gb", quantity: 1 }),
        }),
      ).then(async (r) => {
        assert.equal(r.status, 201);
        return r.json();
      }),
    ),
  );
  for (const ord of parallelOrders) {
    iccids.push(ord.data.sims[0].iccid);
  }
  assert.equal(new Set(iccids).size, 12, `Expected 12 distinct ICCIDs total, got ${new Set(iccids).size}`);
  for (const iccid of iccids) {
    assert.match(iccid, /^89010000\d{11}$/, `Invalid ICCID format: ${iccid}`);
    assert.equal(isValidLuhn(iccid), true, `ICCID ${iccid} must pass Luhn check`);
    const usageRes = await handler(
      new Request(`https://mock.travelkit.dev/airalo/v2/sims/${iccid}/usage`, { headers }),
    );
    assert.equal(usageRes.status, 200);
  }
});
