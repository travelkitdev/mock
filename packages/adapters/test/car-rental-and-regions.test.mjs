import assert from "node:assert/strict";
import test from "node:test";
import {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  createEanAuthHeader,
  createMockFetch,
  createUnifiedMockHandler,
  generateSignedWebhookEvent,
  verifyWebhookSignature,
} from "../dist/index.js";

test("Expedia Rapid v3: GET /v3/regions and /v3/regions/{id} return synthetic geography + property_ids", async () => {
  const unified = createUnifiedMockHandler();
  const auth = await createEanAuthHeader(EXPEDIA_DEMO_API_KEY, EXPEDIA_DEMO_SHARED_SECRET);

  const listRes = await unified(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/regions?language=en-US&type=city&country_code=TR&include=property_ids",
      { headers: { Authorization: auth, Accept: "application/json" } },
    ),
  );
  assert.equal(listRes.status, 200);
  const regions = await listRes.json();
  const entries = Object.values(regions);
  assert.ok(entries.length >= 1, "expected at least one TR city region");
  const istanbul = entries.find((r) => r.name === "Istanbul");
  assert.ok(istanbul, "expected Istanbul region");
  assert.ok(istanbul.property_ids.includes("10001"));

  const detailRes = await unified(
    new Request(
      `https://mock.travelkit.dev/v3/regions/${istanbul.id}?language=en-US&include=details`,
      { headers: { Authorization: auth, Accept: "application/json" } },
    ),
  );
  assert.equal(detailRes.status, 200);
  const detail = await detailRes.json();
  assert.equal(detail.id, istanbul.id);
  assert.ok(Array.isArray(detail.property_ids));

  // Verify enhanced /v3/properties/content includes images + policies
  const contentRes = await unified(
    new Request(
      "https://mock.travelkit.dev/expedia-rapid/v3/properties/content?language=en-US&property_id=10001",
      { headers: { Authorization: auth, Accept: "application/json" } },
    ),
  );
  assert.equal(contentRes.status, 200);
  const content = await contentRes.json();
  assert.ok(content["10001"].images.length >= 1);
  assert.ok(content["10001"].policies.know_before_you_go);
});

test("Avis Budget Group Cars API v2: OAuth2 -> Locations -> ACRISS Vehicles -> Book -> Retrieve -> Cancel", async () => {
  const mockFetch = createMockFetch("avis-budget");

  // 1. OAuth2 client_credentials
  const tokRes = await mockFetch("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: ABG_DEMO_CLIENT_ID,
      client_secret: ABG_DEMO_CLIENT_SECRET,
    }),
  });
  assert.equal(tokRes.status, 200);
  const { access_token } = await tokRes.json();
  assert.ok(access_token.startsWith("tk_abg_tok"));

  const headers = {
    Authorization: `Bearer ${access_token}`,
    client_id: ABG_DEMO_CLIENT_ID,
    Accept: "application/json",
  };

  // 2. Locations search
  const locRes = await mockFetch(
    "https://mock.travelkit.dev/avis-budget/cars/locations/v2/keyword?keyword=IST&brand=Avis",
    { headers },
  );
  assert.equal(locRes.status, 200);
  const locData = await locRes.json();
  assert.ok(locData.locations.some((l) => l.code === "IST"));

  // 3. ACRISS vehicle availability
  const vehRes = await mockFetch(
    "https://mock.travelkit.dev/avis-budget/cars/catalog/v2/vehicles?brand=Avis&pickup_location=IST&dropoff_location=IST&pickup_date=2027-07-10T10:00:00&dropoff_date=2027-07-13T10:00:00&currency=EUR",
    { headers },
  );
  assert.equal(vehRes.status, 200);
  const vehData = await vehRes.json();
  assert.ok(vehData.vehicles.length >= 5);
  const compact = vehData.vehicles.find((v) => v.category.vehicle_class_code === "CDAR");
  assert.ok(compact, "expected CDAR ACRISS class");
  const rateCode = compact.rate_totals.rate.rate_code;

  // 4. Create reservation
  const bookRes = await mockFetch("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      brand: "Avis",
      rate_code: rateCode,
      vehicle_class_code: "CDAR",
      driver: {
        first_name: "Ada",
        last_name: "Lovelace",
        email: "ada@example.com",
        age: 32,
      },
    }),
  });
  assert.equal(bookRes.status, 201);
  const { reservation } = await bookRes.json();
  assert.equal(reservation.status, "Confirmed");
  assert.equal(reservation.vehicleClassCode, "CDAR");

  // 5. Retrieve
  const getRes = await mockFetch(
    `https://mock.travelkit.dev/avis-budget/cars/reservation/v2/${reservation.confirmationNumber}`,
    { headers },
  );
  assert.equal(getRes.status, 200);

  // 6. Cancel
  const cancelRes = await mockFetch(
    `https://mock.travelkit.dev/avis-budget/cars/reservation/v2/${reservation.confirmationNumber}`,
    { method: "DELETE", headers },
  );
  assert.equal(cancelRes.status, 200);
  const cancelled = await cancelRes.json();
  assert.equal(cancelled.reservation.status, "Cancelled");

  // 7. Signed webhook verification for avis-budget
  const wh = await generateSignedWebhookEvent({
    provider: "avis-budget",
    eventType: "car.reservation.confirmed",
    secret: "whsec_abg_test",
    resourceId: reservation.confirmationNumber,
  });
  assert.equal(
    await verifyWebhookSignature("avis-budget", wh.headers, wh.rawBody, "whsec_abg_test"),
    true,
  );
});

test("Avis Budget Group Cars API v2: magic RATECHG & SOLDOUT triggers return 409", async () => {
  const mockFetch = createMockFetch("avis-budget");
  const tokRes = await mockFetch("https://mock.travelkit.dev/avis-budget/oauth/token/v2", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: ABG_DEMO_CLIENT_ID,
      client_secret: ABG_DEMO_CLIENT_SECRET,
    }),
  });
  const { access_token } = await tokRes.json();
  const headers = {
    Authorization: `Bearer ${access_token}`,
    client_id: ABG_DEMO_CLIENT_ID,
    "Content-Type": "application/json",
  };

  const vehRes = await mockFetch(
    "https://mock.travelkit.dev/avis-budget/cars/catalog/v2/vehicles?brand=Avis&pickup_location=RATECHG&dropoff_location=RATECHG&pickup_date=2027-07-10T10:00:00&dropoff_date=2027-07-12T10:00:00",
    { headers },
  );
  const vehData = await vehRes.json();
  const rateCode = vehData.vehicles[0].rate_totals.rate.rate_code;

  const bookRes = await mockFetch("https://mock.travelkit.dev/avis-budget/cars/reservation/v2", {
    method: "POST",
    headers,
    body: JSON.stringify({
      rate_code: rateCode,
      driver: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
    }),
  });
  assert.equal(bookRes.status, 409);
  const err = await bookRes.json();
  assert.equal(err.status.errors[0].code, "RATE_CHANGED");
});
