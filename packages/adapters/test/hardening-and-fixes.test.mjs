import assert from "node:assert/strict";
import test from "node:test";
import { InMemorySessionStore } from "@travelkit/mock-core";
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
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  GYG_DEMO_TOKEN,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  createAirwallexHandler,
  createApaleoHandler,
  createAvisBudgetHandler,
  createBookingComHandler,
  createDuffelHandler,
  createEanAuthHeader,
  createExpediaRapidHandler,
  createGetYourGuideHandler,
  createHotelbedsHandler,
  createHotelbedsSignature,
  createRailEuropeHandler,
  createUnifiedMockHandler,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");
const FIXED_TS_SEC = Math.floor(FIXED_NOW_MS / 1000);

test("DO write-amplification limits deduplicate IDs and cap unique IDs at 25 across Expedia, Booking.com, and Hotelbeds", async () => {
  // 1. Expedia Rapid
  const expedia = createExpediaRapidHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const eanHeaders = {
    Authorization: await createEanAuthHeader(EXPEDIA_DEMO_API_KEY, EXPEDIA_DEMO_SHARED_SECRET, FIXED_TS_SEC),
    Accept: "application/json",
    "Customer-Ip": "203.0.113.10",
  };

  // Duplicate property_ids deduplicate cleanly (100x "10001" -> 1 property)
  const dupUrl = new URL("https://mock.travelkit.dev/expedia-rapid/v3/properties/availability");
  dupUrl.searchParams.set("checkin", "2027-06-10");
  dupUrl.searchParams.set("checkout", "2027-06-12");
  dupUrl.searchParams.set("currency", "EUR");
  dupUrl.searchParams.set("country_code", "TR");
  dupUrl.searchParams.set("language", "en-US");
  dupUrl.searchParams.set("sales_channel", "website");
  dupUrl.searchParams.set("sales_environment", "hotel_only");
  dupUrl.searchParams.set("occupancy", "2");
  for (let i = 0; i < 40; i++) dupUrl.searchParams.append("property_id", "10001");
  const dupRes = await expedia(new Request(dupUrl.toString(), { headers: eanHeaders }));
  assert.equal(dupRes.status, 200);
  assert.equal((await dupRes.json()).length, 1);

  // > 25 unique property_ids rejected with 400
  const overUrl = new URL(dupUrl.toString());
  overUrl.searchParams.delete("property_id");
  for (let i = 1; i <= 26; i++) overUrl.searchParams.append("property_id", String(10000 + i));
  const overExpedia = await expedia(new Request(overUrl.toString(), { headers: eanHeaders }));
  assert.equal(overExpedia.status, 400);

  // 2. Booking.com
  const booking = createBookingComHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const bkHeaders = {
    Authorization: `Bearer ${BOOKING_DEMO_TOKEN}`,
    "X-Affiliate-Id": BOOKING_DEMO_AFFILIATE_ID,
    "Content-Type": "application/json",
  };
  const bkDup = await booking(
    new Request("https://mock.travelkit.dev/booking-com/3.1/accommodations/search", {
      method: "POST",
      headers: bkHeaders,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        accommodations: Array.from({ length: 40 }, () => 10001),
      }),
    }),
  );
  assert.equal(bkDup.status, 200);
  assert.equal((await bkDup.json()).data.length, 1);

  const bkOver = await booking(
    new Request("https://mock.travelkit.dev/booking-com/3.1/accommodations/search", {
      method: "POST",
      headers: bkHeaders,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        accommodations: Array.from({ length: 26 }, (_, i) => 10001 + i),
      }),
    }),
  );
  assert.equal(bkOver.status, 400);

  // 3. Hotelbeds
  const hb = createHotelbedsHandler({
    sessionStore: new InMemorySessionStore(),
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
  const hbDup = await hb(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers: hbHeaders,
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2 }],
        hotels: { hotel: Array.from({ length: 40 }, () => 10001) },
      }),
    }),
  );
  assert.equal(hbDup.status, 200);
  assert.equal((await hbDup.json()).hotels.hotels.length, 1);

  const hbOver = await hb(
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers: hbHeaders,
      body: JSON.stringify({
        stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
        occupancies: [{ rooms: 1, adults: 2 }],
        hotels: { hotel: Array.from({ length: 26 }, (_, i) => 10001 + i) },
      }),
    }),
  );
  assert.equal(hbOver.status, 400);
});

