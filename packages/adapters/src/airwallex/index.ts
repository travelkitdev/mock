import {
  MAX_REQUEST_BODY_BYTES,
  asArray,
  asFiniteNumber,
  asNonEmptyString,
  asObject,
  asOptionalString,
  buildPreflightResponse,
  computeTimeoutExtraDelayMs,
  convertAmountToMinorUnits,
  formatMinorUnits,
  getCurrencyMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  isSupportedCurrency,
  jsonResponse,
  mintSignedDemoToken,
  parseMockControlHeaders,
  randomTokenId,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  safeDecodePathSegment,
  sha256Hex,
  sleepMs,
  timingSafeEqual,
  validateStorageKeyPart,
  verifySignedDemoToken,
  withSessionLock,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";

export const AIRWALLEX_DEMO_CLIENT_ID = "tk_awx_client";
export const AIRWALLEX_DEMO_API_KEY = "tk_awx_key";

// Static, universally recognized documentation test PANs and CVV — never randomly generated PANs.
export const AIRWALLEX_DEMO_TEST_PANS = [
  "4242424242424242",
  "4111111111111111",
] as const;
export const AIRWALLEX_DEMO_TEST_CVV = "000";

const TOKEN_TTL_SECONDS = 30 * 60;
const CARD_TTL_SECONDS = 30 * 60;
const MAX_CARD_TRANSACTIONS = 50;
const ALLOWED_CARD_STATUSES = new Set(["ACTIVE", "INACTIVE", "CLOSED"]);
const LOCK_TTL_SECONDS = 5;
const LOCK_POLL_ATTEMPTS = 40;
const LOCK_POLL_DELAY_MS = 5;

interface StoredAwxReqRecord {
  status: "pending" | "completed";
  cardId: string;
  payloadHash: string;
}

export interface AirwallexAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface AwxCtx {
  request: Request;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface StoredVirtualCard {
  card_id: string;
  card_number: string;
  last4: string;
  expiry_month: number;
  expiry_year: number;
  cvv: string;
  card_status: "ACTIVE" | "INACTIVE" | "CLOSED";
  form_factor: "VIRTUAL";
  usage: "SINGLE_USE" | "MULTI_USE";
  currency: string;
  limit_minor: number;
  remaining_minor: number;
  allowed_currencies: string[];
  booking_reference?: string;
  transactions: Array<{
    transaction_id: string;
    merchant_name: string;
    amount: number;
    currency: string;
    status: "APPROVED" | "DECLINED";
    decline_reason?: string;
    created_at: string;
  }>;
  created_at: string;
}

function selectDemoTestPan(seedKey: string): (typeof AIRWALLEX_DEMO_TEST_PANS)[number] {
  return AIRWALLEX_DEMO_TEST_PANS[hashStringToSeed(seedKey) % AIRWALLEX_DEMO_TEST_PANS.length]!;
}

function awxMeta(ctx: AwxCtx, scenarioApplied?: string | null) {
  return {
    provider: "airwallex",
    providerVersion: "v1",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function awxError(
  ctx: AwxCtx,
  status: number,
  code: string,
  message: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    { code, message },
    { ...awxMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizeAwxPath(pathname: string): string {
  const stripped = pathname.replace(/^\/airwallex(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

async function handleLogin(
  request: Request,
  store: SessionStore,
  control: MockControlHeaders,
  rateLimitPerMinute: number,
  nowMs: number,
): Promise<Response> {
  const rateLimitSession = control.sessionId ?? "awx:login";
  const rateLimit = await store.checkRateLimit(rateLimitSession, rateLimitPerMinute, nowMs);
  if (rateLimit.exceeded) {
    const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
    return jsonResponse(
      { code: "too_many_requests", message: "Mock login endpoint rate limit exceeded." },
      {
        status: 429,
        provider: "airwallex",
        providerVersion: "v1",
        rateLimit,
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  const clientId = request.headers.get("x-client-id")?.trim();
  const apiKey = request.headers.get("x-api-key")?.trim();
  if (!clientId || !apiKey) {
    return jsonResponse(
      { code: "unauthorized", message: "Headers 'x-client-id' and 'x-api-key' are required." },
      { status: 401, provider: "airwallex", providerVersion: "v1", rateLimit },
    );
  }
  const expectedKey =
    clientId === AIRWALLEX_DEMO_CLIENT_ID
      ? AIRWALLEX_DEMO_API_KEY
      : /^tk_[a-zA-Z0-9_-]{2,64}$/.test(clientId)
        ? `${clientId}_key`
        : null;

  if (!expectedKey) {
    return jsonResponse(
      {
        code: "invalid_argument",
        message: `Refusing non-demo Airwallex client ID. Use '${AIRWALLEX_DEMO_CLIENT_ID}' / '${AIRWALLEX_DEMO_API_KEY}'.`,
      },
      { status: 400, provider: "airwallex", providerVersion: "v1", rateLimit },
    );
  }
  if (!timingSafeEqual(apiKey, expectedKey)) {
    return jsonResponse(
      { code: "unauthorized", message: "Invalid x-api-key for demo client." },
      { status: 401, provider: "airwallex", providerVersion: "v1", rateLimit },
    );
  }

  if (control.latencyMs > 0) await sleepMs(control.latencyMs);

  const expiresAtMs = nowMs + TOKEN_TTL_SECONDS * 1000;
  const token = await mintSignedDemoToken("tk_awx_at", {
    provider: "airwallex",
    clientId,
    expMs: expiresAtMs,
  });
  return jsonResponse(
    { token, expires_at: new Date(expiresAtMs).toISOString() },
    { status: 201, provider: "airwallex", providerVersion: "v1", rateLimit },
  );
}

async function verifyAwxBearer(
  headers: Headers,
  _store: SessionStore,
  authMode: AuthMode,
  nowMs: number,
): Promise<{ ok: true; clientId: string } | { ok: false; status: 400 | 401; message: string; hint: string }> {
  if (authMode === "permissive") return { ok: true, clientId: AIRWALLEX_DEMO_CLIENT_ID };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      message: "Missing Bearer token. Authenticate via POST /api/v1/authentication/login first.",
      hint: "missing-bearer-token",
    };
  }
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token.startsWith("tk_awx_at_")) {
    return {
      ok: false,
      status: 400,
      message: "Refusing non-demo Airwallex token on mock.travelkit.dev.",
      hint: "non-demo-token-blocked",
    };
  }
  const verified = await verifySignedDemoToken(token, "tk_awx_at", "airwallex", nowMs);
  if (!verified.ok) {
    return { ok: false, status: 401, message: "Airwallex token expired or unknown.", hint: "token-expired" };
  }
  return { ok: true, clientId: verified.clientId };
}

export function createAirwallexHandler(options: AirwallexAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleAirwallexRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeAwxPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "airwallex",
        providerVersion: "v1",
      });
    }

    if (path === "/api/v1/authentication/login") {
      if (request.method !== "POST") {
        return jsonResponse(
          {
            code: "method_not_allowed",
            message: `HTTP method ${request.method} is not allowed for ${path}. Allowed: POST, OPTIONS.`,
          },
          {
            status: 405,
            provider: "airwallex",
            providerVersion: "v1",
            headers: { Allow: "POST, OPTIONS" },
          },
        );
      }
      return handleLogin(request, options.sessionStore, control, rateLimitPerMinute, realNowMs);
    }

    const auth = await verifyAwxBearer(request.headers, options.sessionStore, control.authMode, realNowMs);
    if (!auth.ok) {
      return jsonResponse(
        { code: "unauthorized", message: auth.message },
        {
          status: auth.status,
          provider: "airwallex",
          providerVersion: "v1",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `awx:${auth.clientId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: AwxCtx = {
      request,
      path,
      control,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
    };

    if (rateLimit.exceeded) {
      return awxError(ctx, 429, "too_many_requests", "Rate limit exceeded.", {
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
      return awxError(ctx, 429, "too_many_requests", "Rate limit exceeded.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return awxError(ctx, 500, "internal_error", "Simulated Airwallex 500.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return awxError(ctx, 504, "gateway_timeout", "Simulated Airwallex 504 timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      awxError(
        ctx,
        405,
        "method_not_allowed",
        `HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`,
        { headers: { Allow: allow } },
      );

    // 1. POST /api/v1/issuing/cards/create
    if (path === "/api/v1/issuing/cards/create") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsed = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return awxError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "payload_too_large" : "invalid_argument",
          parsed.error,
        );
      }
      const body = parsed.data;
      const rawReqId = body.request_id;
      if (typeof rawReqId !== "string" || !rawReqId.trim()) {
        return awxError(ctx, 400, "invalid_argument", "request_id is required for idempotency.");
      }
      const reqIdCheck = validateStorageKeyPart(rawReqId, "request_id");
      if (!reqIdCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", reqIdCheck.error);
      }
      const reqId = reqIdCheck.value;

      const formFactorCheck = asOptionalString(body.form_factor);
      if (!formFactorCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", "form_factor must be a string.");
      }
      const usageCheck = asOptionalString(body.usage);
      if (!usageCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", "usage must be a string.");
      }

      let authControls: Record<string, unknown> | null = null;
      if (body.authorization_controls !== undefined && body.authorization_controls !== null) {
        authControls = asObject(body.authorization_controls);
        if (!authControls) {
          return awxError(ctx, 400, "invalid_argument", "authorization_controls must be an object.");
        }
      }

      let txLimits: Record<string, unknown> | null = null;
      if (authControls?.transaction_limits !== undefined && authControls.transaction_limits !== null) {
        txLimits = asObject(authControls.transaction_limits);
        if (!txLimits) {
          return awxError(ctx, 400, "invalid_argument", "authorization_controls.transaction_limits must be an object.");
        }
      }

      const rawCurrency = txLimits?.currency ?? "EUR";
      if (typeof rawCurrency !== "string") {
        return awxError(ctx, 400, "invalid_argument", "Currency must be an ISO 4217 string.");
      }
      const currency = rawCurrency.trim().toUpperCase();
      if (!isSupportedCurrency(currency)) {
        return awxError(ctx, 400, "invalid_argument", `Unsupported currency '${currency}'.`);
      }

      let rawLimit: unknown = undefined;
      if (txLimits?.limits !== undefined && txLimits.limits !== null) {
        const limitsArr = asArray(txLimits.limits);
        if (!limitsArr) {
          return awxError(ctx, 400, "invalid_argument", "transaction_limits.limits must be an array.");
        }
        if (limitsArr.length > 0) {
          const firstLimit = asObject(limitsArr[0]);
          if (!firstLimit) {
            return awxError(ctx, 400, "invalid_argument", "transaction_limits.limits[0] must be an object.");
          }
          rawLimit = firstLimit.amount;
        }
      }
      const limitAmount = rawLimit === undefined ? 500 : rawLimit;
      if (typeof limitAmount !== "number" || !Number.isFinite(limitAmount) || limitAmount <= 0) {
        return awxError(ctx, 400, "invalid_argument", "Transaction limit amount must be a finite number > 0.");
      }

      const minorFactor = 10 ** getCurrencyMinorUnits(currency);
      const limitMinor = Math.round(limitAmount * minorFactor);
      const rawAllowed = authControls?.allowed_currencies;
      if (
        rawAllowed !== undefined &&
        (!Array.isArray(rawAllowed) || rawAllowed.some((c) => typeof c !== "string" || !c.trim()))
      ) {
        return awxError(ctx, 400, "invalid_argument", "allowed_currencies must be an array of currency codes.");
      }
      const allowedCurrencies = (
        Array.isArray(rawAllowed) && rawAllowed.length > 0 ? (rawAllowed as string[]) : [currency]
      ).map((c) => c.trim().toUpperCase());

      let bookingRef: string | undefined;
      if (body.metadata !== undefined && body.metadata !== null) {
        const metaObj = asObject(body.metadata);
        if (!metaObj) {
          return awxError(ctx, 400, "invalid_argument", "metadata must be an object.");
        }
        const brCheck = asOptionalString(metaObj.booking_reference);
        if (!brCheck.ok) {
          return awxError(ctx, 400, "invalid_argument", "metadata.booking_reference must be a string.");
        }
        bookingRef = brCheck.value;
      }

      const usage: "SINGLE_USE" | "MULTI_USE" = usageCheck.value === "MULTI_USE" ? "MULTI_USE" : "SINGLE_USE";
      const candidateCardId = randomTokenId("tk_vcc", 8);
      const payloadHash = await sha256Hex(
        JSON.stringify({
          usage,
          currency,
          limitMinor,
          allowedCurrencies,
          bookingRef: bookingRef ?? null,
        }),
      );

      const reqStorageKey = `awx_req:${reqId}`;
      const claimed = await ctx.store.setIfAbsent<StoredAwxReqRecord>(
        sessionId,
        reqStorageKey,
        { status: "pending", cardId: candidateCardId, payloadHash },
        CARD_TTL_SECONDS,
      );

      if (!claimed) {
        let rec = await ctx.store.get<StoredAwxReqRecord | string>(sessionId, reqStorageKey);
        for (let attempt = 0; attempt < LOCK_POLL_ATTEMPTS; attempt++) {
          if (typeof rec === "string") {
            const existing = await ctx.store.get<StoredVirtualCard>(sessionId, `awx_card:${rec}`);
            if (existing) return jsonResponse(existing, { ...awxMeta(ctx), status: 201 });
          } else if (rec && typeof rec === "object") {
            if (rec.payloadHash !== payloadHash) {
              return awxError(
                ctx,
                409,
                "idempotency_conflict",
                `request_id '${reqId}' was already used with different card parameters.`,
              );
            }
            if (rec.status === "completed") {
              const existing = await ctx.store.get<StoredVirtualCard>(sessionId, `awx_card:${rec.cardId}`);
              if (existing) return jsonResponse(existing, { ...awxMeta(ctx), status: 201 });
            }
          }
          await sleepMs(LOCK_POLL_DELAY_MS);
          rec = await ctx.store.get<StoredAwxReqRecord | string>(sessionId, reqStorageKey);
        }
        if (rec && typeof rec === "object") {
          if (rec.payloadHash !== payloadHash) {
            return awxError(
              ctx,
              409,
              "idempotency_conflict",
              `request_id '${reqId}' was already used with different card parameters.`,
            );
          }
          const existing = await ctx.store.get<StoredVirtualCard>(sessionId, `awx_card:${rec.cardId}`);
          if (existing) return jsonResponse(existing, { ...awxMeta(ctx), status: 201 });
        }
        return awxError(
          ctx,
          409,
          "idempotency_in_progress",
          `Card creation for request_id '${reqId}' is currently in progress. Retry shortly.`,
        );
      }

      try {
        const cardId = candidateCardId;
        const pan = selectDemoTestPan(`${sessionId}:${reqId}`);
        const card: StoredVirtualCard = {
          card_id: cardId,
          card_number: pan,
          last4: pan.slice(-4),
          expiry_month: 12,
          expiry_year: 2028,
          cvv: AIRWALLEX_DEMO_TEST_CVV,
          card_status: "ACTIVE",
          form_factor: "VIRTUAL",
          usage,
          currency,
          limit_minor: limitMinor,
          remaining_minor: limitMinor,
          allowed_currencies: allowedCurrencies,
          booking_reference: bookingRef,
          transactions: [],
          created_at: new Date(nowMs).toISOString(),
        };

        await ctx.store.set(sessionId, `awx_card:${cardId}`, card, CARD_TTL_SECONDS);
        await ctx.store.set<StoredAwxReqRecord>(
          sessionId,
          reqStorageKey,
          { status: "completed", cardId, payloadHash },
          CARD_TTL_SECONDS,
        );
        return jsonResponse(card, { ...awxMeta(ctx), status: 201 });
      } catch (err) {
        await ctx.store.delete(sessionId, reqStorageKey).catch(() => {});
        throw err;
      }
    }

    // 2. POST /api/v1/simulation/issuing/create (sandbox-only; aliases /api/v1/issuing/authorizations/simulate & /api/v1/issuing/authorizations)
    if (
      path === "/api/v1/simulation/issuing/create" ||
      path === "/api/v1/issuing/authorizations/simulate" ||
      path === "/api/v1/issuing/authorizations"
    ) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsed = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return awxError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "payload_too_large" : "invalid_argument",
          parsed.error,
        );
      }
      const card_id = asNonEmptyString(parsed.data.card_id);
      const amount = asFiniteNumber(parsed.data.amount);
      const currency = asNonEmptyString(parsed.data.currency);
      const merchantCheck = asOptionalString(parsed.data.merchant_name);
      if (!merchantCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", "merchant_name must be a string.");
      }
      if (!card_id || amount === null || amount <= 0 || !currency) {
        return awxError(
          ctx,
          400,
          "invalid_argument",
          "card_id, finite positive amount, and currency are required.",
        );
      }

      const cardIdCheck = validateStorageKeyPart(card_id, "card_id");
      if (!cardIdCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", cardIdCheck.error);
      }
      const cardId = cardIdCheck.value;

      const reqCur = currency.toUpperCase();
      if (!isSupportedCurrency(reqCur)) {
        return awxError(ctx, 400, "invalid_argument", `Unsupported currency '${reqCur}'.`);
      }

      // Acquire atomic per-card lock so parallel authorizations on SINGLE_USE or MULTI_USE cards
      // serialize cleanly with zero double-spend across isolates or concurrent requests.
      const lockKey = `awx_lock:${cardId}`;
      const lockToken = randomTokenId("lk", 6);
      let lockAcquired = false;
      for (let attempt = 0; attempt < LOCK_POLL_ATTEMPTS; attempt++) {
        lockAcquired = await ctx.store.setIfAbsent(sessionId, lockKey, { lockToken }, LOCK_TTL_SECONDS);
        if (lockAcquired) break;
        await sleepMs(LOCK_POLL_DELAY_MS);
      }
      if (!lockAcquired) {
        return awxError(
          ctx,
          409,
          "concurrent_authorization_conflict",
          `Concurrent authorization in progress for card '${cardId}'. Retry shortly.`,
        );
      }

      try {
        const card = await ctx.store.get<StoredVirtualCard>(sessionId, `awx_card:${cardId}`);
        if (!card) return awxError(ctx, 404, "not_found", `Virtual card '${cardId}' not found.`);

        // Convert authorization amount into the card's limit currency minor units so cross-currency limits stay accurate.
        const billingAmountMinor = convertAmountToMinorUnits(amount, reqCur, card.currency);
        let status: "APPROVED" | "DECLINED" = "APPROVED";
        let declineReason: string | undefined;

        if (card.card_status !== "ACTIVE") {
          status = "DECLINED";
          declineReason = "CARD_CLOSED";
        } else if (!card.allowed_currencies.includes(reqCur)) {
          status = "DECLINED";
          declineReason = "CURRENCY_NOT_ALLOWED";
        } else if (billingAmountMinor > card.remaining_minor) {
          status = "DECLINED";
          declineReason = "LIMIT_EXCEEDED";
        } else if (control.scenario === "payment-failed") {
          status = "DECLINED";
          declineReason = "SCENARIO_DECLINED";
        }

        if (status === "APPROVED" && card.usage === "SINGLE_USE") {
          const singleClaimed = await ctx.store.setIfAbsent(
            sessionId,
            `awx_single_used:${cardId}`,
            { usedAt: new Date(nowMs).toISOString() },
            CARD_TTL_SECONDS,
          );
          if (!singleClaimed) {
            status = "DECLINED";
            declineReason = "CARD_CLOSED";
          }
        }

        const safeMerchant =
          merchantCheck.value && merchantCheck.value.trim()
            ? merchantCheck.value.trim().slice(0, 128)
            : "TK Demo Hotel Merchant";

        const tx = {
          transaction_id: randomTokenId("tk_tx", 8),
          merchant_name: safeMerchant,
          amount,
          currency: reqCur,
          ...(reqCur !== card.currency
            ? {
                billing_amount: Number(formatMinorUnits(billingAmountMinor, card.currency)),
                billing_currency: card.currency,
              }
            : {}),
          status,
          ...(declineReason ? { decline_reason: declineReason } : {}),
          created_at: new Date(nowMs).toISOString(),
        };

        if (status === "APPROVED") {
          card.remaining_minor = Math.max(0, card.remaining_minor - billingAmountMinor);
          if (card.usage === "SINGLE_USE") {
            card.card_status = "CLOSED";
          }
        }
        card.transactions.push(tx);
        if (card.transactions.length > MAX_CARD_TRANSACTIONS) {
          card.transactions = card.transactions.slice(-MAX_CARD_TRANSACTIONS);
        }
        await ctx.store.set(sessionId, `awx_card:${cardId}`, card, CARD_TTL_SECONDS);

        await recordSessionWebhookEvent(ctx.store, sessionId, {
          provider: "airwallex",
          eventType:
            status === "APPROVED"
              ? "issuing.card.transaction.authorized"
              : "issuing.card.transaction.declined",
          resourceId: card.card_id,
          nowMs,
          fallbackSessionId: control.sessionId ? null : "default",
          payload: {
            id: tx.transaction_id,
            name:
              status === "APPROVED"
                ? "issuing.card.transaction.authorized"
                : "issuing.card.transaction.declined",
            created_at: tx.created_at,
            data: {
              card_id: card.card_id,
              merchant_name: safeMerchant,
              amount,
              currency: reqCur,
              status,
              ...(declineReason ? { decline_reason: declineReason } : {}),
            },
          },
        });

        return jsonResponse(
          {
            ...tx,
            card_id: card.card_id,
            card_status: card.card_status,
            remaining_limit: Number(formatMinorUnits(card.remaining_minor, card.currency)),
          },
          { ...awxMeta(ctx), status: status === "APPROVED" ? 200 : 402 },
        );
      } finally {
        await ctx.store.delete(sessionId, lockKey).catch(() => {});
      }
    }

    // 3. GET /api/v1/issuing/cards/{card_id}
    const getCardMatch = /^\/api\/v1\/issuing\/cards\/([^/]+)$/.exec(path);
    if (getCardMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const cardId = safeDecodePathSegment(getCardMatch[1]!);
      if (cardId === null) {
        return awxError(ctx, 400, "invalid_argument", "Malformed URL-encoded card_id.");
      }
      const cardIdCheck = validateStorageKeyPart(cardId, "card_id");
      if (!cardIdCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", cardIdCheck.error);
      }
      const card = await ctx.store.get<StoredVirtualCard>(sessionId, `awx_card:${cardId}`);
      if (!card) return awxError(ctx, 404, "not_found", `Virtual card '${cardId}' not found.`);
      return jsonResponse(card, awxMeta(ctx));
    }

    // 4. POST /api/v1/issuing/cards/{card_id}/update
    const updMatch = /^\/api\/v1\/issuing\/cards\/([^/]+)\/update$/.exec(path);
    if (updMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const cardId = safeDecodePathSegment(updMatch[1]!);
      if (cardId === null) {
        return awxError(ctx, 400, "invalid_argument", "Malformed URL-encoded card_id.");
      }
      const cardIdCheck = validateStorageKeyPart(cardId, "card_id");
      if (!cardIdCheck.ok) {
        return awxError(ctx, 400, "invalid_argument", cardIdCheck.error);
      }
      const parsed = await readLimitedJsonBody<{ card_status?: unknown }>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return awxError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "payload_too_large" : "invalid_argument",
          parsed.error,
        );
      }
      if (
        typeof parsed.data.card_status !== "string" ||
        !ALLOWED_CARD_STATUSES.has(parsed.data.card_status)
      ) {
        return awxError(
          ctx,
          400,
          "invalid_argument",
          "card_status must be one of ACTIVE, INACTIVE, or CLOSED.",
        );
      }
      const nextStatus = parsed.data.card_status as StoredVirtualCard["card_status"];

      return withSessionLock(
        ctx.store,
        sessionId,
        `awx_lock:${cardIdCheck.value}`,
        async () => {
          const card = await ctx.store.get<StoredVirtualCard>(
            sessionId,
            `awx_card:${cardIdCheck.value}`,
          );
          if (!card) {
            return awxError(ctx, 404, "not_found", `Virtual card '${cardIdCheck.value}' not found.`);
          }
          if (card.card_status === "CLOSED") {
            if (nextStatus !== "CLOSED") {
              return awxError(
                ctx,
                409,
                "card_closed",
                `Virtual card '${cardIdCheck.value}' is permanently CLOSED and cannot transition to '${nextStatus}'.`,
              );
            }
            return awxError(
              ctx,
              409,
              "card_already_closed",
              `Virtual card '${cardIdCheck.value}' is already CLOSED and cannot be modified.`,
            );
          }
          card.card_status = nextStatus;
          await ctx.store.set(sessionId, `awx_card:${cardIdCheck.value}`, card, CARD_TTL_SECONDS);
          return jsonResponse(card, awxMeta(ctx));
        },
        {
          onContention: () =>
            awxError(
              ctx,
              409,
              "concurrent_update_conflict",
              `Concurrent update in progress for card '${cardIdCheck.value}'. Retry shortly.`,
            ),
        },
      );
    }

    return awxError(ctx, 404, "not_found", `Unsupported Airwallex VCC endpoint: ${request.method} ${path}.`);
  };
}
