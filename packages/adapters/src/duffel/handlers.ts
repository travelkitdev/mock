import {
  AIRPORT_MAP,
  MAX_LATENCY_MS,
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  buildPreflightResponse,
  computePercentMinor,
  createPrng,
  formatMinorUnits,
  hashStringToSeed,
  isSupportedCurrency,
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
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import { verifyDuffelAuth } from "./auth.js";

const OFFER_TTL_SECONDS = 15 * 60;
const ORDER_TTL_SECONDS = 30 * 60;
const ALLOWED_CABINS = new Set(["economy", "premium_economy", "business", "first"]);
const ALLOWED_PAX_TYPES = new Set(["adult", "child", "infant_without_seat"]);

export interface DuffelAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
}

interface DuffelCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  appliedLatencyMs: number;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
  requestId: string;
}

interface StoredDuffelOffer {
  id: string;
  live_mode: false;
  created_at: string;
  expires_at: string;
  expiresAtMs: number;
  owner: {
    id: string;
    iata_code: string;
    name: string;
  };
  base_amount: string;
  base_currency: string;
  tax_amount: string;
  tax_currency: string;
  total_amount: string;
  total_currency: string;
  total_minor: number;
  base_minor: number;
  tax_minor: number;
  cabin_class: string;
  fare_brand_name: string;
  refundable: boolean;
  magicBehavior: "none" | "price-changed" | "sold-out";
  passengers: Array<{ id: string; type: string; age?: number }>;
  slices: unknown[];
  conditions: {
    refund_before_departure: {
      allowed: boolean;
      penalty_amount: string | null;
      penalty_currency: string | null;
    };
    change_before_departure: {
      allowed: boolean;
      penalty_amount: string | null;
      penalty_currency: string | null;
    };
  };
  consumedByOrderId: string | null;
}

interface StoredDuffelOrder {
  id: string;
  live_mode: false;
  booking_reference: string;
  created_at: string;
  synced_at: string;
  cancelled_at: string | null;
  type: "instant" | "hold";
  owner: StoredDuffelOffer["owner"];
  base_amount: string;
  base_currency: string;
  tax_amount: string;
  tax_currency: string;
  total_amount: string;
  total_currency: string;
  total_minor: number;
  refundable: boolean;
  payment_status: {
    awaiting_payment: boolean;
    paid_at: string | null;
    payment_required_by: string | null;
  };
  slices: unknown[];
  passengers: unknown[];
  documents: Array<{
    type: "electronic_ticket";
    unique_identifier: string;
    passenger_ids: string[];
  }>;
  conditions: StoredDuffelOffer["conditions"];
  metadata: Record<string, string>;
}

interface StoredOrderCancellation {
  id: string;
  order_id: string;
  live_mode: false;
  created_at: string;
  expires_at: string;
  confirmed_at: string | null;
  refund_amount: string;
  refund_currency: string;
  refund_to: "balance" | "original_form_of_payment";
}

