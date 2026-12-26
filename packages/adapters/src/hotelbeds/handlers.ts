import {
  MAX_REQUEST_BODY_BYTES,
  addDays,
  applyPercentMinor,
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
  randomTokenId,
  readLimitedJsonBody,
  safeDecodePathSegment,
  sleepMs,
  todayIsoUtc,
  usdToMinorUnits,
  validateStorageKeyPart,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import { verifyHotelbedsAuth } from "./auth.js";

const RATE_TTL_SECONDS = 15 * 60;
const BOOKING_TTL_SECONDS = 30 * 60;
const MAX_HOTELS_PER_REQUEST = 25;

export interface HotelbedsAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface HotelbedsCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  appliedLatencyMs: number;
  sleep: (ms: number) => Promise<void>;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface SyntheticHbHotel {
  code: number;
  name: string;
  categoryCode: string;
  categoryName: string;
  destinationCode: string;
  destinationName: string;
  currency: string;
  baseNightlyUsd: number;
  magic: "none" | "price-changed" | "sold-out" | "rate-limit" | "timeout" | "empty-result";
}

const HB_HOTELS: readonly SyntheticHbHotel[] = [
  {
    code: 10001,
    name: "TK Demo Bosphorus Grand Hotel",
    categoryCode: "5EST",
    categoryName: "5 STARS",
    destinationCode: "IST",
    destinationName: "Istanbul",
    currency: "EUR",
    baseNightlyUsd: 175,
    magic: "none",
  },
  {
    code: 10002,
    name: "TK Demo Galata Boutique Suites",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "IST",
    destinationName: "Istanbul",
    currency: "EUR",
    baseNightlyUsd: 118,
    magic: "none",
  },
  {
    code: 10003,
    name: "TK Demo Palma Bay Resort",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "PMI",
    destinationName: "Majorca",
    currency: "EUR",
    baseNightlyUsd: 145,
    magic: "none",
  },
  {
    code: 10004,
    name: "TK Demo Barcelona Rambla Hotel",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "BCN",
    destinationName: "Barcelona",
    currency: "EUR",
    baseNightlyUsd: 162,
    magic: "none",
  },
  {
    code: 10005,
    name: "TK Demo London Southbank Inn",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "LON",
    destinationName: "London",
    currency: "GBP",
    baseNightlyUsd: 210,
    magic: "none",
  },
  {
    code: 99001,
    name: "TK Magic Bedbank — Price Changed Hotel",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "IST",
    destinationName: "Istanbul",
    currency: "EUR",
    baseNightlyUsd: 140,
    magic: "price-changed",
  },
  {
    code: 99002,
    name: "TK Magic Bedbank — Sold Out Hotel",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "IST",
    destinationName: "Istanbul",
    currency: "EUR",
    baseNightlyUsd: 150,
    magic: "sold-out",
  },
  {
    code: 99003,
    name: "TK Magic Bedbank — Rate Limit Hotel",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "PMI",
    destinationName: "Majorca",
    currency: "EUR",
    baseNightlyUsd: 130,
    magic: "rate-limit",
  },
  {
    code: 99004,
    name: "TK Magic Bedbank — Timeout Hotel",
    categoryCode: "4EST",
    categoryName: "4 STARS",
    destinationCode: "PMI",
    destinationName: "Majorca",
    currency: "EUR",
    baseNightlyUsd: 130,
    magic: "timeout",
  },
  {
    code: 99005,
    name: "TK Magic Bedbank — Empty Availability Hotel",
    categoryCode: "3EST",
    categoryName: "3 STARS",
    destinationCode: "BCN",
    destinationName: "Barcelona",
    currency: "EUR",
    baseNightlyUsd: 95,
    magic: "empty-result",
  },
];

const HB_HOTEL_MAP = new Map(HB_HOTELS.map((h) => [h.code, h]));

interface StoredHbRate {
  rateKey: string;
  hotelCode: number;
  hotelName: string;
  categoryCode: string;
  destinationCode: string;
  roomCode: string;
  roomName: string;
  boardCode: "RO" | "BB";
  boardName: string;
  rateType: "BOOKABLE" | "RECHECK";
  checkIn: string;
  checkOut: string;
  nights: number;
  rooms: number;
  adults: number;
  children: number;
  currency: string;
  netMinor: number;
  net: string;
  refundable: boolean;
  cancellationPolicies: Array<{ amount: string; from: string }>;
  magic: SyntheticHbHotel["magic"];
  consumedByReference: string | null;
}

interface StoredHbBooking {
  reference: string;
  clientReference: string;
  creationDate: string;
  status: "CONFIRMED" | "CANCELLED";
  cancellationReference?: string;
  holder: { name: string; surname: string };
  hotel: {
    code: number;
    name: string;
    categoryCode: string;
    destinationCode: string;
    checkIn: string;
    checkOut: string;
    currency: string;
    rooms: Array<{
      status: "CONFIRMED" | "CANCELLED";
      id: number;
      code: string;
      name: string;
      paxes: Array<{ roomId: number; type: string; name: string; surname: string; age?: number }>;
      rates: Array<{
        rateClass: string;
        net: string;
        boardCode: string;
        boardName: string;
        rooms: number;
        adults: number;
        children: number;
        cancellationPolicies: Array<{ amount: string; from: string }>;
      }>;
    }>;
  };
  totalNet: string;
  currency: string;
}

function auditData(ctx: HotelbedsCtx) {
  return {
    processTime: "18",
    timestamp: new Date(ctx.nowMs).toISOString().replace("T", " ").slice(0, 19),
    requestHost: "mock.travelkit.dev",
    serverId: "tk-mock-hb-01",
    environment: "[travelkit-mock]",
    release: "hotel-api-1.0",
    token: randomTokenId("tk_hb_aud", 6),
  };
}

function hbMeta(ctx: HotelbedsCtx, scenarioApplied?: string | null) {
  return {
    provider: "hotelbeds",
    providerVersion: "1.0",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function hbError(
  ctx: HotelbedsCtx,
  status: number,
  code: string,
  message: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    {
      auditData: auditData(ctx),
      error: {
        code,
        message,
      },
    },
    {
      ...hbMeta(ctx, extra?.scenarioApplied),
      status,
      headers: extra?.headers,
    },
  );
}

function normalizeHbPath(pathname: string): string {
  const stripped = pathname.replace(/^\/hotelbeds(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

async function handleAvailability(ctx: HotelbedsCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    stay?: { checkIn?: string; checkOut?: string };
    occupancies?: Array<{ rooms?: number; adults?: number; children?: number }>;
    hotels?: { hotel?: number[] };
    destination?: { code?: string };
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return hbError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_DATA",
      parsed.error,
    );
  }

  const body = parsed.data;
  const checkIn = typeof body.stay?.checkIn === "string" ? body.stay.checkIn.trim() : "";
  const checkOut = typeof body.stay?.checkOut === "string" ? body.stay.checkOut.trim() : "";
  const todayIso = todayIsoUtc(new Date(ctx.nowMs));
  const nights = diffNights(checkIn, checkOut);

  if (!parseIsoDate(checkIn) || checkIn < todayIso || !parseIsoDate(checkOut) || nights === null || nights < 1 || nights > 30) {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      "stay.checkIn and stay.checkOut must be valid future YYYY-MM-DD dates with stay between 1 and 30 nights.",
    );
  }

  const occ = body.occupancies?.[0];
  if (!occ || !occ.rooms || occ.rooms < 1 || !occ.adults || occ.adults < 1) {
    return hbError(ctx, 400, "INVALID_DATA", "occupancies[0] requires rooms >= 1 and adults >= 1.");
  }

  if (ctx.control.scenario === "empty-result") {
    return jsonResponse(
      {
        auditData: auditData(ctx),
        hotels: { checkIn, checkOut, total: 0, hotels: [] },
      },
      hbMeta(ctx, "empty-result"),
    );
  }

  let selected: SyntheticHbHotel[];
  if (body.hotels?.hotel !== undefined && !Array.isArray(body.hotels.hotel)) {
    return hbError(ctx, 400, "INVALID_DATA", "hotels.hotel must be an array of numeric hotel codes.");
  }
  if (body.hotels?.hotel?.length) {
    const uniqueCodes = Array.from(new Set(body.hotels.hotel.map((code) => Number(code))));
    if (uniqueCodes.length > MAX_HOTELS_PER_REQUEST) {
      return hbError(
        ctx,
        400,
        "INVALID_DATA",
        `At most ${MAX_HOTELS_PER_REQUEST} unique hotels are allowed per availability request.`,
      );
    }
    selected = uniqueCodes
      .map((code) => HB_HOTEL_MAP.get(code))
      .filter((h): h is SyntheticHbHotel => Boolean(h));
  } else if (body.destination?.code !== undefined) {
    if (typeof body.destination.code !== "string") {
      return hbError(ctx, 400, "INVALID_DATA", "destination.code must be a string.");
    }
    const dest = body.destination.code.trim().toUpperCase();
    selected = HB_HOTELS.filter((h) => h.destinationCode === dest && h.magic === "none");
  } else {
    selected = HB_HOTELS.filter((h) => h.magic === "none");
  }

  if (selected.some((h) => h.magic === "rate-limit")) {
    return hbError(ctx, 429, "QUOTA_EXCEEDED", "Simulated Hotelbeds 429 rate limit.", {
      headers: { "Retry-After": "15" },
      scenarioApplied: "magic:rate-limit",
    });
  }
  if (selected.some((h) => h.magic === "timeout")) {
    const extraDelay = computeTimeoutExtraDelayMs(ctx.control, ctx.appliedLatencyMs);
    if (extraDelay > 0) {
      await ctx.sleep(extraDelay);
    }
    return hbError(ctx, 504, "TIMEOUT", "Simulated Hotelbeds upstream timeout.", {
      scenarioApplied: "magic:timeout",
    });
  }

  const seed = ctx.control.seed ?? hashStringToSeed(`${ctx.sessionId}:${checkIn}:${checkOut}`);
  const rng = createPrng(seed);
  const hotelsOut: unknown[] = [];

  for (const hotel of selected) {
    if (hotel.magic === "empty-result") continue;

    const baseMinorPerNight = usdToMinorUnits(
      hotel.baseNightlyUsd + Math.max(0, occ.adults - 2) * 30 + (occ.children ?? 0) * 15,
      hotel.currency,
    );
    const variance = Math.round((rng() * 10 - 3) * 10) / 10;
    const roTotalMinor = applyPercentMinor(baseMinorPerNight * nights * occ.rooms, variance);
    const bbTotalMinor = applyPercentMinor(roTotalMinor, 14);

    const cancelFrom = `${addDays(checkIn, -2)}T23:59:00+00:00`;
    const roPolicies = [{ amount: formatMinorUnits(roTotalMinor, hotel.currency), from: `${todayIso}T00:00:00+00:00` }];
    const bbPolicies = [{ amount: formatMinorUnits(Math.round(bbTotalMinor / nights), hotel.currency), from: cancelFrom }];

    const roKey = `${checkIn.replaceAll("-", "")}|${checkOut.replaceAll("-", "")}|W|${hotel.code}|DBL.ST|NRF|RO|${randomTokenId("tk_hb_rk", 6)}`;
    const bbKey = `${checkIn.replaceAll("-", "")}|${checkOut.replaceAll("-", "")}|W|${hotel.code}|DBL.ST|NOR|BB|${randomTokenId("tk_hb_rk", 6)}`;

    const roRate: StoredHbRate = {
      rateKey: roKey,
      hotelCode: hotel.code,
      hotelName: hotel.name,
      categoryCode: hotel.categoryCode,
      destinationCode: hotel.destinationCode,
      roomCode: "DBL.ST",
      roomName: "DOUBLE STANDARD",
      boardCode: "RO",
      boardName: "ROOM ONLY",
      rateType: "BOOKABLE",
      checkIn,
      checkOut,
      nights,
      rooms: occ.rooms,
      adults: occ.adults,
      children: occ.children ?? 0,
      currency: hotel.currency,
      netMinor: roTotalMinor,
      net: formatMinorUnits(roTotalMinor, hotel.currency),
      refundable: false,
      cancellationPolicies: roPolicies,
      magic: hotel.magic,
      consumedByReference: null,
    };

    const bbRate: StoredHbRate = {
      ...roRate,
      rateKey: bbKey,
      boardCode: "BB",
      boardName: "BED AND BREAKFAST",
      rateType: "RECHECK",
      netMinor: bbTotalMinor,
      net: formatMinorUnits(bbTotalMinor, hotel.currency),
      refundable: true,
      cancellationPolicies: bbPolicies,
    };

    await ctx.store.set(ctx.sessionId, `hb_rate:${roKey}`, roRate, RATE_TTL_SECONDS);
    await ctx.store.set(ctx.sessionId, `hb_rate:${bbKey}`, bbRate, RATE_TTL_SECONDS);

    hotelsOut.push({
      code: hotel.code,
      name: hotel.name,
      categoryCode: hotel.categoryCode,
      categoryName: hotel.categoryName,
      destinationCode: hotel.destinationCode,
      destinationName: hotel.destinationName,
      currency: hotel.currency,
      minRate: roRate.net,
      maxRate: bbRate.net,
      rooms: [
        {
          code: "DBL.ST",
          name: "DOUBLE STANDARD",
          rates: [roRate, bbRate].map((r) => ({
            rateKey: r.rateKey,
            rateClass: r.refundable ? "NOR" : "NRF",
            rateType: r.rateType,
            net: r.net,
            allotment: 4,
            paymentType: "AT_WEB",
            packaging: false,
            boardCode: r.boardCode,
            boardName: r.boardName,
            cancellationPolicies: r.cancellationPolicies,
            rooms: r.rooms,
            adults: r.adults,
            children: r.children,
          })),
        },
      ],
    });
  }

  return jsonResponse(
    {
      auditData: auditData(ctx),
      hotels: {
        checkIn,
        checkOut,
        total: hotelsOut.length,
        hotels: hotelsOut,
      },
    },
    hbMeta(ctx),
  );
}

async function handleCheckRates(ctx: HotelbedsCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{ rooms?: Array<{ rateKey?: string }> }>(
    ctx.request,
    MAX_REQUEST_BODY_BYTES,
  );
  if (!parsed.ok) {
    return hbError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_DATA",
      parsed.error,
    );
  }
  const rawRateKey = parsed.data.rooms?.[0]?.rateKey;
  if (typeof rawRateKey !== "string" || !rawRateKey.trim()) {
    return hbError(ctx, 400, "INVALID_DATA", "rooms[0].rateKey is required.");
  }
  const rateKeyCheck = validateStorageKeyPart(rawRateKey, "rooms[0].rateKey");
  if (!rateKeyCheck.ok) {
    return hbError(ctx, 400, "INVALID_DATA", rateKeyCheck.error);
  }
  const rateKey = rateKeyCheck.value;

  if (ctx.control.scenario === "token-expired") {
    return hbError(ctx, 410, "RATEKEY_EXPIRED", "The provided rateKey has expired.", {
      scenarioApplied: "token-expired",
    });
  }

  const rate = await ctx.store.get<StoredHbRate>(ctx.sessionId, `hb_rate:${rateKey}`);
  if (!rate) {
    return hbError(ctx, 410, "RATEKEY_EXPIRED", "RateKey not found or expired in this session.");
  }

  if (ctx.control.scenario === "sold-out" || rate.magic === "sold-out") {
    return hbError(ctx, 409, "PRODUCT_NOT_AVAILABLE", "The selected room rate is no longer available.", {
      scenarioApplied: ctx.control.scenario ?? "magic:sold-out",
    });
  }

  const isPriceChanged =
    ctx.control.scenario === "price-changed" || rate.magic === "price-changed";
  const newNetMinor = isPriceChanged ? applyPercentMinor(rate.netMinor, 12) : rate.netMinor;
  const newNet = formatMinorUnits(newNetMinor, rate.currency);
  const confirmedKey = `${rate.checkIn.replaceAll("-", "")}|${rate.checkOut.replaceAll("-", "")}|W|${rate.hotelCode}|${rate.roomCode}|CHK|${rate.boardCode}|${randomTokenId("tk_hb_chk", 6)}`;

  const confirmedRate: StoredHbRate = {
    ...rate,
    rateKey: confirmedKey,
    rateType: "BOOKABLE",
    netMinor: newNetMinor,
    net: newNet,
  };
  await ctx.store.set(ctx.sessionId, `hb_rate:${confirmedKey}`, confirmedRate, RATE_TTL_SECONDS);

  return jsonResponse(
    {
      auditData: auditData(ctx),
      hotel: {
        code: confirmedRate.hotelCode,
        name: confirmedRate.hotelName,
        categoryCode: confirmedRate.categoryCode,
        destinationCode: confirmedRate.destinationCode,
        checkIn: confirmedRate.checkIn,
        checkOut: confirmedRate.checkOut,
        currency: confirmedRate.currency,
        totalNet: confirmedRate.net,
        rooms: [
          {
            code: confirmedRate.roomCode,
            name: confirmedRate.roomName,
            rates: [
              {
                rateKey: confirmedRate.rateKey,
                rateClass: confirmedRate.refundable ? "NOR" : "NRF",
                rateType: "BOOKABLE",
                net: confirmedRate.net,
                boardCode: confirmedRate.boardCode,
                boardName: confirmedRate.boardName,
                rooms: confirmedRate.rooms,
                adults: confirmedRate.adults,
                children: confirmedRate.children,
                cancellationPolicies: confirmedRate.cancellationPolicies,
                ...(isPriceChanged
                  ? { rateComments: `Price updated from ${rate.net} to ${newNet} ${confirmedRate.currency}.` }
                  : {}),
              },
            ],
          },
        ],
      },
    },
    hbMeta(ctx, isPriceChanged ? (ctx.control.scenario ?? "magic:price-changed") : ctx.control.scenario),
  );
}

async function handleCreateBooking(ctx: HotelbedsCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    holder?: { name?: string; surname?: string };
    rooms?: Array<{
      rateKey?: string;
      paxes?: Array<{ roomId?: number; type?: string; name?: string; surname?: string; age?: number }>;
    }>;
    clientReference?: string;
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return hbError(
      ctx,
      parsed.status,
      parsed.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_DATA",
      parsed.error,
    );
  }

  const body = parsed.data;
  const rawClientRef = body.clientReference;
  const rawRateKey = body.rooms?.[0]?.rateKey;
  const holderName = typeof body.holder?.name === "string" ? body.holder.name.trim() : "";
  const holderSurname = typeof body.holder?.surname === "string" ? body.holder.surname.trim() : "";

  if (typeof rawClientRef === "string" && rawClientRef.length > 0) {
    const clientRefCheck = validateStorageKeyPart(rawClientRef, "clientReference");
    if (!clientRefCheck.ok) {
      return hbError(ctx, 400, "INVALID_DATA", clientRefCheck.error);
    }
  }
  if (typeof rawRateKey === "string" && rawRateKey.length > 0) {
    const rateKeyCheck = validateStorageKeyPart(rawRateKey, "rooms[0].rateKey");
    if (!rateKeyCheck.ok) {
      return hbError(ctx, 400, "INVALID_DATA", rateKeyCheck.error);
    }
  }

  const clientRef = typeof rawClientRef === "string" ? rawClientRef.trim() : "";
  const rateKey = typeof rawRateKey === "string" ? rawRateKey.trim() : "";
  if (!clientRef || !holderName || !holderSurname || !rateKey) {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      "holder.{name,surname}, clientReference, and rooms[0].rateKey are required.",
    );
  }

  // Idempotency by clientReference
  const existingRef = await ctx.store.get<string>(ctx.sessionId, `hb_cref:${clientRef}`);
  const rate = await ctx.store.get<StoredHbRate>(ctx.sessionId, `hb_rate:${rateKey}`);

  if (existingRef) {
    const existing = await ctx.store.get<StoredHbBooking>(ctx.sessionId, `hb_book:${existingRef}`);
    if (existing && rate?.consumedByReference === existing.reference) {
      return jsonResponse({ auditData: auditData(ctx), booking: existing }, hbMeta(ctx));
    }
    return hbError(
      ctx,
      409,
      "DUPLICATE_CLIENT_REFERENCE",
      `clientReference '${clientRef}' was already used in this session.`,
    );
  }

  if (!rate || ctx.control.scenario === "token-expired") {
    return hbError(ctx, 410, "RATEKEY_EXPIRED", "rateKey not found or expired in this session.");
  }

  if (rate.consumedByReference) {
    return hbError(ctx, 409, "RATEKEY_ALREADY_USED", "This rateKey has already been booked.");
  }

  // Real Hotelbeds rule: RECHECK rateKeys MUST pass through POST /checkrates before booking!
  if (rate.rateType === "RECHECK") {
    return hbError(
      ctx,
      400,
      "RATE_RECHECK_REQUIRED",
      "This rate has rateType='RECHECK'. Call POST /hotel-api/1.0/checkrates first and submit the returned BOOKABLE rateKey.",
    );
  }

  if (
    ctx.control.scenario === "payment-failed" ||
    holderSurname.toUpperCase() === "DECLINE"
  ) {
    return hbError(ctx, 402, "PAYMENT_ERROR", "Simulated Hotelbeds credit/payment failure.", {
      scenarioApplied: ctx.control.scenario ?? "magic:payment-failed",
    });
  }

  const rng = createPrng(hashStringToSeed(`${ctx.sessionId}:${clientRef}:${rateKey}`));
  const reference = `${randomDigits(rng, 3)}-${randomDigits(rng, 7)}`;
  const creationDate = todayIsoUtc(new Date(ctx.nowMs));

  const paxes =
    body.rooms?.[0]?.paxes?.map((p) => ({
      roomId: p.roomId ?? 1,
      type: p.type ?? "AD",
      name: p.name ?? holderName,
      surname: p.surname ?? holderSurname,
      ...(typeof p.age === "number" ? { age: p.age } : {}),
    })) ?? [{ roomId: 1, type: "AD", name: holderName, surname: holderSurname }];

  const booking: StoredHbBooking = {
    reference,
    clientReference: clientRef,
    creationDate,
    status: "CONFIRMED",
    holder: { name: holderName, surname: holderSurname },
    hotel: {
      code: rate.hotelCode,
      name: rate.hotelName,
      categoryCode: rate.categoryCode,
      destinationCode: rate.destinationCode,
      checkIn: rate.checkIn,
      checkOut: rate.checkOut,
      currency: rate.currency,
      rooms: [
        {
          status: "CONFIRMED",
          id: 1,
          code: rate.roomCode,
          name: rate.roomName,
          paxes,
          rates: [
            {
              rateClass: rate.refundable ? "NOR" : "NRF",
              net: rate.net,
              boardCode: rate.boardCode,
              boardName: rate.boardName,
              rooms: rate.rooms,
              adults: rate.adults,
              children: rate.children,
              cancellationPolicies: rate.cancellationPolicies,
            },
          ],
        },
      ],
    },
    totalNet: rate.net,
    currency: rate.currency,
  };

  rate.consumedByReference = reference;
  await ctx.store.set(ctx.sessionId, `hb_rate:${rateKey}`, rate, RATE_TTL_SECONDS);
  await ctx.store.set(ctx.sessionId, `hb_book:${reference}`, booking, BOOKING_TTL_SECONDS);
  await ctx.store.set(ctx.sessionId, `hb_cref:${clientRef}`, reference, BOOKING_TTL_SECONDS);

  return jsonResponse({ auditData: auditData(ctx), booking }, hbMeta(ctx));
}

