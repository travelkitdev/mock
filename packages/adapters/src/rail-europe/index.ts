import {
  MAX_REQUEST_BODY_BYTES,
  RAIL_STATION_MAP,
  applyPercentMinor,
  asArray,
  asObject,
  asOptionalString,
  buildPreflightResponse,
  canonicalJsonStringify,
  computeTimeoutExtraDelayMs,
  createPrng,
  formatMinorUnits,
  hashStringToSeed,
  invalidScenarioResponse,
  jsonResponse,
  mintSignedDemoToken,
  parseMockControlHeaders,
  randomDigits,
  randomTokenId,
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

export const ERA_DEMO_CLIENT_ID = "tk_era_client";
export const ERA_DEMO_CLIENT_SECRET = "tk_era_secret";
export const ERA_DEMO_POS = "tk_pos_demo";

const TOKEN_TTL_SECONDS = 30 * 60;
const OFFER_TTL_SECONDS = 15 * 60;
const BOOKING_TTL_SECONDS = 30 * 60;
const DEFAULT_RAIL_DURATION_MINUTES = 135;

export interface RailEuropeAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface EraCtx {
  request: Request;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface StoredEraOffer {
  searchId: string;
  offerId: string;
  location: string;
  originCode: string;
  originName: string;
  destinationCode: string;
  destinationName: string;
  departure: string;
  arrival: string;
  carrier: string;
  trainNumber: string;
  comfort: "STANDARD" | "PREMIER";
  currency: string;
  amountMinor: number;
  amount: number;
  magic: "none" | "price-changed" | "sold-out";
  consumedByBookingId: string | null;
}

interface StoredEraBooking {
  id: string;
  bookingReference: string;
  bookingStatus: "PREBOOKED" | "INVOICED" | "REFUNDED";
  offerLocation: string;
  origin: string;
  destination: string;
  departure: string;
  trainNumber: string;
  totalPrice: { amount: number; currency: string };
  travelers: Array<{ firstName: string; lastName: string; email?: string }>;
  tickets: Array<{ ticketNumber: string; coach: string; seat: string }>;
  createdAt: string;
  confirmedAt?: string;
  refundedAt?: string;
}

function eraMeta(ctx: EraCtx, scenarioApplied?: string | null) {
  return {
    provider: "rail-europe",
    providerVersion: "era-v1",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function eraError(
  ctx: EraCtx,
  status: number,
  code: string,
  label: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    { code, label },
    { ...eraMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizeEraPath(pathname: string): string {
  const stripped = pathname.replace(/^\/rail-europe(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

function computeRailArrival(
  departure: string,
  durationMinutes: number = DEFAULT_RAIL_DURATION_MINUTES,
): string {
  const hasZone = /(?:Z|[+-]\d{2}:\d{2})$/i.test(departure);
  const parsedMs = Date.parse(hasZone ? departure : `${departure}Z`);
  if (!Number.isFinite(parsedMs)) {
    return departure;
  }
  const iso = new Date(parsedMs + durationMinutes * 60_000).toISOString();
  return hasZone ? iso : iso.slice(0, 19);
}

async function handleOAuth(
  request: Request,
  store: SessionStore,
  control: MockControlHeaders,
  rateLimitPerMinute: number,
  nowMs: number,
): Promise<Response> {
  const rateLimitSession = control.sessionId ?? "era:oauth";
  const rateLimit = await store.checkRateLimit(rateLimitSession, rateLimitPerMinute, nowMs);
  if (rateLimit.exceeded) {
    const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
    return jsonResponse(
      { error: "rate_limit_exceeded", error_description: "Mock OAuth endpoint rate limit exceeded." },
      {
        status: 429,
        provider: "rail-europe",
        providerVersion: "era-v1",
        rateLimit,
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  const bodyRes = await readLimitedBody(request, MAX_REQUEST_BODY_BYTES);
  if (!bodyRes.ok) {
    return jsonResponse(
      { error: "invalid_request", error_description: bodyRes.error },
      { status: 413, provider: "rail-europe", providerVersion: "era-v1", rateLimit },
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
      return jsonResponse({ error: "invalid_request" }, { status: 400, provider: "rail-europe", providerVersion: "era-v1", rateLimit });
    }
  } else {
    const p = new URLSearchParams(raw);
    grantType = p.get("grant_type") ?? "";
    clientId = p.get("client_id") ?? "";
    clientSecret = p.get("client_secret") ?? "";
  }

  if (grantType !== "client_credentials") {
    return jsonResponse(
      { error: "unsupported_grant_type" },
      { status: 400, provider: "rail-europe", providerVersion: "era-v1", rateLimit },
    );
  }
  const expectedSecret =
    clientId === ERA_DEMO_CLIENT_ID
      ? ERA_DEMO_CLIENT_SECRET
      : /^tk_[a-zA-Z0-9_-]{2,64}$/.test(clientId)
        ? `${clientId}_secret`
        : null;

  if (!expectedSecret) {
    return jsonResponse(
      {
        error: "invalid_client",
        error_description: `Refusing non-demo ERA client_id. Use '${ERA_DEMO_CLIENT_ID}' / '${ERA_DEMO_CLIENT_SECRET}'.`,
      },
      { status: 400, provider: "rail-europe", providerVersion: "era-v1", rateLimit },
    );
  }
  if (!timingSafeEqual(clientSecret, expectedSecret)) {
    return jsonResponse(
      { error: "invalid_client" },
      { status: 401, provider: "rail-europe", providerVersion: "era-v1", rateLimit },
    );
  }

  if (control.latencyMs > 0) await sleepMs(control.latencyMs);

  const accessToken = await mintSignedDemoToken("tk_era_at", {
    provider: "rail-europe",
    clientId,
    expMs: nowMs + TOKEN_TTL_SECONDS * 1000,
  });
  return jsonResponse(
    { access_token: accessToken, token_type: "Bearer", expires_in: TOKEN_TTL_SECONDS },
    { provider: "rail-europe", providerVersion: "era-v1", rateLimit },
  );
}

async function verifyEraAuth(
  headers: Headers,
  _store: SessionStore,
  authMode: AuthMode,
  nowMs: number,
): Promise<{ ok: true; clientId: string } | { ok: false; status: 400 | 401; code: string; message: string; hint: string }> {
  if (authMode === "permissive") return { ok: true, clientId: ERA_DEMO_CLIENT_ID };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "Missing Bearer token. Authenticate via POST /oauth20/token first.",
      hint: "missing-bearer-token",
    };
  }
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token.startsWith("tk_era_at_")) {
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: "Refusing non-demo Rail Europe ERA token.",
      hint: "non-demo-token-blocked",
    };
  }
  const verified = await verifySignedDemoToken(token, "tk_era_at", "rail-europe", nowMs);
  if (!verified.ok) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      message: "ERA OAuth2 token expired or unknown.",
      hint: "token-expired",
    };
  }
  const pos = headers.get("x-point-of-sale")?.trim();
  if (!pos) {
    return {
      ok: false,
      status: 400,
      code: "invalid_input",
      message: `Header 'X-Point-Of-Sale' is required (e.g. '${ERA_DEMO_POS}').`,
      hint: "missing-point-of-sale",
    };
  }
  return { ok: true, clientId: verified.clientId };
}

export function createRailEuropeHandler(options: RailEuropeAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleRailEuropeRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeEraPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "rail-europe",
        providerVersion: "era-v1",
      });
    }

    if (path === "/oauth20/token" || path === "/oauth2/token") {
      if (request.method !== "POST") {
        return jsonResponse(
          {
            code: "method_not_allowed",
            label: `HTTP method ${request.method} is not allowed for ${path}. Allowed: POST, OPTIONS.`,
          },
          {
            status: 405,
            provider: "rail-europe",
            providerVersion: "era-v1",
            headers: { Allow: "POST, OPTIONS" },
          },
        );
      }
      return handleOAuth(request, options.sessionStore, control, rateLimitPerMinute, realNowMs);
    }

    const auth = await verifyEraAuth(request.headers, options.sessionStore, control.authMode, realNowMs);
    if (!auth.ok) {
      return jsonResponse(
        { code: auth.code, label: auth.message },
        {
          status: auth.status,
          provider: "rail-europe",
          providerVersion: "era-v1",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `era:${auth.clientId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: EraCtx = {
      request,
      path,
      control,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
    };

    if (rateLimit.exceeded) {
      return eraError(ctx, 429, "rate_limit_exceeded", "Rate limit exceeded.", {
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
      return eraError(ctx, 429, "rate_limit_exceeded", "Rate limit exceeded.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return eraError(ctx, 500, "internal_error", "Simulated Rail Europe ERA 500.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return eraError(ctx, 504, "gateway_timeout", "Simulated Rail Europe ERA 504 timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      eraError(
        ctx,
        405,
        "method_not_allowed",
        `HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`,
        { headers: { Allow: allow } },
      );

    // 1. POST /offers/point-to-point/searches
    if (path === "/offers/point-to-point/searches") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsed = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return eraError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "payload_too_large" : "invalid_json",
          parsed.error,
        );
      }

      let legObj: Record<string, unknown> | null = null;
      if (parsed.data.legs !== undefined && parsed.data.legs !== null) {
        const legsArr = asArray(parsed.data.legs);
        if (!legsArr) {
          return eraError(ctx, 400, "invalid_input", "legs must be an array of leg objects.");
        }
        if (legsArr.length > 0) {
          legObj = asObject(legsArr[0]);
          if (!legObj) {
            return eraError(ctx, 400, "invalid_input", "legs[0] must be an object.");
          }
        }
      }

      let rawOrigin = "FR:paris";
      if (legObj?.origin !== undefined && legObj.origin !== null) {
        const origObj = asObject(legObj.origin);
        if (!origObj) return eraError(ctx, 400, "invalid_input", "legs[0].origin must be an object.");
        const origCodeCheck = asOptionalString(origObj.code);
        if (!origCodeCheck.ok) return eraError(ctx, 400, "invalid_input", "legs[0].origin.code must be a string.");
        if (origCodeCheck.value?.trim()) rawOrigin = origCodeCheck.value.trim();
      }

      let rawDest = "GB:london";
      if (legObj?.destination !== undefined && legObj.destination !== null) {
        const destObj = asObject(legObj.destination);
        if (!destObj) return eraError(ctx, 400, "invalid_input", "legs[0].destination must be an object.");
        const destCodeCheck = asOptionalString(destObj.code);
        if (!destCodeCheck.ok) return eraError(ctx, 400, "invalid_input", "legs[0].destination.code must be a string.");
        if (destCodeCheck.value?.trim()) rawDest = destCodeCheck.value.trim();
      }

      let departure = "2027-06-15T09:00:00";
      if (legObj?.departure !== undefined && legObj.departure !== null) {
        const depCheck = asOptionalString(legObj.departure);
        if (!depCheck.ok) return eraError(ctx, 400, "invalid_input", "legs[0].departure must be a string.");
        if (depCheck.value?.trim()) departure = depCheck.value.trim();
      }

      let paxCount = 1;
      if (parsed.data.travelers !== undefined && parsed.data.travelers !== null) {
        const travelersArr = asArray(parsed.data.travelers);
        if (!travelersArr || travelersArr.some((t) => !asObject(t))) {
          return eraError(ctx, 400, "invalid_input", "travelers must be an array of traveler objects.");
        }
        paxCount = Math.max(1, travelersArr.length);
      }

      const ERA_PLACE_ALIASES: Record<string, string> = {
        "FR:paris": "8727100",
        "FR:paris_gare_du_nord": "8727100",
        "FR:paris_gare_de_lyon": "8768600",
        "FR:lyon": "8772319",
        "FR:lyon_part_dieu": "8772319",
        "GB:london": "7015400",
        "GB:london_st_pancras_international": "7015400",
      };
      const originCode = ERA_PLACE_ALIASES[rawOrigin] ?? rawOrigin;
      const destCode = ERA_PLACE_ALIASES[rawDest] ?? rawDest;

      if (destCode === "99003") {
        return eraError(ctx, 429, "rate_limit_exceeded", "Magic station 99003 rate limit.", {
          headers: { "Retry-After": "15" },
          scenarioApplied: "magic:rate-limit",
        });
      }
      if (destCode === "99005" || control.scenario === "empty-result") {
        return jsonResponse({ id: randomTokenId("tk_era_srch", 8), offers: [] }, eraMeta(ctx, control.scenario ?? "magic:empty-result"));
      }

      const originRef = RAIL_STATION_MAP.get(originCode);
      const destRef = RAIL_STATION_MAP.get(destCode);
      const searchId = randomTokenId("tk_era_srch", 8);
      const magic: StoredEraOffer["magic"] =
        destCode === "99001" ? "price-changed" : destCode === "99002" ? "sold-out" : "none";

      const offersOut: StoredEraOffer[] = [];
      const pendingOffers: SessionStoreEntry<StoredEraOffer>[] = [];
      for (const comfort of ["STANDARD", "PREMIER"] as const) {
        const offerId = randomTokenId("tk_era_off", 8);
        const baseUsd = comfort === "PREMIER" ? 165 : 89;
        const amountMinor = usdToMinorUnits(baseUsd * paxCount, "EUR");
        const amount = Number(formatMinorUnits(amountMinor, "EUR"));
        const location = `/offers/point-to-point/searches/${searchId}/offers/${offerId}`;
        const offer: StoredEraOffer = {
          searchId,
          offerId,
          location,
          originCode,
          originName: originRef?.name ?? `Demo Station (${originCode})`,
          destinationCode: destCode,
          destinationName: destRef?.name ?? `Demo Station (${destCode})`,
          departure,
          arrival: computeRailArrival(departure),
          carrier: "TK Demo High-Speed Rail",
          trainNumber: comfort === "PREMIER" ? "ES9014" : "ES9012",
          comfort,
          currency: "EUR",
          amountMinor,
          amount,
          magic,
          consumedByBookingId: null,
        };
        pendingOffers.push({
          key: `era_off:${location}`,
          value: offer,
          ttlSeconds: OFFER_TTL_SECONDS,
        });
        offersOut.push(offer);
      }

      await setManyEntries(ctx.store, sessionId, pendingOffers);

      return jsonResponse(
        {
          id: searchId,
          offers: offersOut.map((o) => ({
            id: o.offerId,
            location: o.location,
            origin: { code: o.originCode, label: o.originName },
            destination: { code: o.destinationCode, label: o.destinationName },
            departure: o.departure,
            arrival: o.arrival,
            carrier: o.carrier,
            trainNumber: o.trainNumber,
            comfortCategory: { code: o.comfort, label: o.comfort },
            prices: { total: { billing: { value: o.amount, currency: o.currency } } },
          })),
        },
        { ...eraMeta(ctx), status: 200 },
      );
    }

    // 2. POST /bookings (Prebook)
    if (path === "/bookings") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsed = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsed.ok) {
        return eraError(
          ctx,
          parsed.status,
          parsed.status === 413 ? "payload_too_large" : "invalid_json",
          parsed.error,
        );
      }
      const itemsArr = asArray(parsed.data.items);
      const firstItem = itemsArr ? asObject(itemsArr[0]) : null;
      const offerLocs = firstItem ? asArray(firstItem.offerLocations) : null;
      const rawLocation = offerLocs?.[0];
      if (typeof rawLocation !== "string" || !rawLocation.trim()) {
        return eraError(ctx, 400, "invalid_input", "items[0].offerLocations[0] is required.");
      }
      const locationCheck = validateStorageKeyPart(rawLocation, "items[0].offerLocations[0]");
      if (!locationCheck.ok) {
        return eraError(ctx, 400, "invalid_input", locationCheck.error);
      }
      const location = locationCheck.value;

      const idemCheck = validateOptionalStorageKeyPart(
        request.headers.get("idempotency-key"),
        "Idempotency-Key",
      );
      if (!idemCheck.ok) {
        return eraError(ctx, 400, "invalid_input", idemCheck.error);
      }
      const idemKey = idemCheck.value;

      let validatedTravelers: Array<{ firstName: string; lastName: string; email?: string }> = [
        { firstName: "Ada", lastName: "Lovelace" },
      ];
      if (parsed.data.travelers !== undefined && parsed.data.travelers !== null) {
        const travelersArr = asArray(parsed.data.travelers);
        if (!travelersArr) {
          return eraError(ctx, 400, "invalid_input", "travelers must be an array of traveler objects.");
        }
        validatedTravelers = [];
        for (let i = 0; i < travelersArr.length; i++) {
          const tObj = asObject(travelersArr[i]);
          if (!tObj) {
            return eraError(ctx, 400, "invalid_input", `travelers[${i}] must be an object.`);
          }
          const fnCheck = asOptionalString(tObj.firstName);
          const lnCheck = asOptionalString(tObj.lastName);
          const emCheck = asOptionalString(tObj.email);
          if (!fnCheck.ok || !lnCheck.ok || !emCheck.ok) {
            return eraError(
              ctx,
              400,
              "invalid_input",
              `travelers[${i}].{firstName,lastName,email} must be strings.`,
            );
          }
          validatedTravelers.push({
            firstName: fnCheck.value ?? "Ada",
            lastName: lnCheck.value ?? "Lovelace",
            email: emCheck.value,
          });
        }
        if (validatedTravelers.length === 0) {
          validatedTravelers = [{ firstName: "Ada", lastName: "Lovelace" }];
        }
      }

      const payloadHash = await sha256Hex(
        canonicalJsonStringify({ location, travelers: validatedTravelers }),
      );
      const lockKeys = [
        ...(idemKey ? [`era_idem_lk:${idemKey}`] : []),
        `era_off_lk:${location}`,
      ];

      return withSessionLocks(
        ctx.store,
        sessionId,
        lockKeys,
        async () => {
          if (idemKey) {
            const existingIdem = await ctx.store.get<{
              bookingId: string;
              payloadHash: string;
              priceChanged: boolean;
            }>(sessionId, `era_idem:${idemKey}`);
            if (existingIdem) {
              if (existingIdem.payloadHash !== payloadHash) {
                return eraError(
                  ctx,
                  409,
                  "idempotency_conflict",
                  `Idempotency-Key '${idemKey}' was already used with a different booking payload.`,
                );
              }
              const existingBooking = await ctx.store.get<StoredEraBooking>(
                sessionId,
                `era_bk:${existingIdem.bookingId}`,
              );
              if (existingBooking) {
                return jsonResponse(
                  { ...existingBooking, priceChanged: existingIdem.priceChanged },
                  { ...eraMeta(ctx), status: 201 },
                );
              }
            }
          }

          const offer = await ctx.store.get<StoredEraOffer>(sessionId, `era_off:${location}`);
          if (!offer || control.scenario === "token-expired") {
            return eraError(ctx, 410, "offer_expired", "Rail offer expired or not found.");
          }
          if (offer.consumedByBookingId) {
            return eraError(ctx, 409, "offer_already_booked", "This rail offer has already been prebooked.");
          }
          if (offer.magic === "sold-out" || control.scenario === "sold-out") {
            return eraError(ctx, 409, "seats_unavailable", "Selected train seats are sold out.", {
              scenarioApplied: control.scenario ?? "magic:sold-out",
            });
          }

          const priceChanged = offer.magic === "price-changed" || control.scenario === "price-changed";
          const finalMinor = priceChanged ? applyPercentMinor(offer.amountMinor, 12) : offer.amountMinor;
          const finalAmount = Number(formatMinorUnits(finalMinor, offer.currency));
          const rng = createPrng(hashStringToSeed(`${sessionId}:${location}`));
          const bookingId = randomTokenId("tk_era_bk", 8);
          const bookingRef = `ERA${randomDigits(rng, 6)}`;

          const booking: StoredEraBooking = {
            id: bookingId,
            bookingReference: bookingRef,
            bookingStatus: "PREBOOKED",
            offerLocation: location,
            origin: offer.originName,
            destination: offer.destinationName,
            departure: offer.departure,
            trainNumber: offer.trainNumber,
            totalPrice: { amount: finalAmount, currency: offer.currency },
            travelers: validatedTravelers,
            tickets: [],
            createdAt: new Date(nowMs).toISOString(),
          };

          // Persist booking BEFORE marking offer consumed so 413 never strands the offer.
          await ctx.store.set(sessionId, `era_bk:${bookingId}`, booking, BOOKING_TTL_SECONDS);
          offer.consumedByBookingId = bookingId;
          await ctx.store.set(sessionId, `era_off:${location}`, offer, OFFER_TTL_SECONDS);
          if (idemKey) {
            await ctx.store.set(
              sessionId,
              `era_idem:${idemKey}`,
              { bookingId, payloadHash, priceChanged },
              BOOKING_TTL_SECONDS,
            );
          }
          return jsonResponse(
            { ...booking, priceChanged },
            { ...eraMeta(ctx, priceChanged ? (control.scenario ?? "magic:price-changed") : control.scenario), status: 201 },
          );
        },
        {
          onContention: () =>
            eraError(
              ctx,
              409,
              "booking_in_progress",
              "Concurrent booking in progress for this rail offer. Retry shortly.",
            ),
        },
      );
    }

    // 3. POST /bookings/{id}/checkout/confirm
    const confirmMatch = /^\/bookings\/([^/]+)\/checkout\/confirm$/.exec(path);
    if (confirmMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const id = safeDecodePathSegment(confirmMatch[1]!);
      if (id === null) {
        return eraError(ctx, 400, "invalid_input", "Malformed URL-encoded booking ID.");
      }
      const idCheck = validateStorageKeyPart(id, "id");
      if (!idCheck.ok) {
        return eraError(ctx, 400, "invalid_input", idCheck.error);
      }
      return withSessionLock(
        ctx.store,
        sessionId,
        `era_bk_lk:${id}`,
        async () => {
          const booking = await ctx.store.get<StoredEraBooking>(sessionId, `era_bk:${id}`);
          if (!booking) return eraError(ctx, 404, "not_found", `Booking '${id}' not found.`);
          if (booking.bookingStatus === "REFUNDED") {
            return eraError(
              ctx,
              409,
              "booking_refunded",
              `Booking '${id}' has already been refunded and cannot be confirmed.`,
            );
          }
          if (booking.bookingStatus === "INVOICED") {
            return jsonResponse(booking, eraMeta(ctx));
          }
          if (control.scenario === "payment-failed") {
            return eraError(ctx, 402, "payment_declined", "Simulated rail checkout payment failure.", {
              scenarioApplied: "payment-failed",
            });
          }
          const rng = createPrng(hashStringToSeed(`${sessionId}:${id}`));
          booking.bookingStatus = "INVOICED";
          booking.confirmedAt = new Date(nowMs).toISOString();
          booking.tickets = booking.travelers.map((_, i) => ({
            ticketNumber: `TK-RAIL-${randomDigits(rng, 8)}`,
            coach: String(4 + i),
            seat: `${12 + i}A`,
          }));
          await ctx.store.set(sessionId, `era_bk:${id}`, booking, BOOKING_TTL_SECONDS);
          return jsonResponse(booking, eraMeta(ctx));
        },
        {
          onContention: () =>
            eraError(ctx, 409, "booking_in_progress", `Concurrent operation in progress for booking '${id}'.`),
        },
      );
    }

    // 4. GET /bookings/{id}
    const getMatch = /^\/bookings\/([^/]+)$/.exec(path);
    if (getMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const id = safeDecodePathSegment(getMatch[1]!);
      if (id === null) {
        return eraError(ctx, 400, "invalid_input", "Malformed URL-encoded booking ID.");
      }
      const idCheck = validateStorageKeyPart(id, "id");
      if (!idCheck.ok) {
        return eraError(ctx, 400, "invalid_input", idCheck.error);
      }
      const booking = await ctx.store.get<StoredEraBooking>(sessionId, `era_bk:${id}`);
      if (!booking) return eraError(ctx, 404, "not_found", `Booking '${id}' not found.`);
      return jsonResponse(booking, eraMeta(ctx));
    }

    // 5. POST /bookings/{id}/refunds
    const refundMatch = /^\/bookings\/([^/]+)\/refunds$/.exec(path);
    if (refundMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const id = safeDecodePathSegment(refundMatch[1]!);
      if (id === null) {
        return eraError(ctx, 400, "invalid_input", "Malformed URL-encoded booking ID.");
      }
      const idCheck = validateStorageKeyPart(id, "id");
      if (!idCheck.ok) {
        return eraError(ctx, 400, "invalid_input", idCheck.error);
      }
      return withSessionLock(
        ctx.store,
        sessionId,
        `era_bk_lk:${id}`,
        async () => {
          const booking = await ctx.store.get<StoredEraBooking>(sessionId, `era_bk:${id}`);
          if (!booking) return eraError(ctx, 404, "not_found", `Booking '${id}' not found.`);
          if (booking.bookingStatus === "REFUNDED") {
            return eraError(ctx, 409, "already_refunded", `Booking '${id}' is already refunded.`);
          }
          const wasInvoiced = booking.bookingStatus === "INVOICED";
          booking.bookingStatus = "REFUNDED";
          booking.refundedAt = new Date(nowMs).toISOString();
          await ctx.store.set(sessionId, `era_bk:${id}`, booking, BOOKING_TTL_SECONDS);
          return jsonResponse(
            {
              id: randomTokenId("tk_era_ref", 8),
              bookingId: id,
              status: "CONFIRMED",
              refundAmount: wasInvoiced
                ? booking.totalPrice
                : { amount: 0, currency: booking.totalPrice.currency },
            },
            { ...eraMeta(ctx), status: 201 },
          );
        },
        {
          onContention: () =>
            eraError(ctx, 409, "refund_in_progress", `Concurrent refund in progress for booking '${id}'.`),
        },
      );
    }

    return eraError(ctx, 404, "not_found", `Unsupported Rail Europe ERA endpoint: ${request.method} ${path}.`);
  };
}