function duffelMeta(ctx: DuffelCtx, scenarioApplied?: string | null) {
  return {
    provider: "duffel",
    providerVersion: "v2",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function duffelError(
  ctx: DuffelCtx,
  status: number,
  err: {
    type: string;
    code: string;
    title: string;
    message: string;
    field?: string;
    headers?: Record<string, string>;
    scenarioApplied?: string | null;
  },
): Response {
  return jsonResponse(
    {
      meta: {
        status,
        request_id: ctx.requestId,
      },
      errors: [
        {
          type: err.type,
          code: err.code,
          title: err.title,
          message: err.message,
          ...(err.field ? { source: { field: err.field } } : {}),
        },
      ],
    },
    {
      ...duffelMeta(ctx, err.scenarioApplied),
      status,
      headers: err.headers,
    },
  );
}

function normalizeDuffelPath(pathname: string): string {
  const stripped = pathname.replace(/^\/duffel(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

function resolveAirport(iata: string) {
  const code = iata.toUpperCase();
  const known = AIRPORT_MAP.get(code);
  if (known) {
    return {
      id: `arp_${code.toLowerCase()}`,
      iata_code: known.iata,
      icao_code: known.icao,
      name: known.name,
      city_name: known.city,
      iata_country_code: known.country,
      time_zone: known.timezone,
      type: "airport" as const,
    };
  }
  return {
    id: `arp_${code.toLowerCase()}`,
    iata_code: code,
    icao_code: `Z${code}`,
    name: `TK Demo Airport (${code})`,
    city_name: `Demo City ${code}`,
    iata_country_code: "GB",
    time_zone: "UTC",
    type: "airport" as const,
  };
}

function randomPnr(rng: () => number): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "TK";
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(rng() * chars.length)]!;
  }
  return out;
}

async function handleCreateOfferRequest(ctx: DuffelCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    data?: {
      slices?: Array<{ origin?: string; destination?: string; departure_date?: string }>;
      passengers?: Array<{ type?: string; age?: number }>;
      cabin_class?: string;
      currency?: string;
    };
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return duffelError(ctx, parsed.status, {
      type: "invalid_request_error",
      code: parsed.status === 413 ? "payload_too_large" : "invalid_json",
      title: parsed.status === 413 ? "Payload too large" : "Invalid JSON payload",
      message: parsed.error,
    });
  }

  const payload = parsed.data.data;
  if (!payload) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Missing data envelope",
      message: "Duffel API requests must wrap payload inside a top-level 'data' object.",
      field: "data",
    });
  }

  const slices = payload.slices;
  if (!Array.isArray(slices) || slices.length === 0 || slices.length > 6) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Invalid slices",
      message: "Provide between 1 and 6 slices with origin, destination, and departure_date.",
      field: "data.slices",
    });
  }

  const todayIso = todayIsoUtc(new Date(ctx.nowMs));
  for (let i = 0; i < slices.length; i++) {
    const s = slices[i]!;
    if (!s.origin || !/^[A-Za-z0-9]{3}$/.test(s.origin.trim())) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_iata_code",
        title: "Invalid origin IATA code",
        message: `Slice ${i} origin must be a 3-character IATA airport code.`,
        field: `data.slices[${i}].origin`,
      });
    }
    if (!s.destination || !/^[A-Za-z0-9]{3}$/.test(s.destination.trim())) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_iata_code",
        title: "Invalid destination IATA code",
        message: `Slice ${i} destination must be a 3-character IATA airport code.`,
        field: `data.slices[${i}].destination`,
      });
    }
    if (!s.departure_date || !parseIsoDate(s.departure_date) || s.departure_date < todayIso) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_departure_date",
        title: "Invalid departure_date",
        message: `Slice ${i} departure_date must be a valid YYYY-MM-DD date on or after ${todayIso}.`,
        field: `data.slices[${i}].departure_date`,
      });
    }
  }

  const passengers = payload.passengers;
  if (!Array.isArray(passengers) || passengers.length === 0 || passengers.length > 9) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Invalid passengers",
      message: "Provide between 1 and 9 passenger entries.",
      field: "data.passengers",
    });
  }

  const normalizedPax = passengers.map((p, idx) => {
    const type = p.type ?? (typeof p.age === "number" && p.age < 12 ? "child" : "adult");
    return {
      id: `pas_tk_${idx + 1}`,
      type,
      ...(typeof p.age === "number" ? { age: p.age } : {}),
    };
  });

  for (let i = 0; i < normalizedPax.length; i++) {
    if (!ALLOWED_PAX_TYPES.has(normalizedPax[i]!.type)) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_passenger_type",
        title: "Invalid passenger type",
        message: `Passenger ${i} type must be adult, child, or infant_without_seat.`,
        field: `data.passengers[${i}].type`,
      });
    }
  }

  const cabinClass = (payload.cabin_class ?? "economy").toLowerCase();
  if (!ALLOWED_CABINS.has(cabinClass)) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "invalid_cabin_class",
      title: "Invalid cabin_class",
      message: "cabin_class must be economy, premium_economy, business, or first.",
      field: "data.cabin_class",
    });
  }

  const currency = (payload.currency ?? "EUR").toUpperCase();
  if (!isSupportedCurrency(currency)) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "invalid_currency",
      title: "Unsupported currency",
      message: `Currency '${currency}' is not a valid ISO 4217 code.`,
      field: "data.currency",
    });
  }

  // Magic destination codes (works with official Duffel SDKs without custom headers)
  const destCodes = slices.map((s) => s.destination!.trim().toUpperCase());
  if (destCodes.includes("RL1")) {
    return duffelError(ctx, 429, {
      type: "rate_limit_error",
      code: "rate_limit_exceeded",
      title: "Rate limit exceeded",
      message: "Simulated Duffel rate limit triggered via magic destination RL1.",
      headers: { "Retry-After": "15" },
      scenarioApplied: "magic:rate-limit",
    });
  }
  if (destCodes.includes("TO1")) {
    const targetDelay = Math.min(ctx.control.latencyMs || 3500, MAX_LATENCY_MS);
    const extraDelay = Math.max(0, targetDelay - ctx.appliedLatencyMs);
    if (extraDelay > 0) {
      await sleepMs(extraDelay);
    }
    return duffelError(ctx, 504, {
      type: "airline_error",
      code: "airline_timeout",
      title: "Airline upstream timeout",
      message: "Simulated airline timeout triggered via magic destination TO1.",
      scenarioApplied: "magic:timeout",
    });
  }

  const offerRequestId = randomTokenId("orq_tk", 10);
  const createdAt = new Date(ctx.nowMs).toISOString();
  const expiresAt = new Date(ctx.nowMs + OFFER_TTL_SECONDS * 1000).toISOString();

  if (ctx.control.scenario === "empty-result" || destCodes.includes("EM1")) {
    return jsonResponse(
      {
        data: {
          id: offerRequestId,
          live_mode: false,
          created_at: createdAt,
          cabin_class: cabinClass,
          slices: slices.map((s) => ({
            origin: resolveAirport(s.origin!),
            destination: resolveAirport(s.destination!),
            departure_date: s.departure_date,
          })),
          passengers: normalizedPax,
          offers: [],
        },
      },
      { ...duffelMeta(ctx, ctx.control.scenario ?? "magic:empty-result"), status: 201 },
    );
  }

  const magicBehavior: StoredDuffelOffer["magicBehavior"] = destCodes.includes("PC1")
    ? "price-changed"
    : destCodes.includes("SO1")
      ? "sold-out"
      : "none";

  const seed =
    ctx.control.seed ??
    hashStringToSeed(`${ctx.sessionId}:${slices.map((s) => `${s.origin}-${s.destination}-${s.departure_date}`).join("|")}:${cabinClass}`);
  const rng = createPrng(seed);

  const cabinMultiplier =
    cabinClass === "first" ? 4.2 : cabinClass === "business" ? 2.6 : cabinClass === "premium_economy" ? 1.55 : 1.0;

  const fareTiers = [
    { name: "Basic", multiplier: 0.9, refundable: false, checkedBags: 0, depHour: 8 },
    { name: "Standard Flex", multiplier: 1.15, refundable: true, checkedBags: 1, depHour: 13 },
    { name: "Plus", multiplier: 1.4, refundable: true, checkedBags: 2, depHour: 18 },
  ];

  const owner = {
    id: "arl_tk_zz",
    iata_code: "ZZ",
    name: "TravelKit Demo Airways",
  };

  const offersOut: StoredDuffelOffer[] = [];
  for (let t = 0; t < fareTiers.length; t++) {
    const tier = fareTiers[t]!;
    const offerId = randomTokenId("off_tk", 10);
    const perSliceBaseUsd = Math.round((140 + Math.floor(rng() * 110)) * cabinMultiplier * tier.multiplier);
    const paxFactor = normalizedPax.reduce(
      (sum, p) => sum + (p.type === "infant_without_seat" ? 0.15 : p.type === "child" ? 0.75 : 1.0),
      0,
    );
    const baseMinor = usdToMinorUnits(Math.round(perSliceBaseUsd * slices.length * paxFactor), currency);
    const taxMinor = computePercentMinor(baseMinor, 18);
    const totalMinor = baseMinor + taxMinor;
    const changeFeeMinor = tier.refundable ? 0 : computePercentMinor(baseMinor, 25);

    const builtSlices = slices.map((s, sIdx) => {
      const origin = resolveAirport(s.origin!);
      const destination = resolveAirport(s.destination!);
      const depHour = String(tier.depHour + (sIdx % 3)).padStart(2, "0");
      const arrHour = String((tier.depHour + 3 + (sIdx % 3)) % 24).padStart(2, "0");
      const flightNum = randomDigits(rng, 3);

      return {
        id: `sli_tk_${t}_${sIdx}`,
        origin,
        destination,
        duration: "PT3H15M",
        fare_brand_name: tier.name,
        segments: [
          {
            id: `seg_tk_${t}_${sIdx}`,
            origin,
            destination,
            departing_at: `${s.departure_date}T${depHour}:15:00`,
            arriving_at: `${s.departure_date}T${arrHour}:30:00`,
            duration: "PT3H15M",
            operating_carrier: owner,
            marketing_carrier: owner,
            marketing_carrier_flight_number: flightNum,
            operating_carrier_flight_number: flightNum,
            aircraft: { iata_code: "32N", name: "Airbus A320neo" },
            passengers: normalizedPax.map((p) => ({
              passenger_id: p.id,
              cabin_class: cabinClass,
              cabin_class_marketing_name: tier.name,
              baggages: [
                { type: "carry_on", quantity: 1 },
                ...(tier.checkedBags > 0
                  ? [{ type: "checked", quantity: tier.checkedBags }]
                  : []),
              ],
            })),
          },
        ],
      };
    });

    const offer: StoredDuffelOffer = {
      id: offerId,
      live_mode: false,
      created_at: createdAt,
      expires_at: expiresAt,
      expiresAtMs: ctx.nowMs + OFFER_TTL_SECONDS * 1000,
      owner,
      base_amount: formatMinorUnits(baseMinor, currency),
      base_currency: currency,
      tax_amount: formatMinorUnits(taxMinor, currency),
      tax_currency: currency,
      total_amount: formatMinorUnits(totalMinor, currency),
      total_currency: currency,
      total_minor: totalMinor,
      base_minor: baseMinor,
      tax_minor: taxMinor,
      cabin_class: cabinClass,
      fare_brand_name: tier.name,
      refundable: tier.refundable,
      magicBehavior,
      passengers: normalizedPax,
      slices: builtSlices,
      conditions: {
        refund_before_departure: {
          allowed: tier.refundable,
          penalty_amount: tier.refundable ? formatMinorUnits(0, currency) : null,
          penalty_currency: tier.refundable ? currency : null,
        },
        change_before_departure: {
          allowed: true,
          penalty_amount: formatMinorUnits(changeFeeMinor, currency),
          penalty_currency: currency,
        },
      },
      consumedByOrderId: null,
    };

    await ctx.store.set(ctx.sessionId, `df_offer:${offerId}`, offer, OFFER_TTL_SECONDS);
    offersOut.push(offer);
  }

  return jsonResponse(
    {
      data: {
        id: offerRequestId,
        live_mode: false,
        created_at: createdAt,
        cabin_class: cabinClass,
        slices: slices.map((s) => ({
          origin: resolveAirport(s.origin!),
          destination: resolveAirport(s.destination!),
          departure_date: s.departure_date,
        })),
        passengers: normalizedPax,
        offers: offersOut.map(stripInternalOfferFields),
      },
    },
    { ...duffelMeta(ctx), status: 201 },
  );
}

