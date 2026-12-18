import {
  MAX_REQUEST_BODY_BYTES,
  addDays,
  applyPercentMinor,
  buildPreflightResponse,
  createPrng,
  diffNights,
  formatMinorUnits,
  hashStringToSeed,
  isSupportedCurrency,
  jsonResponse,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  randomTokenId,
  readLimitedJsonBody,
  sleepMs,
  todayIsoUtc,
  usdToMinorUnits,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export const BOOKING_DEMO_TOKEN = "tk_bk_demo_token";
export const BOOKING_DEMO_AFFILIATE_ID = "123456";

const QUOTE_TTL_SECONDS = 15 * 60;
const ORDER_TTL_SECONDS = 30 * 60;
const MAX_ACCOMMODATIONS_PER_REQUEST = 25;

export interface BookingComAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
}

interface BookingCtx {
  request: Request;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  affiliateId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
  requestId: string;
}

interface SyntheticAccommodation {
  id: number;
  name: string;
  city: string;
  country: string;
  currency: string;
  baseNightlyUsd: number;
  rating: number;
  magic: "none" | "price-changed" | "sold-out" | "rate-limit" | "timeout" | "empty-result";
}

const ACCOMMODATIONS: readonly SyntheticAccommodation[] = [
  {
    id: 10001,
    name: "TK Demo Bosphorus Grand Hotel",
    city: "Istanbul",
    country: "tr",
    currency: "EUR",
    baseNightlyUsd: 185,
    rating: 9.1,
    magic: "none",
  },
  {
    id: 10002,
    name: "TK Demo Thames Riverside Inn",
    city: "London",
    country: "gb",
    currency: "GBP",
    baseNightlyUsd: 230,
    rating: 8.8,
    magic: "none",
  },
  {
    id: 10003,
    name: "TK Demo Canal House Nine",
    city: "Amsterdam",
    country: "nl",
    currency: "EUR",
    baseNightlyUsd: 210,
    rating: 9.0,
    magic: "none",
  },
  {
    id: 99001,
    name: "TK Magic Demand — Price Changed Hotel",
    city: "Amsterdam",
    country: "nl",
    currency: "EUR",
    baseNightlyUsd: 160,
    rating: 8.4,
    magic: "price-changed",
  },
  {
    id: 99002,
    name: "TK Magic Demand — Sold Out Hotel",
    city: "Amsterdam",
    country: "nl",
    currency: "EUR",
    baseNightlyUsd: 165,
    rating: 8.2,
    magic: "sold-out",
  },
  {
    id: 99003,
    name: "TK Magic Demand — Rate Limit Hotel",
    city: "London",
    country: "gb",
    currency: "EUR",
    baseNightlyUsd: 150,
    rating: 8.0,
    magic: "rate-limit",
  },
  {
    id: 99005,
    name: "TK Magic Demand — Empty Availability Hotel",
    city: "Berlin",
    country: "de",
    currency: "EUR",
    baseNightlyUsd: 120,
    rating: 7.9,
    magic: "empty-result",
  },
];

const ACC_BY_ID = new Map(ACCOMMODATIONS.map((a) => [a.id, a]));

interface StoredBlock {
  blockId: string;
  accommodationId: number;
  accommodationName: string;
  checkin: string;
  checkout: string;
  nights: number;
  adults: number;
  currency: string;
  totalMinor: number;
  totalFormatted: string;
  refundable: boolean;
  freeCancellationUntil: string | null;
  magic: SyntheticAccommodation["magic"];
}

interface StoredPreview {
  orderToken: string;
  block: StoredBlock;
  priceChanged: boolean;
  consumedByOrderId: string | null;
}

interface StoredOrder {
  order_id: string;
  reservation_id: number;
  pin_code: string;
  status: "booked" | "cancelled";
  accommodation_id: number;
  accommodation_name: string;
  checkin: string;
  checkout: string;
  booker: { first_name: string; last_name: string; email: string };
  price: { total: number; currency: string };
  created_at: string;
  cancelled_at?: string;
}