test("Streaming UTF-8 byte body limit returns 413 on multi-byte payloads (>64 KiB bytes, <64K chars)", async () => {
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });
  // 25,000 '€' chars = 75,000 UTF-8 bytes (> 65,536 bytes), but string.length === 25,000 (< 65,536)
  const bigUtf8Json = JSON.stringify({ pad: "€".repeat(25_000) });

  const checks = [
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigUtf8Json,
    }),
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
      },
      body: bigUtf8Json,
    }),
    new Request("https://mock.travelkit.dev/booking-com/3.1/accommodations/search", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${BOOKING_DEMO_TOKEN}`,
        "X-Affiliate-Id": BOOKING_DEMO_AFFILIATE_ID,
        "Content-Type": "application/json",
      },
      body: bigUtf8Json,
    }),
    new Request("https://mock.travelkit.dev/getyourguide/1/carts", {
      method: "POST",
      headers: { "X-Access-Token": GYG_DEMO_TOKEN, "Content-Type": "application/json" },
      body: bigUtf8Json,
    }),
    new Request("https://mock.travelkit.dev/apaleo/connect/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigUtf8Json,
    }),
    new Request("https://mock.travelkit.dev/rail-europe/oauth20/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigUtf8Json,
    }),
    new Request("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: bigUtf8Json,
    }),
  ];

  for (const req of checks) {
    const res = await unified(req);
    assert.equal(res.status, 413, `expected 413 for ${req.url}`);
  }
});

test("X-TravelKit-Latency is ignored before auth/rate-limit and never stacks on magic timeout fixtures", async () => {
  const store = new InMemorySessionStore();
  const duffel = createDuffelHandler({
    sessionStore: store,
    rateLimitPerMinute: 1,
    now: () => FIXED_NOW_MS,
  });

  // 1. Unauthenticated request with X-TravelKit-Latency: 5000 fails immediately (no 5s sleep!)
  const t0 = Date.now();
  const unauthRes = await duffel(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: { "X-TravelKit-Latency": "5000" },
      body: "{}",
    }),
  );
  assert.equal(unauthRes.status, 400);
  assert.ok(Date.now() - t0 < 500, "unauthenticated request must not sleep");

  // 2. Consume the 1-request rate limit quota, then verify 429 also returns immediately (no 5s sleep!)
  const validHeaders = {
    Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
    "Duffel-Version": "v2",
    "Content-Type": "application/json",
    "X-TravelKit-Session": "lat-rl-test",
  };
  await duffel(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: validHeaders,
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "EM1", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  const t1 = Date.now();
  const rlRes = await duffel(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: { ...validHeaders, "X-TravelKit-Latency": "5000" },
      body: "{}",
    }),
  );
  assert.equal(rlRes.status, 429);
  assert.ok(Date.now() - t1 < 500, "rate-limited request must not sleep");

  // 3. Magic timeout fixture (TO1) with X-TravelKit-Latency: 60 does NOT double-sleep
  const duffel2 = createDuffelHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const t2 = Date.now();
  const toRes = await duffel2(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
        "X-TravelKit-Latency": "60",
      },
      body: JSON.stringify({
        data: {
          slices: [{ origin: "IST", destination: "TO1", departure_date: "2027-06-15" }],
          passengers: [{ type: "adult" }],
        },
      }),
    }),
  );
  const elapsed = Date.now() - t2;
  assert.equal(toRes.status, 504);
  assert.ok(elapsed >= 50 && elapsed < 1000, `expected single ~60ms delay, got ${elapsed}ms`);
});

test("OAuth/login token endpoints enforce sessionStore rate limits", async () => {
  const apaleo = createApaleoHandler({
    sessionStore: new InMemorySessionStore(),
    rateLimitPerMinute: 1,
    now: () => FIXED_NOW_MS,
  });
  const apBody = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: APALEO_DEMO_CLIENT_ID,
    client_secret: APALEO_DEMO_CLIENT_SECRET,
  }).toString();
  const ap1 = await apaleo(
    new Request("https://mock.travelkit.dev/apaleo/connect/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: apBody,
    }),
  );
  assert.equal(ap1.status, 200);
  const ap2 = await apaleo(
    new Request("https://mock.travelkit.dev/apaleo/connect/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: apBody,
    }),
  );
  assert.equal(ap2.status, 429);

  const awx = createAirwallexHandler({
    sessionStore: new InMemorySessionStore(),
    rateLimitPerMinute: 1,
    now: () => FIXED_NOW_MS,
  });
  const awxReq = () =>
    new Request("https://mock.travelkit.dev/airwallex/api/v1/authentication/login", {
      method: "POST",
      headers: { "x-client-id": AIRWALLEX_DEMO_CLIENT_ID, "x-api-key": AIRWALLEX_DEMO_API_KEY },
    });
  assert.equal((await awx(awxReq())).status, 201);
  assert.equal((await awx(awxReq())).status, 429);

  const era = createRailEuropeHandler({
    sessionStore: new InMemorySessionStore(),
    rateLimitPerMinute: 1,
    now: () => FIXED_NOW_MS,
  });
  const eraBody = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: ERA_DEMO_CLIENT_ID,
    client_secret: ERA_DEMO_CLIENT_SECRET,
  }).toString();
  const eraReq = () =>
    new Request("https://mock.travelkit.dev/rail-europe/oauth20/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: eraBody,
    });
  assert.equal((await era(eraReq())).status, 200);
  assert.equal((await era(eraReq())).status, 429);

  const abg = createAvisBudgetHandler({
    sessionStore: new InMemorySessionStore(),
    rateLimitPerMinute: 1,
    now: () => FIXED_NOW_MS,
  });
  const abgBody = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: ABG_DEMO_CLIENT_ID,
    client_secret: ABG_DEMO_CLIENT_SECRET,
  }).toString();
  const abgReq = () =>
    new Request("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: abgBody,
    });
  assert.equal((await abg(abgReq())).status, 200);
  assert.equal((await abg(abgReq())).status, 429);
});

test("Landing page includes security headers and no driftable API count; Expedia hero assets return 200 SVG with baseOrigin", async () => {
  const customOrigin = "http://127.0.0.1:4010";
  const unified = createUnifiedMockHandler({ baseOrigin: customOrigin, now: () => FIXED_NOW_MS });

  // 1. HTML landing page security headers & copy
  const htmlRes = await unified(
    new Request(`${customOrigin}/`, { headers: { Accept: "text/html" } }),
  );
  assert.equal(htmlRes.status, 200);
  assert.ok(htmlRes.headers.get("Content-Security-Policy"));
  assert.equal(htmlRes.headers.get("X-Frame-Options"), "DENY");
  assert.equal(htmlRes.headers.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  const html = await htmlRes.text();
  assert.match(html, /Browse Travel APIs/);
  assert.doesNotMatch(html, /Browse 131 Travel APIs/);

  // 2. Expedia hero image links use custom baseOrigin and return 200 SVG with sandbox CSP
  const eanAuth = await createEanAuthHeader(
    EXPEDIA_DEMO_API_KEY,
    EXPEDIA_DEMO_SHARED_SECRET,
    FIXED_TS_SEC,
  );
  const contentRes = await unified(
    new Request(`${customOrigin}/expedia-rapid/v3/properties/content?language=en-US&property_id=10001`, {
      headers: { Authorization: eanAuth, Accept: "application/json" },
    }),
  );
  assert.equal(contentRes.status, 200);
  const content = await contentRes.json();
  const href350 = content["10001"].images[0].links["350px"].href;
  assert.ok(href350.startsWith(`${customOrigin}/expedia-rapid/assets/properties/10001/`));

  const svgRes = await unified(new Request(href350));
  assert.equal(svgRes.status, 200);
  assert.match(svgRes.headers.get("Content-Type") ?? "", /^image\/svg\+xml/);
  assert.equal(svgRes.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  const svgText = await svgRes.text();
  assert.match(svgText, /^<svg /);

  const missingSvg = await unified(
    new Request(`${customOrigin}/expedia-rapid/assets/properties/999999/hero-350.svg`),
  );
  assert.equal(missingSvg.status, 404);
});

test("Adapter validation & scenario fixes: Avis secret check, GYG participants, Apaleo adults, timeout/500 scenarios, and malformed URI path decoding", async () => {
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // 1. Avis Budget verifies client_secret matches expected demo/derived secret
  const abgWrongSecret = await unified(
    new Request("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: ABG_DEMO_CLIENT_ID,
        client_secret: "tk_any_wrong_secret",
      }).toString(),
    }),
  );
  assert.equal(abgWrongSecret.status, 401);

  const abgCustomOk = await unified(
    new Request("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: "tk_ci_car",
        client_secret: "tk_ci_car_secret",
      }).toString(),
    }),
  );
  assert.equal(abgCustomOk.status, 200);

  // 2. GetYourGuide validates participants (finite int 1..50)
  for (const badPax of [0, -2, 1.5, 51, "2"]) {
    const res = await unified(
      new Request("https://mock.travelkit.dev/getyourguide/1/carts", {
        method: "POST",
        headers: { "X-Access-Token": GYG_DEMO_TOKEN, "Content-Type": "application/json" },
        body: JSON.stringify({ tour_id: 50001, start_time: "2027-06-15T10:00:00Z", participants: badPax }),
      }),
    );
    assert.equal(res.status, 400, `expected 400 for participants=${JSON.stringify(badPax)}`);
  }

  // 3. Apaleo validates adults query param
  const apTokRes = await unified(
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
  const { access_token: apTok } = await apTokRes.json();
  for (const badAdults of ["abc", "0", "-1", "2.5", "NaN"]) {
    const res = await unified(
      new Request(
        `https://mock.travelkit.dev/apaleo/booking/v1/offers?propertyId=MUC&arrival=2027-06-10&departure=2027-06-12&adults=${badAdults}`,
        { headers: { Authorization: `Bearer ${apTok}` } },
      ),
    );
    assert.equal(res.status, 400, `expected 400 for adults=${badAdults}`);
  }

  // 4. All 4 newly aligned adapters support timeout (504) and upstream-500 (500)
  const gygTo = await unified(
    new Request("https://mock.travelkit.dev/getyourguide/1/tours", {
      headers: {
        "X-Access-Token": GYG_DEMO_TOKEN,
        "X-TravelKit-Scenario": "timeout",
        "X-TravelKit-Latency": "0",
      },
    }),
  );
  assert.equal(gygTo.status, 504);

  const apTo = await unified(
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/offers?arrival=2027-06-10&departure=2027-06-12", {
      headers: {
        Authorization: `Bearer ${apTok}`,
        "X-TravelKit-Scenario": "timeout",
        "X-TravelKit-Latency": "0",
      },
    }),
  );
  assert.equal(apTo.status, 504);

  const awxTo = await unified(
    new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/test", {
      headers: {
        "X-TravelKit-Auth-Mode": "permissive",
        "X-TravelKit-Scenario": "timeout",
        "X-TravelKit-Latency": "0",
      },
    }),
  );
  assert.equal(awxTo.status, 504);

  const era500 = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/bookings/test", {
      headers: {
        "X-TravelKit-Auth-Mode": "permissive",
        "X-Point-Of-Sale": ERA_DEMO_POS,
        "X-TravelKit-Scenario": "upstream-500",
      },
    }),
  );
  assert.equal(era500.status, 500);

  const eraTo = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/bookings/test", {
      headers: {
        "X-TravelKit-Auth-Mode": "permissive",
        "X-Point-Of-Sale": ERA_DEMO_POS,
        "X-TravelKit-Scenario": "timeout",
        "X-TravelKit-Latency": "0",
      },
    }),
  );
  assert.equal(eraTo.status, 504);

  // 5. Malformed percent-encoding (%E0%A4%A) returns 400 instead of 500 across all 8 adapters
  const badPathChecks = [
    new Request("https://mock.travelkit.dev/expedia-rapid/v3/regions/%E0%A4%A?language=en-US", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/duffel/air/offers/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/bookings/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/getyourguide/1/bookings/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/reservations/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/rail-europe/bookings/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
    new Request("https://mock.travelkit.dev/avis-budget/cars/reservation/v2/%E0%A4%A", {
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
    }),
  ];
  for (const req of badPathChecks) {
    const res = await unified(req);
    assert.equal(res.status, 400, `expected 400 (not 500) on malformed URI for ${req.url}`);
  }
});