function stripInternalOfferFields(offer: StoredDuffelOffer) {
  return {
    id: offer.id,
    live_mode: offer.live_mode,
    created_at: offer.created_at,
    expires_at: offer.expires_at,
    owner: offer.owner,
    base_amount: offer.base_amount,
    base_currency: offer.base_currency,
    tax_amount: offer.tax_amount,
    tax_currency: offer.tax_currency,
    total_amount: offer.total_amount,
    total_currency: offer.total_currency,
    passengers: offer.passengers,
    slices: offer.slices,
    conditions: offer.conditions,
  };
}

async function handleGetOffer(ctx: DuffelCtx, offerId: string): Promise<Response> {
  const offerIdCheck = validateStorageKeyPart(offerId, "offer_id");
  if (!offerIdCheck.ok) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_input",
      title: "Invalid offer ID",
      message: offerIdCheck.error,
    });
  }

  if (ctx.control.scenario === "token-expired") {
    return duffelError(ctx, 410, {
      type: "invalid_state_error",
      code: "offer_expired",
      title: "Offer expired",
      message: "This flight offer has expired. Create a new offer request.",
      scenarioApplied: "token-expired",
    });
  }

  const offer = await ctx.store.get<StoredDuffelOffer>(ctx.sessionId, `df_offer:${offerId}`);
  if (!offer) {
    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Offer not found",
      message: `Offer '${offerId}' was not found in this session.`,
    });
  }
  if (offer.expiresAtMs <= ctx.nowMs) {
    return duffelError(ctx, 410, {
      type: "invalid_state_error",
      code: "offer_expired",
      title: "Offer expired",
      message: "This flight offer has expired.",
    });
  }

  return jsonResponse({ data: stripInternalOfferFields(offer) }, duffelMeta(ctx));
}

