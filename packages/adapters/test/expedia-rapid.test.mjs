import assert from "node:assert/strict";
import test from "node:test";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { HOTEL_AMENITIES, InMemorySessionStore } from "@travelkit/mock-core";
import {
  DEMO_API_KEY,
  DEMO_SHARED_SECRET,
  createEanAuthHeader,
  createExpediaRapidHandler,
} from "../dist/expedia-rapid/index.js";

const BASE = "https://mock.travelkit.dev/expedia-rapid";
const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);

// Expedia Rapid v3 Contract Schemas (verifies no schema drift in mock responses)
const dualCurrencySchema = {
  type: "object",
  required: ["billable_currency", "request_currency"],
  properties: {
    billable_currency: {
      type: "object",
      required: ["value", "currency"],
      properties: { value: { type: "string" }, currency: { type: "string", minLength: 3, maxLength: 3 } },
    },
    request_currency: {
      type: "object",
      required: ["value", "currency"],
      properties: { value: { type: "string" }, currency: { type: "string", minLength: 3, maxLength: 3 } },
    },
  },
};

const occupancyPricingSchema = {
  type: "object",
  required: ["nightly", "totals"],
  properties: {
    nightly: {
      type: "array",
      minItems: 1,
      items: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["type", "value", "currency"],
          properties: {
            type: { type: "string" },
            value: { type: "string" },
            currency: { type: "string" },
          },
        },
      },
    },
    totals: {
      type: "object",
      required: ["inclusive", "exclusive", "property_inclusive"],
      properties: {
        inclusive: dualCurrencySchema,
        exclusive: dualCurrencySchema,
        property_inclusive: dualCurrencySchema,
      },
    },
  },
};

const availabilityContract = ajv.compile({
  type: "array",
  items: {
    type: "object",
    required: ["property_id", "status", "rooms"],
    properties: {
      property_id: { type: "string" },
      status: { const: "available" },
      rooms: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["id", "room_name", "rates"],
          properties: {
            id: { type: "string" },
            room_name: { type: "string" },
            rates: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                required: [
                  "id",
                  "status",
                  "refundable",
                  "merchant_of_record",
                  "cancel_penalties",
                  "bed_groups",
                  "occupancy_pricing",
                ],
                properties: {
                  occupancy_pricing: {
                    type: "object",
                    additionalProperties: occupancyPricingSchema,
                  },
                },
              },
            },
          },
        },
      },
    },
  },
});

const priceCheckContract = ajv.compile({
  type: "object",
  required: ["status"],
  properties: {
    status: { enum: ["matched", "price_changed", "sold_out"] },
    occupancy_pricing: { type: "object", additionalProperties: occupancyPricingSchema },
    links: {
      type: "object",
      properties: {
        book: {
          type: "object",
          required: ["method", "href"],
          properties: { method: { const: "POST" }, href: { type: "string" } },
        },
      },
    },
  },
});

const createItineraryContract = ajv.compile({
  type: "object",
  required: ["itinerary_id", "links"],
  properties: {
    itinerary_id: { type: "string", pattern: "^\\d{10,16}$" },
    links: {
      type: "object",
      required: ["retrieve", "cancel"],
    },
  },
});

const errorContract = ajv.compile({
  type: "object",
  required: ["type", "message"],
  properties: {
    type: { type: "string" },
    message: { type: "string" },
  },
});

async function signedHeaders(extra = {}, key = DEMO_API_KEY, secret = DEMO_SHARED_SECRET, ts = FIXED_TS_SEC) {
  const auth = await createEanAuthHeader(key, secret, ts);
  return {
    Authorization: auth,
    Accept: "application/json",
    "Customer-Ip": "203.0.113.10",
    "User-Agent": "TravelKitContractTest/1.0",
    ...extra,
  };
}

function makeAvailabilityUrl(params = {}) {
  const q = new URLSearchParams({
    checkin: "2027-06-10",
    checkout: "2027-06-13",
    currency: "EUR",
    country_code: "TR",
    language: "en-US",
    sales_channel: "website",
    sales_environment: "hotel_only",
    ...params,
  });
  if (!params.occupancy) q.append("occupancy", "2");
  if (!params.property_id) q.append("property_id", "10001");
  return `${BASE}/v3/properties/availability?${q.toString()}`;
}

