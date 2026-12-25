import assert from "node:assert/strict";
import test from "node:test";
import {
  ALL_PROVIDER_IDS,
  buildOpenApiDocument,
  buildProviderCatalogIndex,
  buildProviderEndpointsDoc,
  createUnifiedMockHandler,
} from "../dist/index.js";

const FIXED_NOW_MS = Date.parse("2027-01-15T12:00:00Z");

function resolveSchema(doc, schema) {
  let current = schema;
  const seen = new Set();
  while (current && typeof current === "object" && typeof current.$ref === "string") {
    assert.ok(!seen.has(current.$ref), `Circular $ref detected: ${current.$ref}`);
    seen.add(current.$ref);
    const prefix = "#/components/schemas/";
    assert.ok(current.$ref.startsWith(prefix), `Unexpected schema $ref: ${current.$ref}`);
    const key = current.$ref.slice(prefix.length);
    current = doc.components?.schemas?.[key];
    assert.ok(current, `Unresolved schema $ref: #/components/schemas/${key}`);
  }
  return current;
}

function collectAllRefs(value, out = []) {
  if (!value || typeof value !== "object") return out;
  if (Array.isArray(value)) {
    for (const item of value) collectAllRefs(item, out);
    return out;
  }
  if (typeof value.$ref === "string") {
    out.push(value.$ref);
  }
  for (const v of Object.values(value)) {
    collectAllRefs(v, out);
  }
  return out;
}

function isBareObjectSchema(schema) {
  if (!schema || typeof schema !== "object") return true;
  if (schema.type !== "object") return false;
  const hasProps = schema.properties && Object.keys(schema.properties).length > 0;
  const hasTypedAdditional =
    schema.additionalProperties && typeof schema.additionalProperties === "object";
  return !hasProps && !hasTypedAdditional;
}