async function handleCreateOrder(ctx: DuffelCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{
    data?: {
      type?: "instant" | "hold";
      selected_offers?: string[];
      passengers?: Array<{
        id?: string;
        given_name?: string;
        family_name?: string;
        born_on?: string;
        email?: string;
        phone_number?: string;
        title?: string;
        gender?: string;
      }>;
      payments?: Array<{
        type?: string;
        currency?: string;
        amount?: string;
      }>;
      metadata?: Record<string, string>;
    };
  }>(ctx.request, MAX_REQUEST_BODY_BYTES);

  if (!parsed.ok) {
    return duffelError(ctx, parsed.status, {
      type: "invalid_request_error",
      code: parsed.status === 413 ? "payload_too_large" : "invalid_json",
      title: parsed.status === 413 ? "Payload too large" : "Invalid order payload",
      message: parsed.error,
    });
  }
  const idemCheck = validateOptionalStorageKeyPart(
    ctx.request.headers.get("idempotency-key"),
    "Idempotency-Key",
  );
  if (!idemCheck.ok) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_idempotency_key",
      title: "Invalid Idempotency-Key",
      message: idemCheck.error,
    });
  }
  const idempotencyKey = idemCheck.value;

  if (!parsed.data.data) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_json",
      title: "Invalid order payload",
      message: "Missing top-level 'data' envelope.",
    });
  }

  const payload = parsed.data.data;
  if (idempotencyKey) {
    const existingOrderId = await ctx.store.get<string>(ctx.sessionId, `df_idem:${idempotencyKey}`);
    if (existingOrderId) {
      const existingOrder = await ctx.store.get<StoredDuffelOrder>(
        ctx.sessionId,
        `df_order:${existingOrderId}`,
      );
      if (existingOrder) {
        return jsonResponse({ data: existingOrder }, { ...duffelMeta(ctx), status: 201 });
      }
    }
  }

  const rawOfferId = payload.selected_offers?.[0];
  if (typeof rawOfferId !== "string" || !rawOfferId.trim()) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Missing selected_offers",
      message: "selected_offers must contain a valid offer ID from POST /air/offer_requests.",
      field: "data.selected_offers",
    });
  }
  const offerIdCheck = validateStorageKeyPart(rawOfferId, "data.selected_offers[0]");
  if (!offerIdCheck.ok) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_input",
      title: "Invalid offer ID",
      message: offerIdCheck.error,
      field: "data.selected_offers",
    });
  }
  const offerId = offerIdCheck.value;

  const offer = await ctx.store.get<StoredDuffelOffer>(ctx.sessionId, `df_offer:${offerId}`);
  if (!offer || offer.expiresAtMs <= ctx.nowMs || ctx.control.scenario === "token-expired") {
    return duffelError(ctx, 422, {
      type: "invalid_state_error",
      code: "offer_expired",
      title: "Offer expired or not found",
      message: "The selected offer has expired or does not exist in this session.",
    });
  }

  if (offer.consumedByOrderId) {
    return duffelError(ctx, 409, {
      type: "invalid_state_error",
      code: "offer_already_booked",
      title: "Offer already consumed",
      message: "This offer has already been used to create an order.",
    });
  }

  if (ctx.control.scenario === "sold-out" || offer.magicBehavior === "sold-out") {
    return duffelError(ctx, 422, {
      type: "airline_error",
      code: "offer_no_longer_available",
      title: "Offer no longer available",
      message: "The airline reported that seats in this fare class are sold out.",
      scenarioApplied: ctx.control.scenario ?? "magic:sold-out",
    });
  }

  if (ctx.control.scenario === "price-changed" || offer.magicBehavior === "price-changed") {
    const newTotal = formatMinorUnits(applyPercentMinor(offer.total_minor, 12), offer.total_currency);
    return duffelError(ctx, 422, {
      type: "airline_error",
      code: "offer_price_changed",
      title: "Offer price changed",
      message: `Fare repriced by airline from ${offer.total_amount} ${offer.total_currency} to ${newTotal} ${offer.total_currency}. Re-fetch the offer before booking.`,
      scenarioApplied: ctx.control.scenario ?? "magic:price-changed",
    });
  }

  const orderType = payload.type ?? "instant";
  if (orderType !== "instant" && orderType !== "hold") {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "invalid_order_type",
      title: "Invalid order type",
      message: "Order type must be 'instant' or 'hold'.",
      field: "data.type",
    });
  }

  const passengers = payload.passengers;
  if (!Array.isArray(passengers) || passengers.length !== offer.passengers.length) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "passenger_count_mismatch",
      title: "Passenger count mismatch",
      message: `Expected ${offer.passengers.length} passenger(s) matching the offer.`,
      field: "data.passengers",
    });
  }

  for (let i = 0; i < passengers.length; i++) {
    const p = passengers[i]!;
    if (!p.given_name?.trim() || !p.family_name?.trim() || !p.born_on || !parseIsoDate(p.born_on)) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_passenger",
        title: "Invalid passenger details",
        message: `Passenger ${i} requires given_name, family_name, and born_on (YYYY-MM-DD).`,
        field: `data.passengers[${i}]`,
      });
    }
  }

  if (orderType === "instant") {
    const payment = payload.payments?.[0];
    if (!payment || !payment.amount || !payment.currency) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "payment_required",
        title: "Payment required for instant order",
        message: "Instant orders require payments[0] with type, amount, and currency matching the offer.",
        field: "data.payments",
      });
    }
    if (
      payment.currency.toUpperCase() !== offer.total_currency ||
      payment.amount.trim() !== offer.total_amount
    ) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "payment_amount_mismatch",
        title: "Payment amount or currency mismatch",
        message: `Expected ${offer.total_amount} ${offer.total_currency}, received ${payment.amount} ${payment.currency}.`,
        field: "data.payments[0]",
      });
    }
  }

  const declined =
    ctx.control.scenario === "payment-failed" ||
    passengers.some((p) => p.email?.trim().toLowerCase() === "decline@mock.travelkit.dev");
  if (declined) {
    return duffelError(ctx, 402, {
      type: "payment_error",
      code: "insufficient_balance",
      title: "Payment failed",
      message: "Simulated payment failure: insufficient balance or declined instrument.",
      scenarioApplied: ctx.control.scenario ?? "magic:payment-failed",
    });
  }

  const orderId = randomTokenId("ord_tk", 10);
  const rng = createPrng(hashStringToSeed(`${ctx.sessionId}:${orderId}`));
  const nowIso = new Date(ctx.nowMs).toISOString();
  const pnr = randomPnr(rng);

  const storedPassengers = passengers.map((p, idx) => ({
    id: p.id ?? offer.passengers[idx]!.id,
    type: offer.passengers[idx]!.type,
    given_name: p.given_name!.trim(),
    family_name: p.family_name!.trim(),
    born_on: p.born_on!,
    email: p.email ?? "passenger@example.com",
    phone_number: p.phone_number ?? "+442079460000",
    title: p.title ?? "ms",
    gender: p.gender ?? "f",
  }));

  const order: StoredDuffelOrder = {
    id: orderId,
    live_mode: false,
    booking_reference: pnr,
    created_at: nowIso,
    synced_at: nowIso,
    cancelled_at: null,
    type: orderType,
    owner: offer.owner,
    base_amount: offer.base_amount,
    base_currency: offer.base_currency,
    tax_amount: offer.tax_amount,
    tax_currency: offer.tax_currency,
    total_amount: offer.total_amount,
    total_currency: offer.total_currency,
    total_minor: offer.total_minor,
    refundable: offer.refundable,
    payment_status:
      orderType === "instant"
        ? { awaiting_payment: false, paid_at: nowIso, payment_required_by: null }
        : {
            awaiting_payment: true,
            paid_at: null,
            payment_required_by: new Date(ctx.nowMs + 24 * 3600 * 1000).toISOString(),
          },
    slices: offer.slices,
    passengers: storedPassengers,
    documents:
      orderType === "instant"
        ? storedPassengers.map((p) => ({
            type: "electronic_ticket",
            unique_identifier: `999-${randomDigits(rng, 10)}`,
            passenger_ids: [p.id],
          }))
        : [],
    conditions: offer.conditions,
    metadata: payload.metadata ?? {},
  };

  offer.consumedByOrderId = orderId;
  await ctx.store.set(ctx.sessionId, `df_offer:${offerId}`, offer, OFFER_TTL_SECONDS);
  await ctx.store.set(ctx.sessionId, `df_order:${orderId}`, order, ORDER_TTL_SECONDS);
  if (idempotencyKey) {
    await ctx.store.set(ctx.sessionId, `df_idem:${idempotencyKey}`, orderId, ORDER_TTL_SECONDS);
  }

  return jsonResponse({ data: order }, { ...duffelMeta(ctx), status: 201 });
}

