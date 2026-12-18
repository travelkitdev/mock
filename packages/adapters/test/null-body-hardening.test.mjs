import assert from "node:assert/strict";
import test from "node:test";

import { createUnifiedMockHandler } from "../dist/index.js";

test("POST requests with JSON literal `null` body return 400 instead of crashing", async () => {
  const handler = createUnifiedMockHandler();

  const webhookRes = await handler(
    new Request("https://mock.travelkit.dev/_webhooks/preview", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    }),
  );
  assert.equal(webhookRes.status, 400);

  const duffelRes = await handler(
    new Request("https://mock.travelkit.dev/duffel/air/offer_requests", {
      method: "POST",
      headers: {
        Authorization: "Bearer duffel_test_tk_demo",
        "Duffel-Version": "v2",
        "Content-Type": "application/json",
      },
      body: "null",
    }),
  );
  assert.equal(duffelRes.status, 400);

  const gygRes = await handler(
    new Request("https://mock.travelkit.dev/getyourguide/1/carts", {
      method: "POST",
      headers: {
        "X-Access-Token": "tk_gyg_demo_token",
        "Content-Type": "application/json",
      },
      body: "null",
    }),
  );
  assert.equal(gygRes.status, 400);
});
