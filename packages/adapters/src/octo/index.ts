import {
  MAX_REQUEST_BODY_BYTES,
  addDays,
  applyPercentMinor,
  asArray,
  asNonEmptyString,
  asObject,
  asOptionalString,
  buildPreflightResponse,
  canonicalJsonStringify,
  computeTimeoutExtraDelayMs,
  createPrng,
  diffNights,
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
  setManyEntries,
  sha256Hex,
  sleepMs,
  todayIsoUtc,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  withSessionLock,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
  type SessionStoreEntry,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";

export const OCTO_DEMO_TOKEN = "tk_octo_demo_token";

const BOOKING_TTL_SECONDS = 30 * 60;
const MAX_AVAILABILITY_RANGE_DAYS = 31;
const IDEM_POLL_ATTEMPTS = 40;
const IDEM_POLL_DELAY_MS = 5;

interface StoredOctoIdemRecord {
  status: "pending" | "completed";
  uuid: string;
  payloadHash: string;
}

interface StoredOctoAvailability {
  id: string;
  productId: string;
  optionId: string;
  localDate: string;
  localDateTimeStart: string;
  localDateTimeEnd: string;
  available: boolean;
  status: "AVAILABLE" | "SOLD_OUT";
  vacancies: number;
  capacity: number;
}

function octoAvailabilityStorageKey(productId: string, optionId: string, availabilityId: string): string {
  return `octo_avail:${productId}:${optionId}:${availabilityId}`;
}

function extractAvailabilityDatePrefix(availabilityId: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(availabilityId);
  if (!m) return null;
  return parseIsoDate(m[1]!) ? m[1]! : null;
}

async function restoreOctoSlotVacancies(
  store: SessionStore,
  sessionId: string,
  booking: Pick<StoredOctoBooking, "productId" | "optionId" | "availabilityId" | "unitItems">,
): Promise<void> {
  const availKey = octoAvailabilityStorageKey(
    booking.productId,
    booking.optionId,
    booking.availabilityId,
  );
  await withSessionLock(store, sessionId, `octo_avail_lk:${availKey}`, async () => {
    const slot = await store.get<StoredOctoAvailability>(sessionId, availKey);
    if (!slot) return;
    const restored = Math.min(slot.capacity, slot.vacancies + booking.unitItems.length);
    slot.vacancies = restored;
    slot.available = restored > 0;
    slot.status = restored > 0 ? "AVAILABLE" : "SOLD_OUT";
    await store.set(sessionId, availKey, slot, BOOKING_TTL_SECONDS);
  }).catch(() => {});
}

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

    const realNowMs = nowFn();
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
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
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
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return octoError(ctx, parsedBody.status, "BAD_REQUEST", parsedBody.error);

      const productId = asNonEmptyString(parsedBody.data.productId) ?? "";
      const optCheck = asOptionalString(parsedBody.data.optionId);
      if (!optCheck.ok) {
        return octoError(ctx, 400, "INVALID_OPTION_ID", "optionId must be a string.");
      }
      const requestedOptionId = optCheck.value?.trim() || null;
      const localDateStart = asNonEmptyString(parsedBody.data.localDateStart) ?? "";
      const localDateEndCheck = asOptionalString(parsedBody.data.localDateEnd);
      if (!localDateEndCheck.ok) {
        return octoError(ctx, 400, "INVALID_REQUEST", "localDateEnd must be a string.");
      }
      const currencyCheck = asOptionalString(parsedBody.data.currency);
      if (!currencyCheck.ok) {
        return octoError(ctx, 400, "INVALID_REQUEST", "currency must be a string.");
      }
      const currency = (currencyCheck.value?.trim() || "EUR").toUpperCase();
      const todayIso = todayIsoUtc(new Date(nowMs));

      if (!productId || !parseIsoDate(localDateStart) || localDateStart < todayIso) {
        return octoError(ctx, 400, "INVALID_REQUEST", "productId and future YYYY-MM-DD localDateStart are required.");
      }
      const localDateEnd = localDateEndCheck.value?.trim() || "";
      if (localDateEnd && (!parseIsoDate(localDateEnd) || localDateEnd < localDateStart)) {
        return octoError(
          ctx,
          400,
          "INVALID_REQUEST",
          "localDateEnd must be a valid YYYY-MM-DD date on or after localDateStart.",
        );
      }
      if (productId === "prod_tk_empty" || control.scenario === "empty-result") {
        return jsonResponse([], octoMeta(ctx, control.scenario ?? "magic:empty-result"));
      }
      const isMagicFixture = productId === "prod_tk_soldout" || productId === "prod_tk_pricechange";
      const product = isMagicFixture
        ? DEMO_PRODUCTS[0]
        : DEMO_PRODUCTS.find((p) => p.id === productId);
      if (!product) {
        return octoError(
          ctx,
          400,
          "INVALID_PRODUCT_ID",
          `Unknown OCTO productId '${productId}'. Fetch valid products from GET /products.`,
        );
      }
      const option = requestedOptionId
        ? product.options.find((o) => o.id === requestedOptionId)
        : product.options[0];
      if (!option) {
        return octoError(
          ctx,
          400,
          "INVALID_OPTION_ID",
          `Unknown OCTO optionId '${requestedOptionId}' for product '${productId}'.`,
        );
      }
      const isSoldOut = productId === "prod_tk_soldout" || control.scenario === "sold-out";
      const applyPriceChange = productId === "prod_tk_pricechange" || control.scenario === "price-changed";

      const effectiveEnd = localDateEnd || localDateStart;
      const spanDays = (diffNights(localDateStart, effectiveEnd) ?? 0) + 1;
      const dayCount = Math.min(Math.max(1, spanDays), MAX_AVAILABILITY_RANGE_DAYS);

      const slots: Array<Record<string, unknown>> = [];
      const pendingSlotWrites: SessionStoreEntry<StoredOctoAvailability>[] = [];
      for (let dayIdx = 0; dayIdx < dayCount; dayIdx++) {
        const dateIso = addDays(localDateStart, dayIdx);
        for (const time of ["10:00:00", "17:30:00"] as const) {
          const slotId = `${dateIso}T${time}Z`;
          const availKey = octoAvailabilityStorageKey(productId, option.id, slotId);
          const existingSlot = await ctx.store.get<StoredOctoAvailability>(sessionId, availKey);
          const storedSlot: StoredOctoAvailability =
            existingSlot && !isSoldOut
              ? existingSlot
              : {
                  id: slotId,
                  productId,
                  optionId: option.id,
                  localDate: dateIso,
                  localDateTimeStart: `${dateIso}T${time}+03:00`,
                  localDateTimeEnd: `${dateIso}T${time === "10:00:00" ? "12:30:00" : "20:00:00"}+03:00`,
                  available: !isSoldOut,
                  status: isSoldOut ? "SOLD_OUT" : "AVAILABLE",
                  vacancies: isSoldOut ? 0 : 14,
                  capacity: 20,
                };
          if (!existingSlot || isSoldOut) {
            pendingSlotWrites.push({
              key: availKey,
              value: storedSlot,
              ttlSeconds: BOOKING_TTL_SECONDS,
            });
          }

          slots.push({
            id: storedSlot.id,
            localDateTimeStart: storedSlot.localDateTimeStart,
            localDateTimeEnd: storedSlot.localDateTimeEnd,
            allDay: false,
            available: storedSlot.available,
            status: storedSlot.status,
            vacancies: storedSlot.vacancies,
            capacity: storedSlot.capacity,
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
          });
        }
      }
      await setManyEntries(ctx.store, sessionId, pendingSlotWrites);
      return jsonResponse(slots, octoMeta(ctx));
    }

    // 4. POST /bookings (create ON_HOLD reservation with atomic DO-safe idempotency)
    if (path === "/bookings") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return octoError(ctx, parsedBody.status, "BAD_REQUEST", parsedBody.error);

      const idemCheck = validateOptionalStorageKeyPart(request.headers.get("idempotency-key"), "Idempotency-Key");
      if (!idemCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idemCheck.error);
      const idemKey = idemCheck.value;

      const b = parsedBody.data;
      const productId = asNonEmptyString(b.productId);
      const optionId = asNonEmptyString(b.optionId);
      const availabilityId = asNonEmptyString(b.availabilityId);
      const rawUnitItems = asArray(b.unitItems);
      if (!productId || !optionId || !availabilityId || !rawUnitItems || rawUnitItems.length === 0) {
        return octoError(
          ctx,
          400,
          "INVALID_BOOKING",
          "productId, optionId, availabilityId (strings) and non-empty unitItems are required.",
        );
      }
      const availIdCheck = validateStorageKeyPart(availabilityId, "availabilityId");
      if (!availIdCheck.ok) {
        return octoError(ctx, 400, "INVALID_AVAILABILITY_ID", availIdCheck.error);
      }
      const validAvailabilityId = availIdCheck.value;
      const currencyCheck = asOptionalString(b.currency);
      if (!currencyCheck.ok) {
        return octoError(ctx, 400, "INVALID_BOOKING", "currency must be a string.");
      }
      const resellerRefCheck = asOptionalString(b.resellerReference);
      if (!resellerRefCheck.ok) {
        return octoError(ctx, 400, "INVALID_BOOKING", "resellerReference must be a string.");
      }
      const bodyUuidCheck = validateOptionalStorageKeyPart(b.uuid, "uuid");
      if (!bodyUuidCheck.ok) {
        return octoError(ctx, 400, "INVALID_BOOKING", bodyUuidCheck.error);
      }
      const clientUuid = bodyUuidCheck.value;
      if (clientUuid && /[\s/]/.test(clientUuid)) {
        return octoError(ctx, 400, "INVALID_BOOKING", "uuid must not contain whitespace or '/'.");
      }

      if (productId === "prod_tk_soldout" || control.scenario === "sold-out") {
        return octoError(ctx, 400, "AVAILABILITY_NOT_AVAILABLE", "Selected OCTO availability slot is sold out.", {
          scenarioApplied: control.scenario ?? "magic:sold-out",
        });
      }

      const isMagicPriceChange = productId === "prod_tk_pricechange";
      const product = isMagicPriceChange
        ? DEMO_PRODUCTS[0]
        : DEMO_PRODUCTS.find((p) => p.id === productId);
      if (!product) {
        return octoError(
          ctx,
          400,
          "INVALID_PRODUCT_ID",
          `Unknown OCTO productId '${productId}'. Fetch valid products from GET /products.`,
        );
      }
      const option = product.options.find((o) => o.id === optionId);
      if (!option) {
        return octoError(
          ctx,
          400,
          "INVALID_OPTION_ID",
          `Unknown OCTO optionId '${optionId}' for product '${productId}'.`,
        );
      }

      const todayIso = todayIsoUtc(new Date(nowMs));
      const parsedAvailDate = extractAvailabilityDatePrefix(validAvailabilityId);
      if (parsedAvailDate && parsedAvailDate < todayIso) {
        return octoError(
          ctx,
          400,
          "INVALID_AVAILABILITY_ID",
          `Availability '${validAvailabilityId}' is in the past (date ${parsedAvailDate} < ${todayIso}).`,
        );
      }

      const applyPriceChange = isMagicPriceChange || control.scenario === "price-changed";
      let totalRetail = 0;
      let totalNet = 0;
      const validatedUnitIds: string[] = [];
      for (const rawItem of rawUnitItems) {
        const item = asObject(rawItem);
        const itemUnitId = item ? asNonEmptyString(item.unitId) : null;
        if (!itemUnitId) {
          return octoError(ctx, 400, "INVALID_UNIT_ID", "Each unitItems entry must be an object with a non-empty string unitId.");
        }
        const unit = option.units.find((u) => u.id === itemUnitId);
        if (!unit) {
          return octoError(
            ctx,
            400,
            "INVALID_UNIT_ID",
            `Unknown OCTO unitId '${itemUnitId}' for option '${optionId}'.`,
          );
        }
        validatedUnitIds.push(unit.id);
        totalRetail += applyPriceChange ? applyPercentMinor(unit.retailMinor, 12) : unit.retailMinor;
        totalNet += applyPriceChange ? applyPercentMinor(unit.netMinor, 12) : unit.netMinor;
      }

      const currency = (currencyCheck.value?.trim() || "EUR").toUpperCase();
      const resellerReference = resellerRefCheck.value ?? null;
      const candidateUuid = clientUuid ?? randomTokenId("octo", 8);
      const payloadHash = await sha256Hex(
        canonicalJsonStringify({
          productId,
          optionId,
          availabilityId: validAvailabilityId,
          unitIds: validatedUnitIds,
          currency,
          resellerReference,
        }),
      );

      const idemClaims: Array<{ storageKey: string; label: string; isHeaderKey: boolean }> = [];
      if (idemKey) {
        idemClaims.push({
          storageKey: `octo_idem:${idemKey}`,
          label: `Idempotency-Key '${idemKey}'`,
          isHeaderKey: true,
        });
      }
      if (clientUuid) {
        idemClaims.push({
          storageKey: `octo_idem:uuid:${clientUuid}`,
          label: `Booking uuid '${clientUuid}'`,
          isHeaderKey: false,
        });
      }

      const claimedIdemKeys: string[] = [];
      let bookingCommitted = false;
      const availKey = octoAvailabilityStorageKey(productId, optionId, validAvailabilityId);
      try {
        for (const claim of idemClaims) {
          let claimed = false;
          for (let claimAttempt = 0; claimAttempt < 3; claimAttempt++) {
            claimed = await ctx.store.setIfAbsent<StoredOctoIdemRecord>(
              sessionId,
              claim.storageKey,
              { status: "pending", uuid: candidateUuid, payloadHash },
              BOOKING_TTL_SECONDS,
            );
            if (claimed) {
              claimedIdemKeys.push(claim.storageKey);
              break;
            }

            let rec = await ctx.store.get<StoredOctoIdemRecord | string>(sessionId, claim.storageKey);
            let releasedByPrevious = false;
            for (let attempt = 0; attempt < IDEM_POLL_ATTEMPTS; attempt++) {
              if (rec === null) {
                releasedByPrevious = true;
                break;
              }
              if (typeof rec === "string") {
                if (claim.isHeaderKey && clientUuid && rec !== clientUuid) {
                  return octoError(
                    ctx,
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    `${claim.label} was already used with a different booking payload.`,
                  );
                }
                const existing = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${rec}`);
                if (existing) return jsonResponse(existing, { ...octoMeta(ctx), status: 200 });
              } else if (rec && typeof rec === "object") {
                if (
                  rec.payloadHash !== payloadHash ||
                  (claim.isHeaderKey && clientUuid && rec.uuid !== clientUuid)
                ) {
                  return octoError(
                    ctx,
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    `${claim.label} was already used with a different booking payload.`,
                  );
                }
                if (rec.status === "completed") {
                  const existing = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${rec.uuid}`);
                  if (existing) return jsonResponse(existing, { ...octoMeta(ctx), status: 200 });
                }
              }
              await sleepMs(IDEM_POLL_DELAY_MS);
              rec = await ctx.store.get<StoredOctoIdemRecord | string>(sessionId, claim.storageKey);
            }
            if (releasedByPrevious) continue;
            if (rec && typeof rec === "object") {
              if (
                rec.payloadHash !== payloadHash ||
                (claim.isHeaderKey && clientUuid && rec.uuid !== clientUuid)
              ) {
                return octoError(
                  ctx,
                  409,
                  "IDEMPOTENCY_CONFLICT",
                  `${claim.label} was already used with a different booking payload.`,
                );
              }
              if (rec.status === "completed") {
                const existing = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${rec.uuid}`);
                if (existing) return jsonResponse(existing, { ...octoMeta(ctx), status: 200 });
              }
            }
            return octoError(
              ctx,
              409,
              "IDEMPOTENCY_IN_PROGRESS",
              `Booking for ${claim.label} is currently being processed. Retry shortly.`,
            );
          }
          if (!claimed) {
            return octoError(
              ctx,
              409,
              "IDEMPOTENCY_IN_PROGRESS",
              `Booking for ${claim.label} is currently being processed. Retry shortly.`,
            );
          }
        }

        return await withSessionLock(
          ctx.store,
          sessionId,
          `octo_avail_lk:${availKey}`,
          async () => {
            if (clientUuid) {
              const existingByUuid = await ctx.store.get<StoredOctoBooking>(
                sessionId,
                `octo_bk:${clientUuid}`,
              );
              if (existingByUuid) {
                const existingUnitIds = existingByUuid.unitItems.map((u) => u.unitId);
                const matchesPayload =
                  existingByUuid.productId === productId &&
                  existingByUuid.optionId === optionId &&
                  existingByUuid.availabilityId === validAvailabilityId &&
                  existingByUuid.resellerReference === resellerReference &&
                  existingUnitIds.length === validatedUnitIds.length &&
                  existingUnitIds.every((id, idx) => id === validatedUnitIds[idx]) &&
                  (!existingByUuid.pricing || existingByUuid.pricing.currency === currency);
                if (!matchesPayload) {
                  return octoError(
                    ctx,
                    409,
                    "IDEMPOTENCY_CONFLICT",
                    `Booking uuid '${clientUuid}' was already used with a different booking payload.`,
                  );
                }
                for (const key of claimedIdemKeys) {
                  await ctx.store.set<StoredOctoIdemRecord>(
                    sessionId,
                    key,
                    { status: "completed", uuid: existingByUuid.uuid, payloadHash },
                    BOOKING_TTL_SECONDS,
                  );
                }
                bookingCommitted = true;
                return jsonResponse(existingByUuid, { ...octoMeta(ctx), status: 200 });
              }
            }

            const slot = await ctx.store.get<StoredOctoAvailability>(sessionId, availKey);
            if (!slot) {
              return octoError(
                ctx,
                400,
                "INVALID_AVAILABILITY_ID",
                `Availability '${validAvailabilityId}' was not found for product '${productId}' / option '${optionId}' in this session. Query POST /availability first.`,
              );
            }
            if (slot.localDate < todayIso) {
              return octoError(
                ctx,
                400,
                "INVALID_AVAILABILITY_ID",
                `Availability '${validAvailabilityId}' is in the past (date ${slot.localDate} < ${todayIso}).`,
              );
            }
            if (!slot.available || slot.status === "SOLD_OUT" || slot.vacancies < validatedUnitIds.length) {
              return octoError(
                ctx,
                409,
                "AVAILABILITY_NOT_AVAILABLE",
                `Requested ${validatedUnitIds.length} unit(s) exceeds remaining capacity (${slot.vacancies} vacancies) for availability '${validAvailabilityId}'.`,
              );
            }

            const rng = createPrng(
              hashStringToSeed(`${sessionId}:${productId}:${validAvailabilityId}:${nowMs}:${candidateUuid}`),
            );
            const uuid = candidateUuid;
            const supplierRef = `OCTO-${randomDigits(rng, 6)}`;
            const nowIso = new Date(nowMs).toISOString();
            const expiresIso = new Date(nowMs + 15 * 60 * 1000).toISOString();

            const booking: StoredOctoBooking = {
              id: uuid,
              uuid,
              testMode: true,
              resellerReference,
              supplierReference: supplierRef,
              status: "ON_HOLD",
              utcCreatedAt: nowIso,
              utcUpdatedAt: nowIso,
              utcExpiresAt: expiresIso,
              utcConfirmedAt: null,
              utcCancelledAt: null,
              productId,
              optionId,
              availabilityId: validAvailabilityId,
              contact: {},
              unitItems: validatedUnitIds.map((unitId, idx) => ({
                uuid: `${uuid}_u${idx + 1}`,
                unitId,
                status: "ON_HOLD",
              })),
              ...(ctx.pricingCapability
                ? {
                    pricing: {
                      original: totalRetail,
                      retail: totalRetail,
                      net: totalNet,
                      currency,
                      currencyPrecision: 2,
                    },
                  }
                : {}),
            };

            // Persist booking FIRST so 413 StorageValueTooLargeError never decrements vacancies or marks idempotency completed.
            await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
            slot.vacancies = Math.max(0, slot.vacancies - validatedUnitIds.length);
            slot.available = slot.vacancies > 0;
            slot.status = slot.vacancies > 0 ? "AVAILABLE" : "SOLD_OUT";
            await ctx.store.set(sessionId, availKey, slot, BOOKING_TTL_SECONDS);

            for (const key of claimedIdemKeys) {
              await ctx.store.set<StoredOctoIdemRecord>(
                sessionId,
                key,
                { status: "completed", uuid, payloadHash },
                BOOKING_TTL_SECONDS,
              );
            }
            bookingCommitted = true;

            await recordSessionWebhookEvent(ctx.store, sessionId, {
              provider: "octo",
              eventType: "booking.on_hold",
              resourceId: uuid,
              nowMs,
              fallbackSessionId: control.sessionId ? null : "default",
              payload: {
                booking_uuid: uuid,
                product_id: productId,
                status: "ON_HOLD",
                expires_at: expiresIso,
              },
            });

            return jsonResponse(booking, octoMeta(ctx));
          },
          {
            onContention: () =>
              octoError(
                ctx,
                409,
                "BOOKING_IN_PROGRESS",
                `Concurrent booking in progress for availability '${validAvailabilityId}'. Retry shortly.`,
              ),
          },
        );
      } finally {
        if (!bookingCommitted) {
          for (const key of claimedIdemKeys) {
            await ctx.store.delete(sessionId, key).catch(() => {});
          }
        }
      }
    }

    // 5. POST /bookings/{uuid}/confirm
    const confirmMatch = /^\/bookings\/([^/]+)\/confirm$/.exec(path);
    if (confirmMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const uuid = safeDecodePathSegment(confirmMatch[1]!);
      if (uuid === null) return octoError(ctx, 400, "BAD_REQUEST", "Malformed URL-encoded booking uuid.");
      const idCheck = validateStorageKeyPart(uuid, "uuid");
      if (!idCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idCheck.error);

      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return octoError(ctx, parsedBody.status, "BAD_REQUEST", parsedBody.error);

      const resellerRefCheck = asOptionalString(parsedBody.data.resellerReference);
      if (!resellerRefCheck.ok) {
        return octoError(ctx, 400, "INVALID_BOOKING", "resellerReference must be a string.");
      }
      let contactOut: { fullName?: string; emailAddress?: string } | undefined;
      if (parsedBody.data.contact !== undefined && parsedBody.data.contact !== null) {
        const contactObj = asObject(parsedBody.data.contact);
        if (!contactObj) {
          return octoError(ctx, 400, "INVALID_BOOKING", "contact must be an object.");
        }
        const fullNameCheck = asOptionalString(contactObj.fullName);
        const emailCheck = asOptionalString(contactObj.emailAddress);
        if (!fullNameCheck.ok || !emailCheck.ok) {
          return octoError(ctx, 400, "INVALID_BOOKING", "contact.fullName and contact.emailAddress must be strings.");
        }
        contactOut = {
          ...(fullNameCheck.value !== undefined ? { fullName: fullNameCheck.value } : {}),
          ...(emailCheck.value !== undefined ? { emailAddress: emailCheck.value } : {}),
        };
      }

      return withSessionLock(
        ctx.store,
        sessionId,
        `octo_lk:${uuid}`,
        async () => {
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
            const wasOnHold = booking.status === "ON_HOLD";
            booking.status = "EXPIRED";
            booking.utcUpdatedAt = new Date(nowMs).toISOString();
            booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "EXPIRED" }));
            await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
            if (wasOnHold) {
              await restoreOctoSlotVacancies(ctx.store, sessionId, booking);
              await recordSessionWebhookEvent(ctx.store, sessionId, {
                provider: "octo",
                eventType: "booking.expired",
                resourceId: uuid,
                nowMs,
                fallbackSessionId: control.sessionId ? null : "default",
                payload: {
                  booking_uuid: uuid,
                  product_id: booking.productId,
                  status: "EXPIRED",
                  expired_at: booking.utcExpiresAt,
                },
              });
            }
            return octoError(
              ctx,
              409,
              "BOOKING_EXPIRED",
              `Booking '${uuid}' hold expired at ${booking.utcExpiresAt ?? "unknown"} and cannot be confirmed.`,
            );
          }
          const todayIso = todayIsoUtc(new Date(nowMs));
          const bookingAvailDate = extractAvailabilityDatePrefix(booking.availabilityId);
          if (bookingAvailDate && bookingAvailDate < todayIso) {
            return octoError(
              ctx,
              422,
              "INVALID_AVAILABILITY_ID",
              `Booking availability '${booking.availabilityId}' is in the past (date ${bookingAvailDate} < ${todayIso}).`,
            );
          }
          if (booking.status === "CONFIRMED") {
            return jsonResponse(booking, octoMeta(ctx));
          }
          if (
            control.scenario === "payment-failed" ||
            contactOut?.emailAddress?.toLowerCase() === "decline@mock.travelkit.dev"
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
          if (resellerRefCheck.value) booking.resellerReference = resellerRefCheck.value;
          if (contactOut) booking.contact = contactOut;
          booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "CONFIRMED" }));
          booking.voucher = {
            redemptionMethod: "DIGITAL",
            utcRedeemedAt: null,
            deliveryOptions: [{ deliveryFormat: "QRCODE", deliveryValue: `TK-OCTO-QR-${booking.supplierReference}` }],
          };

          await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
          await recordSessionWebhookEvent(ctx.store, sessionId, {
            provider: "octo",
            eventType: "booking.confirmed",
            resourceId: uuid,
            nowMs,
            fallbackSessionId: control.sessionId ? null : "default",
            payload: {
              booking_uuid: uuid,
              product_id: booking.productId,
              status: "CONFIRMED",
            },
          });
          return jsonResponse(booking, octoMeta(ctx));
        },
        {
          onContention: () =>
            octoError(ctx, 409, "BOOKING_IN_PROGRESS", `Concurrent operation in progress for booking '${uuid}'.`),
        },
      );
    }

    // 6. POST /bookings/{uuid}/cancel
    const cancelMatch = /^\/bookings\/([^/]+)\/cancel$/.exec(path);
    if (cancelMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const uuid = safeDecodePathSegment(cancelMatch[1]!);
      if (uuid === null) return octoError(ctx, 400, "BAD_REQUEST", "Malformed URL-encoded booking uuid.");
      const idCheck = validateStorageKeyPart(uuid, "uuid");
      if (!idCheck.ok) return octoError(ctx, 400, "BAD_REQUEST", idCheck.error);

      return withSessionLock(
        ctx.store,
        sessionId,
        `octo_lk:${uuid}`,
        async () => {
          const booking = await ctx.store.get<StoredOctoBooking>(sessionId, `octo_bk:${uuid}`);
          if (!booking) return octoError(ctx, 404, "INVALID_BOOKING_UUID", `Booking '${uuid}' not found.`);
          if (booking.status === "CANCELLED") {
            return octoError(ctx, 409, "BOOKING_ALREADY_CANCELLED", `Booking '${uuid}' is already cancelled.`);
          }
          const wasActive = booking.status === "ON_HOLD" || booking.status === "CONFIRMED";
          const nowIso = new Date(nowMs).toISOString();
          booking.status = "CANCELLED";
          booking.utcCancelledAt = nowIso;
          booking.utcUpdatedAt = nowIso;
          booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "CANCELLED" }));
          await ctx.store.set(sessionId, `octo_bk:${uuid}`, booking, BOOKING_TTL_SECONDS);
          if (wasActive) {
            await restoreOctoSlotVacancies(ctx.store, sessionId, booking);
          }
          await recordSessionWebhookEvent(ctx.store, sessionId, {
            provider: "octo",
            eventType: "booking.cancelled",
            resourceId: uuid,
            nowMs,
            fallbackSessionId: control.sessionId ? null : "default",
            payload: {
              booking_uuid: uuid,
              product_id: booking.productId,
              status: "CANCELLED",
            },
          });
          return jsonResponse(booking, octoMeta(ctx));
        },
        {
          onContention: () =>
            octoError(ctx, 409, "BOOKING_IN_PROGRESS", `Concurrent operation in progress for booking '${uuid}'.`),
        },
      );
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
        await restoreOctoSlotVacancies(ctx.store, sessionId, booking);
        await recordSessionWebhookEvent(ctx.store, sessionId, {
          provider: "octo",
          eventType: "booking.expired",
          resourceId: uuid,
          nowMs,
          fallbackSessionId: control.sessionId ? null : "default",
          payload: {
            booking_uuid: uuid,
            product_id: booking.productId,
            status: "EXPIRED",
            expired_at: booking.utcExpiresAt,
          },
        });
      }
      return jsonResponse(booking, octoMeta(ctx));
    }

    return octoError(ctx, 404, "NOT_FOUND", `Unsupported OCTO endpoint: ${request.method} ${path}.`);
  };
}
