import {
  AIRPORTS,
  AIRPORT_MAP,
  CAR_ACRISS_CODES,
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  asNonEmptyString,
  asObject,
  asOptionalString,
  asPositiveInt,
  buildPreflightResponse,
  canonicalJsonStringify,
  computeTimeoutExtraDelayMs,
  createPrng,
  diffNights,
  formatMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  isSupportedCurrency,
  jsonResponse,
  mintSignedDemoToken,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  readLimitedBody,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  safeDecodePathSegment,
  setManyEntries,
  sha256Hex,
  sleepMs,
  timingSafeEqual,
  usdToMinorUnits,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  verifySignedDemoToken,
  withSessionLock,
  withSessionLocks,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
  type SessionStoreEntry,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";

export const ABG_DEMO_CLIENT_ID = "tk_abg_demo_client";
export const ABG_DEMO_CLIENT_SECRET = "tk_abg_demo_secret";

const TOKEN_TTL_SECONDS = 30 * 60;
const QUOTE_TTL_SECONDS = 15 * 60;
const RESERVATION_TTL_SECONDS = 30 * 60;
const ALLOWED_BRANDS = new Set(["Avis", "Budget", "Payless"]);

export interface AvisBudgetAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface AbgCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface StoredCarQuote {
  rateCode: string;
  brand: string;
  pickupLocation: string;
  dropoffLocation: string;
  pickupDate: string;
  dropoffDate: string;
  days: number;
  acrissCode: string;
  category: string;
  exampleModel: string;
  transmission: string;
  fuelAirCon: string;
  currency: string;
  dailyRateMinor: number;
  totalMinor: number;
  magic: "none" | "price-changed" | "sold-out";
  repriced?: boolean;
  consumedByConfirmation: string | null;
}

interface StoredCarReservation {
  confirmationNumber: string;
  status: "Confirmed" | "Cancelled";
  brand: string;
  pickupLocation: string;
  dropoffLocation: string;
  pickupDate: string;
  dropoffDate: string;
  vehicleClassCode: string;
  category: string;
  exampleModel: string;
  rateCode: string;
  total: { amount: string; currency: string };
  driver: { first_name: string; last_name: string; email: string; age?: number };
  createdAt: string;
  cancelledAt?: string;
  payloadHash?: string;
}

const DAILY_BASE_USD_BY_CATEGORY: Record<string, number> = {
  Mini: 34,
  Economy: 42,
  Compact: 52,
  Intermediate: 66,
  Standard: 78,
  Fullsize: 92,
  Premium: 118,
  Luxury: 155,
};

function abgMeta(ctx: AbgCtx, scenarioApplied?: string | null) {
  return {
    provider: "avis-budget",
    providerVersion: "v2",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function abgError(
  ctx: AbgCtx,
  status: number,
  code: string,
  message: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null; details?: unknown },
): Response {
  return jsonResponse(
    {
      status: {
        errors: [
          {
            code,
            message,
            ...(extra?.details ? { details: extra.details } : {}),
          },
        ],
      },
    },
    { ...abgMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizeAbgPath(pathname: string): string {
  const stripped = pathname.replace(/^\/avis-budget(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

function normalizeBrand(raw: string | null | undefined): string {
  const trimmed = raw?.trim();
  if (!trimmed) return "Avis";
  for (const b of ALLOWED_BRANDS) {
    if (b.toLowerCase() === trimmed.toLowerCase()) return b;
  }
  return trimmed;
}

async function handleOAuth(
  request: Request,
  store: SessionStore,
  control: MockControlHeaders,
  rateLimitPerMinute: number,
  nowMs: number,
): Promise<Response> {
  const rateLimitSession = control.sessionId ?? "abg:oauth";
  const rateLimit = await store.checkRateLimit(rateLimitSession, rateLimitPerMinute, nowMs);
  if (rateLimit.exceeded) {
    const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
    return jsonResponse(
      { error: "rate_limit_exceeded", error_description: "Mock OAuth endpoint rate limit exceeded." },
      {
        status: 429,
        provider: "avis-budget",
        providerVersion: "v2",
        rateLimit,
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  const bodyRes = await readLimitedBody(request, MAX_REQUEST_BODY_BYTES);
  if (!bodyRes.ok) {
    return jsonResponse(
      { error: "invalid_request", error_description: bodyRes.error },
      { status: 413, provider: "avis-budget", providerVersion: "v2", rateLimit },
    );
  }
  const raw = bodyRes.text;
  const contentType = request.headers.get("content-type") ?? "";
  let grantType = "";
  let clientId = "";
  let clientSecret = "";

  if (contentType.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const j = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
      grantType = typeof j.grant_type === "string" ? j.grant_type : "";
      clientId = typeof j.client_id === "string" ? j.client_id : "";
      clientSecret = typeof j.client_secret === "string" ? j.client_secret : "";
    } catch {
      return jsonResponse(
        { error: "invalid_request", error_description: "Malformed JSON body." },
        { status: 400, provider: "avis-budget", providerVersion: "v2", rateLimit },
      );
    }
  } else {
    const params = new URLSearchParams(raw);
    grantType = params.get("grant_type") ?? "";
    clientId = params.get("client_id") ?? "";
    clientSecret = params.get("client_secret") ?? "";
  }

  if (grantType !== "client_credentials") {
    return jsonResponse(
      { error: "unsupported_grant_type", error_description: "Expected grant_type=client_credentials." },
      { status: 400, provider: "avis-budget", providerVersion: "v2", rateLimit },
    );
  }

  const expectedSecret =
    clientId === ABG_DEMO_CLIENT_ID
      ? ABG_DEMO_CLIENT_SECRET
      : /^tk_[a-zA-Z0-9._-]{2,61}$/.test(clientId)
        ? `${clientId}_secret`
        : null;

  if (!expectedSecret || !timingSafeEqual(clientSecret, expectedSecret)) {
    return jsonResponse(
      {
        error: "invalid_client",
        error_description: `Use TravelKit demo credentials (${ABG_DEMO_CLIENT_ID} / ${ABG_DEMO_CLIENT_SECRET}, or tk_<name> / tk_<name>_secret). Real Avis Budget Group keys are refused.`,
      },
      { status: 401, provider: "avis-budget", providerVersion: "v2", rateLimit },
    );
  }

  if (control.latencyMs > 0) await sleepMs(control.latencyMs);

  const accessToken = await mintSignedDemoToken("tk_abg_tok", {
    provider: "avis-budget",
    clientId,
    expMs: nowMs + TOKEN_TTL_SECONDS * 1000,
  });

  return jsonResponse(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: TOKEN_TTL_SECONDS,
      scope: "cars.locations.read cars.catalog.read cars.reservations.write",
    },
    { provider: "avis-budget", providerVersion: "v2", rateLimit },
  );
}

async function verifyAbgAuth(
  headers: Headers,
  authMode: AuthMode,
  _store: SessionStore,
  nowMs: number,
): Promise<{ ok: true; clientId: string } | { ok: false; status: number; message: string }> {
  const auth = headers.get("authorization")?.trim() ?? "";
  const clientId = headers.get("client_id")?.trim() ?? "";

  if (authMode === "permissive") {
    return { ok: true, clientId: clientId || ABG_DEMO_CLIENT_ID };
  }

  const bearerMatch = /^bearer\s+(.+)$/i.exec(auth);
  if (!bearerMatch) {
    return {
      ok: false,
      status: 401,
      message: "Missing Authorization: Bearer <token>. Obtain one via POST /oauth/token/v2 first.",
    };
  }
  const token = bearerMatch[1]!.trim();
  if (!token.startsWith("tk_abg_tok_")) {
    return {
      ok: false,
      status: 401,
      message: "Unrecognized token. Use a Bearer token minted by POST /oauth/token/v2.",
    };
  }
  if (!clientId || !clientId.startsWith("tk_")) {
    return {
      ok: false,
      status: 401,
      message: `Missing or invalid 'client_id' header (use ${ABG_DEMO_CLIENT_ID}).`,
    };
  }

  const verified = await verifySignedDemoToken(token, "tk_abg_tok", "avis-budget", nowMs);
  if (!verified.ok || verified.clientId !== clientId) {
    return {
      ok: false,
      status: 401,
      message: "Access token expired, unknown, or bound to a different client_id. Mint a fresh token at POST /oauth/token/v2.",
    };
  }
  return { ok: true, clientId: verified.clientId };
}

async function handleLocations(ctx: AbgCtx): Promise<Response> {
  const keyword = (ctx.url.searchParams.get("keyword") ?? "").trim().toLowerCase();
  const brand = normalizeBrand(ctx.url.searchParams.get("brand"));
  const countryCode = (ctx.url.searchParams.get("country_code") ?? "").trim().toUpperCase();

  if (!ALLOWED_BRANDS.has(brand)) {
    return abgError(
      ctx,
      400,
      "INVALID_BRAND",
      `Unsupported brand '${brand}'. Expected Avis, Budget, or Payless.`,
    );
  }

  const matches = AIRPORTS.filter((a) => {
    if (countryCode && a.country !== countryCode) return false;
    if (!keyword) return true;
    return (
      a.iata.toLowerCase().includes(keyword) ||
      a.city.toLowerCase().includes(keyword) ||
      a.name.toLowerCase().includes(keyword)
    );
  }).slice(0, 12);

  return jsonResponse(
    {
      locations: matches.map((a) => ({
        brand,
        code: a.iata,
        name: `${a.city} Airport (${a.iata}) — ${brand}`,
        airport_location: true,
        address: {
          city: a.city,
          country_code: a.country,
        },
        hours: "Mon-Sun 00:00 - 23:59",
      })),
    },
    abgMeta(ctx),
  );
}

async function handleVehicleSearch(ctx: AbgCtx): Promise<Response> {
  const sp = ctx.url.searchParams;
  const brand = normalizeBrand(sp.get("brand"));
  const pickupLocation = (sp.get("pickup_location") ?? "").trim().toUpperCase();
  const dropoffLocation = (sp.get("dropoff_location") ?? pickupLocation).trim().toUpperCase();
  const pickupDateRaw = (sp.get("pickup_date") ?? "").trim();
  const dropoffDateRaw = (sp.get("dropoff_date") ?? "").trim();
  const currency = (sp.get("currency") ?? "EUR").trim().toUpperCase();
  const requestedClass = (sp.get("vehicle_class_code") ?? "").trim().toUpperCase();

  if (!ALLOWED_BRANDS.has(brand)) {
    return abgError(ctx, 400, "INVALID_BRAND", `Unsupported brand '${brand}'.`);
  }
  if (!pickupLocation) {
    return abgError(ctx, 400, "MISSING_PARAMETER", "Query parameter 'pickup_location' is required.");
  }
  if (!isSupportedCurrency(currency)) {
    return abgError(ctx, 400, "INVALID_CURRENCY", `Unsupported ISO 4217 currency '${currency}'.`);
  }

  const pickupIsoDay = pickupDateRaw.slice(0, 10);
  const dropoffIsoDay = dropoffDateRaw.slice(0, 10);
  if (!parseIsoDate(pickupIsoDay) || !parseIsoDate(dropoffIsoDay)) {
    return abgError(
      ctx,
      400,
      "INVALID_DATES",
      "Query parameters 'pickup_date' and 'dropoff_date' must start with YYYY-MM-DD.",
    );
  }
  const days = diffNights(pickupIsoDay, dropoffIsoDay);
  if (days === null || days < 1 || days > 90) {
    return abgError(
      ctx,
      400,
      "INVALID_DURATION",
      "Rental duration must be between 1 and 90 days.",
    );
  }

  // Magic location triggers
  if (pickupLocation === "LIMIT") {
    return abgError(ctx, 429, "RATE_LIMIT_EXCEEDED", "Simulated Avis Budget rate limit.", {
      headers: { "Retry-After": "10" },
      scenarioApplied: "rate-limit",
    });
  }
  if (pickupLocation === "EMPTY" || ctx.control.scenario === "empty-result") {
    return jsonResponse(
      { reservation: { pickup_location: pickupLocation, dropoff_location: dropoffLocation }, vehicles: [] },
      abgMeta(ctx, "empty-result"),
    );
  }

  const magic: "none" | "price-changed" | "sold-out" =
    ctx.control.scenario === "sold-out" || pickupLocation === "SOLDOUT"
      ? "sold-out"
      : ctx.control.scenario === "price-changed" || pickupLocation === "RATECHG"
        ? "price-changed"
        : "none";

  const fleetPool = requestedClass
    ? CAR_ACRISS_CODES.filter((c) => c.code === requestedClass)
    : CAR_ACRISS_CODES.filter((c) =>
        ["ECMR", "CDAR", "IFAR", "SFAR", "PDAR", "LDAR", "ICAC"].includes(c.code),
      );

  const seed = ctx.control.seed ?? hashStringToSeed(`${brand}|${pickupLocation}|${pickupIsoDay}|${days}`);
  const rng = createPrng(seed);
  const brandMultiplier = brand === "Avis" ? 1.0 : brand === "Budget" ? 0.88 : 0.78;
  const oneWayFeeUsd = pickupLocation !== dropoffLocation ? 45 : 0;

  const vehicles = [];
  const pendingQuotes: SessionStoreEntry<StoredCarQuote>[] = [];
  for (const acriss of fleetPool) {
    const baseUsd = DAILY_BASE_USD_BY_CATEGORY[acriss.category] ?? 60;
    const jitter = 0.94 + rng() * 0.14;
    const dailyUsd = Math.round(baseUsd * brandMultiplier * jitter);
    const totalUsd = dailyUsd * days + oneWayFeeUsd;
    const dailyRateMinor = usdToMinorUnits(dailyUsd, currency);
    const totalMinor = usdToMinorUnits(totalUsd, currency);
    const rateCode = `TK${brand.slice(0, 2).toUpperCase()}${acriss.code}${randomDigits(rng, 4)}`;
    const isAuto = acriss.transmissionDrive.toLowerCase().includes("auto");
    const isElectric = acriss.fuelAirCon.toLowerCase().includes("electric");

    const quote: StoredCarQuote = {
      rateCode,
      brand,
      pickupLocation,
      dropoffLocation,
      pickupDate: pickupDateRaw,
      dropoffDate: dropoffDateRaw,
      days,
      acrissCode: acriss.code,
      category: acriss.category,
      exampleModel: acriss.exampleModels[0] ?? `${acriss.category} Car`,
      transmission: isAuto ? "Automatic" : "Manual",
      fuelAirCon: acriss.fuelAirCon,
      currency,
      dailyRateMinor,
      totalMinor,
      magic,
      consumedByConfirmation: null,
    };

    pendingQuotes.push({
      key: `abg_quote:${rateCode}`,
      value: quote,
      ttlSeconds: QUOTE_TTL_SECONDS,
    });

    vehicles.push({
      category: {
        name: acriss.category,
        vehicle_class_code: acriss.code,
        make_model: `${quote.exampleModel} or similar`,
        vehicle_transmission: quote.transmission,
        fuel_type: isElectric ? "Electric" : "Petrol/Hybrid",
        air_conditioned: !acriss.fuelAirCon.toLowerCase().includes("no air"),
        body_type: acriss.type,
      },
      features: {
        mileage: "Unlimited",
        fuel_policy: isElectric ? "80% to 80% Charge" : "Full to Full",
        cdw_included: true,
        free_cancellation_hours: 48,
      },
      rate_totals: {
        rate: {
          rate_code: rateCode,
          currency,
          daily_rate: formatMinorUnits(dailyRateMinor, currency),
          one_way_fee: formatMinorUnits(usdToMinorUnits(oneWayFeeUsd, currency), currency),
        },
        pay_later: {
          reservation_total: formatMinorUnits(totalMinor, currency),
          currency,
        },
        pay_now: {
          reservation_total: formatMinorUnits(applyPercentMinor(totalMinor, -7), currency),
          currency,
        },
      },
    });
  }

  await setManyEntries(ctx.store, ctx.sessionId, pendingQuotes);

  const branchInfo = AIRPORT_MAP.get(pickupLocation);

  return jsonResponse(
    {
      status: { request_time: new Date(ctx.nowMs).toISOString() },
      reservation: {
        brand,
        pickup_location: {
          code: pickupLocation,
          name: branchInfo ? `${branchInfo.city} Airport (${branchInfo.iata})` : `${pickupLocation} Branch`,
        },
        dropoff_location: { code: dropoffLocation },
        pickup_date: pickupDateRaw,
        dropoff_date: dropoffDateRaw,
        rental_days: days,
      },
      vehicles,
    },
    abgMeta(ctx),
  );
}

async function handleCreateReservation(ctx: AbgCtx): Promise<Response> {
  const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
    ctx.request,
    MAX_REQUEST_BODY_BYTES,
  );
  if (!parsedBody.ok) {
    return abgError(
      ctx,
      parsedBody.status,
      parsedBody.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_JSON",
      parsedBody.error,
    );
  }
  const body = parsedBody.data;

  const idemHeaderCheck = validateOptionalStorageKeyPart(
    ctx.request.headers.get("idempotency-key"),
    "Idempotency-Key",
  );
  if (!idemHeaderCheck.ok) {
    return abgError(ctx, 400, "INVALID_IDEMPOTENCY_KEY", idemHeaderCheck.error);
  }
  const idemBodyCheck = validateOptionalStorageKeyPart(body.idempotency_key, "idempotency_key");
  if (!idemBodyCheck.ok) {
    return abgError(ctx, 400, "INVALID_IDEMPOTENCY_KEY", idemBodyCheck.error);
  }

  const brandCheck = asOptionalString(body.brand);
  if (!brandCheck.ok) {
    return abgError(ctx, 400, "INVALID_PARAM", "brand must be a string.");
  }

  const rawRateCode = body.rate_code;
  if (typeof rawRateCode !== "string" || !rawRateCode.trim()) {
    return abgError(ctx, 400, "MISSING_RATE_CODE", "Field 'rate_code' from vehicle search is required.");
  }
  const rateCodeCheck = validateStorageKeyPart(rawRateCode, "rate_code");
  if (!rateCodeCheck.ok) {
    return abgError(ctx, 400, "INVALID_RATE_CODE", rateCodeCheck.error);
  }
  const rateCode = rateCodeCheck.value;

  const driver = asObject(body.driver);
  const firstName = driver ? asNonEmptyString(driver.first_name) : null;
  const lastName = driver ? asNonEmptyString(driver.last_name) : null;
  const email = driver ? asNonEmptyString(driver.email) : null;
  if (!driver || !firstName || !lastName || !email) {
    return abgError(
      ctx,
      400,
      "MISSING_DRIVER",
      "Field 'driver' requires string first_name, last_name and email.",
    );
  }
  let driverAge: number | undefined;
  if (driver.age !== undefined && driver.age !== null) {
    const parsedAge = asPositiveInt(driver.age, 120);
    if (parsedAge === null) {
      return abgError(ctx, 400, "INVALID_DRIVER_AGE", "driver.age must be a positive integer.");
    }
    if (parsedAge < 18) {
      return abgError(ctx, 400, "UNDERAGE_DRIVER", "Minimum rental driver age is 18.");
    }
    driverAge = parsedAge;
  }

  if (
    ctx.control.scenario === "payment-failed" ||
    email.toLowerCase() === "decline@mock.travelkit.dev"
  ) {
    return abgError(
      ctx,
      402,
      "PAYMENT_DECLINED",
      "Payment authorization declined for synthetic test driver.",
      { scenarioApplied: "payment-failed" },
    );
  }

  if (body.vehicle_class_code !== undefined && typeof body.vehicle_class_code !== "string") {
    return abgError(ctx, 400, "INVALID_PARAM", "vehicle_class_code must be a string.");
  }
  const vehicleClassCode = typeof body.vehicle_class_code === "string" ? body.vehicle_class_code : undefined;

  const idemKey = idemHeaderCheck.value ?? idemBodyCheck.value;
  const payloadHash = await sha256Hex(
    canonicalJsonStringify({
      rateCode,
      vehicleClassCode: vehicleClassCode ? vehicleClassCode.toUpperCase() : null,
      driver: {
        first_name: firstName,
        last_name: lastName,
        email,
        age: driverAge ?? null,
      },
    }),
  );

  const lockKeys = [
    ...(idemKey ? [`abg_idem_lk:${idemKey}`] : []),
    `abg_quote_lk:${rateCode}`,
  ];

  return withSessionLocks(
    ctx.store,
    ctx.sessionId,
    lockKeys,
    async () => {
      if (idemKey) {
        const existingIdem = await ctx.store.get<{ confirmationNumber: string; payloadHash: string }>(
          ctx.sessionId,
          `abg_idem:${idemKey}`,
        );
        if (existingIdem) {
          if (existingIdem.payloadHash !== payloadHash) {
            return abgError(
              ctx,
              409,
              "IDEMPOTENCY_CONFLICT",
              `Idempotency key '${idemKey}' was already used with a different reservation payload.`,
            );
          }
          const existing = await ctx.store.get<StoredCarReservation>(
            ctx.sessionId,
            `abg_res:${existingIdem.confirmationNumber}`,
          );
          if (existing) {
            const { payloadHash: _omit, ...publicRes } = existing;
            return jsonResponse({ reservation: publicRes }, abgMeta(ctx));
          }
        }
      }

      const quote = await ctx.store.get<StoredCarQuote>(ctx.sessionId, `abg_quote:${rateCode}`);
      if (!quote) {
        return abgError(
          ctx,
          410,
          "QUOTE_EXPIRED",
          `Rate code '${rateCode}' was not found or expired in this session. Search vehicles again.`,
          { scenarioApplied: "token-expired" },
        );
      }

      if (quote.magic === "sold-out" || ctx.control.scenario === "sold-out") {
        return abgError(
          ctx,
          409,
          "VEHICLE_UNAVAILABLE",
          `ACRISS class ${quote.acrissCode} is no longer available at ${quote.pickupLocation}.`,
          { scenarioApplied: "sold-out" },
        );
      }

      if (
        !quote.repriced &&
        (quote.magic === "price-changed" || ctx.control.scenario === "price-changed")
      ) {
        const prevTotal = formatMinorUnits(quote.totalMinor, quote.currency);
        const newTotalMinor = applyPercentMinor(quote.totalMinor, 15);
        const newDailyMinor = applyPercentMinor(quote.dailyRateMinor, 15);
        quote.totalMinor = newTotalMinor;
        quote.dailyRateMinor = newDailyMinor;
        quote.magic = "none";
        quote.repriced = true;
        await ctx.store.set(ctx.sessionId, `abg_quote:${rateCode}`, quote, QUOTE_TTL_SECONDS);

        return abgError(
          ctx,
          409,
          "RATE_CHANGED",
          `Rate changed by +15% from ${prevTotal} to ${formatMinorUnits(newTotalMinor, quote.currency)} ${quote.currency}.`,
          {
            scenarioApplied: "price-changed",
            details: {
              previous_total: prevTotal,
              updated_total: formatMinorUnits(newTotalMinor, quote.currency),
              currency: quote.currency,
            },
          },
        );
      }

      if (quote.consumedByConfirmation) {
        const existing = await ctx.store.get<StoredCarReservation>(
          ctx.sessionId,
          `abg_res:${quote.consumedByConfirmation}`,
        );
        if (existing) {
          if (existing.payloadHash && existing.payloadHash !== payloadHash) {
            return abgError(
              ctx,
              409,
              "QUOTE_ALREADY_USED",
              `Rate code '${rateCode}' has already been booked with different details.`,
            );
          }
          const { payloadHash: _omit, ...publicRes } = existing;
          return jsonResponse({ reservation: publicRes }, abgMeta(ctx));
        }
      }

      if (vehicleClassCode && vehicleClassCode.toUpperCase() !== quote.acrissCode) {
        return abgError(
          ctx,
          400,
          "CLASS_MISMATCH",
          `Requested vehicle_class_code '${vehicleClassCode}' does not match rate_code ACRISS class '${quote.acrissCode}'.`,
        );
      }

      const rng = createPrng(hashStringToSeed(`${rateCode}|${ctx.nowMs}`));
      const confirmationNumber = `ABG${randomDigits(rng, 8)}TR`;
      const reservation: StoredCarReservation = {
        confirmationNumber,
        status: "Confirmed",
        brand: quote.brand,
        pickupLocation: quote.pickupLocation,
        dropoffLocation: quote.dropoffLocation,
        pickupDate: quote.pickupDate,
        dropoffDate: quote.dropoffDate,
        vehicleClassCode: quote.acrissCode,
        category: quote.category,
        exampleModel: quote.exampleModel,
        rateCode: quote.rateCode,
        total: {
          amount: formatMinorUnits(quote.totalMinor, quote.currency),
          currency: quote.currency,
        },
        driver: {
          first_name: firstName,
          last_name: lastName,
          email,
          ...(driverAge !== undefined ? { age: driverAge } : {}),
        },
        createdAt: new Date(ctx.nowMs).toISOString(),
        payloadHash,
      };

      await ctx.store.set(
        ctx.sessionId,
        `abg_res:${confirmationNumber}`,
        reservation,
        RESERVATION_TTL_SECONDS,
      );
      quote.consumedByConfirmation = confirmationNumber;
      await ctx.store.set(ctx.sessionId, `abg_quote:${rateCode}`, quote, QUOTE_TTL_SECONDS);
      if (idemKey) {
        await ctx.store.set(
          ctx.sessionId,
          `abg_idem:${idemKey}`,
          { confirmationNumber, payloadHash },
          RESERVATION_TTL_SECONDS,
        );
      }
      await recordSessionWebhookEvent(ctx.store, ctx.sessionId, {
        provider: "avis-budget",
        eventType: "car.reservation.confirmed",
        resourceId: confirmationNumber,
        nowMs: ctx.nowMs,
        fallbackSessionId: ctx.control.sessionId ? null : "default",
      });

      const { payloadHash: _omit, ...publicRes } = reservation;
      return jsonResponse({ reservation: publicRes }, { ...abgMeta(ctx), status: 201 });
    },
    {
      onContention: () =>
        abgError(
          ctx,
          409,
          "RESERVATION_IN_PROGRESS",
          `Concurrent reservation in progress for rate_code '${rateCode}'. Retry shortly.`,
        ),
    },
  );
}

async function handleGetReservation(ctx: AbgCtx, confirmationNumber: string): Promise<Response> {
  const confCheck = validateStorageKeyPart(confirmationNumber, "confirmation_number");
  if (!confCheck.ok) {
    return abgError(ctx, 400, "INVALID_INPUT", confCheck.error);
  }
  const res = await ctx.store.get<StoredCarReservation>(
    ctx.sessionId,
    `abg_res:${confirmationNumber}`,
  );
  if (!res) {
    return abgError(
      ctx,
      404,
      "RESERVATION_NOT_FOUND",
      `Reservation '${confirmationNumber}' was not found in this session.`,
    );
  }
  const { payloadHash: _omit, ...publicRes } = res;
  return jsonResponse({ reservation: publicRes }, abgMeta(ctx));
}

async function handleCancelReservation(ctx: AbgCtx, confirmationNumber: string): Promise<Response> {
  const confCheck = validateStorageKeyPart(confirmationNumber, "confirmation_number");
  if (!confCheck.ok) {
    return abgError(ctx, 400, "INVALID_INPUT", confCheck.error);
  }
  return withSessionLock(
    ctx.store,
    ctx.sessionId,
    `abg_res_lk:${confirmationNumber}`,
    async () => {
      const res = await ctx.store.get<StoredCarReservation>(
        ctx.sessionId,
        `abg_res:${confirmationNumber}`,
      );
      if (!res) {
        return abgError(
          ctx,
          404,
          "RESERVATION_NOT_FOUND",
          `Reservation '${confirmationNumber}' was not found in this session.`,
        );
      }
      if (res.status === "Cancelled") {
        return abgError(
          ctx,
          409,
          "ALREADY_CANCELLED",
          `Reservation '${confirmationNumber}' is already cancelled.`,
        );
      }
      res.status = "Cancelled";
      res.cancelledAt = new Date(ctx.nowMs).toISOString();
      await ctx.store.set(ctx.sessionId, `abg_res:${confirmationNumber}`, res, RESERVATION_TTL_SECONDS);
      await recordSessionWebhookEvent(ctx.store, ctx.sessionId, {
        provider: "avis-budget",
        eventType: "car.reservation.cancelled",
        resourceId: confirmationNumber,
        nowMs: ctx.nowMs,
        fallbackSessionId: ctx.control.sessionId ? null : "default",
      });
      const { payloadHash: _omit, ...publicRes } = res;
      return jsonResponse({ reservation: publicRes }, abgMeta(ctx));
    },
    {
      onContention: () =>
        abgError(
          ctx,
          409,
          "CANCELLATION_IN_PROGRESS",
          `Concurrent cancellation in progress for '${confirmationNumber}'. Retry shortly.`,
        ),
    },
  );
}

export function createAvisBudgetHandler(options: AvisBudgetAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleAvisBudgetRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeAbgPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "avis-budget",
        providerVersion: "v2",
      });
    }

    if (path === "/oauth/token/v2") {
      if (request.method !== "POST") {
        return jsonResponse(
          {
            status: {
              errors: [
                {
                  code: "METHOD_NOT_ALLOWED",
                  message: `HTTP method ${request.method} is not allowed for ${path}. Allowed: POST, OPTIONS.`,
                },
              ],
            },
          },
          {
            status: 405,
            provider: "avis-budget",
            providerVersion: "v2",
            headers: { Allow: "POST, OPTIONS" },
          },
        );
      }
      return handleOAuth(request, options.sessionStore, control, rateLimitPerMinute, realNowMs);
    }

    const auth = await verifyAbgAuth(request.headers, control.authMode, options.sessionStore, realNowMs);
    if (!auth.ok) {
      return jsonResponse(
        { status: { errors: [{ code: "UNAUTHORIZED", message: auth.message }] } },
        { status: auth.status },
      );
    }

    const sessionId = control.sessionId ?? `abg:${auth.clientId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(
      sessionId,
      rateLimitPerMinute,
      realNowMs,
    );
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );

    const ctx: AbgCtx = {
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
      return abgError(ctx, 429, "RATE_LIMIT_EXCEEDED", "Rate limit exceeded.", {
        headers: { "Retry-After": "10", "X-TravelKit-RateLimit-Reason": "mock-quota" },
        scenarioApplied: "mock-quota",
      });
    }

    let appliedLatencyMs = 0;
    if (control.latencyMs > 0) {
      await sleep(control.latencyMs);
      appliedLatencyMs = control.latencyMs;
    }

    if (control.scenario === "rate-limit") {
      return abgError(ctx, 429, "RATE_LIMIT_EXCEEDED", "Rate limit exceeded.", {
        headers: { "Retry-After": "10" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return abgError(ctx, 500, "INTERNAL_ERROR", "Simulated Avis Budget upstream 500.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return abgError(ctx, 504, "GATEWAY_TIMEOUT", "Simulated Avis Budget gateway timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      abgError(
        ctx,
        405,
        "METHOD_NOT_ALLOWED",
        `HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`,
        { headers: { Allow: allow } },
      );

    if (path === "/cars/locations/v2/keyword") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      return handleLocations(ctx);
    }
    if (path === "/cars/catalog/v2/vehicles") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      return handleVehicleSearch(ctx);
    }
    if (path === "/cars/reservation/v2") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleCreateReservation(ctx);
    }

    const resMatch = /^\/cars\/reservation\/v2\/([^/]+)$/.exec(path);
    if (resMatch) {
      if (request.method !== "GET" && request.method !== "DELETE") {
        return methodNotAllowed("GET, DELETE, OPTIONS");
      }
      const confirmationNumber = safeDecodePathSegment(resMatch[1]!);
      if (confirmationNumber === null) {
        return abgError(ctx, 400, "INVALID_INPUT", "Malformed URL-encoded confirmation number.");
      }
      if (request.method === "GET") return handleGetReservation(ctx, confirmationNumber);
      return handleCancelReservation(ctx, confirmationNumber);
    }

    return abgError(
      ctx,
      404,
      "ENDPOINT_NOT_FOUND",
      `Unsupported Avis Budget Cars API mock endpoint: ${request.method} ${path}. Supported: POST /oauth/token/v2, GET /cars/locations/v2/keyword, GET /cars/catalog/v2/vehicles, POST /cars/reservation/v2, GET/DELETE /cars/reservation/v2/{confirmation_number}.`,
    );
  };
}