async function handleGetOrder(ctx: DuffelCtx, orderId: string): Promise<Response> {
  const orderIdCheck = validateStorageKeyPart(orderId, "order_id");
  if (!orderIdCheck.ok) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_input",
      title: "Invalid order ID",
      message: orderIdCheck.error,
    });
  }
  const order = await ctx.store.get<StoredDuffelOrder>(ctx.sessionId, `df_order:${orderId}`);
  if (!order) {
    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Order not found",
      message: `Order '${orderId}' was not found in this session.`,
    });
  }
  return jsonResponse({ data: order }, duffelMeta(ctx));
}

async function handleCreateCancellation(ctx: DuffelCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<{ data?: { order_id?: string } }>(
    ctx.request,
    MAX_REQUEST_BODY_BYTES,
  );
  if (!parsed.ok) {
    if (parsed.status === 413) {
      return duffelError(ctx, 413, {
        type: "invalid_request_error",
        code: "payload_too_large",
        title: "Payload too large",
        message: parsed.error,
      });
    }
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_json",
      title: "Invalid JSON payload",
      message: parsed.error,
    });
  }
  const rawOrderId = parsed.data.data?.order_id;
  if (typeof rawOrderId !== "string" || !rawOrderId.trim()) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Missing order_id",
      message: "Provide data.order_id to quote an order cancellation.",
      field: "data.order_id",
    });
  }
  const orderIdCheck = validateStorageKeyPart(rawOrderId, "data.order_id");
  if (!orderIdCheck.ok) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_input",
      title: "Invalid order ID",
      message: orderIdCheck.error,
      field: "data.order_id",
    });
  }
  const orderId = orderIdCheck.value;

  const order = await ctx.store.get<StoredDuffelOrder>(ctx.sessionId, `df_order:${orderId}`);
  if (!order) {
    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Order not found",
      message: `Order '${orderId}' was not found in this session.`,
    });
  }
  if (order.cancelled_at) {
    return duffelError(ctx, 409, {
      type: "invalid_state_error",
      code: "order_already_cancelled",
      title: "Order already cancelled",
      message: `Order '${orderId}' was already cancelled at ${order.cancelled_at}.`,
    });
  }

  const cancelId = randomTokenId("ore_tk", 10);
  const refundMinor = order.refundable ? order.total_minor : 0;
  const cancellation: StoredOrderCancellation = {
    id: cancelId,
    order_id: orderId,
    live_mode: false,
    created_at: new Date(ctx.nowMs).toISOString(),
    expires_at: new Date(ctx.nowMs + OFFER_TTL_SECONDS * 1000).toISOString(),
    confirmed_at: null,
    refund_amount: formatMinorUnits(refundMinor, order.total_currency),
    refund_currency: order.total_currency,
    refund_to: "balance",
  };

  await ctx.store.set(ctx.sessionId, `df_cancel:${cancelId}`, cancellation, OFFER_TTL_SECONDS);
  return jsonResponse({ data: cancellation }, { ...duffelMeta(ctx), status: 201 });
}

