import {
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  asArray,
  asObject,
  asOptionalString,
  buildPreflightResponse,
  canonicalJsonStringify,
  computeTimeoutExtraDelayMs,
  createPrng,
  formatMinorUnits,
  getCurrencyMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  jsonResponse,
  mintSignedDemoToken,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
  randomTokenId,
  readLimitedBody,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  safeDecodePathSegment,
  sha256Hex,
  sleepMs,
  timingSafeEqual,
  todayIsoUtc,
  usdToMinorUnits,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  verifySignedDemoToken,
  withSessionLock,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export const AMADEUS_DEMO_CLIENT_ID = "tk_ama_demo_key";
export const AMADEUS_DEMO_CLIENT_SECRET = "tk_ama_demo_secret";

const TOKEN_TTL_SECONDS = 30 * 60;
const ORDER_TTL_SECONDS = 30 * 60;

export interface AmadeusSelfServiceAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface AmadeusCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface SyntheticFlightOffer {
  type: "flight-offer";
  id: string;
  source: "GDS";
  instantTicketingRequired: false;
  nonHomogeneous: false;
  oneWay: boolean;
  lastTicketingDate: string;
  numberOfBookableSeats: number;
  itineraries: Array<{
    duration: string;
    segments: Array<{
      departure: { iataCode: string; terminal?: string; at: string };
      arrival: { iataCode: string; terminal?: string; at: string };
      carrierCode: string;
      number: string;
      aircraft: { code: string };
      duration: string;
      id: string;
      numberOfStops: number;
    }>;
  }>;
  price: {
    currency: string;
    total: string;
    base: string;
    grandTotal: string;
  };
  validatingAirlineCodes: string[];
}

interface StoredFlightOrder {
  type: "flight-order";
  id: string;
  queuingOfficeId: string;
  status: "CONFIRMED" | "CANCELLED";
  associatedRecords: Array<{
    reference: string;
    creationDate: string;
    originSystemCode: "GDS";
    flightOfferId: string;
  }>;
  flightOffers: SyntheticFlightOffer[];
  travelers: Array<{
    id: string;
    name: { firstName: string; lastName: string };
    contact?: { emailAddress?: string };
  }>;
  createdAt: string;
}

function amaMeta(ctx: AmadeusCtx, scenarioApplied?: string | null) {
  return {
    provider: "amadeus-self-service",
    providerVersion: "v2",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function amaError(
  ctx: AmadeusCtx,
  status: number,
  code: number,
  title: string,
  detail: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    { errors: [{ status, code, title, detail }] },
    { ...amaMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizePath(pathname: string): string {
  const stripped = pathname.replace(/^\/amadeus-self-service(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

async function handleOAuthToken(
  request: Request,
  store: SessionStore,
  control: MockControlHeaders,
  rateLimitPerMinute: number,
  nowMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<Response> {
  const rateLimitSession = control.sessionId ?? "ama:oauth";
  const rateLimit = await store.checkRateLimit(rateLimitSession, rateLimitPerMinute, nowMs);
  if (rateLimit.exceeded) {
    return jsonResponse(
      { error: "rate_limit_exceeded", error_description: "Mock token endpoint rate limit exceeded." },
      {
        status: 429,
        provider: "amadeus-self-service",
        providerVersion: "v2",
        rateLimit,
        headers: { "Retry-After": "15", "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  const bodyRes = await readLimitedBody(request, MAX_REQUEST_BODY_BYTES);
  if (!bodyRes.ok) {
    return jsonResponse(
      { error: "invalid_request", error_description: bodyRes.error },
      { status: 413, provider: "amadeus-self-service", providerVersion: "v2", rateLimit },
    );
  }

  const contentType = request.headers.get("content-type") ?? "";
  let grantType = "";
  let clientId = "";
  let clientSecret = "";

  if (contentType.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(bodyRes.text);
      const j =
        parsed && typeof parsed === "object" && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : {};
      grantType = typeof j.grant_type === "string" ? j.grant_type : "";
      clientId = typeof j.client_id === "string" ? j.client_id : "";
      clientSecret = typeof j.client_secret === "string" ? j.client_secret : "";
    } catch {
      return jsonResponse(
        { error: "invalid_request", error_description: "Invalid JSON body." },
        { status: 400, provider: "amadeus-self-service", providerVersion: "v2", rateLimit },
      );
    }
  } else {
    const params = new URLSearchParams(bodyRes.text);
    grantType = params.get("grant_type") ?? "";
    clientId = params.get("client_id") ?? "";
    clientSecret = params.get("client_secret") ?? "";
  }

  if (grantType !== "client_credentials") {
    return jsonResponse(
      { error: "unsupported_grant_type", error_description: "Use grant_type=client_credentials." },
      { status: 400, provider: "amadeus-self-service", providerVersion: "v2", rateLimit },
    );
  }

  const expectedSecret =
    clientId === AMADEUS_DEMO_CLIENT_ID
      ? AMADEUS_DEMO_CLIENT_SECRET
      : /^tk_[a-zA-Z0-9_-]{2,64}$/.test(clientId)
        ? `${clientId}_secret`
        : null;

  if (!expectedSecret) {
    return jsonResponse(
      {
        error: "invalid_client",
        error_description: `Refusing non-demo client_id. Use '${AMADEUS_DEMO_CLIENT_ID}' / '${AMADEUS_DEMO_CLIENT_SECRET}'.`,
      },
      { status: 400, provider: "amadeus-self-service", providerVersion: "v2", rateLimit },
    );
  }
  if (!timingSafeEqual(clientSecret, expectedSecret)) {
    return jsonResponse(
      { error: "invalid_client", error_description: "Invalid client_secret." },
      { status: 401, provider: "amadeus-self-service", providerVersion: "v2", rateLimit },
    );
  }

  if (control.latencyMs > 0) await sleep(control.latencyMs);

  const accessToken = await mintSignedDemoToken("tk_ama_at", {
    provider: "amadeus-self-service",
    clientId,
    expMs: nowMs + TOKEN_TTL_SECONDS * 1000,
  });

  return jsonResponse(
    {
      type: "amadeusOAuth2Token",
      username: "travelkit-demo@mock.travelkit.dev",
      application_name: "TravelKit Synthetic Compatibility App",
      client_id: clientId,
      token_type: "Bearer",
      access_token: accessToken,
      expires_in: TOKEN_TTL_SECONDS,
      state: "approved",
      scope: "",
    },
    {
      provider: "amadeus-self-service",
      providerVersion: "v2",
      sessionId: control.sessionId ?? `ama:${clientId}`,
      rateLimit,
    },
  );
}

async function verifyBearerToken(
  headers: Headers,
  authMode: AuthMode,
  nowMs: number,
): Promise<{ ok: true; clientId: string } | { ok: false; status: 400 | 401; message: string; hint: string }> {
  if (authMode === "permissive") return { ok: true, clientId: AMADEUS_DEMO_CLIENT_ID };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      message: "Missing OAuth2 Bearer token. Obtain one from POST /v1/security/oauth2/token.",
      hint: "missing-bearer-token",
    };
  }
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token.startsWith("tk_ama_at_")) {
    return {
      ok: false,
      status: 400,
      message: "Refusing non-demo Amadeus Bearer token. Mint a demo token via POST /v1/security/oauth2/token.",
      hint: "non-demo-token-blocked",
    };
  }
  const verified = await verifySignedDemoToken(token, "tk_ama_at", "amadeus-self-service", nowMs);
  if (!verified.ok) {
    return {
      ok: false,
      status: 401,
      message: "OAuth2 access token is invalid or expired.",
      hint: "token-expired",
    };
  }
  return { ok: true, clientId: verified.clientId };
}

function buildSyntheticOffers(
  origin: string,
  destination: string,
  departureDate: string,
  returnDate: string | null,
  adults: number,
  currency: string,
  seed: number,
  max: number,
): SyntheticFlightOffer[] {
  const rng = createPrng(seed);
  const carriers = ["TK", "LH", "BA", "AF"];
  const count = Math.min(Math.max(1, max), 4);
  const offers: SyntheticFlightOffer[] = [];

  for (let i = 0; i < count; i++) {
    const carrier = carriers[i % carriers.length]!;
    const baseUsd = (180 + i * 45 + Math.floor(rng() * 35)) * adults * (returnDate ? 1.85 : 1);
    const totalMinor = usdToMinorUnits(Math.round(baseUsd), currency);
    const baseMinor = Math.round(totalMinor * 0.78);
    const depHour = String(8 + i * 3).padStart(2, "0");
    const arrHour = String(11 + i * 3).padStart(2, "0");
    const itineraries: SyntheticFlightOffer["itineraries"] = [
      {
        duration: "PT3H45M",
        segments: [
          {
            departure: { iataCode: origin, terminal: "1", at: `${departureDate}T${depHour}:15:00` },
            arrival: { iataCode: destination, terminal: "2", at: `${departureDate}T${arrHour}:00:00` },
            carrierCode: carrier,
            number: String(1900 + i * 11),
            aircraft: { code: "321" },
            duration: "PT3H45M",
            id: "1",
            numberOfStops: 0,
          },
        ],
      },
    ];
    if (returnDate) {
      itineraries.push({
        duration: "PT3H50M",
        segments: [
          {
            departure: { iataCode: destination, terminal: "2", at: `${returnDate}T14:20:00` },
            arrival: { iataCode: origin, terminal: "1", at: `${returnDate}T18:10:00` },
            carrierCode: carrier,
            number: String(1901 + i * 11),
            aircraft: { code: "321" },
            duration: "PT3H50M",
            id: "2",
            numberOfStops: 0,
          },
        ],
      });
    }
    const totalStr = formatMinorUnits(totalMinor, currency);
    offers.push({
      type: "flight-offer",
      id: String(i + 1),
      source: "GDS",
      instantTicketingRequired: false,
      nonHomogeneous: false,
      oneWay: !returnDate,
      lastTicketingDate: departureDate,
      numberOfBookableSeats: 7 - i,
      itineraries,
      price: {
        currency,
        total: totalStr,
        base: formatMinorUnits(baseMinor, currency),
        grandTotal: totalStr,
      },
      validatingAirlineCodes: [carrier],
    });
  }
  return offers;
}

function extractSafeDestinationCode(
  offer: Record<string, unknown>,
): { ok: true; code: string } | { ok: false; error: string } {
  if (offer.itineraries === undefined || offer.itineraries === null) {
    return { ok: true, code: "" };
  }
  const itineraries = asArray(offer.itineraries);
  if (!itineraries) {
    return { ok: false, error: "flightOffers[].itineraries must be an array." };
  }
  if (itineraries.length === 0) return { ok: true, code: "" };
  const firstItin = asObject(itineraries[0]);
  if (!firstItin) {
    return { ok: false, error: "flightOffers[].itineraries[0] must be an object." };
  }
  if (firstItin.segments === undefined || firstItin.segments === null) {
    return { ok: true, code: "" };
  }
  const segments = asArray(firstItin.segments);
  if (!segments) {
    return { ok: false, error: "flightOffers[].itineraries[0].segments must be an array." };
  }
  if (segments.length === 0) return { ok: true, code: "" };
  const lastSeg = asObject(segments[segments.length - 1]);
  if (!lastSeg) {
    return { ok: false, error: "flightOffers[].itineraries[0].segments entries must be objects." };
  }
  if (lastSeg.arrival === undefined || lastSeg.arrival === null) {
    return { ok: true, code: "" };
  }
  const arrival = asObject(lastSeg.arrival);
  if (!arrival) {
    return { ok: false, error: "segment.arrival must be an object." };
  }
  if (arrival.iataCode === undefined || arrival.iataCode === null) {
    return { ok: true, code: "" };
  }
  if (typeof arrival.iataCode !== "string") {
    return { ok: false, error: "segment.arrival.iataCode must be a string." };
  }
  return { ok: true, code: arrival.iataCode.trim().toUpperCase() };
}

export function createAmadeusSelfServiceHandler(options: AmadeusSelfServiceAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleAmadeusSelfServiceRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "amadeus-self-service",
        providerVersion: "v2",
      });
    }

    if (path === "/v1/security/oauth2/token") {
      if (request.method !== "POST") {
        return jsonResponse(
          { errors: [{ status: 405, code: 405, title: "METHOD NOT ALLOWED", detail: "Allowed: POST, OPTIONS." }] },
          { status: 405, provider: "amadeus-self-service", providerVersion: "v2", headers: { Allow: "POST, OPTIONS" } },
        );
      }
      return handleOAuthToken(request, options.sessionStore, control, rateLimitPerMinute, realNowMs, sleep);
    }

    const auth = await verifyBearerToken(request.headers, control.authMode, realNowMs);
    if (!auth.ok) {
      return jsonResponse(
        { errors: [{ status: auth.status, code: 38192, title: "INVALID ACCESS TOKEN", detail: auth.message }] },
        {
          status: auth.status,
          provider: "amadeus-self-service",
          providerVersion: "v2",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `ama:${auth.clientId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: AmadeusCtx = {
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
      return amaError(ctx, 429, 38194, "RATE LIMIT EXCEEDED", "Rate limit exceeded.", {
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
      return amaError(ctx, 429, 38194, "RATE LIMIT EXCEEDED", "Simulated Amadeus 429 rate limit.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return amaError(ctx, 500, 141, "SYSTEM ERROR HAS OCCURRED", "Simulated Amadeus 500 error.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) await sleep(extraDelay);
      return amaError(ctx, 504, 504, "GATEWAY TIMEOUT", "Simulated Amadeus 504 timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      amaError(ctx, 405, 405, "METHOD NOT ALLOWED", `HTTP ${request.method} not allowed on ${path}. Allowed: ${allow}.`, {
        headers: { Allow: allow },
      });

    // 1. GET /v2/shopping/flight-offers
    if (path === "/v2/shopping/flight-offers") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const origin = (url.searchParams.get("originLocationCode")?.trim() || "").toUpperCase();
      const destination = (url.searchParams.get("destinationLocationCode")?.trim() || "").toUpperCase();
      const departureDate = url.searchParams.get("departureDate")?.trim() || "";
      const returnDate = url.searchParams.get("returnDate")?.trim() || null;
      const currency = (url.searchParams.get("currencyCode")?.trim() || "EUR").toUpperCase();
      const rawAdults = url.searchParams.get("adults") ?? "1";
      const rawMax = url.searchParams.get("max") ?? "3";

      if (!/^[A-Z0-9]{3}$/.test(origin) || !/^[A-Z0-9]{3}$/.test(destination)) {
        return amaError(ctx, 400, 477, "INVALID FORMAT", "originLocationCode and destinationLocationCode must be 3-char IATA codes.");
      }
      const todayIso = todayIsoUtc(new Date(nowMs));
      if (!parseIsoDate(departureDate) || departureDate < todayIso) {
        return amaError(ctx, 400, 425, "INVALID DATE", "departureDate must be a valid future YYYY-MM-DD date.");
      }
      if (returnDate && (!parseIsoDate(returnDate) || returnDate < departureDate)) {
        return amaError(ctx, 400, 425, "INVALID DATE", "returnDate must be on or after departureDate.");
      }
      if (!/^\d+$/.test(rawAdults) || Number(rawAdults) < 1 || Number(rawAdults) > 9) {
        return amaError(ctx, 400, 477, "INVALID FORMAT", "adults must be an integer between 1 and 9.");
      }
      const max = /^\d+$/.test(rawMax) ? Math.min(10, Math.max(1, Number(rawMax))) : 3;

      if (destination === "RL1") {
        return amaError(ctx, 429, 38194, "RATE LIMIT EXCEEDED", "Magic destination RL1 rate limit.", {
          headers: { "Retry-After": "15" },
          scenarioApplied: "magic:rate-limit",
        });
      }
      if (destination === "EM1" || control.scenario === "empty-result") {
        return jsonResponse({ meta: { count: 0 }, data: [] }, amaMeta(ctx, control.scenario ?? "magic:empty-result"));
      }

      const seed = control.seed ?? hashStringToSeed(`${origin}:${destination}:${departureDate}:${returnDate ?? ""}:${currency}`);
      const offers = buildSyntheticOffers(origin, destination, departureDate, returnDate, Number(rawAdults), currency, seed, max);
      return jsonResponse(
        {
          meta: { count: offers.length },
          data: offers,
          dictionaries: {
            carriers: { TK: "TURKISH AIRLINES", LH: "LUFTHANSA", BA: "BRITISH AIRWAYS", AF: "AIR FRANCE" },
          },
        },
        amaMeta(ctx),
      );
    }

    // 2. POST /v1/shopping/flight-offers/pricing
    if (path === "/v1/shopping/flight-offers/pricing") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) {
        return amaError(ctx, parsedBody.status, 477, "INVALID BODY", parsedBody.error);
      }
      const dataObj = asObject(parsedBody.data.data);
      const rawOffers = dataObj ? asArray(dataObj.flightOffers) : null;
      if (!rawOffers || rawOffers.length === 0) {
        return amaError(ctx, 400, 32171, "MANDATORY DATA MISSING", "data.flightOffers must contain at least one flight-offer object.");
      }

      const offerObjects: Record<string, unknown>[] = [];
      for (let i = 0; i < rawOffers.length; i++) {
        const obj = asObject(rawOffers[i]);
        if (!obj) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", `data.flightOffers[${i}] must be a flight-offer object.`);
        }
        if (obj.price !== undefined && obj.price !== null && !asObject(obj.price)) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", `data.flightOffers[${i}].price must be an object.`);
        }
        const destCheck = extractSafeDestinationCode(obj);
        if (!destCheck.ok) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", destCheck.error);
        }
        offerObjects.push(obj);
      }

      const firstDestCheck = extractSafeDestinationCode(offerObjects[0]!);
      const firstDest = firstDestCheck.ok ? firstDestCheck.code : "";
      if (firstDest === "SO1" || control.scenario === "sold-out") {
        return amaError(ctx, 400, 4926, "NO FARE APPLICABLE", "No seats available for the selected flight offer.", {
          scenarioApplied: control.scenario ?? "magic:sold-out",
        });
      }

      const priceChanged = firstDest === "PC1" || control.scenario === "price-changed";
      const repriced = offerObjects.map((offer) => {
        if (!priceChanged) return offer;
        const priceObj = asObject(offer.price) ?? {};
        const curr =
          typeof priceObj.currency === "string" && priceObj.currency.trim()
            ? priceObj.currency.trim().toUpperCase()
            : "EUR";
        const rawTotal =
          typeof priceObj.total === "string" || typeof priceObj.total === "number"
            ? String(priceObj.total)
            : "220.00";
        const origNum = Number.parseFloat(rawTotal);
        const minorFactor = 10 ** getCurrencyMinorUnits(curr);
        const origMinor = Math.round((Number.isFinite(origNum) ? origNum : 220) * minorFactor);
        const bumpedMinor = applyPercentMinor(origMinor, 12);
        const bumpedStr = formatMinorUnits(bumpedMinor, curr);
        return {
          ...offer,
          price: {
            ...priceObj,
            currency: curr,
            total: bumpedStr,
            grandTotal: bumpedStr,
          },
        };
      });

      return jsonResponse(
        {
          data: {
            type: "flight-offers-pricing",
            flightOffers: repriced,
            bookingRequirements: { emailAddressRequired: true, mobilePhoneNumberRequired: false },
          },
          warnings: priceChanged
            ? [{ status: 200, code: 37200, title: "PRICE DISCREPANCY", detail: "Fare increased by 12% since shopping." }]
            : [],
        },
        amaMeta(ctx, priceChanged ? (control.scenario ?? "magic:price-changed") : null),
      );
    }

    // 3. POST /v1/booking/flight-orders
    if (path === "/v1/booking/flight-orders") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) {
        return amaError(ctx, parsedBody.status, 477, "INVALID BODY", parsedBody.error);
      }

      const idemCheck = validateOptionalStorageKeyPart(request.headers.get("idempotency-key"), "Idempotency-Key");
      if (!idemCheck.ok) return amaError(ctx, 400, 477, "INVALID HEADER", idemCheck.error);
      const idemKey = idemCheck.value;

      const dataObj = asObject(parsedBody.data.data);
      const rawOffers = dataObj ? asArray(dataObj.flightOffers) : null;
      const rawTravelers = dataObj ? asArray(dataObj.travelers) : null;
      if (!rawOffers || rawOffers.length === 0 || !rawTravelers || rawTravelers.length === 0) {
        return amaError(ctx, 400, 32171, "MANDATORY DATA MISSING", "data.flightOffers and data.travelers are required.");
      }

      const offerObjects: Record<string, unknown>[] = [];
      for (let i = 0; i < rawOffers.length; i++) {
        const obj = asObject(rawOffers[i]);
        if (!obj) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", `data.flightOffers[${i}] must be a flight-offer object.`);
        }
        const destCheck = extractSafeDestinationCode(obj);
        if (!destCheck.ok) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", destCheck.error);
        }
        offerObjects.push(obj);
      }

      const validatedTravelers: StoredFlightOrder["travelers"] = [];
      for (let i = 0; i < rawTravelers.length; i++) {
        const t = asObject(rawTravelers[i]);
        if (!t) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", `data.travelers[${i}] must be an object.`);
        }
        const idCheck = asOptionalString(t.id);
        if (!idCheck.ok) {
          return amaError(ctx, 400, 477, "INVALID FORMAT", `data.travelers[${i}].id must be a string.`);
        }
        let firstName = "JANE";
        let lastName = "DOE";
        if (t.name !== undefined && t.name !== null) {
          const nameObj = asObject(t.name);
          if (!nameObj) {
            return amaError(ctx, 400, 477, "INVALID FORMAT", `data.travelers[${i}].name must be an object.`);
          }
          const fnCheck = asOptionalString(nameObj.firstName);
          const lnCheck = asOptionalString(nameObj.lastName);
          if (!fnCheck.ok || !lnCheck.ok) {
            return amaError(ctx, 400, 477, "INVALID FORMAT", `data.travelers[${i}].name fields must be strings.`);
          }
          if (fnCheck.value) firstName = fnCheck.value;
          if (lnCheck.value) lastName = lnCheck.value;
        }
        let emailAddress: string | undefined;
        if (t.contact !== undefined && t.contact !== null) {
          const contactObj = asObject(t.contact);
          if (!contactObj) {
            return amaError(ctx, 400, 477, "INVALID FORMAT", `data.travelers[${i}].contact must be an object.`);
          }
          const emailCheck = asOptionalString(contactObj.emailAddress);
          if (!emailCheck.ok) {
            return amaError(ctx, 400, 477, "INVALID FORMAT", `data.travelers[${i}].contact.emailAddress must be a string.`);
          }
          emailAddress = emailCheck.value;
        }
        validatedTravelers.push({
          id: idCheck.value ?? String(i + 1),
          name: { firstName, lastName },
          ...(emailAddress ? { contact: { emailAddress } } : {}),
        });
      }

      const payloadHash = await sha256Hex(
        canonicalJsonStringify({ flightOffers: offerObjects, travelers: validatedTravelers }),
      );

      const createOrderBody = async (): Promise<Response> => {
        if (idemKey) {
          const existingIdem = await ctx.store.get<
            string | { orderId: string; payloadHash?: string }
          >(sessionId, `ama_idem:${idemKey}`);
          if (existingIdem) {
            if (
              typeof existingIdem === "object" &&
              existingIdem.payloadHash &&
              existingIdem.payloadHash !== payloadHash
            ) {
              return amaError(
                ctx,
                409,
                34658,
                "idempotency_conflict",
                `Idempotency-Key '${idemKey}' was already used with a different flight order payload.`,
              );
            }
            const existingId = typeof existingIdem === "string" ? existingIdem : existingIdem.orderId;
            const existing = await ctx.store.get<StoredFlightOrder>(sessionId, `ama_ord:${existingId}`);
            if (existing) return jsonResponse({ data: existing }, { ...amaMeta(ctx), status: 201 });
          }
        }

        const firstDestCheck = extractSafeDestinationCode(offerObjects[0]!);
        const firstDest = firstDestCheck.ok ? firstDestCheck.code : "";
        if (firstDest === "SO1" || control.scenario === "sold-out") {
          return amaError(ctx, 400, 34651, "SEGMENT SELL FAILURE", "Could not confirm seat inventory for selected offer.", {
            scenarioApplied: control.scenario ?? "magic:sold-out",
          });
        }
        const firstEmail = validatedTravelers[0]?.contact?.emailAddress?.toLowerCase() ?? "";
        if (control.scenario === "payment-failed" || firstEmail === "decline@mock.travelkit.dev") {
          return amaError(ctx, 402, 34655, "PAYMENT FAILED", "Simulated ticketing payment authorization declined.", {
            scenarioApplied: control.scenario ?? "magic:payment-failed",
          });
        }

        const firstOfferId = typeof offerObjects[0]?.id === "string" ? offerObjects[0].id : "1";
        const rng = createPrng(hashStringToSeed(`${sessionId}:${firstOfferId}:${validatedTravelers[0]?.name.lastName ?? "G"}:${nowMs}`));
        const orderId = `eJzTd9f3${randomTokenId("ama", 8)}`;
        const pnr = `TK${randomDigits(rng, 4)}`;
        const order: StoredFlightOrder = {
          type: "flight-order",
          id: orderId,
          queuingOfficeId: "NCE1A0950",
          status: "CONFIRMED",
          associatedRecords: [
            {
              reference: pnr,
              creationDate: new Date(nowMs).toISOString(),
              originSystemCode: "GDS",
              flightOfferId: firstOfferId,
            },
          ],
          flightOffers: offerObjects as unknown as SyntheticFlightOffer[],
          travelers: validatedTravelers,
          createdAt: new Date(nowMs).toISOString(),
        };

        await ctx.store.set(sessionId, `ama_ord:${orderId}`, order, ORDER_TTL_SECONDS);
        if (idemKey) {
          await ctx.store.set(
            sessionId,
            `ama_idem:${idemKey}`,
            { orderId, payloadHash },
            ORDER_TTL_SECONDS,
          );
        }

        return jsonResponse({ data: order }, { ...amaMeta(ctx), status: 201 });
      };

      if (idemKey) {
        return withSessionLock(ctx.store, sessionId, `ama_idem_lk:${idemKey}`, createOrderBody, {
          onContention: () =>
            amaError(ctx, 409, 34657, "IN PROGRESS", `Order creation for Idempotency-Key '${idemKey}' is in progress.`),
        });
      }
      return createOrderBody();
    }

    // 4. GET / DELETE /v1/booking/flight-orders/{id}
    const orderMatch = /^\/v1\/booking\/flight-orders\/([^/]+)$/.exec(path);
    if (orderMatch) {
      if (request.method !== "GET" && request.method !== "DELETE") {
        return methodNotAllowed("GET, DELETE, OPTIONS");
      }
      const id = safeDecodePathSegment(orderMatch[1]!);
      if (id === null) return amaError(ctx, 400, 477, "INVALID FORMAT", "Malformed URL-encoded flight order ID.");
      const idCheck = validateStorageKeyPart(id, "flightOrderId");
      if (!idCheck.ok) return amaError(ctx, 400, 477, "INVALID FORMAT", idCheck.error);

      if (request.method === "GET") {
        const order = await ctx.store.get<StoredFlightOrder>(sessionId, `ama_ord:${id}`);
        if (!order) {
          return amaError(ctx, 404, 1797, "NOT FOUND", `Flight order '${id}' not found in active session.`);
        }
        return jsonResponse({ data: order }, amaMeta(ctx));
      }

      return withSessionLock(
        ctx.store,
        sessionId,
        `ama_ord_lk:${id}`,
        async () => {
          const order = await ctx.store.get<StoredFlightOrder>(sessionId, `ama_ord:${id}`);
          if (!order) {
            return amaError(ctx, 404, 1797, "NOT FOUND", `Flight order '${id}' not found in active session.`);
          }
          if (order.status === "CANCELLED") {
            return amaError(ctx, 409, 34656, "ALREADY CANCELLED", `Flight order '${id}' is already cancelled.`);
          }
          order.status = "CANCELLED";
          await ctx.store.set(sessionId, `ama_ord:${id}`, order, ORDER_TTL_SECONDS);
          return jsonResponse(null, { ...amaMeta(ctx), status: 204 });
        },
        {
          onContention: () =>
            amaError(ctx, 409, 34657, "IN PROGRESS", `Concurrent cancellation in progress for flight order '${id}'.`),
        },
      );
    }

    return amaError(ctx, 404, 38196, "RESOURCE NOT FOUND", `Unsupported Amadeus Self-Service compatibility endpoint: ${request.method} ${path}.`);
  };
}
