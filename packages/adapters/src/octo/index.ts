import {
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  buildPreflightResponse,
  computeTimeoutExtraDelayMs,
  createPrng,
  hashStringToSeed,
  invalidScenarioResponse,
  jsonResponse,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  randomTokenId,
  readLimitedJsonBody,
  safeDecodePathSegment,
  sleepMs,
  todayIsoUtc,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export const OCTO_DEMO_TOKEN = "tk_octo_demo_token";

const BOOKING_TTL_SECONDS = 30 * 60;
const inFlightOctoIdem = new Map<string, Promise<Response>>();

export interface OctoAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface OctoCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
  pricingCapability: boolean;
}

interface StoredOctoBooking {
  id: string;
  uuid: string;
  testMode: true;
  resellerReference: string | null;
  supplierReference: string;
  status: "ON_HOLD" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
  utcCreatedAt: string;
  utcUpdatedAt: string;
  utcExpiresAt: string | null;
  utcConfirmedAt: string | null;
  utcCancelledAt: string | null;
  productId: string;
  optionId: string;
  availabilityId: string;
  contact: { fullName?: string; emailAddress?: string };
  unitItems: Array<{ uuid: string; unitId: string; status: string }>;
  pricing?: {
    original: number;
    retail: number;
    net: number;
    currency: string;
    currencyPrecision: number;
  };
  voucher?: {
    redemptionMethod: "DIGITAL";
    utcRedeemedAt: null;
    deliveryOptions: Array<{ deliveryFormat: "QRCODE"; deliveryValue: string }>;
  };
}

const DEMO_PRODUCTS = [
  {
    id: "prod_tk_bosphorus_cruise",
    internalName: "TK Demo Bosphorus Sunset Cruise",
    reference: "IST-BOS-01",
    locale: "en",
    timeZone: "Europe/Istanbul",
    allowFreesale: false,
    instantConfirmation: true,
    instantDelivery: true,
    availabilityRequired: true,
    availabilityType: "START_TIME",
    deliveryFormats: ["QRCODE"],
    deliveryMethods: ["VOUCHER"],
    redemptionMethod: "DIGITAL",
    options: [
      {
        id: "opt_standard",
        default: true,
        internalName: "Standard Deck Seating",
        reference: "STD",
        units: [
          { id: "unit_adult", internalName: "Adult", type: "ADULT", retailMinor: 3900, netMinor: 2925 },
          { id: "unit_child", internalName: "Child", type: "CHILD", retailMinor: 2200, netMinor: 1650 },
        ],
      },
    ],
  },
  {
    id: "prod_tk_colosseum_guided",
    internalName: "TK Demo Colosseum & Roman Forum Guided Walk",
    reference: "ROM-COL-02",
    locale: "en",
    timeZone: "Europe/Rome",
    allowFreesale: false,
    instantConfirmation: true,
    instantDelivery: true,
    availabilityRequired: true,
    availabilityType: "START_TIME",
    deliveryFormats: ["QRCODE"],
    deliveryMethods: ["VOUCHER"],
    redemptionMethod: "DIGITAL",
    options: [
      {
        id: "opt_morning",
        default: true,
        internalName: "Morning Small Group",
        reference: "AM-SG",
        units: [
          { id: "unit_adult", internalName: "Adult", type: "ADULT", retailMinor: 5400, netMinor: 4050 },
          { id: "unit_child", internalName: "Child", type: "CHILD", retailMinor: 3200, netMinor: 2400 },
        ],
      },
    ],
  },
] as const;