function verifyBookingAuth(
  headers: Headers,
  authMode: AuthMode,
):
  | { ok: true; token: string; affiliateId: string }
  | { ok: false; status: 400 | 401; code: string; message: string; hint: string } {
  if (authMode === "permissive") {
    return { ok: true, token: BOOKING_DEMO_TOKEN, affiliateId: BOOKING_DEMO_AFFILIATE_ID };
  }

  const affiliateId = headers.get("x-affiliate-id")?.trim();
  if (!affiliateId || !/^\d{3,12}$/.test(affiliateId)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_affiliate_id",
      message: `Header 'X-Affiliate-Id' is required and must be a numeric affiliate ID (e.g. '${BOOKING_DEMO_AFFILIATE_ID}').`,
      hint: "missing-or-invalid-affiliate-id",
    };
  }

  const auth = headers.get("authorization")?.trim();
  if (!auth) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: `Authorization header is required: 'Bearer ${BOOKING_DEMO_TOKEN}'.`,
      hint: "missing-authorization-header",
    };
  }
  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Expected 'Authorization: Bearer tk_bk_demo_token'.",
      hint: "malformed-bearer-header",
    };
  }
  const token = match[1]!;
  if (!/^tk_[a-zA-Z0-9_-]{3,64}$/.test(token)) {
    return {
      ok: false,
      status: 400,
      code: "non_demo_token_rejected",
      message:
        "Refusing non-demo Booking.com Demand token on mock.travelkit.dev. Use 'tk_bk_demo_token' or any 'tk_<name>' token.",
      hint: "non-demo-token-blocked",
    };
  }
  return { ok: true, token, affiliateId };
}