async function handleGetBooking(ctx: HotelbedsCtx, reference: string): Promise<Response> {
  const refCheck = validateStorageKeyPart(reference, "reference");
  if (!refCheck.ok) {
    return hbError(ctx, 400, "INVALID_DATA", refCheck.error);
  }
  const booking = await ctx.store.get<StoredHbBooking>(ctx.sessionId, `hb_book:${reference}`);
  if (!booking) {
    return hbError(ctx, 404, "BOOKING_NOT_FOUND", `Booking '${reference}' was not found in this session.`);
  }
  return jsonResponse({ auditData: auditData(ctx), booking }, hbMeta(ctx));
}

async function handleCancelBooking(ctx: HotelbedsCtx, reference: string): Promise<Response> {
  const refCheck = validateStorageKeyPart(reference, "reference");
  if (!refCheck.ok) {
    return hbError(ctx, 400, "INVALID_DATA", refCheck.error);
  }
  const flag = ctx.url.searchParams.get("cancellationFlag")?.trim();
  if (flag !== "CANCELLATION") {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      "Query parameter 'cancellationFlag=CANCELLATION' is required by Hotelbeds Hotel API 1.0.",
    );
  }

  const booking = await ctx.store.get<StoredHbBooking>(ctx.sessionId, `hb_book:${reference}`);
  if (!booking) {
    return hbError(ctx, 404, "BOOKING_NOT_FOUND", `Booking '${reference}' was not found in this session.`);
  }
  if (booking.status === "CANCELLED") {
    return hbError(ctx, 409, "ALREADY_CANCELLED", `Booking '${reference}' is already cancelled.`);
  }

  booking.status = "CANCELLED";
  booking.cancellationReference = `TK-CXL-${reference}`;
  for (const room of booking.hotel.rooms) {
    room.status = "CANCELLED";
  }

  await ctx.store.set(ctx.sessionId, `hb_book:${reference}`, booking, BOOKING_TTL_SECONDS);
  return jsonResponse({ auditData: auditData(ctx), booking }, hbMeta(ctx));
}