test("Strict EAN SHA-512 auth rejects missing, malformed, expired, wrong-signature, and non-demo keys", async () => {
  const handler = createExpediaRapidHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // 1. Missing Authorization
  const rMissing = await handler(new Request(makeAvailabilityUrl(), { headers: { Accept: "application/json" } }));
  assert.equal(rMissing.status, 401);
  assert.equal(rMissing.headers.get("X-TravelKit-Auth-Hint"), "missing-authorization-header");
  assert.equal(errorContract(await rMissing.json()), true);

  // 2. Non-demo (real-looking) API key blocked for safety
  const rRealKey = await handler(
    new Request(makeAvailabilityUrl(), {
      headers: await signedHeaders({}, "prod_real_expedia_key_1234", "some_real_secret"),
    }),
  );
  assert.equal(rRealKey.status, 400);
  assert.equal(rRealKey.headers.get("X-TravelKit-Auth-Hint"), "non-demo-api-key-blocked");

  // 3. Expired timestamp (>300s drift)
  const rExpired = await handler(
    new Request(makeAvailabilityUrl(), {
      headers: await signedHeaders({}, DEMO_API_KEY, DEMO_SHARED_SECRET, FIXED_TS_SEC - 600),
    }),
  );
  assert.equal(rExpired.status, 401);
  assert.equal(rExpired.headers.get("X-TravelKit-Auth-Hint"), "timestamp-expired");

  // 4. Wrong signature
  const rWrongSig = await handler(
    new Request(makeAvailabilityUrl(), {
      headers: await signedHeaders({}, DEMO_API_KEY, "wrong_secret"),
    }),
  );
  assert.equal(rWrongSig.status, 401);
  assert.equal(rWrongSig.headers.get("X-TravelKit-Auth-Hint"), "signature-mismatch");

  // 5. Missing Customer-Ip on shopping endpoint
  const hNoIp = await signedHeaders();
  delete hNoIp["Customer-Ip"];
  const rNoIp = await handler(new Request(makeAvailabilityUrl(), { headers: hNoIp }));
  assert.equal(rNoIp.status, 400);
  assert.equal(rNoIp.headers.get("X-TravelKit-Auth-Hint"), "missing-or-invalid-customer-ip");

  // 6. Custom tk_<name> demo key + matching tk_<name>_secret succeeds
  const rCustomDemo = await handler(
    new Request(makeAvailabilityUrl(), {
      headers: await signedHeaders({}, "tk_ci_job_99", "tk_ci_job_99_secret"),
    }),
  );
  assert.equal(rCustomDemo.status, 200);
});

