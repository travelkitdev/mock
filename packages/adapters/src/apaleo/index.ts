import {
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  asArray,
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
  jsonResponse,
  mintSignedDemoToken,
  parseIsoDate,
  parseMockControlHeaders,
  randomDigits,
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
  withSessionLocks,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";

export const APALEO_DEMO_CLIENT_ID = "tk_apaleo_client";
export const APALEO_DEMO_CLIENT_SECRET = "tk_apaleo_secret";

const TOKEN_TTL_SECONDS = 30 * 60;
const RESERVATION_TTL_SECONDS = 30 * 60;

export interface ApaleoAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface ApaleoCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface StoredApaleoReservation {
  id: string;
  bookingId: string;
  propertyId: string;
  status: "Confirmed" | "Canceled";
  arrival: string;
  departure: string;
  adults: number;
  ratePlanId: string;
  totalGrossAmount: { amount: number; currency: string };
  primaryGuest: { firstName: string; lastName: string; email?: string };
  folioId: string;
  created: string;
  canceled?: string;
}

function roomAmount(nights: number): number {
  return Number(formatMinorUnits(usdToMinorUnits(165, "EUR") * nights, "EUR"));
}

function hasCancellationFee(res: StoredApaleoReservation): boolean {
  return (
    res.propertyId === "TKCF" &&
    res.status === "Canceled" &&
    (diffNights(res.arrival.slice(0, 10), res.departure.slice(0, 10)) ?? 0) > 1
  );
}

function apMeta(ctx: ApaleoCtx, scenarioApplied?: string | null) {
  return {
    provider: "apaleo",
    providerVersion: "v1",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function apError(
  ctx: ApaleoCtx,
  status: number,
  title: string,
  messages: string[],
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    { title, messages },
    { ...apMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizeApaleoPath(pathname: string): string {
  const stripped = pathname.replace(/^\/apaleo(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

async function handleOAuthToken(
  request: Request,
  store: SessionStore,
  control: MockControlHeaders,
  rateLimitPerMinute: number,
  nowMs: number,
): Promise<Response> {
  const rateLimitSession = control.sessionId ?? "ap:oauth";
  const rateLimit = await store.checkRateLimit(rateLimitSession, rateLimitPerMinute, nowMs);
  if (rateLimit.exceeded) {
    const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
    return jsonResponse(
      { error: "rate_limit_exceeded", error_description: "Mock token endpoint rate limit exceeded." },
      {
        status: 429,
        provider: "apaleo",
        providerVersion: "v1",
        rateLimit,
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  const contentType = request.headers.get("content-type") ?? "";
  let grantType = "";
  let clientId = "";
  let clientSecret = "";

  const bodyRes = await readLimitedBody(request, MAX_REQUEST_BODY_BYTES);
  if (!bodyRes.ok) {
    return jsonResponse(
      { error: "invalid_request", error_description: bodyRes.error },
      { status: 413, provider: "apaleo", providerVersion: "v1", rateLimit },
    );
  }
  const raw = bodyRes.text;
  if (contentType.includes("application/json")) {
    try {
      const parsed: unknown = JSON.parse(raw);
      const j = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, string>) : {};
      grantType = typeof j.grant_type === "string" ? j.grant_type : "";
      clientId = typeof j.client_id === "string" ? j.client_id : "";
      clientSecret = typeof j.client_secret === "string" ? j.client_secret : "";
    } catch {
      return jsonResponse({ error: "invalid_request" }, { status: 400, provider: "apaleo", providerVersion: "v1", rateLimit });
    }
  } else {
    const params = new URLSearchParams(raw);
    grantType = params.get("grant_type") ?? "";
    clientId = params.get("client_id") ?? "";
    clientSecret = params.get("client_secret") ?? "";
  }

  // Also support HTTP Basic auth for client_id:client_secret (Apaleo's standard OAuth2 flow)
  const authHeader = request.headers.get("authorization");
  if (!clientId && authHeader && /^basic\s+/i.test(authHeader)) {
    try {
      const decoded = atob(authHeader.replace(/^basic\s+/i, "").trim());
      const idx = decoded.indexOf(":");
      if (idx > 0) {
        clientId = decoded.slice(0, idx);
        clientSecret = decoded.slice(idx + 1);
      }
    } catch {
      // invalid base64
    }
  }

  if (grantType !== "client_credentials") {
    return jsonResponse(
      { error: "unsupported_grant_type", error_description: "Use grant_type=client_credentials." },
      { status: 400, provider: "apaleo", providerVersion: "v1", rateLimit },
    );
  }

  const expectedSecret =
    clientId === APALEO_DEMO_CLIENT_ID
      ? APALEO_DEMO_CLIENT_SECRET
      : /^tk_[a-zA-Z0-9_-]{2,64}$/.test(clientId)
        ? `${clientId}_secret`
        : null;

  if (!expectedSecret) {
    return jsonResponse(
      {
        error: "invalid_client",
        error_description: `Refusing non-demo Apaleo client_id. Use '${APALEO_DEMO_CLIENT_ID}' / '${APALEO_DEMO_CLIENT_SECRET}'.`,
      },
      { status: 400, provider: "apaleo", providerVersion: "v1", rateLimit },
    );
  }

  if (!timingSafeEqual(clientSecret, expectedSecret)) {
    return jsonResponse(
      { error: "invalid_client", error_description: "Invalid client_secret." },
      { status: 401, provider: "apaleo", providerVersion: "v1", rateLimit },
    );
  }

  if (control.latencyMs > 0) await sleepMs(control.latencyMs);

  const accessToken = await mintSignedDemoToken("tk_ap_at", {
    provider: "apaleo",
    clientId,
    expMs: nowMs + TOKEN_TTL_SECONDS * 1000,
  });
  const tokenSession = control.sessionId ?? `ap:${clientId}`;

  return jsonResponse(
    {
      access_token: accessToken,
      token_type: "Bearer",
      expires_in: TOKEN_TTL_SECONDS,
      scope: "reservations.read reservations.manage folios.read offers.read",
    },
    { provider: "apaleo", providerVersion: "v1", sessionId: tokenSession, rateLimit },
  );
}

async function verifyBearerToken(
  headers: Headers,
  _store: SessionStore,
  authMode: AuthMode,
  nowMs: number,
): Promise<{ ok: true; clientId: string } | { ok: false; status: 400 | 401; message: string; hint: string }> {
  if (authMode === "permissive") return { ok: true, clientId: APALEO_DEMO_CLIENT_ID };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      message: "Missing or malformed OAuth2 Bearer token. Obtain one from POST /connect/token.",
      hint: "missing-bearer-token",
    };
  }
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token.startsWith("tk_ap_at_")) {
    return {
      ok: false,
      status: 400,
      message: "Refusing non-demo Apaleo Bearer token. Mint a demo token via POST /connect/token.",
      hint: "non-demo-token-blocked",
    };
  }
  const verified = await verifySignedDemoToken(token, "tk_ap_at", "apaleo", nowMs);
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

export function createApaleoHandler(options: ApaleoAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleApaleoRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeApaleoPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "apaleo",
        providerVersion: "v1",
      });
    }

    // OAuth2 Token endpoint (no Bearer required)
    if (path === "/connect/token") {
      if (request.method !== "POST") {
        return jsonResponse(
          {
            title: "Method Not Allowed",
            messages: [`HTTP method ${request.method} is not allowed for ${path}. Allowed: POST, OPTIONS.`],
          },
          {
            status: 405,
            provider: "apaleo",
            providerVersion: "v1",
            headers: { Allow: "POST, OPTIONS" },
          },
        );
      }
      return handleOAuthToken(request, options.sessionStore, control, rateLimitPerMinute, realNowMs);
    }

    const auth = await verifyBearerToken(request.headers, options.sessionStore, control.authMode, realNowMs);
    if (!auth.ok) {
      return jsonResponse(
        { title: "Unauthorized", messages: [auth.message] },
        {
          status: auth.status,
          provider: "apaleo",
          providerVersion: "v1",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `ap:${auth.clientId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: ApaleoCtx = {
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
      return apError(ctx, 429, "Too Many Requests", ["Rate limit exceeded."], {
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
      return apError(ctx, 429, "Too Many Requests", ["Rate limit exceeded."], {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return apError(ctx, 500, "Internal Server Error", ["Simulated Apaleo 500."], {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return apError(ctx, 504, "Gateway Timeout", ["Simulated Apaleo 504 timeout."], {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      apError(
        ctx,
        405,
        "Method Not Allowed",
        [`HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`],
        { headers: { Allow: allow } },
      );

    // 1. GET /booking/v1/offers
    if (path === "/booking/v1/offers") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const propertyId = (url.searchParams.get("propertyId")?.trim() || "MUC").toUpperCase();
      const arrival = url.searchParams.get("arrival")?.trim() ?? "";
      const departure = url.searchParams.get("departure")?.trim() ?? "";
      const rawAdults = url.searchParams.get("adults");
      let adults = 2;
      if (rawAdults !== null) {
        const trimmedAdults = rawAdults.trim();
        if (!/^\d+$/.test(trimmedAdults)) {
          return apError(ctx, 400, "Validation Error", [
            "Query parameter 'adults' must be a positive integer.",
          ]);
        }
        adults = Number.parseInt(trimmedAdults, 10);
        if (!Number.isSafeInteger(adults) || adults < 1 || adults > 50) {
          return apError(ctx, 400, "Validation Error", [
            "Query parameter 'adults' must be a positive integer between 1 and 50.",
          ]);
        }
      }
      const todayIso = todayIsoUtc(new Date(nowMs));
      const nights = diffNights(arrival, departure);

      if (!parseIsoDate(arrival) || arrival < todayIso || !parseIsoDate(departure) || !nights || nights < 1) {
        return apError(ctx, 400, "Validation Error", ["arrival and departure must be valid future YYYY-MM-DD dates."]);
      }
      if (propertyId === "TKRL") {
        return apError(ctx, 429, "Too Many Requests", ["Magic property TKRL rate limit."], {
          headers: { "Retry-After": "15" },
          scenarioApplied: "magic:rate-limit",
        });
      }
      if (propertyId === "TKEM" || control.scenario === "empty-result") {
        return jsonResponse({ property: { id: propertyId }, offers: [] }, apMeta(ctx, control.scenario ?? "magic:empty-result"));
      }

      const baseMinor = usdToMinorUnits(165 + Math.max(0, adults - 2) * 30, "EUR");
      const totalMinor =
        propertyId === "TKPC" || control.scenario === "price-changed"
          ? applyPercentMinor(baseMinor * nights, 12)
          : baseMinor * nights;
      const totalNum = Number(formatMinorUnits(totalMinor, "EUR"));

      return jsonResponse(
        {
          property: { id: propertyId, name: `TK Demo Apaleo Property (${propertyId})` },
          offers: [
            {
              arrival: `${arrival}T15:00:00Z`,
              departure: `${departure}T11:00:00Z`,
              unitGroup: { id: `${propertyId}-DBL`, code: "DBL", name: "Double Room" },
              ratePlan: { id: `${propertyId}-FLEX-BB`, code: "FLEX-BB", name: "Flexible Bed & Breakfast", isSubjectToCityTax: true },
              availableUnits: propertyId === "TKSO" ? 0 : 6,
              totalGrossAmount: { amount: totalNum, currency: "EUR" },
            },
          ],
        },
        apMeta(ctx),
      );
    }

    // 2. POST /booking/v1/bookings (supports single and multi-room reservations)
    if (path === "/booking/v1/bookings") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readLimitedJsonBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) {
        return apError(
          ctx,
          parsedBody.status,
          parsedBody.status === 413 ? "Payload Too Large" : "Invalid JSON",
          [parsedBody.error],
        );
      }
      const body = parsedBody.data;

      const idemCheck = validateOptionalStorageKeyPart(
        request.headers.get("idempotency-key"),
        "Idempotency-Key",
      );
      if (!idemCheck.ok) {
        return apError(ctx, 400, "Validation Error", [idemCheck.error]);
      }
      const idemKey = idemCheck.value;

      const booker = asObject(body.booker);
      const bookerLastName = booker ? asNonEmptyString(booker.lastName) : null;
      const bookerFirstCheck = booker ? asOptionalString(booker.firstName) : { ok: false as const };
      const bookerEmailCheck = booker ? asOptionalString(booker.email) : { ok: false as const };
      if (!booker || !bookerLastName || !bookerFirstCheck.ok || !bookerEmailCheck.ok) {
        return apError(ctx, 400, "Validation Error", [
          "booker must be an object with non-empty string lastName and optional string firstName/email.",
        ]);
      }

      const rawReservations = asArray(body.reservations);
      if (!rawReservations || rawReservations.length === 0 || rawReservations.length > 20) {
        return apError(ctx, 400, "Validation Error", [
          "reservations must be a non-empty array of between 1 and 20 reservation items.",
        ]);
      }

      const validatedItems: Array<{
        arrival: string;
        departure: string;
        nights: number;
        adults: number;
        ratePlanId: string;
        propId: string;
        primaryGuest: { firstName: string; lastName: string; email?: string };
      }> = [];

      for (let i = 0; i < rawReservations.length; i++) {
        const item = asObject(rawReservations[i]);
        if (!item) {
          return apError(ctx, 400, "Validation Error", [
            `reservations[${i}] must be an object.`,
          ]);
        }
        const arrival = asNonEmptyString(item.arrival);
        const departure = asNonEmptyString(item.departure);
        const ratePlanId = asNonEmptyString(item.ratePlanId);
        if (!arrival || !departure || !ratePlanId) {
          return apError(ctx, 400, "Validation Error", [
            `reservations[${i}].{arrival,departure,ratePlanId} must be non-empty strings.`,
          ]);
        }

        let adults = 2;
        if (item.adults !== undefined && item.adults !== null) {
          const parsedAdults = asPositiveInt(item.adults, 10);
          if (parsedAdults === null) {
            return apError(ctx, 400, "Validation Error", [
              `reservations[${i}].adults must be an integer between 1 and 10.`,
            ]);
          }
          adults = parsedAdults;
        }

        const arrivalDate = arrival.slice(0, 10);
        const departureDate = departure.slice(0, 10);
        const nights = diffNights(arrivalDate, departureDate);
        if (!parseIsoDate(arrivalDate) || !parseIsoDate(departureDate) || !nights || nights < 1) {
          return apError(ctx, 400, "Validation Error", [
            `reservations[${i}].arrival and departure must be valid YYYY-MM-DD dates with departure after arrival.`,
          ]);
        }

        let guestFirst = bookerFirstCheck.value ?? "Guest";
        let guestLast = bookerLastName;
        let guestEmail = bookerEmailCheck.value;
        if (item.primaryGuest !== undefined && item.primaryGuest !== null) {
          const pg = asObject(item.primaryGuest);
          if (!pg) {
            return apError(ctx, 400, "Validation Error", [
              `reservations[${i}].primaryGuest must be an object.`,
            ]);
          }
          const pgFirst = asOptionalString(pg.firstName);
          const pgLast = asOptionalString(pg.lastName);
          const pgEmail = asOptionalString(pg.email);
          if (!pgFirst.ok || !pgLast.ok || !pgEmail.ok) {
            return apError(ctx, 400, "Validation Error", [
              `reservations[${i}].primaryGuest fields must be strings.`,
            ]);
          }
          if (pgFirst.value !== undefined) guestFirst = pgFirst.value;
          if (pgLast.value !== undefined) guestLast = pgLast.value;
          if (pgEmail.value !== undefined) guestEmail = pgEmail.value;
        }

        if (ratePlanId.startsWith("TKSO") || control.scenario === "sold-out") {
          return apError(ctx, 422, "Sold Out", ["No available units for the requested ratePlanId."], {
            scenarioApplied: control.scenario ?? "magic:sold-out",
          });
        }

        validatedItems.push({
          arrival,
          departure,
          nights,
          adults,
          ratePlanId,
          propId: ratePlanId.split("-")[0] || "MUC",
          primaryGuest: {
            firstName: guestFirst,
            lastName: guestLast,
            ...(guestEmail !== undefined ? { email: guestEmail } : {}),
          },
        });
      }

      const payloadHash = await sha256Hex(
        canonicalJsonStringify({
          booker: {
            firstName: bookerFirstCheck.value ?? null,
            lastName: bookerLastName,
            email: bookerEmailCheck.value ?? null,
          },
          reservations: validatedItems,
        }),
      );

      const lockKeys = [
        ...(idemKey ? [`ap_idem_lk:${idemKey}`] : []),
        `ap_seq_lk:${sessionId}`,
      ];

      return withSessionLocks(
        ctx.store,
        sessionId,
        lockKeys,
        async () => {
          if (idemKey) {
            const existingIdem = await ctx.store.get<
              string | { bookingId: string; reservationIds: string[]; payloadHash?: string }
            >(sessionId, `ap_idem:${idemKey}`);
            if (typeof existingIdem === "string") {
              const existing = await ctx.store.get<StoredApaleoReservation>(sessionId, `ap_res:${existingIdem}`);
              if (existing) {
                return jsonResponse(
                  { id: existing.bookingId, reservationIds: [{ id: existing.id }] },
                  { ...apMeta(ctx), status: 201 },
                );
              }
            } else if (existingIdem && typeof existingIdem === "object" && Array.isArray(existingIdem.reservationIds)) {
              if (existingIdem.payloadHash && existingIdem.payloadHash !== payloadHash) {
                return apError(ctx, 409, "idempotency_conflict", [
                  `Idempotency-Key '${idemKey}' was already used with a different booking payload.`,
                ]);
              }
              return jsonResponse(
                {
                  id: existingIdem.bookingId,
                  reservationIds: existingIdem.reservationIds.map((id) => ({ id })),
                },
                { ...apMeta(ctx), status: 201 },
              );
            }
          }

          if (
            control.scenario === "payment-failed" ||
            bookerEmailCheck.value?.toLowerCase() === "decline@mock.travelkit.dev" ||
            validatedItems.some((it) => it.primaryGuest.email?.toLowerCase() === "decline@mock.travelkit.dev")
          ) {
            return apError(ctx, 402, "Payment Failed", ["Simulated payment guarantee failure."], {
              scenarioApplied: control.scenario ?? "magic:payment-failed",
            });
          }

          const firstItem = validatedItems[0]!;
          const seqKey = `ap_seq:${sessionId}`;
          let seq = ((await ctx.store.get<number>(sessionId, seqKey)) ?? 0) + 1;
          let bookingId = "";
          for (let attempt = 0; attempt < 5; attempt++) {
            const rng = createPrng(
              hashStringToSeed(
                `${sessionId}:${firstItem.ratePlanId}:${bookerLastName}:${firstItem.arrival}:${firstItem.departure}:${seq}`,
              ),
            );
            bookingId = `TK${randomDigits(rng, 6)}`;
            const clash = await ctx.store.get<StoredApaleoReservation>(sessionId, `ap_res:${bookingId}-1`);
            if (!clash) break;
            seq += 1;
          }

          const createdResIds: string[] = [];
          const createdIso = new Date(nowMs).toISOString();

          for (let idx = 0; idx < validatedItems.length; idx++) {
            const item = validatedItems[idx]!;
            const resId = `${bookingId}-${idx + 1}`;
            const folioId = `${resId}-1`;
            // Match GET /booking/v1/offers pricing identically (base EUR + extra adults + TKPC/price-changed bump).
            const baseMinor = usdToMinorUnits(165 + Math.max(0, item.adults - 2) * 30, "EUR");
            const totalMinor =
              item.propId === "TKPC" || control.scenario === "price-changed"
                ? applyPercentMinor(baseMinor * item.nights, 12)
                : baseMinor * item.nights;
            const amount = Number(formatMinorUnits(totalMinor, "EUR"));

            const reservation: StoredApaleoReservation = {
              id: resId,
              bookingId,
              propertyId: item.propId,
              status: "Confirmed",
              arrival: item.arrival,
              departure: item.departure,
              adults: item.adults,
              ratePlanId: item.ratePlanId,
              totalGrossAmount: { amount, currency: "EUR" },
              primaryGuest: item.primaryGuest,
              folioId,
              created: createdIso,
            };

            await ctx.store.set(sessionId, `ap_res:${resId}`, reservation, RESERVATION_TTL_SECONDS);
            createdResIds.push(resId);
          }

          await ctx.store.set(sessionId, seqKey, seq, RESERVATION_TTL_SECONDS);
          if (idemKey) {
            await ctx.store.set(
              sessionId,
              `ap_idem:${idemKey}`,
              { bookingId, reservationIds: createdResIds, payloadHash },
              RESERVATION_TTL_SECONDS,
            );
          }

          return jsonResponse(
            { id: bookingId, reservationIds: createdResIds.map((id) => ({ id })) },
            { ...apMeta(ctx), status: 201 },
          );
        },
        {
          onContention: () =>
            apError(ctx, 409, "Conflict", ["Concurrent booking creation in progress. Retry shortly."]),
        },
      );
    }

    // 3. GET /booking/v1/reservations/{id}
    const getResMatch = /^\/booking\/v1\/reservations\/([^/]+)$/.exec(path);
    if (getResMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const id = safeDecodePathSegment(getResMatch[1]!);
      if (id === null) {
        return apError(ctx, 400, "Validation Error", ["Malformed URL-encoded reservation ID."]);
      }
      const idCheck = validateStorageKeyPart(id, "id");
      if (!idCheck.ok) {
        return apError(ctx, 400, "Validation Error", [idCheck.error]);
      }
      const res = await ctx.store.get<StoredApaleoReservation>(sessionId, `ap_res:${id}`);
      if (!res) return apError(ctx, 404, "Not Found", [`Reservation '${id}' not found.`]);
      return jsonResponse(res, apMeta(ctx));
    }

    // 4. GET /finance/v1/folios/{id}
    const folioMatch = /^\/finance\/v1\/folios\/([^/]+)$/.exec(path);
    if (folioMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const folioId = safeDecodePathSegment(folioMatch[1]!);
      if (folioId === null) {
        return apError(ctx, 400, "Validation Error", ["Malformed URL-encoded folio ID."]);
      }
      const folioCheck = validateStorageKeyPart(folioId, "id");
      if (!folioCheck.ok) {
        return apError(ctx, 400, "Validation Error", [folioCheck.error]);
      }
      const resId = folioId.replace(/-\d+$/, "");
      const res = await ctx.store.get<StoredApaleoReservation>(sessionId, `ap_res:${resId}`);
      if (!res) return apError(ctx, 404, "Not Found", [`Folio '${folioId}' not found.`]);
      const partial = hasCancellationFee(res);
      const charges = [
        { id: "chg_1", serviceType: "Accommodation", name: "Room Accommodation", amount: res.totalGrossAmount },
      ];
      if (partial) {
        const { amount, currency } = res.totalGrossAmount;
        charges.push(
          { id: "chg_2", serviceType: "Adjustment", name: "Room Reversal", amount: { amount: -amount, currency } },
          {
            id: "chg_3",
            serviceType: "CancellationFee",
            name: "One Night Cancellation Fee",
            amount: { amount: roomAmount(1), currency },
          },
        );
      }
      return jsonResponse(
        {
          id: res.folioId,
          reservationId: res.id,
          status: res.status === "Canceled" ? "Closed" : "Open",
          balance: {
            amount: res.status === "Canceled" ? 0 : -res.totalGrossAmount.amount,
            currency: res.totalGrossAmount.currency,
          },
          charges,
        },
        apMeta(ctx, partial ? "magic:partial-cancellation" : null),
      );
    }

    // 5. PUT /booking/v1/reservation-actions/{id}/cancel
    const cancelMatch = /^\/booking\/v1\/reservation-actions\/([^/]+)\/cancel$/.exec(path);
    if (cancelMatch) {
      if (request.method !== "PUT") return methodNotAllowed("PUT, OPTIONS");
      const id = safeDecodePathSegment(cancelMatch[1]!);
      if (id === null) {
        return apError(ctx, 400, "Validation Error", ["Malformed URL-encoded reservation ID."]);
      }
      const idCheck = validateStorageKeyPart(id, "id");
      if (!idCheck.ok) {
        return apError(ctx, 400, "Validation Error", [idCheck.error]);
      }
      return withSessionLock(
        ctx.store,
        sessionId,
        `ap_cxl_lk:${id}`,
        async () => {
          const res = await ctx.store.get<StoredApaleoReservation>(sessionId, `ap_res:${id}`);
          if (!res) return apError(ctx, 404, "Not Found", [`Reservation '${id}' not found.`]);
          if (res.status === "Canceled") {
            return apError(ctx, 409, "Already Canceled", [`Reservation '${id}' is already canceled.`]);
          }
          res.status = "Canceled";
          res.canceled = new Date(nowMs).toISOString();
          await ctx.store.set(sessionId, `ap_res:${id}`, res, RESERVATION_TTL_SECONDS);
          await recordSessionWebhookEvent(ctx.store, sessionId, {
            provider: "apaleo",
            eventType: "reservation.canceled",
            resourceId: id,
            nowMs,
            fallbackSessionId: control.sessionId ? null : "default",
          });
          return jsonResponse(null, {
            ...apMeta(ctx, hasCancellationFee(res) ? "magic:partial-cancellation" : null),
            status: 204,
          });
        },
        {
          onContention: () =>
            apError(ctx, 409, "Conflict", [`Concurrent cancellation in progress for '${id}'.`]),
        },
      );
    }

    return apError(ctx, 404, "Not Found", [`Unsupported Apaleo PMS endpoint: ${request.method} ${path}.`]);
  };
}