async function handleConfirmCancellation(ctx: DuffelCtx, cancelId: string): Promise<Response> {
  const cancelIdCheck = validateStorageKeyPart(cancelId, "order_cancellation_id");
  if (!cancelIdCheck.ok) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_input",
      title: "Invalid order cancellation ID",
      message: cancelIdCheck.error,
    });
  }
  const cancellation = await ctx.store.get<StoredOrderCancellation>(
    ctx.sessionId,
    `df_cancel:${cancelId}`,
  );
  if (!cancellation) {
    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Order cancellation not found",
      message: `Order cancellation '${cancelId}' was not found.`,
    });
  }
  if (cancellation.confirmed_at) {
    return duffelError(ctx, 409, {
      type: "invalid_state_error",
      code: "already_confirmed",
      title: "Cancellation already confirmed",
      message: `Cancellation '${cancelId}' has already been confirmed.`,
    });
  }

  const order = await ctx.store.get<StoredDuffelOrder>(
    ctx.sessionId,
    `df_order:${cancellation.order_id}`,
  );
  if (!order) {
    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Order not found",
      message: `Order '${cancellation.order_id}' no longer exists in this session.`,
    });
  }

  const nowIso = new Date(ctx.nowMs).toISOString();
  cancellation.confirmed_at = nowIso;
  order.cancelled_at = nowIso;

  await ctx.store.set(ctx.sessionId, `df_cancel:${cancelId}`, cancellation, ORDER_TTL_SECONDS);
  await ctx.store.set(ctx.sessionId, `df_order:${order.id}`, order, ORDER_TTL_SECONDS);

  return jsonResponse({ data: cancellation }, duffelMeta(ctx));
}