test("End-to-end Expedia Rapid v3 booking lifecycle: Content -> Availability -> Price Check -> Book -> Retrieve -> Cancel", async () => {
  const handler = createExpediaRapidHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // Step 1: Property Content + Pagination
  const contentPage1 = await handler(
    new Request(`${BASE}/v3/properties/content?language=en-US&supply_source=expedia`, {
      headers: await signedHeaders(),
    }),
  );
  assert.equal(contentPage1.status, 200);
  assert.match(contentPage1.headers.get("Link") ?? "", /rel="next"/);
  const contentJson = await contentPage1.json();
  assert.equal(contentJson["10001"].property_id, "10001");
  assert.equal(contentJson["10001"].name, "TK Demo Bosphorus Grand Hotel");

  // Step 2: Availability with multi-room occupancy ("2" + "2-9,4") and JPY 0-decimal verification
  const availUrl = new URL(`${BASE}/v3/properties/availability`);
  availUrl.searchParams.set("checkin", "2027-06-10");
  availUrl.searchParams.set("checkout", "2027-06-13");
  availUrl.searchParams.set("currency", "EUR");
  availUrl.searchParams.set("country_code", "TR");
  availUrl.searchParams.set("language", "en-US");
  availUrl.searchParams.set("sales_channel", "website");
  availUrl.searchParams.set("sales_environment", "hotel_only");
  availUrl.searchParams.append("occupancy", "2");
  availUrl.searchParams.append("occupancy", "2-9,4");
  availUrl.searchParams.append("property_id", "10001");

  const availRes = await handler(
    new Request(availUrl.toString(), {
      headers: await signedHeaders({ "X-TravelKit-Seed": "42" }),
    }),
  );
  assert.equal(availRes.status, 200);
  assert.equal(availRes.headers.get("X-TravelKit-Mock"), "true");
  assert.ok(Number(availRes.headers.get("Rate-Limit-Remaining")) < 300);

  const availBody = await availRes.json();
  assert.equal(availabilityContract(availBody), true, JSON.stringify(availabilityContract.errors));
  assert.equal(availBody.length, 1);

  // Verify mathematical integrity: sum(nightly charges) === totals.inclusive exactly!
  const chosenRoom = availBody[0].rooms[0];
  const chosenRate = chosenRoom.rates[1]; // refundable BB rate
  const pricingRoom1 = chosenRate.occupancy_pricing["2"];
  assert.equal(pricingRoom1.nightly.length, 3);
  const summedCents = pricingRoom1.nightly
    .flat()
    .reduce((acc, item) => acc + Math.round(Number(item.value) * 100), 0);
  const totalCents = Math.round(Number(pricingRoom1.totals.inclusive.request_currency.value) * 100);
  assert.equal(summedCents, totalCents, "sum of nightly base+tax must equal totals.inclusive");

  // Step 3: Follow HATEOAS links.price_check.href verbatim
  const bedGroup = Object.values(chosenRate.bed_groups)[0];
  const priceCheckHref = bedGroup.links.price_check.href;
  assert.match(priceCheckHref, /^\/v3\/properties\/10001\/rooms\//);

  const pcRes = await handler(
    new Request(`${BASE}${priceCheckHref}`, { headers: await signedHeaders() }),
  );
  assert.equal(pcRes.status, 200);
  const pcBody = await pcRes.json();
  assert.equal(priceCheckContract(pcBody), true, JSON.stringify(priceCheckContract.errors));
  assert.equal(pcBody.status, "matched");
  const bookHref = pcBody.links.book.href;
  assert.match(bookHref, /^\/v3\/itineraries\?token=/);

  // Step 4: Follow HATEOAS links.book.href verbatim (POST /v3/itineraries)
  const bookingPayload = {
    affiliate_reference_id: "ORDER-2027-0001",
    email: "dev@example.com",
    phone: { country_code: "90", area_code: "212", number: "5550101" },
    rooms: [
      { given_name: "Ada", family_name: "Lovelace", smoking: false },
      { given_name: "Grace", family_name: "Hopper", smoking: false },
    ],
    payments: [
      {
        type: "affiliate_collect",
        billing_contact: {
          given_name: "Ada",
          family_name: "Lovelace",
          address: { line_1: "1 Demo Rd", city: "Istanbul", country_code: "TR" },
        },
      },
    ],
  };

  const bookRes = await handler(
    new Request(`${BASE}${bookHref}`, {
      method: "POST",
      headers: await signedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(bookingPayload),
    }),
  );
  assert.equal(bookRes.status, 201);
  const bookBody = await bookRes.json();
  assert.equal(createItineraryContract(bookBody), true, JSON.stringify(createItineraryContract.errors));

  // Idempotency: identical POST returns same itinerary_id
  const retryBookRes = await handler(
    new Request(`${BASE}${bookHref}`, {
      method: "POST",
      headers: await signedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(bookingPayload),
    }),
  );
  assert.equal(retryBookRes.status, 201);
  assert.equal((await retryBookRes.json()).itinerary_id, bookBody.itinerary_id);

  // Replay protection: same token with different affiliate_reference_id is rejected (409)
  const replayRes = await handler(
    new Request(`${BASE}${bookHref}`, {
      method: "POST",
      headers: await signedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ ...bookingPayload, affiliate_reference_id: "ORDER-2027-0002" }),
    }),
  );
  assert.equal(replayRes.status, 409);

  // Step 5: Retrieve itinerary via links.retrieve.href
  const retrieveRes = await handler(
    new Request(`${BASE}${bookBody.links.retrieve.href}`, { headers: await signedHeaders() }),
  );
  assert.equal(retrieveRes.status, 200);
  const retrieved = await retrieveRes.json();
  assert.equal(retrieved.itinerary_id, bookBody.itinerary_id);
  assert.equal(retrieved.rooms.length, 2);
  assert.equal(retrieved.rooms[0].given_name, "Ada");
  assert.equal(retrieved.rooms[0].status, "booked");

  // Step 6: Cancel itinerary via links.cancel.href
  const cancelRes = await handler(
    new Request(`${BASE}${bookBody.links.cancel.href}`, {
      method: "DELETE",
      headers: await signedHeaders(),
    }),
  );
  assert.equal(cancelRes.status, 204);

  // Retrieve reflects canceled status
  const afterCancelRes = await handler(
    new Request(`${BASE}${bookBody.links.retrieve.href}`, { headers: await signedHeaders() }),
  );
  const afterCancel = await afterCancelRes.json();
  assert.equal(afterCancel.rooms[0].status, "canceled");
  assert.equal(afterCancel.rooms[1].status, "canceled");

  // Double cancel returns 409 already_canceled
  const doubleCancelRes = await handler(
    new Request(`${BASE}${bookBody.links.cancel.href}`, {
      method: "DELETE",
      headers: await signedHeaders(),
    }),
  );
  assert.equal(doubleCancelRes.status, 409);
  assert.equal((await doubleCancelRes.json()).type, "already_canceled");
});