test("OpenAPI 3.1.0 resolves every $ref, defines rich requestBody and response schemas, and has zero bare object schemas", () => {
  const oa = buildOpenApiDocument("https://mock.travelkit.dev");
  assert.equal(oa.openapi, "3.1.0");
  assert.ok(oa.components?.schemas, "components.schemas must exist");

  // Required shared schemas
  for (const sharedName of [
    "ErrorResponse",
    "PlatformIndex",
    "OpenApiDocument",
    "HealthStatus",
    "ProviderEndpointsDoc",
    "WebhookEventsResponse",
    "WebhookPreviewRequest",
    "WebhookPreviewResponse",
  ]) {
    const schema = oa.components.schemas[sharedName];
    assert.ok(schema, `Missing shared component schema '${sharedName}'`);
    assert.equal(isBareObjectSchema(schema), false, `Shared schema '${sharedName}' must not be bare object`);
  }

  // Every $ref across the entire document resolves cleanly
  const allRefs = collectAllRefs(oa);
  assert.ok(allRefs.length > 100, `Expected >100 $ref pointers, got ${allRefs.length}`);
  for (const ref of allRefs) {
    if (ref.startsWith("#/components/schemas/")) {
      const name = ref.slice("#/components/schemas/".length);
      assert.ok(oa.components.schemas[name], `Unresolved schema $ref '${ref}'`);
    } else if (ref.startsWith("#/components/parameters/")) {
      const name = ref.slice("#/components/parameters/".length);
      assert.ok(oa.components.parameters[name], `Unresolved parameter $ref '${ref}'`);
    } else {
      assert.fail(`Unexpected $ref target '${ref}'`);
    }
  }

  let jsonRequestBodiesChecked = 0;
  let formRequestBodiesChecked = 0;
  let successResponsesChecked = 0;

  for (const [routePath, pathItem] of Object.entries(oa.paths)) {
    for (const [method, op] of Object.entries(pathItem)) {
      const label = `${method.toUpperCase()} ${routePath}`;

      // Every POST/PUT operation with a JSON or form requestBody resolves to a schema with non-empty properties
      if ((method === "post" || method === "put") && op.requestBody?.content) {
        const jsonMedia = op.requestBody.content["application/json"];
        if (jsonMedia) {
          assert.ok(
            typeof jsonMedia.schema?.$ref === "string",
            `${label} JSON requestBody should reference components.schemas`,
          );
          const resolved = resolveSchema(oa, jsonMedia.schema);
          assert.equal(resolved.type, "object", `${label} requestBody must resolve to object`);
          assert.ok(
            resolved.properties && Object.keys(resolved.properties).length > 0,
            `${label} JSON requestBody schema must have non-empty properties`,
          );
          assert.ok(resolved.example !== undefined, `${label} JSON requestBody schema should include example`);
          jsonRequestBodiesChecked += 1;
        }

        const formMedia = op.requestBody.content["application/x-www-form-urlencoded"];
        if (formMedia) {
          const resolved = resolveSchema(oa, formMedia.schema);
          assert.ok(
            resolved.properties && Object.keys(resolved.properties).length > 0,
            `${label} form requestBody schema must have non-empty properties`,
          );
          formRequestBodiesChecked += 1;
        }
      }

      // Every 2xx JSON response resolves to a structured schema (never bare { type: "object" })
      for (const [statusStr, resp] of Object.entries(op.responses ?? {})) {
        const status = Number(statusStr);
        if (status === 204) continue;

        const jsonResp = resp?.content?.["application/json"];
        assert.ok(jsonResp?.schema, `${label} HTTP ${statusStr} must define application/json schema`);

        if (status >= 200 && status < 300) {
          assert.ok(
            typeof jsonResp.schema.$ref === "string",
            `${label} HTTP ${statusStr} success response should use $ref into components.schemas`,
          );
          const resolved = resolveSchema(oa, jsonResp.schema);
          assert.equal(
            isBareObjectSchema(resolved),
            false,
            `${label} HTTP ${statusStr} success schema must not be bare { type: "object" }`,
          );
          successResponsesChecked += 1;
        } else if (status >= 400) {
          assert.equal(
            jsonResp.schema.$ref,
            "#/components/schemas/ErrorResponse",
            `${label} HTTP ${statusStr} error response must reference ErrorResponse`,
          );
        }
      }
    }
  }

  assert.ok(jsonRequestBodiesChecked >= 30, `Expected >=30 JSON requestBody ops, got ${jsonRequestBodiesChecked}`);
  assert.equal(formRequestBodiesChecked, 5, "Expected all 5 OAuth2 token endpoints to declare form-urlencoded bodies");
  assert.ok(successResponsesChecked >= 60, `Expected >=60 success responses checked, got ${successResponsesChecked}`);
});

