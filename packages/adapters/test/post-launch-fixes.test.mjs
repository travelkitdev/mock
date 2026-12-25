import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_TIMEOUT_SCENARIO_DELAY_MS,
  InMemorySessionStore,
  KNOWN_SCENARIOS,
} from "@travelkit/mock-core";
import {
  ALL_PROVIDER_IDS,
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  DUFFEL_DEMO_TOKEN,
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  GYG_DEMO_TOKEN,
  createMockFetch,
  createUnifiedMockHandler,
  prefersHtml,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");

test("#11 HTML landing page has TravelKit SVG brand header, data-URI favicon + CSP, OG/Twitter images, BRAND.md tokens, split links, and cURL sample", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  const res = await unified(
    new Request("https://mock.travelkit.dev/", {
      headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
    }),
  );
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type") ?? "", /^text\/html/);

  const csp = res.headers.get("Content-Security-Policy") ?? "";
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'/);
  const scriptSrcDirective = csp
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith("script-src "));
  assert.ok(scriptSrcDirective, "CSP must declare script-src");
  assert.doesNotMatch(scriptSrcDirective, /'unsafe-inline'|'unsafe-eval'/);
  assert.match(csp, /img-src 'self' data:/);
  assert.match(csp, /style-src 'unsafe-inline'/);
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);

  const html = await res.text();
  // Official inline SVG mark & top brand navbar links
  assert.match(html, /M15 20h34v6H35v22h-6V26H15v-6z/);
  assert.match(html, /fill="#0f766e"/);
  assert.match(html, /fill="#5eead4"/);
  assert.match(html, /href="https:\/\/travelkit\.dev"/);
  assert.match(html, /href="https:\/\/travelkit\.dev\/mcp"/);
  assert.match(html, /href="https:\/\/travelkit\.dev\/apis"/);
  assert.match(html, /href="https:\/\/travelkit\.dev\/mock"/);
  assert.match(html, /href="https:\/\/travelkit\.dev\/status"/);
  assert.match(html, /href="https:\/\/github\.com\/travelkitdev\/mock"/);

  // SVG data-URI favicon + dedicated mock.travelkit.dev OG/Twitter PNG tags + defer /copy.js
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="data:image\/svg\+xml,/);
  assert.match(html, /<meta property="og:image" content="https:\/\/mock\.travelkit\.dev\/og\.png" \/>/);
  assert.match(html, /<meta property="og:image:width" content="1200" \/>/);
  assert.match(html, /<meta property="og:image:height" content="630" \/>/);
  assert.match(html, /<meta property="og:image:type" content="image\/png" \/>/);
  assert.match(html, /<meta property="og:image:alt" content="[^"]+" \/>/);
  assert.match(html, /<meta name="twitter:image" content="https:\/\/mock\.travelkit\.dev\/og\.png" \/>/);
  assert.match(html, /<meta name="twitter:image:alt" content="[^"]+" \/>/);
  assert.match(html, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(html, /<script src="\/copy\.js" defer><\/script>/);

  // Brand CSS tokens (#0b1220 dark bg, #5eead4 mint, #0f766e teal, #0f172a ink/card)
  assert.match(html, /--bg:\s*#0b1220/);
  assert.match(html, /--accent:\s*#5eead4/);
  assert.match(html, /--accent:\s*#0f766e/);
  assert.match(html, /--card:\s*#0f172a/);

  // No mid-domain break-all
  assert.doesNotMatch(html, /word-break:\s*break-all/);

  // Split provider links & crisp cURL quick start
  assert.match(html, />API reference<\/a>/);
  assert.match(html, /href="https:\/\/travelkit\.dev\/mock\?provider=duffel">Run sample →<\/a>/);
  assert.match(
    html,
    /curl -sS -X POST &quot;https:\/\/mock\.travelkit\.dev\/duffel\/air\/offer_requests&quot;/,
  );
});

test("#11 prefersHtml properly parses RFC 9110 Accept quality values (q=)", () => {
  const req = (accept) =>
    new Request("https://mock.travelkit.dev/", accept === null ? {} : { headers: { Accept: accept } });

  assert.equal(prefersHtml(req(null)), false);
  assert.equal(prefersHtml(req("*/*")), false);
  assert.equal(prefersHtml(req("application/json")), false);
  assert.equal(prefersHtml(req("text/html")), true);
  assert.equal(prefersHtml(req("text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")), true);
  // Quality weights override listing order!
  assert.equal(prefersHtml(req("text/html;q=0.5, application/json;q=0.9")), false);
  assert.equal(prefersHtml(req("application/json;q=0.5, text/html;q=0.9")), true);
  assert.equal(prefersHtml(req("application/json, text/html;q=0.9")), false);
  assert.equal(prefersHtml(req("text/html;q=0, */*;q=0.8")), false);
  assert.equal(prefersHtml(req("text/html;q=0.5, */*;q=0.9")), false);
  assert.equal(prefersHtml(req("text/html, */*")), true);
  assert.equal(prefersHtml(req("application/json, text/html")), false);
  assert.equal(prefersHtml(req("text/html, application/json")), true);
});

test("#19 unknown X-TravelKit-Scenario returns HTTP 400 invalid_scenario listing KNOWN_SCENARIOS across all adapters", async () => {
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  const requests = [
    new Request("https://mock.travelkit.dev/expedia-rapid/v3/regions?language=en-US", {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
    }),
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
      body: "{}",
    }),
    new Request("https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels", {
      method: "POST",
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
      body: "{}",
    }),
    new Request("https://mock.travelkit.dev/booking-com/3.3/accommodations/search", {
      method: "POST",
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
      body: "{}",
    }),
    new Request("https://mock.travelkit.dev/getyourguide/1/tours", {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
    }),
    new Request("https://mock.travelkit.dev/apaleo/booking/v1/offers", {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
    }),
    new Request("https://mock.travelkit.dev/airwallex/api/v1/issuing/cards/c1", {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
    }),
    new Request("https://mock.travelkit.dev/rail-europe/bookings/b1", {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
    }),
    new Request("https://mock.travelkit.dev/avis-budget/cars/locations/v2/keyword", {
      headers: { "X-TravelKit-Auth-Mode": "permissive", "X-TravelKit-Scenario": "banana" },
    }),
    new Request("https://mock.travelkit.dev/_webhooks/events", {
      headers: { "X-TravelKit-Scenario": "banana" },
    }),
  ];

  for (const req of requests) {
    const res = await unified(req);
    assert.equal(res.status, 400, `expected 400 invalid_scenario for ${req.url}`);
    const body = await res.json();
    assert.equal(body.type, "invalid_scenario");
    assert.deepEqual(body.validScenarios, [...KNOWN_SCENARIOS]);
    assert.match(body.message, /banana/);
  }
});

test("#19 X-TravelKit-Scenario: timeout applies default 3500ms delay unless X-TravelKit-Latency overrides it", async () => {
  const slept = [];
  const unified = createUnifiedMockHandler({
    now: () => FIXED_NOW_MS,
    sleep: async (ms) => {
      slept.push(ms);
    },
  });

  // 1. Default timeout scenario (no X-TravelKit-Latency) sleeps 3500ms before 504
  const r1 = await unified(
    new Request("https://mock.travelkit.dev/duffel/air/offers/off_1", {
      headers: {
        Authorization: `Bearer ${DUFFEL_DEMO_TOKEN}`,
        "Duffel-Version": "v2",
        "X-TravelKit-Scenario": "timeout",
      },
    }),
  );
  assert.equal(r1.status, 504);
  assert.deepEqual(slept, [DEFAULT_TIMEOUT_SCENARIO_DELAY_MS]);

  // 2. Explicit X-TravelKit-Latency: 0 skips sleeping completely
  slept.length = 0;
  const r2 = await unified(
    new Request("https://mock.travelkit.dev/expedia-rapid/v3/regions?language=en-US", {
      headers: {
        "X-TravelKit-Auth-Mode": "permissive",
        "X-TravelKit-Scenario": "timeout",
        "X-TravelKit-Latency": "0",
      },
    }),
  );
  assert.equal(r2.status, 504);
  assert.deepEqual(slept, []);

  // 3. Explicit X-TravelKit-Latency: 75 sleeps 75ms once (no double-sleep)
  slept.length = 0;
  const r3 = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/accommodations/search", {
      method: "POST",
      headers: {
        "X-TravelKit-Auth-Mode": "permissive",
        "X-TravelKit-Scenario": "timeout",
        "X-TravelKit-Latency": "75",
      },
      body: "{}",
    }),
  );
  assert.equal(r3.status, 504);
  assert.deepEqual(slept, [75]);
});