test("Magic fixtures and X-TravelKit-Scenario headers deterministically trigger Traveltech edge cases", async () => {
  const handler = createExpediaRapidHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // 1. Magic 99001 -> price_changed (+12%) on Price Check, still bookable with fresh token
  const a1 = await handler(
    new Request(makeAvailabilityUrl({ property_id: "99001", currency: "JPY" }), {
      headers: await signedHeaders({ "X-TravelKit-Seed": "7" }),
    }),
  );
  const a1Body = await a1.json();
  const initialTotal = Number(a1Body[0].rooms[0].rates[0].occupancy_pricing["2"].totals.inclusive.request_currency.value);
  assert.ok(Number.isInteger(initialTotal), "JPY must format with 0 decimals");
  const pcHref1 = Object.values(a1Body[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const pc1 = await handler(new Request(`${BASE}${pcHref1}`, { headers: await signedHeaders() }));
  const pc1Body = await pc1.json();
  assert.equal(pc1Body.status, "price_changed");
  const repricedTotal = Number(pc1Body.occupancy_pricing["2"].totals.inclusive.request_currency.value);
  assert.ok(repricedTotal > initialTotal, "repriced total must be higher than initial quote");
  assert.ok(pc1Body.links.book.href);

  // 2. Magic 99002 -> sold_out on Price Check
  const a2 = await handler(
    new Request(makeAvailabilityUrl({ property_id: "99002" }), { headers: await signedHeaders() }),
  );
  const a2Body = await a2.json();
  const pcHref2 = Object.values(a2Body[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const pc2 = await handler(new Request(`${BASE}${pcHref2}`, { headers: await signedHeaders() }));
  const pc2Body = await pc2.json();
  assert.equal(pc2Body.status, "sold_out");
  assert.equal(pc2Body.links, undefined);

  // 3. Magic 99003 -> 429 rate limit
  const a3 = await handler(
    new Request(makeAvailabilityUrl({ property_id: "99003" }), { headers: await signedHeaders() }),
  );
  assert.equal(a3.status, 429);
  assert.equal(a3.headers.get("Retry-After"), "15");

  // 4. Magic 99005 -> empty availability []
  const a5 = await handler(
    new Request(makeAvailabilityUrl({ property_id: "99005" }), { headers: await signedHeaders() }),
  );
  assert.equal(a5.status, 200);
  assert.deepEqual(await a5.json(), []);

  // 5. Magic payment decline (decline@mock.travelkit.dev) -> 402 payment_failed
  const declineRes = await handler(
    new Request(`${BASE}${pc1Body.links.book.href}`, {
      method: "POST",
      headers: await signedHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        affiliate_reference_id: "DECLINE-1",
        email: "decline@mock.travelkit.dev",
        rooms: [{ given_name: "Test", family_name: "User" }],
        payments: [{ type: "customer_card", number: "4111111111111111" }],
      }),
    }),
  );
  assert.equal(declineRes.status, 402);
  assert.equal((await declineRes.json()).type, "payment_failed");

  // 6. Header X-TravelKit-Scenario: token-expired -> 410
  const expRes = await handler(
    new Request(`${BASE}${pcHref1}`, {
      headers: await signedHeaders({ "X-TravelKit-Scenario": "token-expired" }),
    }),
  );
  assert.equal(expRes.status, 410);

  // 7. Header X-TravelKit-Scenario: upstream-500 -> 500
  const err500 = await handler(
    new Request(makeAvailabilityUrl(), {
      headers: await signedHeaders({ "X-TravelKit-Scenario": "upstream-500" }),
    }),
  );
  assert.equal(err500.status, 500);
});

test("Expedia Rapid content emits Rapid amenity IDs (not OTA HAC codes) and mock-core preserves otaTable namespace", async () => {
  const handler = createExpediaRapidHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const res = await handler(
    new Request(`${BASE}/v3/properties/content?language=en-US&supply_source=expedia&property_id=10001`, {
      headers: await signedHeaders(),
    }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const amenities = body["10001"].amenities;
  assert.equal(amenities["8"]?.name, "Elevator");
  assert.equal(amenities["9"]?.name, "Fitness facilities");
  assert.equal(amenities["115"]?.name, "Pool");
  // Must NOT emit OpenTravel OTA HAC codes (35=gym, 33=elevator) as Rapid IDs
  assert.equal(amenities["35"], undefined);
  assert.equal(amenities["33"], undefined);

  // Verify mock-core preserves otaTable ("HAC" vs "RMA") so numeric OTA codes never collide
  const hac2 = HOTEL_AMENITIES.find((a) => a.otaTable === "HAC" && a.otaCode === "2");
  const rma2 = HOTEL_AMENITIES.find((a) => a.otaTable === "RMA" && a.otaCode === "2");
  assert.ok(hac2 && rma2 && hac2.code !== rma2.code);
  const hac55 = HOTEL_AMENITIES.find((a) => a.otaTable === "HAC" && a.otaCode === "55");
  const rma55 = HOTEL_AMENITIES.find((a) => a.otaTable === "RMA" && a.otaCode === "55");
  assert.ok(hac55 && rma55 && hac55.code !== rma55.code);
  const compositeKeys = HOTEL_AMENITIES.filter((a) => a.otaCode !== null).map(
    (a) => `${a.otaTable}:${a.otaCode}`,
  );
  assert.equal(new Set(compositeKeys).size, compositeKeys.length);

  // Rate-level meal-plan amenities use tk_synthetic_* IDs (not unverified numeric "2101"/"2102")
  const rates = body["10001"].rates;
  assert.equal(rates["201"].amenities.tk_synthetic_room_only?.name, "Room Only");
  assert.equal(rates["202"].amenities.tk_synthetic_breakfast?.name, "Bed and Breakfast");
  assert.equal(rates["201"].amenities["2101"], undefined);
  assert.equal(rates["202"].amenities["2102"], undefined);

  const availRes = await handler(
    new Request(makeAvailabilityUrl(), { headers: await signedHeaders() }),
  );
  const availBody = await availRes.json();
  const availRates = availBody[0].rooms[0].rates;
  assert.equal(availRates[0].amenities.tk_synthetic_room_only?.name, "Room Only");
  assert.equal(availRates[1].amenities.tk_synthetic_breakfast?.name, "Bed and Breakfast");
  assert.equal(availRates[0].amenities["2101"], undefined);
  assert.equal(availRates[1].amenities["2102"], undefined);
});

test("Expedia Rapid contract fixes: offending header fields, helpful 401 hint, deduplicated checkout field, and deterministic seeded tokens", async () => {
  const handler = createExpediaRapidHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });

  // 1. Missing Authorization 401 includes EAN scheme and demo credential hints
  const rUnauth = await handler(new Request(makeAvailabilityUrl(), { headers: { Accept: "application/json" } }));
  assert.equal(rUnauth.status, 401);
  const unauthBody = await rUnauth.json();
  assert.match(unauthBody.message, /EAN apikey=/);
  assert.match(unauthBody.message, /tk_demo_key/);
  assert.match(unauthBody.message, /tk_demo_secret/);

  // 2. Missing Customer-Ip reports Customer-Ip (NOT Authorization) in fields
  const hNoIp = await signedHeaders();
  delete hNoIp["Customer-Ip"];
  const rNoIp = await handler(new Request(makeAvailabilityUrl(), { headers: hNoIp }));
  assert.equal(rNoIp.status, 400);
  const noIpBody = await rNoIp.json();
  assert.deepEqual(noIpBody.fields, [{ name: "Customer-Ip", type: "header" }]);

  // 3. Invalid Accept header reports Accept (NOT Authorization) in fields
  const rBadAccept = await handler(
    new Request(makeAvailabilityUrl(), { headers: await signedHeaders({ Accept: "text/plain" }) }),
  );
  assert.equal(rBadAccept.status, 400);
  const badAcceptBody = await rBadAccept.json();
  assert.deepEqual(badAcceptBody.fields, [{ name: "Accept", type: "header" }]);

  // 4. Missing query params do NOT duplicate 'checkout' in validation fields
  const rMissingParams = await handler(
    new Request(`${BASE}/v3/properties/availability`, { headers: await signedHeaders() }),
  );
  assert.equal(rMissingParams.status, 400);
  const missingBody = await rMissingParams.json();
  const checkoutEntries = missingBody.fields.filter((f) => f.name === "checkout");
  assert.equal(checkoutEntries.length, 1, `expected checkout once, got: ${JSON.stringify(missingBody.fields)}`);

  // 5. X-TravelKit-Seed derives deterministic price_check, book, and retrieve tokens across runs
  const seededFlow = async (sessionName) => {
    const seededHeaders = await signedHeaders({
      "X-TravelKit-Seed": "777",
      "X-TravelKit-Session": sessionName,
      "Content-Type": "application/json",
    });
    const aRes = await handler(new Request(makeAvailabilityUrl(), { headers: seededHeaders }));
    assert.equal(aRes.status, 200);
    const aJson = await aRes.json();
    const pcHref = Object.values(aJson[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;

    const pcRes = await handler(new Request(`${BASE}${pcHref}`, { headers: seededHeaders }));
    assert.equal(pcRes.status, 200);
    const pcJson = await pcRes.json();
    const bookHref = pcJson.links.book.href;

    const bkRes = await handler(
      new Request(`${BASE}${bookHref}`, {
        method: "POST",
        headers: seededHeaders,
        body: JSON.stringify({
          affiliate_reference_id: "SEED-REF-1",
          email: "ada@example.com",
          rooms: [{ given_name: "Ada", family_name: "Lovelace" }],
          payments: [{ type: "affiliate_collect" }],
        }),
      }),
    );
    assert.equal(bkRes.status, 201);
    const bkJson = await bkRes.json();
    return { aJson, pcJson, bkJson };
  };

  const run1 = await seededFlow("seed-session-a");
  const run2 = await seededFlow("seed-session-b");
  assert.deepEqual(run1.aJson, run2.aJson, "seeded availability must be byte-identical including price_check tokens");
  assert.deepEqual(run1.pcJson, run2.pcJson, "seeded price check must be byte-identical including book token");
  assert.deepEqual(run1.bkJson, run2.bkJson, "seeded itinerary create must be byte-identical including retrieve token");

  // 6. Without X-TravelKit-Seed, tokens remain random across requests
  const unseeded1 = await (
    await handler(new Request(makeAvailabilityUrl(), { headers: await signedHeaders() }))
  ).json();
  const unseeded2 = await (
    await handler(new Request(makeAvailabilityUrl(), { headers: await signedHeaders() }))
  ).json();
  const tok1 = Object.values(unseeded1[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  const tok2 = Object.values(unseeded2[0].rooms[0].rates[0].bed_groups)[0].links.price_check.href;
  assert.notEqual(tok1, tok2, "unseeded availability should continue generating random tokens");
});