test("Booking.com OpenAPI contract & discovery metadata normalize v3.3 primary ahead of v3.1 legacy aliases", () => {
  const oa = buildOpenApiDocument("https://mock.travelkit.dev");

  // Inspect /booking-com/3.3/accommodations/search (and /3.1)
  for (const version of ["3.3", "3.1"]) {
    const op = oa.paths[`/booking-com/${version}/accommodations/search`]?.post;
    assert.ok(op, `Missing POST /booking-com/${version}/accommodations/search`);
    const schema = resolveSchema(oa, op.requestBody.content["application/json"].schema);
    assert.deepEqual(schema.required, ["checkin", "checkout"]);
    assert.equal(schema.properties.checkin.format, "date");
    assert.equal(schema.properties.checkout.format, "date");
    assert.equal(schema.properties.accommodations.type, "array");
    assert.equal(schema.properties.accommodations.items.type, "integer");
    assert.equal(schema.properties.city.type, "integer");
    assert.equal(schema.properties.currency.type, "string");
    assert.equal(schema.properties.currency.minLength, 3);
    assert.equal(schema.properties.currency.maxLength, 3);

    // booker.{country, platform}
    assert.equal(schema.properties.booker.type, "object");
    assert.equal(schema.properties.booker.properties.country.type, "string");
    assert.equal(schema.properties.booker.properties.country.minLength, 2);
    assert.equal(schema.properties.booker.properties.country.maxLength, 2);
    assert.deepEqual(schema.properties.booker.properties.platform.enum, [
      "desktop",
      "mobile",
      "tablet",
      "android",
      "ios",
    ]);

    // guests.{number_of_adults, number_of_rooms, children}
    assert.equal(schema.properties.guests.type, "object");
    assert.equal(schema.properties.guests.properties.number_of_adults.type, "integer");
    assert.equal(schema.properties.guests.properties.number_of_adults.minimum, 1);
    assert.equal(schema.properties.guests.properties.number_of_adults.maximum, 30);
    assert.equal(schema.properties.guests.properties.number_of_rooms.type, "integer");
    assert.equal(schema.properties.guests.properties.number_of_rooms.minimum, 1);
    assert.equal(schema.properties.guests.properties.number_of_rooms.maximum, 30);
    assert.equal(schema.properties.guests.properties.children.type, "array");
  }

  // Provider discovery ordering: v3.3 / v3.1 version label & /3.3/* listed before /3.1/*
  const idx = buildProviderCatalogIndex("https://mock.travelkit.dev");
  const bkCatalog = idx.providers.find((p) => p.id === "booking-com");
  assert.equal(bkCatalog?.providerVersion, "v3.3 / v3.1");

  const bkDoc = buildProviderEndpointsDoc("booking-com", "https://mock.travelkit.dev");
  assert.equal(bkDoc.providerVersion, "v3.3 / v3.1");
  const paths = bkDoc.endpoints.map((e) => e.path);
  const first33 = paths.findIndex((p) => p.startsWith("/3.3/"));
  const last33 = paths.findLastIndex((p) => p.startsWith("/3.3/"));
  const first31 = paths.findIndex((p) => p.startsWith("/3.1/"));
  assert.equal(first33, 0, "Booking.com endpoints must start with /3.3/*");
  assert.ok(last33 < first31, "All /3.3/* endpoints must appear before /3.1/* legacy aliases");
});

test("OpenAPI 3.1.0 documents query and header parameters across providers", () => {
  const oa = buildOpenApiDocument("https://mock.travelkit.dev");
  const paramNames = (pathKey, method, loc) =>
    (oa.paths[pathKey]?.[method]?.parameters ?? [])
      .filter((p) => p.in === loc)
      .map((p) => p.name);

  // Expedia availability query + Customer-Ip header
  const expAvailQ = paramNames("/expedia-rapid/v3/properties/availability", "get", "query");
  for (const name of [
    "checkin",
    "checkout",
    "currency",
    "country_code",
    "language",
    "occupancy",
    "property_id",
    "sales_channel",
    "sales_environment",
  ]) {
    assert.ok(expAvailQ.includes(name), `Expedia availability missing query param '${name}'`);
  }
  assert.ok(
    paramNames("/expedia-rapid/v3/properties/availability", "get", "header").includes("Customer-Ip"),
  );
  assert.ok(paramNames("/expedia-rapid/v3/regions", "get", "query").includes("ancestor_id"));
  assert.ok(paramNames("/expedia-rapid/v3/properties/content", "get", "query").includes("token"));

  // Hotelbeds DELETE cancellationFlag=CANCELLATION
  const hbDelParams = oa.paths["/hotelbeds/hotel-api/1.0/bookings/{reference}"].delete.parameters;
  const cancelFlag = hbDelParams.find((p) => p.in === "query" && p.name === "cancellationFlag");
  assert.ok(cancelFlag?.required);
  assert.deepEqual(cancelFlag.schema.enum, ["CANCELLATION"]);

  // GetYourGuide q & date
  assert.ok(paramNames("/getyourguide/1/tours", "get", "query").includes("q"));
  assert.ok(paramNames("/getyourguide/1/tours/{tour_id}/availability", "get", "query").includes("date"));

  // Apaleo offers query params
  for (const name of ["propertyId", "arrival", "departure", "adults"]) {
    assert.ok(paramNames("/apaleo/booking/v1/offers", "get", "query").includes(name));
  }

  // Airwallex login headers
  const awxLoginH = paramNames("/airwallex/api/v1/authentication/login", "post", "header");
  assert.ok(awxLoginH.includes("x-client-id"));
  assert.ok(awxLoginH.includes("x-api-key"));

  // Avis Budget locations & vehicles query params
  for (const name of ["keyword", "brand", "country_code"]) {
    assert.ok(paramNames("/avis-budget/cars/locations/v2/keyword", "get", "query").includes(name));
  }
  for (const name of [
    "pickup_location",
    "dropoff_location",
    "pickup_date",
    "dropoff_date",
    "brand",
    "vehicle_class_code",
    "currency",
  ]) {
    assert.ok(paramNames("/avis-budget/cars/catalog/v2/vehicles", "get", "query").includes(name));
  }
});