test("#19 wrong HTTP method on known routes returns 405 Method Not Allowed with Allow header", async () => {
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  const cases = [
    { method: "POST", url: "https://mock.travelkit.dev/", expectAllow: /GET/ },
    { method: "DELETE", url: "https://mock.travelkit.dev/health", expectAllow: /GET/ },
    { method: "POST", url: "https://mock.travelkit.dev/openapi.json", expectAllow: /GET/ },
    { method: "POST", url: "https://mock.travelkit.dev/duffel/_endpoints", expectAllow: /GET/ },
    { method: "POST", url: "https://mock.travelkit.dev/_webhooks/events", expectAllow: /GET/ },
    { method: "GET", url: "https://mock.travelkit.dev/_webhooks/preview", expectAllow: /POST/ },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/duffel/air/offer_requests",
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
      expectAllow: /POST/,
    },
    {
      method: "POST",
      url: "https://mock.travelkit.dev/expedia-rapid/v3/properties/availability",
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
      expectAllow: /GET/,
    },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/hotelbeds/hotel-api/1.0/hotels",
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
      expectAllow: /POST/,
    },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/booking-com/3.3/accommodations/search",
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
      expectAllow: /POST/,
    },
    {
      method: "POST",
      url: "https://mock.travelkit.dev/getyourguide/1/tours",
      headers: { "X-TravelKit-Auth-Mode": "permissive" },
      expectAllow: /GET/,
    },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/apaleo/connect/token",
      expectAllow: /POST/,
    },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/airwallex/api/v1/authentication/login",
      expectAllow: /POST/,
    },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/rail-europe/oauth20/token",
      expectAllow: /POST/,
    },
    {
      method: "GET",
      url: "https://mock.travelkit.dev/avis-budget/oauth/token/v2",
      expectAllow: /POST/,
    },
  ];

  for (const c of cases) {
    const res = await unified(new Request(c.url, { method: c.method, headers: c.headers }));
    assert.equal(res.status, 405, `expected 405 for ${c.method} ${c.url}, got ${res.status}`);
    const allow = res.headers.get("Allow") ?? "";
    assert.match(allow, c.expectAllow, `Allow header for ${c.method} ${c.url} was '${allow}'`);
  }
});