export function createDuffelHandler(options: DuffelAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());

  return async function handleDuffelRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return buildPreflightResponse();
    }

    const nowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeDuffelPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);
    const requestId = randomTokenId("tk_df_req", 8);

    const auth = verifyDuffelAuth(request.headers, { authMode: control.authMode });
    if (!auth.ok) {
      return jsonResponse(
        {
          meta: { status: auth.status, request_id: requestId },
          errors: [
            {
              type: auth.status === 401 ? "authentication_error" : "invalid_request_error",
              code: auth.code,
              title: auth.title,
              message: auth.message,
            },
          ],
        },
        {
          status: auth.status,
          provider: "duffel",
          providerVersion: "v2",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `df:${auth.tokenId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(
      sessionId,
      rateLimitPerMinute,
      nowMs,
    );

    const ctx: DuffelCtx = {
      request,
      url,
      path,
      control,
      appliedLatencyMs: 0,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
      requestId,
    };

    if (rateLimit.exceeded) {
      const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
      return duffelError(ctx, 429, {
        type: "rate_limit_error",
        code: "rate_limit_exceeded",
        title: "Mock rate limit exceeded",
        message: "Mock session quota exceeded. Retry after the indicated interval.",
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      });
    }

    if (control.latencyMs > 0) {
      await sleepMs(control.latencyMs);
      ctx.appliedLatencyMs = control.latencyMs;
    }

    if (control.scenario === "rate-limit") {
      return duffelError(ctx, 429, {
        type: "rate_limit_error",
        code: "rate_limit_exceeded",
        title: "Rate limit exceeded",
        message: "Simulated Duffel 429 rate limit.",
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return duffelError(ctx, 500, {
        type: "airline_error",
        code: "internal_server_error",
        title: "Upstream airline error",
        message: "Simulated 500 internal error.",
        scenarioApplied: "upstream-500",
      });
    }
    if (control.scenario === "timeout") {
      return duffelError(ctx, 504, {
        type: "airline_error",
        code: "airline_timeout",
        title: "Airline timeout",
        message: "Simulated 504 timeout.",
        scenarioApplied: "timeout",
      });
    }

    if (request.method === "POST" && path === "/air/offer_requests") {
      return handleCreateOfferRequest(ctx);
    }

    const getOfferMatch =
      request.method === "GET" ? /^\/air\/offers\/([^/]+)$/.exec(path) : null;
    if (getOfferMatch) {
      const offerId = safeDecodePathSegment(getOfferMatch[1]!);
      if (offerId === null) {
        return duffelError(ctx, 400, {
          type: "invalid_request_error",
          code: "invalid_path",
          title: "Invalid URL encoding",
          message: "Malformed URL-encoded offer ID.",
        });
      }
      return handleGetOffer(ctx, offerId);
    }

    if (request.method === "POST" && path === "/air/orders") {
      return handleCreateOrder(ctx);
    }

    const getOrderMatch =
      request.method === "GET" ? /^\/air\/orders\/([^/]+)$/.exec(path) : null;
    if (getOrderMatch) {
      const orderId = safeDecodePathSegment(getOrderMatch[1]!);
      if (orderId === null) {
        return duffelError(ctx, 400, {
          type: "invalid_request_error",
          code: "invalid_path",
          title: "Invalid URL encoding",
          message: "Malformed URL-encoded order ID.",
        });
      }
      return handleGetOrder(ctx, orderId);
    }

    if (request.method === "POST" && path === "/air/order_cancellations") {
      return handleCreateCancellation(ctx);
    }

    const confirmCancelMatch =
      request.method === "POST"
        ? /^\/air\/order_cancellations\/([^/]+)\/actions\/confirm$/.exec(path)
        : null;
    if (confirmCancelMatch) {
      const cancelId = safeDecodePathSegment(confirmCancelMatch[1]!);
      if (cancelId === null) {
        return duffelError(ctx, 400, {
          type: "invalid_request_error",
          code: "invalid_path",
          title: "Invalid URL encoding",
          message: "Malformed URL-encoded cancellation ID.",
        });
      }
      return handleConfirmCancellation(ctx, cancelId);
    }

    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Unsupported Duffel v2 mock endpoint",
      message: `Unsupported endpoint ${request.method} ${path}. Supported: POST /air/offer_requests, GET /air/offers/{id}, POST /air/orders, GET /air/orders/{id}, POST /air/order_cancellations, POST /air/order_cancellations/{id}/actions/confirm.`,
    });
  };
}