function bkMeta(ctx: BookingCtx, scenarioApplied?: string | null) {
  return {
    provider: "booking-com",
    providerVersion: "v3.1",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function bkError(
  ctx: BookingCtx,
  status: number,
  code: string,
  message: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    {
      request_id: ctx.requestId,
      error: { code, message },
    },
    { ...bkMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizeBookingPath(pathname: string): string {
  const stripped = pathname.replace(/^\/booking-com(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

async function handleSearchOrAvailability(ctx: BookingCtx, isAvailability: boolean): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    checkin?: string;
    checkout?: string;
    currency?: string;
    booker?: { country?: string; platform?: string };
    guests?: { number_of_adults?: number; number_of_rooms?: number };
    accommodations?: number[];
    accommodation?: number;
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return bkError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "payload_too_large" : "invalid_json",
      parsed.error,
    );
  }
  const body = parsed.data;
  const checkin = body.checkin?.trim() ?? "";
  const checkout = body.checkout?.trim() ?? "";
  const todayIso = todayIsoUtc(new Date(ctx.nowMs));
  const nights = diffNights(checkin, checkout);

  if (!parseIsoDate(checkin) || checkin < todayIso || !parseIsoDate(checkout) || !nights || nights < 1 || nights > 30) {
    return bkError(ctx, 400, "invalid_dates", "checkin and checkout must be valid future YYYY-MM-DD dates (1-30 nights).");
  }

  const currency = (body.currency ?? "EUR").toUpperCase();
  if (!isSupportedCurrency(currency)) {
    return bkError(ctx, 400, "invalid_currency", `Unsupported ISO 4217 currency '${currency}'.`);
  }

  const adults = body.guests?.number_of_adults ?? 2;
  if (ctx.control.scenario === "empty-result") {
    return jsonResponse({ request_id: ctx.requestId, data: [] }, bkMeta(ctx, "empty-result"));
  }

  if (body.accommodations !== undefined && !Array.isArray(body.accommodations)) {
    return bkError(ctx, 400, "invalid_input", "accommodations must be an array of numeric IDs.");
  }

  const requestedIds = isAvailability && body.accommodation
    ? [Number(body.accommodation)]
    : body.accommodations?.length
      ? Array.from(new Set(body.accommodations.map((id) => Number(id))))
      : ACCOMMODATIONS.filter((a) => a.magic === "none").map((a) => a.id);

  if (requestedIds.length > MAX_ACCOMMODATIONS_PER_REQUEST) {
    return bkError(
      ctx,
      400,
      "invalid_input",
      `At most ${MAX_ACCOMMODATIONS_PER_REQUEST} unique accommodations are allowed per request.`,
    );
  }

  const selected = requestedIds
    .map((id) => ACC_BY_ID.get(id))
    .filter((a): a is SyntheticAccommodation => Boolean(a));

  if (selected.some((a) => a.magic === "rate-limit")) {
    return bkError(ctx, 429, "rate_limit_exceeded", "Simulated Booking.com Demand 429.", {
      headers: { "Retry-After": "15" },
      scenarioApplied: "magic:rate-limit",
    });
  }

  const seed = ctx.control.seed ?? hashStringToSeed(`${ctx.sessionId}:${checkin}:${checkout}:${currency}`);
  const rng = createPrng(seed);
  const data: unknown[] = [];

  for (const acc of selected) {
    if (acc.magic === "empty-result") continue;
    const baseNightMinor = usdToMinorUnits(acc.baseNightlyUsd + Math.max(0, adults - 2) * 35, currency);
    const variance = Math.round((rng() * 10 - 3) * 10) / 10;
    const totalMinor = applyPercentMinor(baseNightMinor * nights, variance);
    const totalFormatted = formatMinorUnits(totalMinor, currency);
    const blockId = `${acc.id}01_${randomTokenId("tk_bk_blk", 6)}`;
    const freeUntil = `${addDays(checkin, -2)}T23:59:00Z`;

    const stored: StoredBlock = {
      blockId,
      accommodationId: acc.id,
      accommodationName: acc.name,
      checkin,
      checkout,
      nights,
      adults,
      currency,
      totalMinor,
      totalFormatted,
      refundable: true,
      freeCancellationUntil: freeUntil,
      magic: acc.magic,
    };
    await ctx.store.set(ctx.sessionId, `bk_block:${blockId}`, stored, QUOTE_TTL_SECONDS);

    data.push({
      id: acc.id,
      name: acc.name,
      currency,
      review_score: acc.rating,
      products: [
        {
          id: blockId,
          name: "Deluxe Double Room — Free Cancellation",
          policies: {
            cancellation: {
              type: "free_cancellation",
              free_cancellation_until: freeUntil,
            },
            meal_plan: { meals: ["breakfast"], plan: "bed_and_breakfast" },
          },
          price: {
            book: Number(totalFormatted),
            total: Number(totalFormatted),
            currency,
          },
        },
      ],
    });
  }

  return jsonResponse({ request_id: ctx.requestId, data }, bkMeta(ctx));
}

async function handleOrderPreview(ctx: BookingCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    accommodation?: number;
    products?: Array<{ id?: string; allocation?: { number_of_adults?: number } }>;
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return bkError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "payload_too_large" : "invalid_json",
      parsed.error,
    );
  }
  const rawBlockId = parsed.data.products?.[0]?.id;
  if (typeof rawBlockId !== "string" || !rawBlockId.trim()) {
    return bkError(ctx, 400, "invalid_input", "products[0].id (product/block ID from availability) is required.");
  }
  const blockIdCheck = validateStorageKeyPart(rawBlockId, "products[0].id");
  if (!blockIdCheck.ok) {
    return bkError(ctx, 400, "invalid_input", blockIdCheck.error);
  }
  const blockId = blockIdCheck.value;

  if (ctx.control.scenario === "token-expired") {
    return bkError(ctx, 410, "product_expired", "Selected product quote has expired.", {
      scenarioApplied: "token-expired",
    });
  }

  const block = await ctx.store.get<StoredBlock>(ctx.sessionId, `bk_block:${blockId}`);
  if (!block) {
    return bkError(ctx, 410, "product_expired", "Product ID not found or expired in this session.");
  }

  if (ctx.control.scenario === "sold-out" || block.magic === "sold-out") {
    return bkError(ctx, 409, "sold_out", "The selected accommodation product is no longer available.", {
      scenarioApplied: ctx.control.scenario ?? "magic:sold-out",
    });
  }

  const priceChanged =
    ctx.control.scenario === "price-changed" || block.magic === "price-changed";
  const finalMinor = priceChanged ? applyPercentMinor(block.totalMinor, 12) : block.totalMinor;
  const finalFormatted = formatMinorUnits(finalMinor, block.currency);

  const orderToken = randomTokenId("tk_bk_ord", 10);
  const preview: StoredPreview = {
    orderToken,
    block: { ...block, totalMinor: finalMinor, totalFormatted: finalFormatted },
    priceChanged,
    consumedByOrderId: null,
  };
  await ctx.store.set(ctx.sessionId, `bk_prev:${orderToken}`, preview, QUOTE_TTL_SECONDS);

  return jsonResponse(
    {
      request_id: ctx.requestId,
      data: {
        order_token: orderToken,
        price_changed: priceChanged,
        accommodation: block.accommodationId,
        checkin: block.checkin,
        checkout: block.checkout,
        price: {
          book: Number(finalFormatted),
          total: Number(finalFormatted),
          currency: block.currency,
        },
        policies: {
          cancellation: {
            type: "free_cancellation",
            free_cancellation_until: block.freeCancellationUntil,
          },
        },
      },
    },
    bkMeta(ctx, priceChanged ? (ctx.control.scenario ?? "magic:price-changed") : ctx.control.scenario),
  );
}

async function handleOrderCreate(ctx: BookingCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    order_token?: string;
    reservation_reference?: string;
    booker?: { first_name?: string; last_name?: string; email?: string };
    payment?: { method?: string };
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return bkError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "payload_too_large" : "invalid_json",
      parsed.error,
    );
  }
  const idemHeaderCheck = validateOptionalStorageKeyPart(
    ctx.request.headers.get("idempotency-key"),
    "Idempotency-Key",
  );
  if (!idemHeaderCheck.ok) {
    return bkError(ctx, 400, "invalid_input", idemHeaderCheck.error);
  }

  const body = parsed.data;
  const refCheck = validateOptionalStorageKeyPart(
    body.reservation_reference,
    "reservation_reference",
  );
  if (!refCheck.ok) {
    return bkError(ctx, 400, "invalid_input", refCheck.error);
  }
  const ref = refCheck.value;

  const rawOrderToken = body.order_token;
  const firstName = typeof body.booker?.first_name === "string" ? body.booker.first_name.trim() : "";
  const lastName = typeof body.booker?.last_name === "string" ? body.booker.last_name.trim() : "";
  const email = typeof body.booker?.email === "string" ? body.booker.email.trim() : "";
  if (typeof rawOrderToken !== "string" || !rawOrderToken.trim() || !firstName || !lastName || !email) {
    return bkError(
      ctx,
      400,
      "invalid_input",
      "order_token and booker.{first_name,last_name,email} are required.",
    );
  }
  const orderTokenCheck = validateStorageKeyPart(rawOrderToken, "order_token");
  if (!orderTokenCheck.ok) {
    return bkError(ctx, 400, "invalid_input", orderTokenCheck.error);
  }
  const orderToken = orderTokenCheck.value;

  const preview = await ctx.store.get<StoredPreview>(ctx.sessionId, `bk_prev:${orderToken}`);
  if (!preview || ctx.control.scenario === "token-expired") {
    return bkError(ctx, 410, "order_token_expired", "order_token is invalid or has expired.");
  }

  if (ref) {
    const existingOrderId = await ctx.store.get<string>(ctx.sessionId, `bk_ref:${ref}`);
    if (existingOrderId) {
      const existing = await ctx.store.get<StoredOrder>(ctx.sessionId, `bk_order:${existingOrderId}`);
      if (existing && preview.consumedByOrderId === existing.order_id) {
        return jsonResponse({ request_id: ctx.requestId, data: existing }, { ...bkMeta(ctx), status: 201 });
      }
      return bkError(ctx, 409, "duplicate_reference", `reservation_reference '${ref}' already exists.`);
    }
  }

  if (preview.consumedByOrderId) {
    return bkError(ctx, 409, "order_token_used", "This order_token has already been used.");
  }

  if (
    ctx.control.scenario === "payment-failed" ||
    email.toLowerCase() === "decline@mock.travelkit.dev"
  ) {
    return bkError(ctx, 402, "payment_failed", "Simulated payment authorization failure.", {
      scenarioApplied: ctx.control.scenario ?? "magic:payment-failed",
    });
  }

  const rng = createPrng(hashStringToSeed(`${ctx.sessionId}:${orderToken}`));
  const orderId = `bk_ord_${randomDigits(rng, 10)}`;
  const reservationId = Number(randomDigits(rng, 10));
  const pinCode = randomDigits(rng, 4);

  const order: StoredOrder = {
    order_id: orderId,
    reservation_id: reservationId,
    pin_code: pinCode,
    status: "booked",
    accommodation_id: preview.block.accommodationId,
    accommodation_name: preview.block.accommodationName,
    checkin: preview.block.checkin,
    checkout: preview.block.checkout,
    booker: {
      first_name: firstName,
      last_name: lastName,
      email,
    },
    price: {
      total: Number(preview.block.totalFormatted),
      currency: preview.block.currency,
    },
    created_at: new Date(ctx.nowMs).toISOString(),
  };

  preview.consumedByOrderId = orderId;
  await ctx.store.set(ctx.sessionId, `bk_prev:${orderToken}`, preview, QUOTE_TTL_SECONDS);
  await ctx.store.set(ctx.sessionId, `bk_order:${orderId}`, order, ORDER_TTL_SECONDS);
  if (ref) {
    await ctx.store.set(ctx.sessionId, `bk_ref:${ref}`, orderId, ORDER_TTL_SECONDS);
  }

  return jsonResponse({ request_id: ctx.requestId, data: order }, { ...bkMeta(ctx), status: 201 });
}