test("#19 GetYourGuide invalid token returns 401 UNAUTHORIZED and Rail Europe checks Authorization (401) before X-Point-Of-Sale (400)", async () => {
  const unified = createUnifiedMockHandler({ now: () => FIXED_NOW_MS });

  // 1. GetYourGuide invalid non-tk_* token -> 401 with UNAUTHORIZED and auth hint
  const gygBad = await unified(
    new Request("https://mock.travelkit.dev/getyourguide/1/tours", {
      headers: { "X-Access-Token": "real_prod_gyg_token_12345" },
    }),
  );
  assert.equal(gygBad.status, 401);
  assert.equal(gygBad.headers.get("X-TravelKit-Auth-Hint"), "non-demo-token-blocked");
  const gygBody = await gygBad.json();
  assert.equal(gygBody.errors[0].errorCode, "UNAUTHORIZED");

  // Valid demo token still works
  const gygOk = await unified(
    new Request("https://mock.travelkit.dev/getyourguide/1/tours", {
      headers: { "X-Access-Token": GYG_DEMO_TOKEN },
    }),
  );
  assert.equal(gygOk.status, 200);

  // 2. Rail Europe unauthenticated request without headers -> 401 (NOT 400!)
  const eraNoAuth = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/offers/point-to-point/searches", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(eraNoAuth.status, 401);
  assert.equal(eraNoAuth.headers.get("X-TravelKit-Auth-Hint"), "missing-bearer-token");
  assert.equal((await eraNoAuth.json()).code, "unauthorized");

  // 3. Rail Europe with valid Bearer token but missing X-Point-Of-Sale -> 400
  const tokRes = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/oauth20/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: ERA_DEMO_CLIENT_ID,
        client_secret: ERA_DEMO_CLIENT_SECRET,
      }).toString(),
    }),
  );
  const { access_token } = await tokRes.json();

  const eraNoPos = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/offers/point-to-point/searches", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access_token}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
  );
  assert.equal(eraNoPos.status, 400);
  assert.equal(eraNoPos.headers.get("X-TravelKit-Auth-Hint"), "missing-point-of-sale");
  assert.equal((await eraNoPos.json()).code, "invalid_input");

  // With both Authorization and X-Point-Of-Sale -> 200
  const eraOk = await unified(
    new Request("https://mock.travelkit.dev/rail-europe/offers/point-to-point/searches", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${access_token}`,
        "X-Point-Of-Sale": ERA_DEMO_POS,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        legs: [{ origin: { code: "FR:paris" }, destination: { code: "GB:london" }, departure: "2027-06-15T09:00:00" }],
      }),
    }),
  );
  assert.equal(eraOk.status, 200);
});

test("#20 Enriched manifest, OpenAPI 3.1.0 (/openapi.json), and unauthenticated /{provider}/_endpoints discovery", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  // 1. Enriched catalog index
  const idxRes = await unified(new Request("https://mock.travelkit.dev/index.json"));
  assert.equal(idxRes.status, 200);
  const idx = await idxRes.json();
  assert.equal(idx.openapiUrl, "https://mock.travelkit.dev/openapi.json");
  assert.deepEqual(idx.session, {
    header: "X-TravelKit-Session",
    ttlSeconds: 1800,
    isolation: "per-session",
  });
  assert.deepEqual(idx.rateLimits, {
    perSessionPerMinute: 120,
    perIpPerMinute: 300,
    maxSessionsPerIpPerMinute: 20,
  });
  assert.deepEqual(idx.controlHeaders, [
    "X-TravelKit-Session",
    "X-TravelKit-Seed",
    "X-TravelKit-Scenario",
    "X-TravelKit-Latency",
    "X-TravelKit-Auth-Mode",
  ]);
  assert.deepEqual(idx.validScenarios, [...KNOWN_SCENARIOS]);
  assert.equal(idx.providers.length, 13);

  for (const p of idx.providers) {
    assert.ok(p.docsUrl.startsWith("https://travelkit.dev/apis/"));
    assert.equal(p.playgroundUrl, `https://travelkit.dev/mock?provider=${p.id}`);
    assert.equal(p.endpointsUrl, `https://mock.travelkit.dev/${p.id}/_endpoints`);
    assert.ok(typeof p.authScheme === "string" && p.authScheme.length > 0);
    assert.ok(typeof p.demoAuthHint === "string" && p.demoAuthHint.length > 0);
    assert.ok(Array.isArray(p.supportedOperations) && p.supportedOperations.length >= 5);
  }

  // 2. OpenAPI 3.1.0 document (GET and HEAD)
  const oaRes = await unified(new Request("https://mock.travelkit.dev/openapi.json"));
  assert.equal(oaRes.status, 200);
  const oa = await oaRes.json();
  assert.equal(oa.openapi, "3.1.0");
  assert.equal(oa.servers[0].url, "https://mock.travelkit.dev");
  assert.ok(oa.components.securitySchemes.ExpediaEanSignature);
  assert.ok(oa.components.securitySchemes.DuffelBearer);
  assert.ok(oa.components.parameters.XTravelKitScenario);
  assert.deepEqual(oa.components.parameters.XTravelKitScenario.schema.enum, [...KNOWN_SCENARIOS]);

  // Every provider has paths in OpenAPI and every {param} placeholder has a path parameter
  for (const id of ALL_PROVIDER_IDS) {
    const providerPaths = Object.keys(oa.paths).filter((p) => p.startsWith(`/${id}/`));
    assert.ok(providerPaths.length >= 5, `expected paths for ${id} in OpenAPI`);
    for (const p of providerPaths) {
      const pathPlaceholders = [...p.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
      for (const op of Object.values(oa.paths[p])) {
        const declaredPathParams = (op.parameters ?? [])
          .filter((param) => param.in === "path")
          .map((param) => param.name);
        for (const ph of pathPlaceholders) {
          assert.ok(
            declaredPathParams.includes(ph),
            `OpenAPI path ${p} missing path parameter definition for {${ph}}`,
          );
        }
      }
    }
  }

  const oaHead = await unified(
    new Request("https://mock.travelkit.dev/openapi.json", { method: "HEAD" }),
  );
  assert.equal(oaHead.status, 200);
  assert.equal(await oaHead.text(), "");

  // 3. Unauthenticated GET /{provider}/_endpoints for all 9 providers + createMockFetch
  for (const id of ALL_PROVIDER_IDS) {
    const epRes = await unified(new Request(`https://mock.travelkit.dev/${id}/_endpoints`));
    assert.equal(epRes.status, 200, `expected 200 on /${id}/_endpoints without auth`);
    const ep = await epRes.json();
    assert.equal(ep.provider, id);
    assert.ok(ep.providerVersion);
    assert.ok(ep.auth.scheme);
    assert.ok(ep.auth.demoCredentials);
    assert.ok(Array.isArray(ep.endpoints) && ep.endpoints.length >= 5);
    assert.deepEqual(ep.validScenarios, [...KNOWN_SCENARIOS]);
    assert.ok(Array.isArray(ep.coverageAndLimitations) && ep.coverageAndLimitations.length >= 1);
  }

  const duffelFetch = createMockFetch("duffel", { now: () => FIXED_NOW_MS });
  const mockFetchEp = await duffelFetch("https://mock.travelkit.dev/duffel/_endpoints");
  assert.equal(mockFetchEp.status, 200);
  assert.equal((await mockFetchEp.json()).provider, "duffel");
});

