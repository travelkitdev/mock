import {
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  asNonEmptyString,
  asObject,
  asPositiveInt,
  buildPreflightResponse,
  computeTimeoutExtraDelayMs,
  createPrng,
  formatMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  jsonResponse,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  randomTokenId,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  safeDecodePathSegment,
  sleepMs,
  todayIsoUtc,
  usdToMinorUnits,
  validateStorageKeyPart,
  withSessionLock,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export const GYG_DEMO_TOKEN = "tk_gyg_demo_token";

const CART_TTL_SECONDS = 15 * 60;
const BOOKING_TTL_SECONDS = 30 * 60;

export interface GetYourGuideAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface GygCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface SyntheticTour {
  tour_id: number;
  title: string;
  city: string;
  country: string;
  duration_minutes: number;
  basePriceUsd: number;
  currency: string;
  magic: "none" | "price-changed" | "sold-out" | "rate-limit" | "empty-result";
}

const TOURS: readonly SyntheticTour[] = [
  {
    tour_id: 50001,
    title: "TK Demo Bosphorus Sunset Yacht Cruise",
    city: "Istanbul",
    country: "TR",
    duration_minutes: 150,
    basePriceUsd: 48,
    currency: "EUR",
    magic: "none",
  },
  {
    tour_id: 50002,
    title: "TK Demo Colosseum & Roman Forum Guided Walk",
    city: "Rome",
    country: "IT",
    duration_minutes: 180,
    basePriceUsd: 65,
    currency: "EUR",
    magic: "none",
  },
  {
    tour_id: 50003,
    title: "TK Demo Sagrada Familia Timed-Entry Ticket",
    city: "Barcelona",
    country: "ES",
    duration_minutes: 90,
    basePriceUsd: 42,
    currency: "EUR",
    magic: "none",
  },
  {
    tour_id: 99001,
    title: "TK Magic Tour — Price Changed on Cart",
    city: "Istanbul",
    country: "TR",
    duration_minutes: 120,
    basePriceUsd: 50,
    currency: "EUR",
    magic: "price-changed",
  },
  {
    tour_id: 99002,
    title: "TK Magic Tour — Sold Out / No Spots",
    city: "Rome",
    country: "IT",
    duration_minutes: 120,
    basePriceUsd: 55,
    currency: "EUR",
    magic: "sold-out",
  },
  {
    tour_id: 99003,
    title: "TK Magic Tour — 429 Rate Limit",
    city: "Paris",
    country: "FR",
    duration_minutes: 120,
    basePriceUsd: 60,
    currency: "EUR",
    magic: "rate-limit",
  },
  {
    tour_id: 99005,
    title: "TK Magic Tour — Empty Availabilities",
    city: "Berlin",
    country: "DE",
    duration_minutes: 90,
    basePriceUsd: 35,
    currency: "EUR",
    magic: "empty-result",
  },
];

const TOUR_MAP = new Map(TOURS.map((t) => [t.tour_id, t]));

interface StoredCart {
  cart_id: string;
  tour_id: number;
  tour_title: string;
  start_time: string;
  participants: number;
  currency: string;
  total_price: number;
  price_changed: boolean;
  expiresAtMs?: number;
  consumedByBookingId: string | null;
}

interface StoredGygBooking {
  booking_id: string;
  booking_hash: string;
  status: "confirmed" | "cancelled";
  tour_id: number;
  tour_title: string;
  start_time: string;
  participants: number;
  traveler: { first_name: string; last_name: string; email: string };
  total_price: number;
  currency: string;
  voucher_code: string;
  created_at: string;
  cancelled_at?: string;
}

function verifyGygAuth(
  headers: Headers,
  authMode: AuthMode,
): { ok: true; token: string } | { ok: false; status: 400 | 401; message: string; hint: string } {
  if (authMode === "permissive") return { ok: true, token: GYG_DEMO_TOKEN };
  const token = headers.get("x-access-token")?.trim();
  if (!token) {
    return {
      ok: false,
      status: 401,
      message: `Header 'X-Access-Token' is required. Use '${GYG_DEMO_TOKEN}' or any 'tk_<name>' demo token.`,
      hint: "missing-x-access-token",
    };
  }
  if (!/^tk_[a-zA-Z0-9_-]{3,64}$/.test(token)) {
    return {
      ok: false,
      status: 401,
      message:
        "Refusing non-demo GetYourGuide token on mock.travelkit.dev. Use 'tk_gyg_demo_token' or any 'tk_<name>' demo token.",
      hint: "non-demo-token-blocked",
    };
  }
  return { ok: true, token };
}

function gygMeta(ctx: GygCtx, scenarioApplied?: string | null) {
  return {
    provider: "getyourguide",
    providerVersion: "v1",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function gygError(
  ctx: GygCtx,
  status: number,
  errorCode: string,
  errorMessage: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    {
      _metadata: { status: "ERROR" },
      errors: [{ errorCode, errorMessage }],
    },
    { ...gygMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizeGygPath(pathname: string): string {
  const stripped = pathname.replace(/^\/getyourguide(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

export function createGetYourGuideHandler(options: GetYourGuideAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleGetYourGuideRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeGygPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "getyourguide",
        providerVersion: "v1",
      });
    }

    const auth = verifyGygAuth(request.headers, control.authMode);
    if (!auth.ok) {
      return jsonResponse(
        { _metadata: { status: "ERROR" }, errors: [{ errorCode: "UNAUTHORIZED", errorMessage: auth.message }] },
        {
          status: auth.status,
          provider: "getyourguide",
          providerVersion: "v1",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `gyg:${auth.token}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: GygCtx = {
      request,
      url,
      path,
      control,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
    };

    if (rateLimit.exceeded) {
      return gygError(ctx, 429, "RATE_LIMIT_EXCEEDED", "Rate limit exceeded.", {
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
      return gygError(ctx, 429, "RATE_LIMIT_EXCEEDED", "Rate limit exceeded.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return gygError(ctx, 500, "INTERNAL_ERROR", "Simulated upstream error.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return gygError(ctx, 504, "GATEWAY_TIMEOUT", "Simulated upstream timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      gygError(
        ctx,
        405,
        "METHOD_NOT_ALLOWED",
        `HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`,
        { headers: { Allow: allow } },
      );

    // 1. GET /1/tours
    if (path === "/1/tours") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      if (control.scenario === "empty-result") {
        return jsonResponse({ _metadata: { totalCount: 0 }, data: { tours: [] } }, gygMeta(ctx, "empty-result"));
      }
      const q = url.searchParams.get("q")?.trim().toLowerCase();
      const list = TOURS.filter(
        (t) => t.magic === "none" && (!q || t.title.toLowerCase().includes(q) || t.city.toLowerCase().includes(q)),
      );
      return jsonResponse(
        {
          _metadata: { totalCount: list.length },
          data: {
            tours: list.map((t) => ({
              tour_id: t.tour_id,
              title: t.title,
              city: t.city,
              country: t.country,
              duration_minutes: t.duration_minutes,
              price: { values: { amount: Number(formatMinorUnits(usdToMinorUnits(t.basePriceUsd, t.currency), t.currency)) }, currency: t.currency },
            })),
          },
        },
        gygMeta(ctx),
      );
    }

    // 2. GET /1/tours/{tour_id}/availability (canonical; alias /availabilities)
    const availMatch = /^\/1\/tours\/(\d+)\/(?:availability|availabilities)$/.exec(path);
    if (availMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const tourId = Number(availMatch[1]);
      const tour = TOUR_MAP.get(tourId);
      if (!tour) return gygError(ctx, 404, "TOUR_NOT_FOUND", `Tour '${tourId}' not found.`);
      if (tour.magic === "rate-limit") {
        return gygError(ctx, 429, "RATE_LIMIT_EXCEEDED", "Magic tour 99003 rate limit.", {
          headers: { "Retry-After": "15" },
          scenarioApplied: "magic:rate-limit",
        });
      }
      const dateStr = url.searchParams.get("date")?.trim() ?? todayIsoUtc(new Date(nowMs));
      if (!parseIsoDate(dateStr)) {
        return gygError(ctx, 400, "INVALID_DATE", "Query parameter 'date' must be YYYY-MM-DD.");
      }
      if (tour.magic === "empty-result" || control.scenario === "empty-result") {
        return jsonResponse({ data: { availabilities: [] } }, gygMeta(ctx, control.scenario ?? "magic:empty-result"));
      }
      const unitMinor = usdToMinorUnits(tour.basePriceUsd, tour.currency);
      const unitPrice = Number(formatMinorUnits(unitMinor, tour.currency));
      return jsonResponse(
        {
          data: {
            tour_id: tour.tour_id,
            availabilities: [
              { start_time: `${dateStr}T10:00:00Z`, vacancies: tour.magic === "sold-out" ? 0 : 12, retail_price: unitPrice, currency: tour.currency },
              { start_time: `${dateStr}T15:00:00Z`, vacancies: tour.magic === "sold-out" ? 0 : 8, retail_price: unitPrice, currency: tour.currency },
            ],
          },
        },
        gygMeta(ctx),
      );
    }

    // 3. POST /1/carts (Hold availability slot)
    if (path === "/1/carts") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsed = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return gygError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON",
          parsed.error,
        );
      }
      const tourIdInt = asPositiveInt(parsed.data.tour_id);
      const startTime = asNonEmptyString(parsed.data.start_time);
      const participants = parsed.data.participants === undefined ? 2 : parsed.data.participants;
      const tour = tourIdInt !== null ? TOUR_MAP.get(tourIdInt) : undefined;
      if (!tour || !startTime) {
        return gygError(ctx, 400, "INVALID_INPUT", "tour_id (integer) and start_time (string) are required.");
      }
      if (
        typeof participants !== "number" ||
        !Number.isInteger(participants) ||
        participants < 1 ||
        participants > 50
      ) {
        return gygError(
          ctx,
          400,
          "INVALID_INPUT",
          "participants must be a finite positive integer between 1 and 50.",
        );
      }
      if (control.scenario === "sold-out" || tour.magic === "sold-out") {
        return gygError(ctx, 409, "NO_AVAILABILITY", "Requested time slot has no remaining vacancies.", {
          scenarioApplied: control.scenario ?? "magic:sold-out",
        });
      }
      const priceChanged = control.scenario === "price-changed" || tour.magic === "price-changed";
      let totalMinor = usdToMinorUnits(tour.basePriceUsd, tour.currency) * participants;
      if (priceChanged) totalMinor = applyPercentMinor(totalMinor, 12);
      const totalPrice = Number(formatMinorUnits(totalMinor, tour.currency));

      const cartId = randomTokenId("tk_gyg_cart", 8);
      const expiresAtMs = nowMs + CART_TTL_SECONDS * 1000;
      const cart: StoredCart = {
        cart_id: cartId,
        tour_id: tour.tour_id,
        tour_title: tour.title,
        start_time: startTime,
        participants,
        currency: tour.currency,
        total_price: totalPrice,
        price_changed: priceChanged,
        expiresAtMs,
        consumedByBookingId: null,
      };
      await ctx.store.set(sessionId, `gyg_cart:${cartId}`, cart, CART_TTL_SECONDS);
      return jsonResponse(
        {
          data: {
            cart_id: cartId,
            tour_id: tour.tour_id,
            start_time: startTime,
            participants,
            total_price: totalPrice,
            currency: tour.currency,
            price_changed: priceChanged,
            expires_at: new Date(expiresAtMs).toISOString(),
          },
        },
        { ...gygMeta(ctx, priceChanged ? (control.scenario ?? "magic:price-changed") : control.scenario), status: 201 },
      );
    }

    // 4. POST /1/bookings
    if (path === "/1/bookings") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsed = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return gygError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON",
          parsed.error,
        );
      }
      const rawCartId = parsed.data.cart_id;
      const traveler = asObject(parsed.data.traveler);
      const firstName = traveler ? asNonEmptyString(traveler.first_name) : null;
      const lastName = traveler ? asNonEmptyString(traveler.last_name) : null;
      const email = traveler ? asNonEmptyString(traveler.email) : null;
      if (typeof rawCartId !== "string" || !rawCartId.trim() || !traveler || !firstName || !lastName || !email) {
        return gygError(ctx, 400, "INVALID_INPUT", "cart_id and traveler.{first_name,last_name,email} (strings) are required.");
      }
      const cartIdCheck = validateStorageKeyPart(rawCartId, "cart_id");
      if (!cartIdCheck.ok) {
        return gygError(ctx, 400, "INVALID_INPUT", cartIdCheck.error);
      }
      const cartId = cartIdCheck.value;
      return withSessionLock(
        ctx.store,
        sessionId,
        `gyg_cart_lk:${cartId}`,
        async () => {
          const cart = await ctx.store.get<StoredCart>(sessionId, `gyg_cart:${cartId}`);
          if (
            !cart ||
            control.scenario === "token-expired" ||
            (typeof cart.expiresAtMs === "number" && cart.expiresAtMs <= nowMs)
          ) {
            return gygError(ctx, 410, "CART_EXPIRED", "Shopping cart expired or not found.");
          }
          if (cart.consumedByBookingId) {
            return gygError(ctx, 409, "CART_ALREADY_BOOKED", "This cart has already been confirmed.");
          }
          if (control.scenario === "payment-failed" || email.toLowerCase() === "decline@mock.travelkit.dev") {
            return gygError(ctx, 402, "PAYMENT_FAILED", "Simulated payment failure.", {
              scenarioApplied: control.scenario ?? "magic:payment-failed",
            });
          }

          const rng = createPrng(hashStringToSeed(`${sessionId}:${cartId}`));
          const bookingId = `GYG${randomDigits(rng, 9)}`;
          const booking: StoredGygBooking = {
            booking_id: bookingId,
            booking_hash: randomTokenId("tk_gyg_h", 6),
            status: "confirmed",
            tour_id: cart.tour_id,
            tour_title: cart.tour_title,
            start_time: cart.start_time,
            participants: cart.participants,
            traveler: { first_name: firstName, last_name: lastName, email },
            total_price: cart.total_price,
            currency: cart.currency,
            voucher_code: `TK-VCH-${randomDigits(rng, 6)}`,
            created_at: new Date(nowMs).toISOString(),
          };
          await ctx.store.set(sessionId, `gyg_book:${bookingId}`, booking, BOOKING_TTL_SECONDS);
          cart.consumedByBookingId = bookingId;
          await ctx.store.set(sessionId, `gyg_cart:${cartId}`, cart, CART_TTL_SECONDS);
          return jsonResponse({ data: { booking } }, { ...gygMeta(ctx), status: 201 });
        },
        {
          onContention: () =>
            gygError(ctx, 409, "BOOKING_IN_PROGRESS", `Concurrent booking in progress for cart '${cartId}'.`),
        },
      );
    }

    // 5. GET / DELETE /1/bookings/{booking_id}
    const bookMatch = /^\/1\/bookings\/([^/]+)$/.exec(path);
    if (bookMatch) {
      if (request.method !== "GET" && request.method !== "DELETE") {
        return methodNotAllowed("GET, DELETE, OPTIONS");
      }
      const bookingId = safeDecodePathSegment(bookMatch[1]!);
      if (bookingId === null) {
        return gygError(ctx, 400, "INVALID_INPUT", "Malformed URL-encoded booking_id.");
      }
      const bookingIdCheck = validateStorageKeyPart(bookingId, "booking_id");
      if (!bookingIdCheck.ok) {
        return gygError(ctx, 400, "INVALID_INPUT", bookingIdCheck.error);
      }

      if (request.method === "GET") {
        const booking = await ctx.store.get<StoredGygBooking>(sessionId, `gyg_book:${bookingId}`);
        if (!booking) return gygError(ctx, 404, "BOOKING_NOT_FOUND", `Booking '${bookingId}' not found.`);
        return jsonResponse({ data: { booking } }, gygMeta(ctx));
      }
      if (request.method === "DELETE") {
        return withSessionLock(
          ctx.store,
          sessionId,
          `gyg_bk_lk:${bookingId}`,
          async () => {
            const booking = await ctx.store.get<StoredGygBooking>(sessionId, `gyg_book:${bookingId}`);
            if (!booking) return gygError(ctx, 404, "BOOKING_NOT_FOUND", `Booking '${bookingId}' not found.`);
            if (booking.status === "cancelled") {
              return gygError(ctx, 409, "ALREADY_CANCELLED", `Booking '${bookingId}' is already cancelled.`);
            }
            booking.status = "cancelled";
            booking.cancelled_at = new Date(nowMs).toISOString();
            await ctx.store.set(sessionId, `gyg_book:${bookingId}`, booking, BOOKING_TTL_SECONDS);
            return jsonResponse({ data: { booking } }, gygMeta(ctx));
          },
          {
            onContention: () =>
              gygError(ctx, 409, "CANCELLATION_IN_PROGRESS", `Concurrent cancellation in progress for '${bookingId}'.`),
          },
        );
      }
    }

    return gygError(ctx, 404, "NOT_FOUND", `Unsupported GetYourGuide endpoint: ${request.method} ${path}.`);
  };
}
