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
  getCurrencyMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  isSupportedCurrency,
  jsonResponse,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  setManyEntries,
  sleepMs,
  timingSafeEqual,
  todayIsoUtc,
  usdToMinorUnits,
  validateStorageKeyPart,
  withSessionLock,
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

interface StoredEtgQuote {
  hotelId: string;
  roomName: string;
  amount: string;
  amountMinor: number;
  currency: string;
  paymentType: string;
  magicBehavior?: "none" | "price-changed" | "sold-out";
}

interface StoredEtgOrder {
  order_id: number;
  item_id: number;
  partner_order_id: string;
  book_hash: string;
  hotel_id: string;
  status: "form" | "confirmed" | "cancelled" | "expired";
  amount: string;
  amount_minor: number;
  currency_code: string;
  payment_type: string;
  user_email?: string;
  created_at: string;
  expires_at?: string;
  cancelled_at?: string;
}

function parsePositiveDecimalToMinorUnits(raw: unknown, currency: string): number | null {
  const minorUnits = getCurrencyMinorUnits(currency);
  let normalized: string;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    normalized = raw.toFixed(minorUnits);
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
    normalized = trimmed;
  } else {
    return null;
  }
  const [wholePart, fracPart = ""] = normalized.split(".");
  if (fracPart.length > minorUnits && fracPart.slice(minorUnits).replace(/0/g, "").length > 0) {
    return null;
  }
  const paddedFrac = fracPart.slice(0, minorUnits).padEnd(minorUnits, "0");
  const whole = Number.parseInt(wholePart!, 10);
  const frac = minorUnits > 0 ? Number.parseInt(paddedFrac, 10) : 0;
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(frac)) return null;
  const total = whole * 10 ** minorUnits + frac;
  return Number.isSafeInteger(total) && total > 0 ? total : null;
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
      if (!isSupportedCurrency(currency)) {
        return rhError(ctx, 400, "invalid_params", `Unsupported currency '${currency}'.`);
      }
      const bosphorusMinor = usdToMinorUnits(140 * nights, currency);
      const bosphorusAmount = formatMinorUnits(bosphorusMinor, currency);
      const bosphorusHash = `h-tk-bosphorus-${nights}-${currency}`;

      const galataMinor = usdToMinorUnits(110 * nights, currency);
      const galataAmount = formatMinorUnits(galataMinor, currency);
      const galataHash = `h-tk-galata-${nights}-${currency}`;

      await setManyEntries(ctx.store, sessionId, [
        {
          key: `rh_offer:${bosphorusHash}`,
          value: {
            hotelId: "tk_etg_bosphorus_grand",
            roomName: "Superior Double Room",
            amount: bosphorusAmount,
            amountMinor: bosphorusMinor,
            currency,
            paymentType: "deposit",
            magicBehavior: "none",
          } satisfies StoredEtgQuote,
          ttlSeconds: ORDER_TTL_SECONDS,
        },
        {
          key: `rh_offer:${galataHash}`,
          value: {
            hotelId: "tk_etg_galata_boutique",
            roomName: "Standard Queen Room",
            amount: galataAmount,
            amountMinor: galataMinor,
            currency,
            paymentType: "deposit",
            magicBehavior: "none",
          } satisfies StoredEtgQuote,
          ttlSeconds: ORDER_TTL_SECONDS,
        },
      ]);

      return jsonResponse(
        {
          data: {
            hotels: [
              {
                id: "tk_etg_bosphorus_grand",
                rates: [
                  {
                    match_hash: "m-tk-001",
                    book_hash: bosphorusHash,
                    meal: "breakfast",
                    room_name: "Superior Double Room",
                    payment_options: {
                      payment_types: [
                        { amount: bosphorusAmount, show_amount: bosphorusAmount, currency_code: currency, type: "deposit" },
                      ],
                    },
                  },
                ],
              },
              {
                id: "tk_etg_galata_boutique",
                rates: [
                  {
                    match_hash: "m-tk-002",
                    book_hash: galataHash,
                    meal: "nomeal",
                    room_name: "Standard Queen Room",
                    payment_options: {
                      payment_types: [
                        {
                          amount: galataAmount,
                          show_amount: galataAmount,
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
      const hotelIdCheck = validateStorageKeyPart(b.id, "id", 180);
      if (!hotelIdCheck.ok) {
        return rhError(ctx, 400, "invalid_params", hotelIdCheck.error);
      }
      const hotelId = hotelIdCheck.value;
      const nights = diffNights(b.checkin, b.checkout);
      if (!nights || nights < 1) {
        return rhError(ctx, 400, "invalid_params", "id, checkin and checkout are required.");
      }
      const currency = (b.currency ?? "EUR").trim().toUpperCase();
      if (!isSupportedCurrency(currency)) {
        return rhError(ctx, 400, "invalid_params", `Unsupported currency '${currency}'.`);
      }
      const isGalata = hotelId === "tk_etg_galata_boutique" || hotelId.includes("galata");
      const nightlyUsd = isGalata ? 110 : 140;
      const roomName = isGalata
        ? "Deluxe Bosphorus Room (Free Cancellation)"
        : "Superior Double Room (Free Cancellation)";
      const amountMinor = usdToMinorUnits(nightlyUsd * nights, currency);
      const amount = formatMinorUnits(amountMinor, currency);
      const bookHash = `h-tk-${hotelId}-${nights}-${currency}`;
      const magicBehavior: StoredEtgQuote["magicBehavior"] = hotelId.includes("sold_out")
        ? "sold-out"
        : hotelId.includes("price_changed")
          ? "price-changed"
          : "none";

      await ctx.store.set<StoredEtgQuote>(
        sessionId,
        `rh_offer:${bookHash}`,
        {
          hotelId,
          roomName,
          amount,
          amountMinor,
          currency,
          paymentType: "deposit",
          magicBehavior,
        },
        ORDER_TTL_SECONDS,
      );

      return jsonResponse(
        {
          data: {
            hotels: [
              {
                id: hotelId,
                rates: [
                  {
                    book_hash: bookHash,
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
    if (path === "/hotel/prebook") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return rhError(ctx, parsedBody.status, "invalid_params", parsedBody.error);
      const hash = asNonEmptyString(parsedBody.data.hash) ?? "";
      if (!hash) return rhError(ctx, 400, "invalid_params", "hash (book_hash) is required and must be a non-empty string.");
      const hashKeyCheck = validateStorageKeyPart(hash, "hash");
      if (!hashKeyCheck.ok) return rhError(ctx, 400, "invalid_params", hashKeyCheck.error);
      const validHash = hashKeyCheck.value;
      if (
        parsedBody.data.price_increase_percent !== undefined &&
        parsedBody.data.price_increase_percent !== null &&
        asFiniteNumber(parsedBody.data.price_increase_percent) === null
      ) {
        return rhError(ctx, 400, "invalid_params", "price_increase_percent must be a finite number.");
      }

      if (control.scenario === "sold-out") {
        return rhError(ctx, 422, "no_available_rates", "Selected book_hash is no longer available.", {
          scenarioApplied: "sold-out",
        });
      }

      const storedQuote =
        (await ctx.store.get<StoredEtgQuote>(sessionId, `rh_offer:${validHash}`)) ??
        (await ctx.store.get<StoredEtgQuote>(sessionId, `rh_pb:${validHash}`));
      if (!storedQuote) {
        return rhError(
          ctx,
          422,
          "book_hash_not_found",
          `book_hash '${validHash}' was not found or has expired in this session. Fetch a valid book_hash from /search/serp/region or /search/hp first.`,
        );
      }
      if (storedQuote.magicBehavior === "sold-out") {
        return rhError(ctx, 422, "no_available_rates", "Selected book_hash is no longer available.", {
          scenarioApplied: "magic:sold-out",
        });
      }

      const priceChanged =
        control.scenario === "price-changed" || storedQuote.magicBehavior === "price-changed";
      const finalMinor = priceChanged
        ? applyPercentMinor(storedQuote.amountMinor, 12)
        : storedQuote.amountMinor;
      const finalAmount = formatMinorUnits(finalMinor, storedQuote.currency);
      const prebookHash = validHash.startsWith("p-") ? validHash : `p-${validHash}`;

      await ctx.store.set<StoredEtgQuote>(
        sessionId,
        `rh_pb:${prebookHash}`,
        {
          hotelId: storedQuote.hotelId,
          roomName: storedQuote.roomName,
          amount: finalAmount,
          amountMinor: finalMinor,
          currency: storedQuote.currency,
          paymentType: storedQuote.paymentType,
          magicBehavior: "none",
        },
        ORDER_TTL_SECONDS,
      );

      return jsonResponse(
        {
          data: {
            hotels: [
              {
                id: storedQuote.hotelId,
                rates: [
                  {
                    book_hash: prebookHash,
                    room_name: storedQuote.roomName,
                    payment_options: {
                      payment_types: [
                        {
                          amount: finalAmount,
                          show_amount: finalAmount,
                          currency_code: storedQuote.currency,
                          type: storedQuote.paymentType,
                        },
                      ],
                    },
                  },
                ],
              },
            ],
            changes: { price_changed: priceChanged },
          },
          debug: null,
          status: "ok",
          error: null,
        },
        rhMeta(ctx, priceChanged ? (control.scenario ?? "magic:price-changed") : null),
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
      const validPartnerOrderId = idCheck.value;
      const validBookHash = hashKeyCheck.value;

      return withSessionLock(
        ctx.store,
        sessionId,
        `rh_ord_lk:${validPartnerOrderId}`,
        async () => {
          const existing = await ctx.store.get<StoredEtgOrder>(
            sessionId,
            `rh_ord:${validPartnerOrderId}`,
          );
          if (existing) {
            if (existing.book_hash !== validBookHash) {
              return rhError(
                ctx,
                409,
                "duplicate_partner_order_id",
                `partner_order_id '${validPartnerOrderId}' was already created with a different book_hash.`,
              );
            }
            return jsonResponse(
              {
                data: {
                  order_id: existing.order_id,
                  partner_order_id: existing.partner_order_id,
                  item_id: existing.item_id,
                  payment_types: [
                    {
                      type: existing.payment_type || "deposit",
                      amount: existing.amount,
                      currency_code: existing.currency_code,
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

          const quote =
            (await ctx.store.get<StoredEtgQuote>(sessionId, `rh_pb:${validBookHash}`)) ??
            (await ctx.store.get<StoredEtgQuote>(sessionId, `rh_offer:${validBookHash}`));
          if (!quote) {
            return rhError(
              ctx,
              422,
              "book_hash_not_found",
              `book_hash '${validBookHash}' was not found or has expired in this session. Obtain a valid book_hash via /search/serp/region, /search/hp, or /hotel/prebook first.`,
            );
          }

          const rng = createPrng(
            hashStringToSeed(`${sessionId}:${validPartnerOrderId}:${validBookHash}`),
          );
          const orderId = Number(randomDigits(rng, 8));
          const itemId = orderId + 1;
          const expiresAt = new Date(nowMs + FORM_HOLD_TTL_SECONDS * 1000).toISOString();
          const order: StoredEtgOrder = {
            order_id: orderId,
            item_id: itemId,
            partner_order_id: validPartnerOrderId,
            book_hash: validBookHash,
            hotel_id: quote.hotelId,
            status: "form",
            amount: quote.amount,
            amount_minor: quote.amountMinor,
            currency_code: quote.currency,
            payment_type: quote.paymentType || "deposit",
            created_at: new Date(nowMs).toISOString(),
            expires_at: expiresAt,
          };
          await ctx.store.set(sessionId, `rh_ord:${validPartnerOrderId}`, order, ORDER_TTL_SECONDS);

          return jsonResponse(
            {
              data: {
                order_id: order.order_id,
                partner_order_id: order.partner_order_id,
                item_id: order.item_id,
                expires_at: expiresAt,
                payment_types: [
                  {
                    type: order.payment_type,
                    amount: order.amount,
                    currency_code: order.currency_code,
                  },
                ],
              },
              debug: null,
              status: "ok",
              error: null,
            },
            rhMeta(ctx),
          );
        },
        {
          onContention: () =>
            rhError(
              ctx,
              409,
              "order_in_progress",
              `Concurrent booking form creation in progress for '${validPartnerOrderId}'. Retry shortly.`,
            ),
        },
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
      const validPartnerOrderId = idCheck.value;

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

      const payObj = asObject(parsedBody.data.payment_type);
      if (!payObj) {
        return rhError(
          ctx,
          400,
          "invalid_params",
          "payment_type is required and must be an object containing type, amount, and currency_code.",
        );
      }
      const payType = asNonEmptyString(payObj.type);
      if (!payType) {
        return rhError(
          ctx,
          400,
          "invalid_params",
          "payment_type.type is required and must be a non-empty string (e.g. 'deposit').",
        );
      }
      const payCurrencyRaw = asNonEmptyString(payObj.currency_code);
      if (!payCurrencyRaw) {
        return rhError(
          ctx,
          400,
          "invalid_params",
          "payment_type.currency_code is required and must be a non-empty ISO 4217 currency code.",
        );
      }
      const payCurrency = payCurrencyRaw.toUpperCase();
      if (!isSupportedCurrency(payCurrency)) {
        return rhError(
          ctx,
          422,
          "invalid_currency",
          `Unsupported payment currency '${payCurrency}'.`,
        );
      }
      const parsedAmountMinor = parsePositiveDecimalToMinorUnits(payObj.amount, payCurrency);
      if (parsedAmountMinor === null) {
        return rhError(
          ctx,
          400,
          "invalid_params",
          `payment_type.amount must be a valid positive decimal amount for ${payCurrency}.`,
        );
      }
      const requestedPayment = {
        type: payType,
        currencyCode: payCurrency,
        amountMinor: parsedAmountMinor,
        rawAmount: String(payObj.amount),
      };

      return withSessionLock(
        ctx.store,
        sessionId,
        `rh_ord_lk:${validPartnerOrderId}`,
        async () => {
          const order = await ctx.store.get<StoredEtgOrder>(
            sessionId,
            `rh_ord:${validPartnerOrderId}`,
          );
          if (!order) {
            return rhError(
              ctx,
              404,
              "order_not_found",
              `Order '${validPartnerOrderId}' not found. Call /hotel/order/booking/form first.`,
            );
          }
          if (order.status === "cancelled") {
            return rhError(
              ctx,
              409,
              "order_already_cancelled",
              `Order '${validPartnerOrderId}' is cancelled and cannot be confirmed.`,
            );
          }
          if (
            order.status === "expired" ||
            (order.status === "form" && order.expires_at && Date.parse(order.expires_at) <= nowMs)
          ) {
            const wasForm = order.status === "form";
            order.status = "expired";
            await ctx.store.set(sessionId, `rh_ord:${validPartnerOrderId}`, order, ORDER_TTL_SECONDS);
            if (wasForm) {
              await recordSessionWebhookEvent(ctx.store, sessionId, {
                provider: "ratehawk",
                eventType: "order.expired",
                resourceId: validPartnerOrderId,
                nowMs,
                fallbackSessionId: control.sessionId ? null : "default",
                payload: {
                  order_id: order.order_id,
                  partner_order_id: validPartnerOrderId,
                  status: "expired",
                  expires_at: order.expires_at,
                },
              });
            }
            return rhError(
              ctx,
              410,
              "order_expired",
              `Booking form hold for '${validPartnerOrderId}' expired at ${order.expires_at ?? "unknown"}.`,
            );
          }

          const expectedType = order.payment_type || "deposit";
          if (requestedPayment.type !== expectedType) {
            return rhError(
              ctx,
              422,
              "invalid_payment_type",
              `Expected payment_type.type '${expectedType}', received '${requestedPayment.type}'.`,
            );
          }
          if (requestedPayment.currencyCode !== order.currency_code) {
            return rhError(
              ctx,
              422,
              "payment_currency_mismatch",
              `Expected payment currency '${order.currency_code}', received '${requestedPayment.currencyCode}'.`,
            );
          }
          const expectedMinor =
            typeof order.amount_minor === "number"
              ? order.amount_minor
              : parsePositiveDecimalToMinorUnits(order.amount, order.currency_code);
          if (expectedMinor === null || requestedPayment.amountMinor !== expectedMinor) {
            return rhError(
              ctx,
              422,
              "payment_amount_mismatch",
              `Expected payment amount ${order.amount} ${order.currency_code}, received ${requestedPayment.rawAmount} ${requestedPayment.currencyCode}.`,
            );
          }

          if (order.status === "confirmed") {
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
          await ctx.store.set(sessionId, `rh_ord:${validPartnerOrderId}`, order, ORDER_TTL_SECONDS);
          await recordSessionWebhookEvent(ctx.store, sessionId, {
            provider: "ratehawk",
            eventType: "order.confirmed",
            resourceId: validPartnerOrderId,
            nowMs,
            fallbackSessionId: control.sessionId ? null : "default",
            payload: {
              order_id: order.order_id,
              partner_order_id: validPartnerOrderId,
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
        },
        {
          onContention: () =>
            rhError(
              ctx,
              409,
              "order_in_progress",
              `Concurrent booking finish in progress for '${validPartnerOrderId}'. Retry shortly.`,
            ),
        },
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
      const validPartnerOrderId = idCheck.value;

      return withSessionLock(
        ctx.store,
        sessionId,
        `rh_ord_lk:${validPartnerOrderId}`,
        async () => {
          const order = await ctx.store.get<StoredEtgOrder>(
            sessionId,
            `rh_ord:${validPartnerOrderId}`,
          );
          if (!order) return rhError(ctx, 404, "order_not_found", `Order '${validPartnerOrderId}' not found.`);
          if (order.status === "cancelled") {
            return rhError(ctx, 409, "order_already_cancelled", `Order '${validPartnerOrderId}' is already cancelled.`);
          }
          const wasConfirmed = order.status === "confirmed";
          order.status = "cancelled";
          order.cancelled_at = new Date(nowMs).toISOString();
          await ctx.store.set(sessionId, `rh_ord:${validPartnerOrderId}`, order, ORDER_TTL_SECONDS);
          await recordSessionWebhookEvent(ctx.store, sessionId, {
            provider: "ratehawk",
            eventType: "order.cancelled",
            resourceId: validPartnerOrderId,
            nowMs,
            fallbackSessionId: control.sessionId ? null : "default",
            payload: {
              order_id: order.order_id,
              partner_order_id: validPartnerOrderId,
              status: "cancelled",
            },
          });

          const zeroAmount = formatMinorUnits(0, order.currency_code);
          const refundedAmount = wasConfirmed ? order.amount : zeroAmount;

          return jsonResponse(
            {
              data: {
                partner_order_id: order.partner_order_id,
                amount_payable: { amount: zeroAmount, currency_code: order.currency_code },
                amount_refunded: { amount: refundedAmount, currency_code: order.currency_code },
              },
              debug: null,
              status: "ok",
              error: null,
            },
            rhMeta(ctx),
          );
        },
        {
          onContention: () =>
            rhError(
              ctx,
              409,
              "order_in_progress",
              `Concurrent cancellation in progress for '${validPartnerOrderId}'. Retry shortly.`,
            ),
        },
      );
    }

    return rhError(ctx, 404, "not_found", `Unsupported RateHawk v3 endpoint: ${request.method} ${path}.`);
  };
}
