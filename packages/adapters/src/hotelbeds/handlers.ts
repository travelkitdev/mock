import {
  MAX_REQUEST_BODY_BYTES,
  addDays,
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
  usdToMinorUnits,
  validateStorageKeyPart,
  withSessionLock,
  withSessionLocks,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
  type SessionStoreEntry,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";
import { verifyHotelbedsAuth } from "./auth.js";

const RATE_TTL_SECONDS = 15 * 60;
const BOOKING_TTL_SECONDS = 30 * 60;
const MAX_HOTELS_PER_REQUEST = 25;
const MAX_ROOMS_PER_REQUEST = 10;

const HB_ROOM_TYPES = [
  { code: "DBL.ST", name: "DOUBLE STANDARD" },
  { code: "TWN.ST", name: "TWIN STANDARD" },
  { code: "SUI.DX", name: "DELUXE SUITE" },
  { code: "FAM.ST", name: "FAMILY ROOM" },
] as const;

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
  payloadHash?: string;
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
  const parsed = await readLimitedJsonBody<Record<string, unknown>>(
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

  const body = parsed.data;
  const stayObj = asObject(body.stay);
  const checkIn = stayObj ? (asNonEmptyString(stayObj.checkIn) ?? "") : "";
  const checkOut = stayObj ? (asNonEmptyString(stayObj.checkOut) ?? "") : "";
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

  const rawOccupancies = asArray(body.occupancies);
  if (!rawOccupancies || rawOccupancies.length === 0 || rawOccupancies.length > MAX_ROOMS_PER_REQUEST) {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      `occupancies must be a non-empty array of between 1 and ${MAX_ROOMS_PER_REQUEST} occupancy objects.`,
    );
  }

  const occupancies: Array<{ rooms: number; adults: number; children: number }> = [];
  for (let i = 0; i < rawOccupancies.length; i++) {
    const occ = asObject(rawOccupancies[i]);
    const roomsCount = occ ? asPositiveInt(occ.rooms, 10) : null;
    const adultsCount = occ ? asPositiveInt(occ.adults, 10) : null;
    if (!occ || roomsCount === null || adultsCount === null) {
      return hbError(
        ctx,
        400,
        "INVALID_DATA",
        `occupancies[${i}] requires positive integers rooms (1-10) and adults (1-10).`,
      );
    }
    let childrenCount = 0;
    if (occ.children !== undefined && occ.children !== null) {
      if (
        typeof occ.children !== "number" ||
        !Number.isInteger(occ.children) ||
        occ.children < 0 ||
        occ.children > 10
      ) {
        return hbError(
          ctx,
          400,
          "INVALID_DATA",
          `occupancies[${i}].children must be an integer between 0 and 10.`,
        );
      }
      childrenCount = occ.children;
    }
    occupancies.push({ rooms: roomsCount, adults: adultsCount, children: childrenCount });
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
  const hotelsObj = body.hotels !== undefined && body.hotels !== null ? asObject(body.hotels) : null;
  if (body.hotels !== undefined && body.hotels !== null && !hotelsObj) {
    return hbError(ctx, 400, "INVALID_DATA", "hotels must be an object with a hotel array.");
  }
  if (hotelsObj?.hotel !== undefined && !Array.isArray(hotelsObj.hotel)) {
    return hbError(ctx, 400, "INVALID_DATA", "hotels.hotel must be an array of numeric hotel codes.");
  }
  if (Array.isArray(hotelsObj?.hotel) && hotelsObj.hotel.length > 0) {
    const parsedCodes: number[] = [];
    for (const rawCode of hotelsObj.hotel) {
      if (typeof rawCode !== "number" || !Number.isInteger(rawCode) || rawCode <= 0) {
        return hbError(ctx, 400, "INVALID_DATA", "hotels.hotel entries must be positive integers.");
      }
      parsedCodes.push(rawCode);
    }
    const uniqueCodes = Array.from(new Set(parsedCodes));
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
  } else if (body.destination !== undefined && body.destination !== null) {
    const destObj = asObject(body.destination);
    if (!destObj || typeof destObj.code !== "string") {
      return hbError(ctx, 400, "INVALID_DATA", "destination.code must be a string.");
    }
    const dest = destObj.code.trim().toUpperCase();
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
  const pendingRates: SessionStoreEntry<StoredHbRate>[] = [];

  for (const hotel of selected) {
    if (hotel.magic === "empty-result") continue;

    const variance = Math.round((rng() * 10 - 3) * 10) / 10;
    const cancelFrom = `${addDays(checkIn, -2)}T23:59:00+00:00`;
    let minMinor = Number.POSITIVE_INFINITY;
    let maxMinor = 0;
    const roomsOut: unknown[] = [];

    for (let occIdx = 0; occIdx < occupancies.length; occIdx++) {
      const occ = occupancies[occIdx]!;
      const roomMeta = HB_ROOM_TYPES[occIdx % HB_ROOM_TYPES.length]!;

      const baseMinorPerNight = usdToMinorUnits(
        hotel.baseNightlyUsd + Math.max(0, occ.adults - 2) * 30 + occ.children * 15,
        hotel.currency,
      );
      const roTotalMinor = applyPercentMinor(baseMinorPerNight * nights * occ.rooms, variance);
      const bbTotalMinor = applyPercentMinor(roTotalMinor, 14);

      if (roTotalMinor < minMinor) minMinor = roTotalMinor;
      if (bbTotalMinor > maxMinor) maxMinor = bbTotalMinor;

      const roPolicies = [{ amount: formatMinorUnits(roTotalMinor, hotel.currency), from: `${todayIso}T00:00:00+00:00` }];
      const bbPolicies = [{ amount: formatMinorUnits(Math.round(bbTotalMinor / nights), hotel.currency), from: cancelFrom }];

      const roKey = `${checkIn.replaceAll("-", "")}|${checkOut.replaceAll("-", "")}|W|${hotel.code}|${roomMeta.code}|NRF|RO|${randomTokenId("tk_hb_rk", 6)}`;
      const bbKey = `${checkIn.replaceAll("-", "")}|${checkOut.replaceAll("-", "")}|W|${hotel.code}|${roomMeta.code}|NOR|BB|${randomTokenId("tk_hb_rk", 6)}`;

      const roRate: StoredHbRate = {
        rateKey: roKey,
        hotelCode: hotel.code,
        hotelName: hotel.name,
        categoryCode: hotel.categoryCode,
        destinationCode: hotel.destinationCode,
        roomCode: roomMeta.code,
        roomName: roomMeta.name,
        boardCode: "RO",
        boardName: "ROOM ONLY",
        rateType: "BOOKABLE",
        checkIn,
        checkOut,
        nights,
        rooms: occ.rooms,
        adults: occ.adults,
        children: occ.children,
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

      pendingRates.push(
        { key: `hb_rate:${roKey}`, value: roRate, ttlSeconds: RATE_TTL_SECONDS },
        { key: `hb_rate:${bbKey}`, value: bbRate, ttlSeconds: RATE_TTL_SECONDS },
      );

      roomsOut.push({
        code: roomMeta.code,
        name: roomMeta.name,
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
      });
    }

    hotelsOut.push({
      code: hotel.code,
      name: hotel.name,
      categoryCode: hotel.categoryCode,
      categoryName: hotel.categoryName,
      destinationCode: hotel.destinationCode,
      destinationName: hotel.destinationName,
      currency: hotel.currency,
      minRate: formatMinorUnits(minMinor, hotel.currency),
      maxRate: formatMinorUnits(maxMinor, hotel.currency),
      rooms: roomsOut,
    });
  }

  await setManyEntries(ctx.store, ctx.sessionId, pendingRates);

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
  const parsed = await readLimitedJsonBody<Record<string, unknown>>(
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

  const rawRooms = asArray(parsed.data.rooms);
  if (!rawRooms || rawRooms.length === 0 || rawRooms.length > MAX_ROOMS_PER_REQUEST) {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      `rooms must be a non-empty array of between 1 and ${MAX_ROOMS_PER_REQUEST} room rateKey objects.`,
    );
  }

  const rateKeys: string[] = [];
  for (let i = 0; i < rawRooms.length; i++) {
    const roomObj = asObject(rawRooms[i]);
    const rawRateKey = roomObj?.rateKey;
    if (typeof rawRateKey !== "string" || !rawRateKey.trim()) {
      return hbError(ctx, 400, "INVALID_DATA", `rooms[${i}].rateKey must be a non-empty string.`);
    }
    const rateKeyCheck = validateStorageKeyPart(rawRateKey, `rooms[${i}].rateKey`);
    if (!rateKeyCheck.ok) {
      return hbError(ctx, 400, "INVALID_DATA", rateKeyCheck.error);
    }
    rateKeys.push(rateKeyCheck.value);
  }

  if (ctx.control.scenario === "token-expired") {
    return hbError(ctx, 410, "RATEKEY_EXPIRED", "The provided rateKey has expired.", {
      scenarioApplied: "token-expired",
    });
  }

  const loadedRates: StoredHbRate[] = [];
  for (const rateKey of rateKeys) {
    const rate = await ctx.store.get<StoredHbRate>(ctx.sessionId, `hb_rate:${rateKey}`);
    if (!rate) {
      return hbError(ctx, 410, "RATEKEY_EXPIRED", "RateKey not found or expired in this session.");
    }
    if (ctx.control.scenario === "sold-out" || rate.magic === "sold-out") {
      return hbError(ctx, 409, "PRODUCT_NOT_AVAILABLE", "The selected room rate is no longer available.", {
        scenarioApplied: ctx.control.scenario ?? "magic:sold-out",
      });
    }
    loadedRates.push(rate);
  }

  const firstRate = loadedRates[0]!;
  if (loadedRates.some((r) => r.hotelCode !== firstRate.hotelCode || r.currency !== firstRate.currency)) {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      "All rateKeys submitted to POST /checkrates must belong to the same hotel and currency.",
    );
  }

  let anyPriceChanged = false;
  let totalNetMinor = 0;
  const checkedRoomsOut: unknown[] = [];

  for (const rate of loadedRates) {
    const isPriceChanged =
      ctx.control.scenario === "price-changed" || rate.magic === "price-changed";
    if (isPriceChanged) anyPriceChanged = true;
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
    totalNetMinor += newNetMinor;

    checkedRoomsOut.push({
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
    });
  }

  return jsonResponse(
    {
      auditData: auditData(ctx),
      hotel: {
        code: firstRate.hotelCode,
        name: firstRate.hotelName,
        categoryCode: firstRate.categoryCode,
        destinationCode: firstRate.destinationCode,
        checkIn: firstRate.checkIn,
        checkOut: firstRate.checkOut,
        currency: firstRate.currency,
        totalNet: formatMinorUnits(totalNetMinor, firstRate.currency),
        rooms: checkedRoomsOut,
      },
    },
    hbMeta(ctx, anyPriceChanged ? (ctx.control.scenario ?? "magic:price-changed") : ctx.control.scenario),
  );
}

async function handleCreateBooking(ctx: HotelbedsCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<Record<string, unknown>>(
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

  const body = parsed.data;
  const holderObj = asObject(body.holder);
  const holderName = holderObj ? (asNonEmptyString(holderObj.name) ?? "") : "";
  const holderSurname = holderObj ? (asNonEmptyString(holderObj.surname) ?? "") : "";

  const rawClientRef = body.clientReference;
  if (typeof rawClientRef === "string" && rawClientRef.length > 0) {
    const clientRefCheck = validateStorageKeyPart(rawClientRef, "clientReference");
    if (!clientRefCheck.ok) {
      return hbError(ctx, 400, "INVALID_DATA", clientRefCheck.error);
    }
  }
  const clientRef = typeof rawClientRef === "string" ? rawClientRef.trim() : "";

  const rawRooms = asArray(body.rooms);
  if (!clientRef || !holderName || !holderSurname || !rawRooms || rawRooms.length === 0 || rawRooms.length > MAX_ROOMS_PER_REQUEST) {
    return hbError(
      ctx,
      400,
      "INVALID_DATA",
      "holder.{name,surname}, clientReference, and non-empty rooms[] with valid rateKey are required.",
    );
  }

  const requestedRooms: Array<{
    rateKey: string;
    paxes: Array<{ roomId: number; type: string; name: string; surname: string; age?: number }>;
  }> = [];

  for (let i = 0; i < rawRooms.length; i++) {
    const roomObj = asObject(rawRooms[i]);
    if (!roomObj) {
      return hbError(ctx, 400, "INVALID_DATA", `rooms[${i}] must be an object.`);
    }
    const rawRateKey = roomObj.rateKey;
    if (typeof rawRateKey !== "string" || !rawRateKey.trim()) {
      return hbError(ctx, 400, "INVALID_DATA", `rooms[${i}].rateKey must be a non-empty string.`);
    }
    const rateKeyCheck = validateStorageKeyPart(rawRateKey, `rooms[${i}].rateKey`);
    if (!rateKeyCheck.ok) {
      return hbError(ctx, 400, "INVALID_DATA", rateKeyCheck.error);
    }

    let paxes: Array<{ roomId: number; type: string; name: string; surname: string; age?: number }>;
    if (roomObj.paxes !== undefined && roomObj.paxes !== null) {
      const rawPaxes = asArray(roomObj.paxes);
      if (!rawPaxes) {
        return hbError(ctx, 400, "INVALID_DATA", `rooms[${i}].paxes must be an array.`);
      }
      paxes = [];
      for (let j = 0; j < rawPaxes.length; j++) {
        const paxObj = asObject(rawPaxes[j]);
        if (!paxObj) {
          return hbError(ctx, 400, "INVALID_DATA", `rooms[${i}].paxes[${j}] must be an object.`);
        }
        const roomId = paxObj.roomId === undefined ? i + 1 : asPositiveInt(paxObj.roomId, 20);
        const typeCheck = asOptionalString(paxObj.type);
        const nameCheck = asOptionalString(paxObj.name);
        const surnameCheck = asOptionalString(paxObj.surname);
        if (roomId === null || !typeCheck.ok || !nameCheck.ok || !surnameCheck.ok) {
          return hbError(
            ctx,
            400,
            "INVALID_DATA",
            `rooms[${i}].paxes[${j}] fields have invalid types.`,
          );
        }
        let age: number | undefined;
        if (paxObj.age !== undefined && paxObj.age !== null) {
          if (typeof paxObj.age !== "number" || !Number.isInteger(paxObj.age) || paxObj.age < 0 || paxObj.age > 120) {
            return hbError(ctx, 400, "INVALID_DATA", `rooms[${i}].paxes[${j}].age must be an integer between 0 and 120.`);
          }
          age = paxObj.age;
        }
        paxes.push({
          roomId,
          type: typeCheck.value ?? "AD",
          name: nameCheck.value ?? holderName,
          surname: surnameCheck.value ?? holderSurname,
          ...(age !== undefined ? { age } : {}),
        });
      }
      if (paxes.length === 0) {
        paxes = [{ roomId: i + 1, type: "AD", name: holderName, surname: holderSurname }];
      }
    } else {
      paxes = [{ roomId: i + 1, type: "AD", name: holderName, surname: holderSurname }];
    }

    requestedRooms.push({ rateKey: rateKeyCheck.value, paxes });
  }

  const payloadHash = await sha256Hex(
    canonicalJsonStringify({
      holder: { name: holderName, surname: holderSurname },
      clientReference: clientRef,
      rooms: requestedRooms,
    }),
  );

  const lockKeys = [
    `hb_cref_lk:${clientRef}`,
    ...requestedRooms.map((r) => `hb_rk_lk:${r.rateKey}`),
  ];

  return withSessionLocks(
    ctx.store,
    ctx.sessionId,
    lockKeys,
    async () => {
      // Idempotency by clientReference
      const existingRef = await ctx.store.get<string>(ctx.sessionId, `hb_cref:${clientRef}`);
      const loadedRates: Array<{ rateKey: string; rate: StoredHbRate | null }> = [];
      for (const reqRoom of requestedRooms) {
        const rate = await ctx.store.get<StoredHbRate>(ctx.sessionId, `hb_rate:${reqRoom.rateKey}`);
        loadedRates.push({ rateKey: reqRoom.rateKey, rate });
      }

      if (existingRef) {
        const existing = await ctx.store.get<StoredHbBooking>(ctx.sessionId, `hb_book:${existingRef}`);
        if (
          existing &&
          loadedRates.every((entry) => entry.rate?.consumedByReference === existing.reference)
        ) {
          if (existing.payloadHash && existing.payloadHash !== payloadHash) {
            return hbError(
              ctx,
              409,
              "DUPLICATE_CLIENT_REFERENCE",
              `clientReference '${clientRef}' was already used with a different booking payload.`,
            );
          }
          const { payloadHash: _omit, ...publicBooking } = existing;
          return jsonResponse({ auditData: auditData(ctx), booking: publicBooking }, hbMeta(ctx));
        }
        return hbError(
          ctx,
          409,
          "DUPLICATE_CLIENT_REFERENCE",
          `clientReference '${clientRef}' was already used in this session.`,
        );
      }

      if (ctx.control.scenario === "token-expired" || loadedRates.some((e) => !e.rate)) {
        return hbError(ctx, 410, "RATEKEY_EXPIRED", "rateKey not found or expired in this session.");
      }

      const rates = loadedRates.map((e) => e.rate!);
      if (rates.some((r) => r.consumedByReference)) {
        return hbError(ctx, 409, "RATEKEY_ALREADY_USED", "This rateKey has already been booked.");
      }

      const firstRate = rates[0]!;
      if (rates.some((r) => r.hotelCode !== firstRate.hotelCode || r.currency !== firstRate.currency)) {
        return hbError(
          ctx,
          400,
          "INVALID_DATA",
          "All rooms in a booking must belong to the same hotel and currency.",
        );
      }

      // Real Hotelbeds rule: RECHECK rateKeys MUST pass through POST /checkrates before booking!
      if (rates.some((r) => r.rateType === "RECHECK")) {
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

      const rng = createPrng(
        hashStringToSeed(`${ctx.sessionId}:${clientRef}:${requestedRooms.map((r) => r.rateKey).join(",")}`),
      );
      const reference = `${randomDigits(rng, 3)}-${randomDigits(rng, 7)}`;
      const creationDate = todayIsoUtc(new Date(ctx.nowMs));

      let totalNetMinor = 0;
      const bookedRooms = requestedRooms.map((reqRoom, idx) => {
        const rate = rates[idx]!;
        totalNetMinor += rate.netMinor;
        return {
          status: "CONFIRMED" as const,
          id: idx + 1,
          code: rate.roomCode,
          name: rate.roomName,
          paxes: reqRoom.paxes,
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
        };
      });

      const booking: StoredHbBooking = {
        reference,
        clientReference: clientRef,
        creationDate,
        status: "CONFIRMED",
        holder: { name: holderName, surname: holderSurname },
        hotel: {
          code: firstRate.hotelCode,
          name: firstRate.hotelName,
          categoryCode: firstRate.categoryCode,
          destinationCode: firstRate.destinationCode,
          checkIn: firstRate.checkIn,
          checkOut: firstRate.checkOut,
          currency: firstRate.currency,
          rooms: bookedRooms,
        },
        totalNet: formatMinorUnits(totalNetMinor, firstRate.currency),
        currency: firstRate.currency,
        payloadHash,
      };

      // Persist booking BEFORE marking rateKeys consumed so 413 never strands rateKeys.
      await ctx.store.set(ctx.sessionId, `hb_book:${reference}`, booking, BOOKING_TTL_SECONDS);
      const uniqueRateMap = new Map<string, StoredHbRate>();
      for (const r of rates) {
        r.consumedByReference = reference;
        uniqueRateMap.set(r.rateKey, r);
      }
      for (const [rk, r] of uniqueRateMap.entries()) {
        await ctx.store.set(ctx.sessionId, `hb_rate:${rk}`, r, RATE_TTL_SECONDS);
      }
      await ctx.store.set(ctx.sessionId, `hb_cref:${clientRef}`, reference, BOOKING_TTL_SECONDS);

      const { payloadHash: _omit, ...publicBooking } = booking;
      return jsonResponse({ auditData: auditData(ctx), booking: publicBooking }, hbMeta(ctx));
    },
    {
      onContention: () =>
        hbError(
          ctx,
          409,
          "BOOKING_IN_PROGRESS",
          `Concurrent booking in progress for clientReference '${clientRef}'. Retry shortly.`,
        ),
    },
  );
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
  const { payloadHash: _omit, ...publicBooking } = booking;
  return jsonResponse({ auditData: auditData(ctx), booking: publicBooking }, hbMeta(ctx));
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

  return withSessionLock(
    ctx.store,
    ctx.sessionId,
    `hb_cxl_lk:${reference}`,
    async () => {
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
      await recordSessionWebhookEvent(ctx.store, ctx.sessionId, {
        provider: "hotelbeds",
        eventType: "booking.cancelled_by_hotel",
        resourceId: reference,
        nowMs: ctx.nowMs,
        fallbackSessionId: ctx.control.sessionId ? null : "default",
      });
      const { payloadHash: _omit, ...publicBooking } = booking;
      return jsonResponse({ auditData: auditData(ctx), booking: publicBooking }, hbMeta(ctx));
    },
    {
      onContention: () =>
        hbError(ctx, 409, "CANCELLATION_IN_PROGRESS", `Concurrent cancellation in progress for '${reference}'.`),
    },
  );
}

export function createHotelbedsHandler(options: HotelbedsAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleHotelbedsRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return buildPreflightResponse();
    }

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeHbPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "hotelbeds",
        providerVersion: "1.0",
      });
    }

    let auth = await verifyHotelbedsAuth(request.headers, {
      authMode: control.authMode,
      nowMs: realNowMs,
    });
    if (!auth.ok) {
      const { nowMs: virtualCheckMs } = await resolveVirtualNowMs(
        options.sessionStore,
        control.sessionId ?? "default",
        realNowMs,
        control.clockOffsetSeconds,
      );
      if (virtualCheckMs !== realNowMs) {
        auth = await verifyHotelbedsAuth(request.headers, {
          authMode: control.authMode,
          nowMs: virtualCheckMs,
        });
      }
    }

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
      realNowMs,
    );
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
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