function octoMeta(ctx: OctoCtx, scenarioApplied?: string | null) {
  return {
    provider: "octo",
    providerVersion: "core-v1",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function octoError(
  ctx: OctoCtx,
  status: number,
  error: string,
  errorMessage: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    { error, errorMessage },
    { ...octoMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizePath(pathname: string): string {
  const stripped = pathname.replace(/^\/octo(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

function verifyBearer(
  headers: Headers,
  authMode: AuthMode,
): { ok: true; token: string } | { ok: false; status: 400 | 401; message: string; hint: string } {
  if (authMode === "permissive") return { ok: true, token: OCTO_DEMO_TOKEN };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      message: `Missing OCTO Bearer token. Use 'Authorization: Bearer ${OCTO_DEMO_TOKEN}'.`,
      hint: "missing-bearer-token",
    };
  }
  const token = auth.replace(/^Bearer\s+/i, "");
  if (token === OCTO_DEMO_TOKEN || /^tk_[a-zA-Z0-9_-]{4,64}$/.test(token)) {
    return { ok: true, token };
  }
  return {
    ok: false,
    status: 400,
    message: `Refusing non-demo OCTO token. Use '${OCTO_DEMO_TOKEN}' or a 'tk_*' demo token.`,
    hint: "non-demo-token-blocked",
  };
}

export function createOctoHandler(options: OctoAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleOctoRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const nowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "octo",
        providerVersion: "core-v1",
      });
    }

    const auth = verifyBearer(request.headers, control.authMode);
    if (!auth.ok) {
      return jsonResponse(
        { error: "UNAUTHORIZED", errorMessage: auth.message },
        {
          status: auth.status,
          provider: "octo",
          providerVersion: "core-v1",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `octo:${auth.token}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, nowMs);
    const capHeader = request.headers.get("octo-capabilities") ?? "";
    const pricingCapability = !capHeader || capHeader.includes("octo/pricing");

    const ctx: OctoCtx = {
      request,
      url,
      path,
      control,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
      pricingCapability,
    };

    if (rateLimit.exceeded) {
      return octoError(ctx, 429, "TOO_MANY_REQUESTS", "Rate limit exceeded.", {
        headers: { "Retry-After": "15", "X-TravelKit-RateLimit-Reason": "mock-quota" },
        scenarioApplied: "mock-quota",
      });
    }

    let appliedLatencyMs = 0;
    if (control.latencyMs > 0) {
      await sleep(control.latencyMs);
      appliedLatencyMs = control.latencyMs;
    }

    if (control.scenario === "rate-limit") {
      return octoError(ctx, 429, "TOO_MANY_REQUESTS", "Simulated OCTO 429 rate limit.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return octoError(ctx, 500, "INTERNAL_SERVER_ERROR", "Simulated OCTO 500 error.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) await sleep(extraDelay);
      return octoError(ctx, 504, "GATEWAY_TIMEOUT", "Simulated OCTO 504 timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      octoError(ctx, 405, "METHOD_NOT_ALLOWED", `HTTP ${request.method} not allowed on ${path}. Allowed: ${allow}.`, {
        headers: { Allow: allow },
      });

    // 1. GET /capabilities
    if (path === "/capabilities") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      return jsonResponse(
        [
          { id: "octo/pricing", revision: 1, required: false, dependencies: [] },
          { id: "octo/content", revision: 1, required: false, dependencies: [] },
        ],
        octoMeta(ctx),
      );
    }

    // 2. GET /products
    if (path === "/products") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      if (control.scenario === "empty-result") {
        return jsonResponse([], octoMeta(ctx, "empty-result"));
      }
      const products = DEMO_PRODUCTS.map((p) => ({
        id: p.id,
        internalName: p.internalName,
        reference: p.reference,
        locale: p.locale,
        timeZone: p.timeZone,
        allowFreesale: p.allowFreesale,
        instantConfirmation: p.instantConfirmation,
        instantDelivery: p.instantDelivery,
        availabilityRequired: p.availabilityRequired,
        availabilityType: p.availabilityType,
        deliveryFormats: p.deliveryFormats,
        deliveryMethods: p.deliveryMethods,
        redemptionMethod: p.redemptionMethod,
        ...(ctx.pricingCapability ? { defaultCurrency: "EUR", availableCurrencies: ["EUR", "USD"] } : {}),
        options: p.options.map((o) => ({
          id: o.id,
          default: o.default,
          internalName: o.internalName,
          reference: o.reference,
          units: o.units.map((u) => ({
            id: u.id,
            internalName: u.internalName,
            type: u.type,
            ...(ctx.pricingCapability
              ? {
                  pricingFrom: [
                    { original: u.retailMinor, retail: u.retailMinor, net: u.netMinor, currency: "EUR", currencyPrecision: 2 },
                  ],
                }
              : {}),
          })),
        })),
      }));
      return jsonResponse(products, octoMeta(ctx));
    }

    // 3. POST /availability
    if (path === "/availability") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<{
        productId?: string;
        optionId?: string;
        localDateStart?: string;
        localDateEnd?: string;
        currency?: string;
      }>(request, MAX_REQUEST_BODY_BYTES);
      if (!parsedBody.ok) return octoError(ctx, parsedBody.status, "BAD_REQUEST", parsedBody.error);

      const productId = typeof parsedBody.data.productId === "string" ? parsedBody.data.productId.trim() : "";
      const optionId =
        typeof parsedBody.data.optionId === "string" && parsedBody.data.optionId.trim()
          ? parsedBody.data.optionId.trim()
          : "opt_standard";
      const localDateStart =
        typeof parsedBody.data.localDateStart === "string" ? parsedBody.data.localDateStart.trim() : "";
      if (parsedBody.data.currency !== undefined && typeof parsedBody.data.currency !== "string") {
        return octoError(ctx, 400, "INVALID_REQUEST", "currency must be a string.");
      }
      const currency = (parsedBody.data.currency?.trim() || "EUR").toUpperCase();
      const todayIso = todayIsoUtc(new Date(nowMs));

      if (!productId || !parseIsoDate(localDateStart) || localDateStart < todayIso) {
        return octoError(ctx, 400, "INVALID_REQUEST", "productId and future YYYY-MM-DD localDateStart are required.");
      }
      if (productId === "prod_tk_empty" || control.scenario === "empty-result") {
        return jsonResponse([], octoMeta(ctx, control.scenario ?? "magic:empty-result"));
      }
      const isSoldOut = productId === "prod_tk_soldout" || control.scenario === "sold-out";
      const product = DEMO_PRODUCTS.find((p) => p.id === productId) ?? DEMO_PRODUCTS[0];
      const option = product.options.find((o) => o.id === optionId) ?? product.options[0];
      const applyPriceChange = productId === "prod_tk_pricechange" || control.scenario === "price-changed";

      const slots = ["10:00:00", "17:30:00"].map((time) => ({
        id: `${localDateStart}T${time}Z`,
        localDateTimeStart: `${localDateStart}T${time}+03:00`,
        localDateTimeEnd: `${localDateStart}T${time === "10:00:00" ? "12:30:00" : "20:00:00"}+03:00`,
        allDay: false,
        available: !isSoldOut,
        status: isSoldOut ? "SOLD_OUT" : "AVAILABLE",
        vacancies: isSoldOut ? 0 : 14,
        capacity: 20,
        productId,
        optionId: option.id,
        ...(ctx.pricingCapability
          ? {
              unitPricing: option.units.map((u) => {
                const retail = applyPriceChange ? applyPercentMinor(u.retailMinor, 12) : u.retailMinor;
                const net = applyPriceChange ? applyPercentMinor(u.netMinor, 12) : u.netMinor;
                return {
                  unitId: u.id,
                  original: retail,
                  retail,
                  net,
                  currency,
                  currencyPrecision: 2,
                };
              }),
            }
          : {}),
      }));
      return jsonResponse(slots, octoMeta(ctx));
    }

    // 4. POST /bookings (create ON_HOLD reservation)
    if (path === "/bookings") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<{
        productId?: string;
        optionId?: string;
        availabilityId?: string;
        resellerReference?: string;
        unitItems?: Array<{ unitId?: string }>;
        currency?: string;
      }>(request, MAX_REQUEST_BODY_BYTES);
      if (!parsedBody.ok) return octoError(ctx, parsedBody.status, "BAD_REQUEST", parsedBody.error);

      const idemCheck = validateOptionalStorageKeyPart(request.headers.get("idempotency-key"), "Idempotency-Key");
      if (!idemCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idemCheck.error);
      const idemKey = idemCheck.value;

      const executeCreateBooking = async (): Promise<Response> => {
        if (idemKey) {
          const existingId = await ctx.store.get<string>(sessionId, `octo_idem:${idemKey}`);
          if (existingId) {
            const existing = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${existingId}`);
            if (existing) return jsonResponse(existing, { ...octoMeta(ctx), status: 200 });
          }
        }

        const b = parsedBody.data;
        if (
          typeof b.productId !== "string" ||
          !b.productId.trim() ||
          typeof b.optionId !== "string" ||
          !b.optionId.trim() ||
          typeof b.availabilityId !== "string" ||
          !b.availabilityId.trim() ||
          !Array.isArray(b.unitItems) ||
          b.unitItems.length === 0
        ) {
          return octoError(
            ctx,
            400,
            "INVALID_BOOKING",
            "productId, optionId, availabilityId (strings) and non-empty unitItems are required.",
          );
        }
        if (b.currency !== undefined && typeof b.currency !== "string") {
          return octoError(ctx, 400, "INVALID_BOOKING", "currency must be a string.");
        }
        if (b.resellerReference !== undefined && typeof b.resellerReference !== "string") {
          return octoError(ctx, 400, "INVALID_BOOKING", "resellerReference must be a string.");
        }
        if (b.productId === "prod_tk_soldout" || control.scenario === "sold-out") {
          return octoError(ctx, 400, "AVAILABILITY_NOT_AVAILABLE", "Selected OCTO availability slot is sold out.", {
            scenarioApplied: control.scenario ?? "magic:sold-out",
          });
        }

        const rng = createPrng(hashStringToSeed(`${sessionId}:${b.productId}:${b.availabilityId}:${nowMs}`));
        const uuid = randomTokenId("octo", 8);
        const supplierRef = `OCTO-${randomDigits(rng, 6)}`;
        const product = DEMO_PRODUCTS.find((p) => p.id === b.productId) ?? DEMO_PRODUCTS[0];
        const option = product.options.find((o) => o.id === b.optionId) ?? product.options[0];
        const applyPriceChange = b.productId === "prod_tk_pricechange" || control.scenario === "price-changed";
        let totalRetail = 0;
        let totalNet = 0;
        for (const item of b.unitItems) {
          const itemUnitId = item && typeof item === "object" && typeof item.unitId === "string" ? item.unitId : undefined;
          const unit = option.units.find((u) => u.id === itemUnitId) ?? option.units[0];
          totalRetail += applyPriceChange ? applyPercentMinor(unit.retailMinor, 12) : unit.retailMinor;
          totalNet += applyPriceChange ? applyPercentMinor(unit.netMinor, 12) : unit.netMinor;
        }
        const nowIso = new Date(nowMs).toISOString();
        const expiresIso = new Date(nowMs + 15 * 60 * 1000).toISOString();

        const booking: StoredOctoBooking = {
          id: uuid,
          uuid,
          testMode: true,
          resellerReference: b.resellerReference ?? null,
          supplierReference: supplierRef,
          status: "ON_HOLD",
          utcCreatedAt: nowIso,
          utcUpdatedAt: nowIso,
          utcExpiresAt: expiresIso,
          utcConfirmedAt: null,
          utcCancelledAt: null,
          productId: b.productId,
          optionId: b.optionId,
          availabilityId: b.availabilityId,
          contact: {},
          unitItems: b.unitItems.map((u, idx) => ({
            uuid: `${uuid}_u${idx + 1}`,
            unitId: u && typeof u === "object" && typeof u.unitId === "string" ? u.unitId : "unit_adult",
            status: "ON_HOLD",
          })),
          ...(ctx.pricingCapability
            ? {
                pricing: {
                  original: totalRetail,
                  retail: totalRetail,
                  net: totalNet,
                  currency: (b.currency ?? "EUR").toUpperCase(),
                  currencyPrecision: 2,
                },
              }
            : {}),
        };

        await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
        if (idemKey) {
          await ctx.store.set(sessionId, `octo_idem:${idemKey}`, uuid, BOOKING_TTL_SECONDS);
        }

        return jsonResponse(booking, octoMeta(ctx));
      };

      if (idemKey) {
        const lockKey = `${sessionId}:${idemKey}`;
        const existingInFlight = inFlightOctoIdem.get(lockKey);
        if (existingInFlight) {
          const sharedRes = await existingInFlight;
          return sharedRes.clone();
        }
        const promise = executeCreateBooking();
        inFlightOctoIdem.set(lockKey, promise);
        try {
          const res = await promise;
          return res.clone();
        } finally {
          inFlightOctoIdem.delete(lockKey);
        }
      }

      return executeCreateBooking();
    }

    // 5. POST /bookings/{uuid}/confirm
    const confirmMatch = /^\/bookings\/([^/]+)\/confirm$/.exec(path);
    if (confirmMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const uuid = safeDecodePathSegment(confirmMatch[1]!);
      if (uuid === null) return octoError(ctx, 400, "BAD_REQUEST", "Malformed URL-encoded booking uuid.");
      const idCheck = validateStorageKeyPart(uuid, "uuid");
      if (!idCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idCheck.error);

      const parsedBody = await readLimitedJsonBody<{
        resellerReference?: string;
        contact?: { fullName?: string; emailAddress?: string };
      }>(request, MAX_REQUEST_BODY_BYTES);
      if (!parsedBody.ok) return octoError(ctx, parsedBody.status, "BAD_REQUEST", parsedBody.error);

      const booking = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${uuid}`);
      if (!booking) return octoError(ctx, 404, "INVALID_BOOKING_UUID", `Booking '${uuid}' not found.`);
      if (booking.status === "CANCELLED") {
        return octoError(ctx, 409, "BOOKING_ALREADY_CANCELLED", `Booking '${uuid}' is cancelled and cannot be confirmed.`);
      }
      if (
        booking.status === "EXPIRED" ||
        (booking.status === "ON_HOLD" &&
          booking.utcExpiresAt !== null &&
          Date.parse(booking.utcExpiresAt) <= nowMs)
      ) {
        booking.status = "EXPIRED";
        booking.utcUpdatedAt = new Date(nowMs).toISOString();
        booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "EXPIRED" }));
        await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
        return octoError(
          ctx,
          409,
          "BOOKING_EXPIRED",
          `Booking '${uuid}' hold expired at ${booking.utcExpiresAt ?? "unknown"} and cannot be confirmed.`,
        );
      }
      if (
        control.scenario === "payment-failed" ||
        (typeof parsedBody.data.contact?.emailAddress === "string" &&
          parsedBody.data.contact.emailAddress.toLowerCase() === "decline@mock.travelkit.dev")
      ) {
        return octoError(ctx, 402, "PAYMENT_FAILED", "Simulated OCTO settlement failure.", {
          scenarioApplied: control.scenario ?? "magic:payment-failed",
        });
      }

      const nowIso = new Date(nowMs).toISOString();
      booking.status = "CONFIRMED";
      booking.utcConfirmedAt = nowIso;
      booking.utcUpdatedAt = nowIso;
      booking.utcExpiresAt = null;
      if (parsedBody.data.resellerReference) booking.resellerReference = parsedBody.data.resellerReference;
      if (parsedBody.data.contact) booking.contact = parsedBody.data.contact;
      booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "CONFIRMED" }));
      booking.voucher = {
        redemptionMethod: "DIGITAL",
        utcRedeemedAt: null,
        deliveryOptions: [{ deliveryFormat: "QRCODE", deliveryValue: `TK-OCTO-QR-${booking.supplierReference}` }],
      };

      await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
      return jsonResponse(booking, octoMeta(ctx));
    }

    // 6. POST /bookings/{uuid}/cancel
    const cancelMatch = /^\/bookings\/([^/]+)\/cancel$/.exec(path);
    if (cancelMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const uuid = safeDecodePathSegment(cancelMatch[1]!);
      if (uuid === null) return octoError(ctx, 400, "BAD_REQUEST", "Malformed URL-encoded booking uuid.");
      const idCheck = validateStorageKeyPart(uuid, "uuid");
      if (!idCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idCheck.error);

      const booking = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${uuid}`);
      if (!booking) return octoError(ctx, 404, "INVALID_BOOKING_UUID", `Booking '${uuid}' not found.`);
      if (booking.status === "CANCELLED") {
        return octoError(ctx, 409, "BOOKING_ALREADY_CANCELLED", `Booking '${uuid}' is already cancelled.`);
      }
      const nowIso = new Date(nowMs).toISOString();
      booking.status = "CANCELLED";
      booking.utcCancelledAt = nowIso;
      booking.utcUpdatedAt = nowIso;
      booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "CANCELLED" }));
      await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
      return jsonResponse(booking, octoMeta(ctx));
    }

    // 7. GET /bookings/{uuid}
    const getMatch = /^\/bookings\/([^/]+)$/.exec(path);
    if (getMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const uuid = safeDecodePathSegment(getMatch[1]!);
      if (uuid === null) return octoError(ctx, 400, "BAD_REQUEST", "Malformed URL-encoded booking uuid.");
      const idCheck = validateStorageKeyPart(uuid, "uuid");
      if (!idCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idCheck.error);

      const booking = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${uuid}`);
      if (!booking) return octoError(ctx, 404, "INVALID_BOOKING_UUID", `Booking '${uuid}' not found.`);
      if (
        booking.status === "ON_HOLD" &&
        booking.utcExpiresAt !== null &&
        Date.parse(booking.utcExpiresAt) <= nowMs
      ) {
        booking.status = "EXPIRED";
        booking.utcUpdatedAt = new Date(nowMs).toISOString();
        booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "EXPIRED" }));
        await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
      }
      return jsonResponse(booking, octoMeta(ctx));
    }

    return octoError(ctx, 404, "NOT_FOUND", `Unsupported OCTO endpoint: ${request.method} ${path}.`);
  };
}