test("HEAD requests on /, /health, /index.json, /llms.txt, and /robots.txt return 200 with matching headers and empty body", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  const endpoints = [
    { path: "/", headers: {} },
    { path: "/", headers: { Accept: "text/html" } },
    { path: "/health", headers: {} },
    { path: "/index.json", headers: {} },
    { path: "/llms.txt", headers: {} },
    { path: "/robots.txt", headers: {} },
  ];

  for (const { path, headers } of endpoints) {
    const getRes = await unified(new Request(`https://mock.travelkit.dev${path}`, { method: "GET", headers }));
    const headRes = await unified(new Request(`https://mock.travelkit.dev${path}`, { method: "HEAD", headers }));

    assert.equal(getRes.status, 200);
    assert.equal(headRes.status, 200, `HEAD ${path} must return 200`);
    assert.equal(headRes.body, null, `HEAD ${path} must have null body`);
    assert.equal(await headRes.text(), "", `HEAD ${path} text must be empty`);
    assert.equal(
      headRes.headers.get("Content-Type"),
      getRes.headers.get("Content-Type"),
      `HEAD ${path} Content-Type must match GET`,
    );
    assert.equal(
      headRes.headers.get("Access-Control-Allow-Origin"),
      getRes.headers.get("Access-Control-Allow-Origin"),
    );
    if (headers.Accept === "text/html") {
      assert.equal(
        headRes.headers.get("Content-Security-Policy"),
        getRes.headers.get("Content-Security-Policy"),
      );
      assert.equal(headRes.headers.get("Vary"), "Accept, User-Agent");
      assert.equal(getRes.headers.get("X-Robots-Tag"), null);
    } else {
      assert.equal(getRes.headers.get("X-Robots-Tag"), "noindex, follow");
    }
  }

  const robotsText = await (
    await unified(new Request("https://mock.travelkit.dev/robots.txt"))
  ).text();
  assert.ok(robotsText.includes("User-agent: Googlebot\nAllow: /$\n"));
  assert.ok(robotsText.includes("Disallow: /"));

  const unauthRes = await unified(new Request("https://mock.travelkit.dev/apaleo"));
  assert.equal(unauthRes.status, 401);
  assert.equal(unauthRes.headers.get("X-Robots-Tag"), "noindex, follow");

  const endpointsRes = await unified(
    new Request("https://mock.travelkit.dev/booking-com/_endpoints"),
  );
  assert.equal(endpointsRes.status, 200);
  assert.equal(endpointsRes.headers.get("X-Robots-Tag"), "noindex, follow");
});