async function handleOrderDetailsOrCancel(ctx: BookingCtx, isCancel: boolean): Promise<Response> {
  const parsed = await readLimitedJsonBody<{ order?: string; order_id?: string }>(
    ctx.request,
    MAX_REQUEST_BODY_BYTES,
  );
  if (!parsed.ok) {
    return bkError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "payload_too_large" : "invalid_json",
      parsed.error,
    );
  }
  const rawOrderId = parsed.data.order ?? parsed.data.order_id;
  if (typeof rawOrderId !== "string" || !rawOrderId.trim()) {
    return bkError(ctx, 400, "invalid_input", "Body parameter 'order' (order_id) is required.");
  }
  const orderIdCheck = validateStorageKeyPart(rawOrderId, "order");
  if (!orderIdCheck.ok) {
    return bkError(ctx, 400, "invalid_input", orderIdCheck.error);
  }
  const orderId = orderIdCheck.value;

  const order = await ctx.store.get<StoredOrder>(ctx.sessionId, `bk_order:${orderId}`);
  if (!order) {
    return bkError(ctx, 404, "not_found", `Order '${orderId}' not found in this session.`);
  }

  if (isCancel) {
    if (order.status === "cancelled") {
      return bkError(ctx, 409, "already_cancelled", `Order '${orderId}' is already cancelled.`);
    }
    order.status = "cancelled";
    order.cancelled_at = new Date(ctx.nowMs).toISOString();
    await ctx.store.set(ctx.sessionId, `bk_order:${orderId}`, order, ORDER_TTL_SECONDS);
  }

  return jsonResponse({ request_id: ctx.requestId, data: order }, bkMeta(ctx));
}