export function createHotelbedsHandler(options: HotelbedsAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleHotelbedsRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return buildPreflightResponse();
    }

    const nowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeHbPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "hotelbeds",
        providerVersion: "1.0",
      });
    }

    const auth = await verifyHotelbedsAuth(request.headers, {
      authMode: control.authMode,
      nowMs,
    });

    if (!auth.ok) {
      return jsonResponse(
        {
          error: {
            code: auth.code,
            message: auth.message,
          },
        },
        {
          status: auth.status,
          provider: "hotelbeds",
          providerVersion: "1.0",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `hb:${auth.apiKey}`;
    const rateLimit = await options.sessionStore.checkRateLimit(
      sessionId,
      rateLimitPerMinute,
      nowMs,
    );

    const ctx: HotelbedsCtx = {
      request,
      url,
      path,
      control,
      appliedLatencyMs: 0,
      sleep,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
    };

    if (rateLimit.exceeded) {
      const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
      return hbError(ctx, 429, "QUOTA_EXCEEDED", "Mock session rate limit exceeded.", {
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      });
    }

    if (control.latencyMs > 0) {
      await sleep(control.latencyMs);
      ctx.appliedLatencyMs = control.latencyMs;
    }

    if (control.scenario === "rate-limit") {
      return hbError(ctx, 429, "QUOTA_EXCEEDED", "Simulated Hotelbeds 429 rate limit.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return hbError(ctx, 500, "INTERNAL_ERROR", "Simulated Hotelbeds 500 internal error.", {
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, ctx.appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return hbError(ctx, 504, "TIMEOUT", "Simulated Hotelbeds 504 timeout.", {
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      hbError(
        ctx,
        405,
        "METHOD_NOT_ALLOWED",
        `HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`,
        { headers: { Allow: allow } },
      );

    if (path === "/hotel-api/1.0/hotels") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleAvailability(ctx);
    }
    if (path === "/hotel-api/1.0/checkrates") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleCheckRates(ctx);
    }
    if (path === "/hotel-api/1.0/bookings") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleCreateBooking(ctx);
    }

    const bookingMatch = /^\/hotel-api\/1\.0\/bookings\/([^/]+)$/.exec(path);
    if (bookingMatch) {
      if (request.method !== "GET" && request.method !== "DELETE") {
        return methodNotAllowed("GET, DELETE, OPTIONS");
      }
      const reference = safeDecodePathSegment(bookingMatch[1]!);
      if (reference === null) {
        return hbError(ctx, 400, "INVALID_DATA", "Malformed URL-encoded booking reference.");
      }
      if (request.method === "GET") {
        return handleGetBooking(ctx, reference);
      }
      return handleCancelBooking(ctx, reference);
    }

    return hbError(
      ctx,
      404,
      "NOT_FOUND",
      `Unsupported Hotelbeds 1.0 mock endpoint: ${request.method} ${path}. Supported: POST /hotel-api/1.0/hotels, POST /hotel-api/1.0/checkrates, POST /hotel-api/1.0/bookings, GET /hotel-api/1.0/bookings/{reference}, DELETE /hotel-api/1.0/bookings/{reference}?cancellationFlag=CANCELLATION.`,
    );
  };
}