test("GET/HEAD /og.png serves a valid 1200x630 PNG with caching and security headers", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  const getRes = await unified(new Request("https://mock.travelkit.dev/og.png"));
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("Content-Type"), "image/png");
  assert.equal(getRes.headers.get("Cache-Control"), "public, max-age=86400");
  assert.equal(getRes.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(getRes.headers.get("Access-Control-Allow-Origin"), "*");

  const bytes = new Uint8Array(await getRes.arrayBuffer());
  assert.ok(bytes.byteLength > 1000, "PNG image must have non-trivial byte length");
  assert.deepEqual(Array.from(bytes.slice(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  // Verify PNG IHDR dimensions (big-endian uint32 at bytes 16..23) === 1200x630
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(16, false), 1200);
  assert.equal(view.getUint32(20, false), 630);

  const headRes = await unified(new Request("https://mock.travelkit.dev/og.png", { method: "HEAD" }));
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get("Content-Type"), "image/png");
  assert.equal(headRes.headers.get("Cache-Control"), "public, max-age=86400");
  assert.equal(headRes.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(headRes.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(headRes.body, null);
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  const postRes = await unified(new Request("https://mock.travelkit.dev/og.png", { method: "POST" }));
  assert.equal(postRes.status, 405);
  assert.match(postRes.headers.get("Allow") ?? "", /GET/);
});

test("GET/HEAD /copy.js and GET / HTML landing page wire one-click copy buttons under strict CSP", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  // 1. GET /copy.js
  const jsRes = await unified(new Request("https://mock.travelkit.dev/copy.js"));
  assert.equal(jsRes.status, 200);
  assert.equal(jsRes.headers.get("Content-Type"), "text/javascript; charset=utf-8");
  assert.equal(jsRes.headers.get("Cache-Control"), "public, max-age=3600");
  assert.equal(jsRes.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(jsRes.headers.get("Access-Control-Allow-Origin"), "*");

  const script = await jsRes.text();
  assert.match(script, /\[data-copy\],\s*\[data-copy-code\]/);
  assert.match(script, /navigator\.clipboard\.writeText/);
  assert.match(script, /execCommand\("copy"\)/);
  assert.match(script, /is-copied/);
  assert.match(script, /1800/);
  assert.doesNotMatch(script, /\beval\s*\(|new Function\s*\(/);

  // 2. HEAD /copy.js and POST /copy.js (405)
  const headJs = await unified(new Request("https://mock.travelkit.dev/copy.js", { method: "HEAD" }));
  assert.equal(headJs.status, 200);
  assert.equal(headJs.headers.get("Content-Type"), "text/javascript; charset=utf-8");
  assert.equal(await headJs.text(), "");

  const postJs = await unified(new Request("https://mock.travelkit.dev/copy.js", { method: "POST" }));
  assert.equal(postJs.status, 405);

  // 3. Landing page HTML: strict CSP, OG image, /copy.js, data-copy + data-copy-code buttons
  const htmlRes = await unified(
    new Request("https://mock.travelkit.dev/", { headers: { Accept: "text/html" } }),
  );
  assert.equal(htmlRes.status, 200);
  const csp = htmlRes.headers.get("Content-Security-Policy") ?? "";
  assert.match(csp, /script-src 'self'/);
  const scriptDirective = csp
    .split(";")
    .map((s) => s.trim())
    .find((s) => s.startsWith("script-src "));
  assert.equal(scriptDirective, "script-src 'self'");

  const html = await htmlRes.text();
  assert.match(html, /<script src="\/copy\.js" defer><\/script>/);
  assert.match(html, /https:\/\/mock\.travelkit\.dev\/og\.png/);
  assert.match(html, /aria-live="polite"/);
  assert.doesNotMatch(html, /\sonclick=/i);

  // Base origin copy button + all 9 provider card base URL copy buttons
  assert.match(html, /data-copy="https:\/\/mock\.travelkit\.dev"/);
  for (const id of ALL_PROVIDER_IDS) {
    assert.ok(
      html.includes(`data-copy="https://mock.travelkit.dev/${id}"`),
      `Landing HTML missing copy button for provider '${id}'`,
    );
  }

  // Both code blocks (Quick Start cURL + Offline CLI) wrapped in .code-wrap with data-copy-code
  const codeCopyMatches = html.match(/data-copy-code/g) ?? [];
  assert.equal(codeCopyMatches.length, 2);
});

test("GET / serves HTML with OG metadata to social preview bots even with Accept: */* or no Accept", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  for (const [ua, accept] of [
    ["LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", "*/*"],
    ["LinkedInBot/1.0 (compatible; Mozilla/5.0; Apache-HttpClient +http://www.linkedin.com)", null],
    ["Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)", "*/*"],
    ["Twitterbot/1.0", null],
  ]) {
    const headers = { "User-Agent": ua };
    if (accept !== null) headers.Accept = accept;
    const res = await unified(new Request("https://mock.travelkit.dev/", { headers }));
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("Content-Type")?.includes("text/html"), `Expected HTML for ${ua}`);
    assert.equal(res.headers.get("Vary"), "Accept, User-Agent");
    const html = await res.text();
    assert.match(html, /property="og:image" content="https:\/\/mock\.travelkit\.dev\/og\.png"/);
  }

  // Explicit application/json still wins even for a social bot UA, and curl (*/*) still gets JSON.
  const botJson = await unified(
    new Request("https://mock.travelkit.dev/", {
      headers: { Accept: "application/json", "User-Agent": "LinkedInBot/1.0" },
    }),
  );
  assert.ok(botJson.headers.get("Content-Type")?.includes("application/json"));

  const curlWildcard = await unified(
    new Request("https://mock.travelkit.dev/", {
      headers: { Accept: "*/*", "User-Agent": "curl/8.7.1" },
    }),
  );
  assert.ok(curlWildcard.headers.get("Content-Type")?.includes("application/json"));
});

test("GET/HEAD /favicon.ico and /favicon.svg serve TravelKit brand favicons and reject POST", async () => {
  const unified = createUnifiedMockHandler({
    baseOrigin: "https://mock.travelkit.dev",
    now: () => FIXED_NOW_MS,
  });

  const icoRes = await unified(new Request("https://mock.travelkit.dev/favicon.ico"));
  assert.equal(icoRes.status, 200);
  assert.equal(icoRes.headers.get("Content-Type"), "image/x-icon");
  assert.equal(icoRes.headers.get("Cache-Control"), "public, max-age=86400");
  assert.equal(icoRes.headers.get("X-Content-Type-Options"), "nosniff");
  const icoBytes = new Uint8Array(await icoRes.arrayBuffer());
  assert.ok(icoBytes.byteLength > 1000);
  assert.deepEqual(Array.from(icoBytes.slice(0, 4)), [0x00, 0x00, 0x01, 0x00]);

  const icoHead = await unified(new Request("https://mock.travelkit.dev/favicon.ico", { method: "HEAD" }));
  assert.equal(icoHead.status, 200);
  assert.equal(icoHead.body, null);

  const icoPost = await unified(new Request("https://mock.travelkit.dev/favicon.ico", { method: "POST" }));
  assert.equal(icoPost.status, 405);

  const svgRes = await unified(new Request("https://mock.travelkit.dev/favicon.svg"));
  assert.equal(svgRes.status, 200);
  assert.equal(svgRes.headers.get("Content-Type"), "image/svg+xml; charset=utf-8");
  const svgText = await svgRes.text();
  assert.ok(svgText.includes("#0f766e"));
});
