import {
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  asArray,
  asFiniteNumber,
  asNonEmptyString,
  asObject,
  asOptionalString,
  asPositiveInt,
  buildPreflightResponse,
  computeTimeoutExtraDelayMs,
  createPrng,
  diffNights,
  formatMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  jsonResponse,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  sleepMs,
  timingSafeEqual,
  todayIsoUtc,
  usdToMinorUnits,
  validateStorageKeyPart,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";

export const RATEHAWK_DEMO_KEY_ID = "tk_etg_key_id";
export const RATEHAWK_DEMO_API_KEY = "tk_etg_demo_secret";

const ORDER_TTL_SECONDS = 30 * 60;
const FORM_HOLD_TTL_SECONDS = 15 * 60;

export interface RateHawkAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface RateHawkCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface StoredEtgOrder {
  order_id: number;
  item_id: number;
  partner_order_id: string;
  book_hash: string;
  hotel_id: string;
  status: "form" | "confirmed" | "cancelled" | "expired";
  amount: string;
  currency_code: string;
  user_email?: string;
  created_at: string;
  expires_at?: string;
  cancelled_at?: string;
}

function rhMeta(ctx: RateHawkCtx, scenarioApplied?: string | null) {
  return {
    provider: "ratehawk",
    providerVersion: "v3",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function rhError(
  ctx: RateHawkCtx,
  status: number,
  errorCode: string,
  detail: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    {
      data: null,
      debug: { detail },
      status: "error",
      error: errorCode,
    },
    { ...rhMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizePath(pathname: string): string {
  const stripped = pathname
    .replace(/^\/ratehawk(?=\/|$)/i, "")
    .replace(/^\/api\/b2b\/v3(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

function verifyBasicAuth(
  headers: Headers,
  authMode: AuthMode,
): { ok: true; keyId: string } | { ok: false; status: 400 | 401; message: string; hint: string } {
  if (authMode === "permissive") return { ok: true, keyId: RATEHAWK_DEMO_KEY_ID };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Basic\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      message: `Missing HTTP Basic credentials. Use Basic base64(${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}).`,
      hint: "missing-basic-auth",
    };
  }
  let decoded = "";
  try {
    decoded = atob(auth.replace(/^Basic\s+/i, "").trim());
  } catch {
    return { ok: false, status: 401, message: "Malformed Basic auth base64 header.", hint: "invalid-basic-auth" };
  }
  const idx = decoded.indexOf(":");
  if (idx <= 0) {
    return { ok: false, status: 401, message: "Basic auth must encode KEY_ID:API_KEY.", hint: "invalid-basic-auth" };
  }
  const keyId = decoded.slice(0, idx);
  const apiKey = decoded.slice(idx + 1);
  const expected =
    keyId === RATEHAWK_DEMO_KEY_ID
      ? RATEHAWK_DEMO_API_KEY
      : /^tk_[a-zA-Z0-9_-]{2,64}$/.test(keyId)
        ? `${keyId}_secret`
        : null;
  if (!expected) {
    return {
      ok: false,
      status: 400,
      message: `Refusing non-demo RateHawk KEY_ID. Use '${RATEHAWK_DEMO_KEY_ID}' / '${RATEHAWK_DEMO_API_KEY}'.`,
      hint: "non-demo-credentials-blocked",
    };
  }
  if (!timingSafeEqual(apiKey, expected)) {
    return { ok: false, status: 401, message: "Invalid RateHawk API_KEY.", hint: "invalid-api-key" };
  }
  return { ok: true, keyId };
}

export function createRateHawkHandler(options: RateHawkAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleRateHawkRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "ratehawk",
        providerVersion: "v3",
      });
    }

    const auth = verifyBasicAuth(request.headers, control.authMode);
    if (!auth.ok) {
      return jsonResponse(
        { data: null, debug: { detail: auth.message }, status: "error", error: "invalid_auth" },
        {
          status: auth.status,
          provider: "ratehawk",
          providerVersion: "v3",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `rh:${auth.keyId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: RateHawkCtx = {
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
      return rhError(ctx, 429, "endpoint_exceeded_limit", "Rate limit exceeded.", {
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
      return rhError(ctx, 429, "endpoint_exceeded_limit", "Simulated ETG 429 rate limit.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return rhError(ctx, 500, "unknown_error", "Simulated ETG 500 error.", { scenarioApplied: "upstream-500" });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) await sleep(extraDelay);
      return rhError(ctx, 504, "timeout", "Simulated ETG 504 timeout.", { scenarioApplied: "timeout" });
    }

    const methodNotAllowed = (allow: string) =>
      rhError(ctx, 405, "method_not_allowed", `HTTP ${request.method} not allowed on ${path}. Allowed: ${allow}.`, {
        headers: { Allow: allow },
      });

    // 1. POST /search/serp/region
    if (path === "/search/serp/region") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);

      const b = parsedBody.data;
      const currencyCheck = asOptionalString(b.currency);
      const residencyCheck = asOptionalString(b.residency);
      if (
        typeof b.checkin !== "string" ||
        typeof b.checkout !== "string" ||
        !currencyCheck.ok ||
        !residencyCheck.ok
      ) {
        return rhError(ctx, 400, "invalid_params", "checkin, checkout, and optional currency/residency must be strings.");
      }
      if (b.region_id !== undefined && b.region_id !== null && asPositiveInt(b.region_id) === null) {
        return rhError(ctx, 400, "invalid_params", "region_id must be a positive integer.");
      }
      if (b.guests !== undefined && b.guests !== null) {
        const guestsArr = asArray(b.guests);
        if (!guestsArr || guestsArr.some((g) => !asObject(g))) {
          return rhError(ctx, 400, "invalid_params", "guests must be an array of guest objects.");
        }
      }
      const todayIso = todayIsoUtc(new Date(nowMs));
      const nights = diffNights(b.checkin, b.checkout);
      if (!parseIsoDate(b.checkin) || b.checkin < todayIso || !parseIsoDate(b.checkout) || !nights || nights < 1) {
        return rhError(ctx, 400, "invalid_params", "checkin and checkout must be valid future YYYY-MM-DD dates.");
      }
      if (b.region_id === 99005) {
        return rhError(ctx, 429, "endpoint_exceeded_limit", "Magic region_id 99005 rate limit.", {
          headers: { "Retry-After": "15" },
          scenarioApplied: "magic:rate-limit",
        });
      }
      if (b.region_id === 99004 || control.scenario === "empty-result") {
        return jsonResponse(
          { data: { hotels: [], total_hotels: 0 }, debug: null, status: "ok", error: null },
          rhMeta(ctx, control.scenario ?? "magic:empty-result"),
        );
      }

      const currency = (currencyCheck.value?.trim() || "EUR").toUpperCase();
      const baseMinor = usdToMinorUnits(140 * nights, currency);
      const amount = formatMinorUnits(baseMinor, currency);

      return jsonResponse(
        {
          data: {
            hotels: [
              {
                id: "tk_etg_bosphorus_grand",
                rates: [
                  {
                    match_hash: "m-tk-001",
                    book_hash: `h-tk-bosphorus-${nights}-${currency}`,
                    meal: "breakfast",
                    room_name: "Superior Double Room",
                    payment_options: {
                      payment_types: [{ amount, show_amount: amount, currency_code: currency, type: "deposit" }],
                    },
                  },
                ],
              },
              {
                id: "tk_etg_galata_boutique",
                rates: [
                  {
                    match_hash: "m-tk-002",
                    book_hash: `h-tk-galata-${nights}-${currency}`,
                    meal: "nomeal",
                    room_name: "Standard Queen Room",
                    payment_options: {
                      payment_types: [
                        {
                          amount: formatMinorUnits(usdToMinorUnits(110 * nights, currency), currency),
                          show_amount: formatMinorUnits(usdToMinorUnits(110 * nights, currency), currency),
                          currency_code: currency,
                          type: "deposit",
                        },
                      ],
                    },
                  },
                ],
              },
            ],
            total_hotels: 2,
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx),
      );
    }

    // 2. POST /search/hp
    if (path === "/search/hp") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<{
        id?: string;
        checkin?: string;
        checkout?: string;
        currency?: string;
      }>(request, MAX_REQUEST_BODY_BYTES);
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);
      const b = parsedBody.data;
      if (
        typeof b.id !== "string" ||
        !b.id.trim() ||
        typeof b.checkin !== "string" ||
        typeof b.checkout !== "string" ||
        (b.currency !== undefined && typeof b.currency !== "string")
      ) {
        return rhError(ctx, 400, "invalid_params", "id, checkin, checkout, and optional currency must be strings.");
      }
      const nights = diffNights(b.checkin, b.checkout);
      if (!nights || nights < 1) {
        return rhError(ctx, 400, "invalid_params", "id, checkin and checkout are required.");
      }
      const currency = (b.currency ?? "EUR").toUpperCase();
      const isGalata = b.id === "tk_etg_galata_boutique" || b.id.includes("galata");
      const nightlyUsd = isGalata ? 110 : 140;
      const roomName = isGalata
        ? "Deluxe Bosphorus Room (Free Cancellation)"
        : "Superior Double Room (Free Cancellation)";
      const amount = formatMinorUnits(usdToMinorUnits(nightlyUsd * nights, currency), currency);
      return jsonResponse(
        {
          data: {
            hotels: [
              {
                id: b.id,
                rates: [
                  {
                    book_hash: `h-tk-${b.id}-${nights}-${currency}`,
                    meal: "breakfast",
                    room_name: roomName,
                    payment_options: {
                      payment_types: [{ amount, show_amount: amount, currency_code: currency, type: "deposit" }],
                    },
                  },
                ],
              },
            ],
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx),
      );
    }

    // 3. POST /hotel/prebook
    const resolveHashQuote = (rawHash: string, forcePriceChange: boolean) => {
      const stripped = rawHash.startsWith("p-") ? rawHash.slice(2) : rawHash;
      let hotelId = "tk_etg_bosphorus_grand";
      let roomName = "Superior Double Room";
      let nightlyUsd = 140;
      let nights = 2;
      let currency = "EUR";

      const m = /^h-tk-(.+)-(\d+)-([A-Z]{3})$/.exec(stripped);
      if (m) {
        const rawHotel = m[1]!;
        nights = Math.max(1, Number(m[2]));
        currency = m[3]!;
        if (rawHotel === "bosphorus") {
          hotelId = "tk_etg_bosphorus_grand";
          roomName = "Superior Double Room";
          nightlyUsd = 140;
        } else if (rawHotel === "galata" || rawHotel === "tk_etg_galata_boutique") {
          hotelId = "tk_etg_galata_boutique";
          roomName = "Standard Queen Room";
          nightlyUsd = 110;
        } else {
          hotelId = rawHotel;
          roomName = rawHotel.includes("galata")
            ? "Standard Queen Room (Free Cancellation)"
            : "Superior Double Room (Free Cancellation)";
          nightlyUsd = rawHotel.includes("galata") ? 110 : 140;
        }
      }

      const priceChanged = forcePriceChange || rawHash.includes("price_changed");
      const baseMinor = usdToMinorUnits(nightlyUsd * nights, currency);
      const finalMinor = priceChanged ? applyPercentMinor(baseMinor, 12) : baseMinor;
      return {
        hotelId,
        roomName,
        currency,
        amount: formatMinorUnits(finalMinor, currency),
        priceChanged,
      };
    };

    if (path === "/hotel/prebook") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);
      const hash = asNonEmptyString(parsedBody.data.hash) ?? "";
      if (!hash) return rhError(ctx, 400, "invalid_params", "hash (book_hash) is required and must be a non-empty string.");
      if (
        parsedBody.data.price_increase_percent !== undefined &&
        parsedBody.data.price_increase_percent !== null &&
        asFiniteNumber(parsedBody.data.price_increase_percent) === null
      ) {
        return rhError(ctx, 400, "invalid_params", "price_increase_percent must be a finite number.");
      }

      if (hash.includes("sold_out") || control.scenario === "sold-out") {
        return rhError(ctx, 422, "no_available_rates", "Selected book_hash is no longer available.", {
          scenarioApplied: control.scenario ?? "magic:sold-out",
        });
      }
      const quote = resolveHashQuote(hash, control.scenario === "price-changed");
      const prebookHash = hash.startsWith("p-") ? hash : `p-${hash}`;
      await ctx.store.set(
        sessionId,
        `rh_pb:${prebookHash}`,
        { hotelId: quote.hotelId, roomName: quote.roomName, amount: quote.amount, currency: quote.currency },
        ORDER_TTL_SECONDS,
      );

      return jsonResponse(
        {
          data: {
            hotels: [
              {
                id: quote.hotelId,
                rates: [
                  {
                    book_hash: prebookHash,
                    room_name: quote.roomName,
                    payment_options: {
                      payment_types: [
                        { amount: quote.amount, show_amount: quote.amount, currency_code: quote.currency, type: "deposit" },
                      ],
                    },
                  },
                ],
              },
            ],
            changes: { price_changed: quote.priceChanged },
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx, quote.priceChanged ? (control.scenario ?? "magic:price-changed") : null),
      );
    }

    // 4. POST /hotel/order/booking/form
    if (path === "/hotel/order/booking/form") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);

      const b = parsedBody.data;
      const partnerOrderId = asNonEmptyString(b.partner_order_id);
      const bookHash = asNonEmptyString(b.book_hash);
      const langCheck = asOptionalString(b.language);
      const ipCheck = asOptionalString(b.user_ip);
      if (!partnerOrderId || !bookHash) {
        return rhError(ctx, 400, "invalid_params", "partner_order_id and book_hash must be non-empty strings.");
      }
      if (!langCheck.ok || !ipCheck.ok) {
        return rhError(ctx, 400, "invalid_params", "language and user_ip must be strings.");
      }
      const idCheck = validateStorageKeyPart(partnerOrderId, "partner_order_id");
      if (!idCheck.ok) return rhError(ctx, 400, "invalid_params", idCheck.error);
      const hashKeyCheck = validateStorageKeyPart(bookHash, "book_hash");
      if (!hashKeyCheck.ok) return rhError(ctx, 400, "invalid_params", hashKeyCheck.error);

      const existing = await ctx.store.get<StoredEtgOrder>(sessionId, `rh_ord:${partnerOrderId}`);
      if (existing) {
        return jsonResponse(
          {
            data: {
              order_id: existing.order_id,
              partner_order_id: existing.partner_order_id,
              item_id: existing.item_id,
              payment_types: [{ type: "deposit", amount: existing.amount, currency_code: existing.currency_code }],
            },
            debug: null,
            status: "ok",
            error: null,
          },
          rhMeta(ctx),
        );
      }

      const storedPrebook = await ctx.store.get<{
        hotelId: string;
        roomName: string;
        amount: string;
        currency: string;
      }>(sessionId, `rh_pb:${bookHash}`);
      const quote = storedPrebook ?? resolveHashQuote(bookHash, false);

      const rng = createPrng(hashStringToSeed(`${sessionId}:${partnerOrderId}:${bookHash}`));
      const orderId = Number(randomDigits(rng, 8));
      const itemId = orderId + 1;
      const expiresAt = new Date(nowMs + FORM_HOLD_TTL_SECONDS * 1000).toISOString();
      const order: StoredEtgOrder = {
        order_id: orderId,
        item_id: itemId,
        partner_order_id: partnerOrderId,
        book_hash: bookHash,
        hotel_id: quote.hotelId,
        status: "form",
        amount: quote.amount,
        currency_code: quote.currency,
        created_at: new Date(nowMs).toISOString(),
        expires_at: expiresAt,
      };
      await ctx.store.set(sessionId, `rh_ord:${partnerOrderId}`, order, ORDER_TTL_SECONDS);

      return jsonResponse(
        {
          data: {
            order_id: order.order_id,
            partner_order_id: order.partner_order_id,
            item_id: order.item_id,
            expires_at: expiresAt,
            payment_types: [{ type: "deposit", amount: order.amount, currency_code: order.currency_code }],
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx),
      );
    }

    // 5. POST /hotel/order/booking/finish
    if (path === "/hotel/order/booking/finish") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);

      const partnerObj = asObject(parsedBody.data.partner);
      const partnerOrderId = partnerObj ? (asNonEmptyString(partnerObj.partner_order_id) ?? "") : "";
      if (!partnerOrderId) return rhError(ctx, 400, "invalid_params", "partner.partner_order_id must be a non-empty string.");
      const idCheck = validateStorageKeyPart(partnerOrderId, "partner_order_id");
      if (!idCheck.ok) return rhError(ctx, 400, "invalid_params", idCheck.error);

      let userEmail: string | undefined;
      if (parsedBody.data.user !== undefined && parsedBody.data.user !== null) {
        const userObj = asObject(parsedBody.data.user);
        if (!userObj) return rhError(ctx, 400, "invalid_params", "user must be an object.");
        const emailCheck = asOptionalString(userObj.email);
        if (!emailCheck.ok) return rhError(ctx, 400, "invalid_params", "user.email must be a string.");
        userEmail = emailCheck.value;
      }
      if (parsedBody.data.rooms !== undefined && parsedBody.data.rooms !== null) {
        const roomsArr = asArray(parsedBody.data.rooms);
        if (!roomsArr || roomsArr.some((r) => !asObject(r))) {
          return rhError(ctx, 400, "invalid_params", "rooms must be an array of room objects.");
        }
      }
      if (
        parsedBody.data.payment_type !== undefined &&
        parsedBody.data.payment_type !== null &&
        !asObject(parsedBody.data.payment_type)
      ) {
        return rhError(ctx, 400, "invalid_params", "payment_type must be an object.");
      }

      const order = await ctx.store.get<StoredEtgOrder>(sessionId, `rh_ord:${partnerOrderId}`);
      if (!order) return rhError(ctx, 404, "order_not_found", `Order '${partnerOrderId}' not found. Call /hotel/order/booking/form first.`);
      if (order.status === "cancelled") {
        return rhError(
          ctx,
          409,
          "order_already_cancelled",
          `Order '${partnerOrderId}' is cancelled and cannot be confirmed.`,
        );
      }
      if (
        order.status === "expired" ||
        (order.status === "form" && order.expires_at && Date.parse(order.expires_at) <= nowMs)
      ) {
        const wasForm = order.status === "form";
        order.status = "expired";
        await ctx.store.set(sessionId, `rh_ord:${partnerOrderId}`, order, ORDER_TTL_SECONDS);
        if (wasForm) {
          await recordSessionWebhookEvent(ctx.store, sessionId, {
            provider: "ratehawk",
            eventType: "order.expired",
            resourceId: partnerOrderId,
            nowMs,
            fallbackSessionId: control.sessionId ? null : "default",
            payload: {
              order_id: order.order_id,
              partner_order_id: partnerOrderId,
              status: "expired",
              expires_at: order.expires_at,
            },
          });
        }
        return rhError(
          ctx,
          410,
          "order_expired",
          `Booking form hold for '${partnerOrderId}' expired at ${order.expires_at ?? "unknown"}.`,
        );
      }
      if (
        control.scenario === "payment-failed" ||
        userEmail?.toLowerCase() === "decline@mock.travelkit.dev"
      ) {
        return rhError(ctx, 402, "insufficient_b2b_balance", "Simulated RateHawk B2B deposit/payment decline.", {
          scenarioApplied: control.scenario ?? "magic:payment-failed",
        });
      }

      order.status = "confirmed";
      order.user_email = userEmail;
      await ctx.store.set(sessionId, `rh_ord:${partnerOrderId}`, order, ORDER_TTL_SECONDS);
      await recordSessionWebhookEvent(ctx.store, sessionId, {
        provider: "ratehawk",
        eventType: "order.confirmed",
        resourceId: partnerOrderId,
        nowMs,
        fallbackSessionId: control.sessionId ? null : "default",
        payload: {
          order_id: order.order_id,
          partner_order_id: partnerOrderId,
          status: "confirmed",
        },
      });

      return jsonResponse(
        {
          data: {
            order_id: order.order_id,
            partner_order_id: order.partner_order_id,
            status: "ok",
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx),
      );
    }

    // 6. POST /hotel/order/cancel
    if (path === "/hotel/order/cancel") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);

      const partnerOrderId = asNonEmptyString(parsedBody.data.partner_order_id) ?? "";
      if (!partnerOrderId) return rhError(ctx, 400, "invalid_params", "partner_order_id must be a non-empty string.");
      const idCheck = validateStorageKeyPart(partnerOrderId, "partner_order_id");
      if (!idCheck.ok) return rhError(ctx, 400, "invalid_params", idCheck.error);

      const order = await ctx.store.get<StoredEtgOrder>(sessionId, `rh_ord:${partnerOrderId}`);
      if (!order) return rhError(ctx, 404, "order_not_found", `Order '${partnerOrderId}' not found.`);
      if (order.status === "cancelled") {
        return rhError(ctx, 409, "order_already_cancelled", `Order '${partnerOrderId}' is already cancelled.`);
      }
      order.status = "cancelled";
      order.cancelled_at = new Date(nowMs).toISOString();
      await ctx.store.set(sessionId, `rh_ord:${partnerOrderId}`, order, ORDER_TTL_SECONDS);
      await recordSessionWebhookEvent(ctx.store, sessionId, {
        provider: "ratehawk",
        eventType: "order.cancelled",
        resourceId: partnerOrderId,
        nowMs,
        fallbackSessionId: control.sessionId ? null : "default",
        payload: {
          order_id: order.order_id,
          partner_order_id: partnerOrderId,
          status: "cancelled",
        },
      });

      return jsonResponse(
        {
          data: {
            partner_order_id: order.partner_order_id,
            amount_payable: { amount: "0.00", currency_code: order.currency_code },
            amount_refunded: { amount: order.amount, currency_code: order.currency_code },
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx),
      );
    }

    return rhError(ctx, 404, "not_found", `Unsupported RateHawk v3 endpoint: ${request.method} ${path}.`);
  };
}