test("Unified handler logs safe structured JSON metadata on unexpected errors without leaking headers or query strings", async () => {
  const failingStore = {
    async get() {
      return null;
    },
    async set() {},
    async delete() {},
    async checkRateLimit() {
      throw new Error("simulated store failure");
    },
  };
  const unified = createUnifiedMockHandler({
    sessionStore: failingStore,
    now: () => FIXED_NOW_MS,
  });

  const logged = [];
  const originalError = console.error;
  console.error = (...args) => {
    logged.push(args.join(" "));
  };
  try {
    const res = await unified(
      new Request("https://mock.travelkit.dev/_webhooks/events?token=super_secret_query", {
        method: "GET",
        headers: {
          Authorization: "Bearer super_secret_header",
          "X-TravelKit-Session": "secret-session-id",
        },
      }),
    );
    assert.equal(res.status, 500);
    assert.equal((await res.json()).type, "internal_error");
  } finally {
    console.error = originalError;
  }

  assert.equal(logged.length, 1);
  assert.doesNotMatch(logged[0], /super_secret_header/);
  assert.doesNotMatch(logged[0], /super_secret_query/);
  assert.doesNotMatch(logged[0], /secret-session-id/);
  const parsed = JSON.parse(logged[0]);
  assert.deepEqual(parsed, {
    event: "mock_unhandled_error",
    source: "adapter",
    method: "GET",
    pathname: "/_webhooks/events",
    errorName: "Error",
    errorMessage: "simulated store failure",
  });
});