export function createBookingComHandler(options: BookingComAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());

  return async function handleBookingComRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const nowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeBookingPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);
    const requestId = randomTokenId("tk_bk_req", 8);

    const auth = verifyBookingAuth(request.headers, control.authMode);
    if (!auth.ok) {
      return jsonResponse(
        { request_id: requestId, error: { code: auth.code, message: auth.message } },
        {
          status: auth.status,
          provider: "booking-com",
          providerVersion: "v3.1",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `bk:${auth.token}:${auth.affiliateId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, nowMs);

    const ctx: BookingCtx = {
      request,
      path,
      control,
      sessionId,
      affiliateId: auth.affiliateId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
      requestId,
    };

    if (rateLimit.exceeded) {
      return bkError(ctx, 429, "rate_limit_exceeded", "Mock session rate limit exceeded.", {
        headers: { "Retry-After": "15", "X-TravelKit-RateLimit-Reason": "mock-quota" },
      });
    }

    if (control.latencyMs > 0) await sleepMs(control.latencyMs);
    if (control.scenario === "rate-limit") {
      return bkError(ctx, 429, "rate_limit_exceeded", "Simulated Booking.com 429.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return bkError(ctx, 500, "internal_error", "Simulated Booking.com 500.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      return bkError(ctx, 504, "gateway_timeout", "Simulated Booking.com 504.", {
        scenarioApplied: "timeout",
      });
    }

    const canonicalPath = path.replace(/^\/demand\/v3\.1(?=\/|$)/, "/3.1");

    if (request.method === "POST" && canonicalPath === "/3.1/accommodations/search") {
      return handleSearchOrAvailability(ctx, false);
    }
    if (request.method === "POST" && canonicalPath === "/3.1/accommodations/availability") {
      return handleSearchOrAvailability(ctx, true);
    }
    if (request.method === "POST" && canonicalPath === "/3.1/orders/preview") {
      return handleOrderPreview(ctx);
    }
    if (request.method === "POST" && canonicalPath === "/3.1/orders/create") {
      return handleOrderCreate(ctx);
    }
    if (request.method === "POST" && canonicalPath === "/3.1/orders/details") {
      return handleOrderDetailsOrCancel(ctx, false);
    }
    if (request.method === "POST" && canonicalPath === "/3.1/orders/cancel") {
      return handleOrderDetailsOrCancel(ctx, true);
    }

    return bkError(
      ctx,
      404,
      "not_found",
      `Unsupported Booking.com Demand v3.1 endpoint: ${request.method} ${path}.`,
    );
  };
}