test("#20 Booking.com supports v3.3 & /demand/v3.3 routes and validates booker & guests.number_of_rooms", async () => {
  const unified = createUnifiedMockHandler({
    sessionStore: new InMemorySessionStore(),
    now: () => FIXED_NOW_MS,
  });
  const headers = {
    Authorization: `Bearer ${BOOKING_DEMO_TOKEN}`,
    "X-Affiliate-Id": BOOKING_DEMO_AFFILIATE_ID,
    "Content-Type": "application/json",
    "X-TravelKit-Seed": "42",
  };

  // Invalid booker.country -> 400
  const badCountry = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/accommodations/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        booker: { country: "ZZ", platform: "desktop" },
      }),
    }),
  );
  assert.equal(badCountry.status, 400);
  assert.equal((await badCountry.json()).error.code, "invalid_booker");

  // Invalid booker.platform -> 400
  const badPlatform = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/accommodations/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        booker: { country: "nl", platform: "smartwatch" },
      }),
    }),
  );
  assert.equal(badPlatform.status, 400);
  assert.equal((await badPlatform.json()).error.code, "invalid_booker");

  // Invalid guests.number_of_rooms -> 400
  const badRooms = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/accommodations/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        guests: { number_of_adults: 2, number_of_rooms: 0 },
      }),
    }),
  );
  assert.equal(badRooms.status, 400);
  assert.equal((await badRooms.json()).error.code, "invalid_guests");

  // Valid v3.3 search with 1 room vs 2 rooms scales total price and echoes room count
  const s1Res = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/accommodations/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        currency: "EUR",
        accommodations: [10001],
        booker: { country: "nl", platform: "desktop" },
        guests: { number_of_adults: 2, number_of_rooms: 1 },
      }),
    }),
  );
  assert.equal(s1Res.status, 200);
  assert.equal(s1Res.headers.get("X-TravelKit-Provider-Version"), "v3.3");
  const s1 = await s1Res.json();
  assert.equal(s1.data[0].products[0].number_of_rooms, 1);
  assert.deepEqual(s1.data[0].booker, { country: "nl", platform: "desktop" });

  const s2Res = await unified(
    new Request("https://mock.travelkit.dev/demand/v3.3/accommodations/search", {
      method: "POST",
      headers,
      body: JSON.stringify({
        checkin: "2027-06-10",
        checkout: "2027-06-12",
        currency: "EUR",
        accommodations: [10001],
        booker: { country: "tr", platform: "ios" },
        guests: { number_of_adults: 2, number_of_rooms: 2 },
      }),
    }),
  );
  assert.equal(s2Res.status, 200);
  assert.equal(s2Res.headers.get("X-TravelKit-Provider-Version"), "v3.3");
  const s2 = await s2Res.json();
  assert.equal(s2.data[0].products[0].number_of_rooms, 2);
  assert.equal(
    Math.round(s2.data[0].products[0].price.total * 100),
    Math.round(s1.data[0].products[0].price.total * 100) * 2,
  );

  // Full preview -> create -> details -> cancel on /3.3/*
  const blockId = s2.data[0].products[0].id;
  const prevRes = await unified(
    new Request("https://mock.travelkit.dev/3.3/orders/preview", {
      method: "POST",
      headers,
      body: JSON.stringify({ accommodation: 10001, products: [{ id: blockId }] }),
    }),
  );
  assert.equal(prevRes.status, 200);
  const prevBody = await prevRes.json();
  assert.equal(prevBody.data.number_of_rooms, 2);

  const createRes = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/orders/create", {
      method: "POST",
      headers,
      body: JSON.stringify({
        order_token: prevBody.data.order_token,
        booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      }),
    }),
  );
  assert.equal(createRes.status, 201);
  const ord = (await createRes.json()).data;
  assert.equal(ord.number_of_rooms, 2);

  const cancelRes = await unified(
    new Request("https://mock.travelkit.dev/booking-com/3.3/orders/cancel", {
      method: "POST",
      headers,
      body: JSON.stringify({ order: ord.order_id }),
    }),
  );
  assert.equal(cancelRes.status, 200);
  assert.equal((await cancelRes.json()).data.status, "cancelled");
});
