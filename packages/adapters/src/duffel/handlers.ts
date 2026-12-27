import {
  AIRPORT_MAP,
  MAX_REQUEST_BODY_BYTES,
  applyPercentMinor,
  asArray,
  asFiniteNumber,
  asNonEmptyString,
  asObject,
  asOptionalString,
  buildPreflightResponse,
  computePercentMinor,
  computeTimeoutExtraDelayMs,
  createPrng,
  formatIsoDurationMinutes,
  formatMinorUnits,
  formatWallClockInZone,
  getTimeZoneOffsetMinutes,
  hashStringToSeed,
  invalidScenarioResponse,
  isSupportedCurrency,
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
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  withSessionLock,
  zonedWallClockToUtcMs,
  type AirportRef,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
  type SessionStoreEntry,
} from "@travelkit/mock-core";
import { recordSessionWebhookEvent } from "../webhooks/index.js";
import { verifyDuffelAuth } from "./auth.js";

const OFFER_TTL_SECONDS = 15 * 60;
const ORDER_TTL_SECONDS = 30 * 60;
const IDEM_POLL_ATTEMPTS = 80;
const IDEM_POLL_DELAY_MS = 5;
const ALLOWED_CABINS = new Set(["economy", "premium_economy", "business", "first"]);
const ALLOWED_PAX_TYPES = new Set(["adult", "child", "infant_without_seat"]);
const DUFFEL_MAGIC_DESTINATIONS = new Set(["RL1", "TO1", "EM1", "PC1", "SO1"]);

interface StoredDuffelIdemRecord {
  status: "pending" | "completed";
  orderId: string;
  payloadHash: string;
}

/**
 * Additional real IATA airports beyond `@travelkit/mock-core`'s 80-airport dataset,
 * covering popular Turkish, European Mediterranean holiday, and major international gateways.
 */
const EXTRA_DUFFEL_AIRPORTS: ReadonlyMap<string, AirportRef> = new Map(
  (
    [
      // Turkish domestic & holiday gateways
      { iata: "BJV", icao: "LTFE", name: "Milas-Bodrum Airport", city: "Bodrum", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "DLM", icao: "LTBS", name: "Dalaman Airport", city: "Dalaman", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "TZX", icao: "LTCG", name: "Trabzon Airport", city: "Trabzon", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "ASR", icao: "LTAU", name: "Kayseri Erkilet Airport", city: "Kayseri", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "NAV", icao: "LTAZ", name: "Nevsehir Kapadokya Airport", city: "Nevsehir", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "GZT", icao: "LTAJ", name: "Gaziantep Oguzeli Airport", city: "Gaziantep", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "ADA", icao: "LTAF", name: "Adana Airport", city: "Adana", country: "TR", timezone: "Europe/Istanbul" },
      { iata: "GZP", icao: "LTFG", name: "Gazipasa-Alanya Airport", city: "Alanya", country: "TR", timezone: "Europe/Istanbul" },
      // UK & European major + holiday gateways
      { iata: "LTN", icao: "EGGW", name: "London Luton Airport", city: "London", country: "GB", timezone: "Europe/London" },
      { iata: "LCY", icao: "EGLC", name: "London City Airport", city: "London", country: "GB", timezone: "Europe/London" },
      { iata: "MAN", icao: "EGCC", name: "Manchester Airport", city: "Manchester", country: "GB", timezone: "Europe/London" },
      { iata: "EDI", icao: "EGPH", name: "Edinburgh Airport", city: "Edinburgh", country: "GB", timezone: "Europe/London" },
      { iata: "BHX", icao: "EGBB", name: "Birmingham Airport", city: "Birmingham", country: "GB", timezone: "Europe/London" },
      { iata: "BRS", icao: "EGGD", name: "Bristol Airport", city: "Bristol", country: "GB", timezone: "Europe/London" },
      { iata: "GLA", icao: "EGPF", name: "Glasgow Airport", city: "Glasgow", country: "GB", timezone: "Europe/London" },
      { iata: "NCE", icao: "LFMN", name: "Nice Cote d'Azur Airport", city: "Nice", country: "FR", timezone: "Europe/Paris" },
      { iata: "LYS", icao: "LFLL", name: "Lyon-Saint Exupery Airport", city: "Lyon", country: "FR", timezone: "Europe/Paris" },
      { iata: "MRS", icao: "LFML", name: "Marseille Provence Airport", city: "Marseille", country: "FR", timezone: "Europe/Paris" },
      { iata: "TLS", icao: "LFBO", name: "Toulouse-Blagnac Airport", city: "Toulouse", country: "FR", timezone: "Europe/Paris" },
      { iata: "AGP", icao: "LEMG", name: "Malaga-Costa del Sol Airport", city: "Malaga", country: "ES", timezone: "Europe/Madrid" },
      { iata: "ALC", icao: "LEAL", name: "Alicante-Elche Airport", city: "Alicante", country: "ES", timezone: "Europe/Madrid" },
      { iata: "IBZ", icao: "LEIB", name: "Ibiza Airport", city: "Ibiza", country: "ES", timezone: "Europe/Madrid" },
      { iata: "TFS", icao: "GCTS", name: "Tenerife South Airport", city: "Tenerife", country: "ES", timezone: "Atlantic/Canary" },
      { iata: "LPA", icao: "GCLP", name: "Gran Canaria Airport", city: "Las Palmas", country: "ES", timezone: "Atlantic/Canary" },
      { iata: "VLC", icao: "LEVC", name: "Valencia Airport", city: "Valencia", country: "ES", timezone: "Europe/Madrid" },
      { iata: "SVQ", icao: "LEZL", name: "Seville Airport", city: "Seville", country: "ES", timezone: "Europe/Madrid" },
      { iata: "FAO", icao: "LPFR", name: "Faro Airport", city: "Faro", country: "PT", timezone: "Europe/Lisbon" },
      { iata: "OPO", icao: "LPPR", name: "Francisco Sa Carneiro Airport", city: "Porto", country: "PT", timezone: "Europe/Lisbon" },
      { iata: "FNC", icao: "LPMA", name: "Cristiano Ronaldo Madeira Airport", city: "Funchal", country: "PT", timezone: "Atlantic/Madeira" },
      { iata: "NAP", icao: "LIRN", name: "Naples International Airport", city: "Naples", country: "IT", timezone: "Europe/Rome" },
      { iata: "BLQ", icao: "LIPE", name: "Bologna Guglielmo Marconi Airport", city: "Bologna", country: "IT", timezone: "Europe/Rome" },
      { iata: "FLR", icao: "LIRQ", name: "Florence Airport", city: "Florence", country: "IT", timezone: "Europe/Rome" },
      { iata: "CTA", icao: "LICC", name: "Catania-Fontanarossa Airport", city: "Catania", country: "IT", timezone: "Europe/Rome" },
      { iata: "PMO", icao: "LICJ", name: "Falcone Borsellino Airport", city: "Palermo", country: "IT", timezone: "Europe/Rome" },
      { iata: "LIN", icao: "LIML", name: "Milan Linate Airport", city: "Milan", country: "IT", timezone: "Europe/Rome" },
      { iata: "BGY", icao: "LIME", name: "Milan Bergamo Airport", city: "Bergamo", country: "IT", timezone: "Europe/Rome" },
      { iata: "HER", icao: "LGIR", name: "Heraklion International Airport", city: "Heraklion", country: "GR", timezone: "Europe/Athens" },
      { iata: "RHO", icao: "LGRP", name: "Rhodes International Airport", city: "Rhodes", country: "GR", timezone: "Europe/Athens" },
      { iata: "SKG", icao: "LGTS", name: "Thessaloniki Airport", city: "Thessaloniki", country: "GR", timezone: "Europe/Athens" },
      { iata: "JTR", icao: "LGSR", name: "Santorini International Airport", city: "Santorini", country: "GR", timezone: "Europe/Athens" },
      { iata: "JMK", icao: "LGMK", name: "Mykonos Airport", city: "Mykonos", country: "GR", timezone: "Europe/Athens" },
      { iata: "CFU", icao: "LGKR", name: "Corfu International Airport", city: "Corfu", country: "GR", timezone: "Europe/Athens" },
      { iata: "LCA", icao: "LCLK", name: "Larnaca International Airport", city: "Larnaca", country: "CY", timezone: "Asia/Nicosia" },
      { iata: "PFO", icao: "LCPH", name: "Paphos International Airport", city: "Paphos", country: "CY", timezone: "Asia/Nicosia" },
      { iata: "MLA", icao: "LMML", name: "Malta International Airport", city: "Luqa", country: "MT", timezone: "Europe/Malta" },
      { iata: "DBV", icao: "LDDU", name: "Dubrovnik Airport", city: "Dubrovnik", country: "HR", timezone: "Europe/Zagreb" },
      { iata: "SPU", icao: "LDSP", name: "Split Airport", city: "Split", country: "HR", timezone: "Europe/Zagreb" },
      { iata: "ZAG", icao: "LDZA", name: "Zagreb Airport", city: "Zagreb", country: "HR", timezone: "Europe/Zagreb" },
      { iata: "BRU", icao: "EBBR", name: "Brussels Airport", city: "Brussels", country: "BE", timezone: "Europe/Brussels" },
      { iata: "DUS", icao: "EDDL", name: "Dusseldorf Airport", city: "Dusseldorf", country: "DE", timezone: "Europe/Berlin" },
      { iata: "HAM", icao: "EDDH", name: "Hamburg Airport", city: "Hamburg", country: "DE", timezone: "Europe/Berlin" },
      { iata: "STR", icao: "EDDS", name: "Stuttgart Airport", city: "Stuttgart", country: "DE", timezone: "Europe/Berlin" },
      { iata: "CGN", icao: "EDDK", name: "Cologne Bonn Airport", city: "Cologne", country: "DE", timezone: "Europe/Berlin" },
      { iata: "BSL", icao: "LFSB", name: "EuroAirport Basel Mulhouse Freiburg", city: "Basel", country: "CH", timezone: "Europe/Zurich" },
      { iata: "KEF", icao: "BIKF", name: "Keflavik International Airport", city: "Reykjavik", country: "IS", timezone: "Atlantic/Reykjavik" },
      { iata: "OTP", icao: "LROP", name: "Henri Coanda International Airport", city: "Bucharest", country: "RO", timezone: "Europe/Bucharest" },
      { iata: "SOF", icao: "LBSF", name: "Sofia Airport", city: "Sofia", country: "BG", timezone: "Europe/Sofia" },
      { iata: "BEG", icao: "LYBE", name: "Belgrade Nikola Tesla Airport", city: "Belgrade", country: "RS", timezone: "Europe/Belgrade" },
      { iata: "KRK", icao: "EPKK", name: "Krakow John Paul II International Airport", city: "Krakow", country: "PL", timezone: "Europe/Warsaw" },
      // Americas, Middle East, Africa & Asia-Pacific major gateways
      { iata: "IAD", icao: "KIAD", name: "Washington Dulles International Airport", city: "Washington", country: "US", timezone: "America/New_York" },
      { iata: "DCA", icao: "KDCA", name: "Ronald Reagan Washington National Airport", city: "Washington", country: "US", timezone: "America/New_York" },
      { iata: "DEN", icao: "KDEN", name: "Denver International Airport", city: "Denver", country: "US", timezone: "America/Denver" },
      { iata: "PHX", icao: "KPHX", name: "Phoenix Sky Harbor International Airport", city: "Phoenix", country: "US", timezone: "America/Phoenix" },
      { iata: "MCO", icao: "KMCO", name: "Orlando International Airport", city: "Orlando", country: "US", timezone: "America/New_York" },
      { iata: "IAH", icao: "KIAH", name: "George Bush Intercontinental Airport", city: "Houston", country: "US", timezone: "America/Chicago" },
      { iata: "MSP", icao: "KMSP", name: "Minneapolis-Saint Paul International Airport", city: "Minneapolis", country: "US", timezone: "America/Chicago" },
      { iata: "DTW", icao: "KDTW", name: "Detroit Metropolitan Airport", city: "Detroit", country: "US", timezone: "America/Detroit" },
      { iata: "PHL", icao: "KPHL", name: "Philadelphia International Airport", city: "Philadelphia", country: "US", timezone: "America/New_York" },
      { iata: "CLT", icao: "KCLT", name: "Charlotte Douglas International Airport", city: "Charlotte", country: "US", timezone: "America/New_York" },
      { iata: "SAN", icao: "KSAN", name: "San Diego International Airport", city: "San Diego", country: "US", timezone: "America/Los_Angeles" },
      { iata: "HNL", icao: "PHNL", name: "Daniel K. Inouye International Airport", city: "Honolulu", country: "US", timezone: "Pacific/Honolulu" },
      { iata: "YUL", icao: "CYUL", name: "Montreal-Trudeau International Airport", city: "Montreal", country: "CA", timezone: "America/Toronto" },
      { iata: "YYC", icao: "CYYC", name: "Calgary International Airport", city: "Calgary", country: "CA", timezone: "America/Edmonton" },
      { iata: "TLV", icao: "LLBG", name: "Ben Gurion Airport", city: "Tel Aviv", country: "IL", timezone: "Asia/Jerusalem" },
      { iata: "AMM", icao: "OJAI", name: "Queen Alia International Airport", city: "Amman", country: "JO", timezone: "Asia/Amman" },
      { iata: "MCT", icao: "OOMS", name: "Muscat International Airport", city: "Muscat", country: "OM", timezone: "Asia/Muscat" },
      { iata: "KWI", icao: "OKBK", name: "Kuwait International Airport", city: "Kuwait City", country: "KW", timezone: "Asia/Kuwait" },
      { iata: "BAH", icao: "OBBI", name: "Bahrain International Airport", city: "Manama", country: "BH", timezone: "Asia/Bahrain" },
      { iata: "RAK", icao: "GMMX", name: "Marrakesh Menara Airport", city: "Marrakesh", country: "MA", timezone: "Africa/Casablanca" },
      { iata: "HRG", icao: "HEGN", name: "Hurghada International Airport", city: "Hurghada", country: "EG", timezone: "Africa/Cairo" },
      { iata: "SSH", icao: "HESH", name: "Sharm El Sheikh International Airport", city: "Sharm El Sheikh", country: "EG", timezone: "Africa/Cairo" },
      { iata: "BNE", icao: "YBBN", name: "Brisbane Airport", city: "Brisbane", country: "AU", timezone: "Australia/Brisbane" },
      { iata: "PER", icao: "YPPH", name: "Perth Airport", city: "Perth", country: "AU", timezone: "Australia/Perth" },
      { iata: "MNL", icao: "RPLL", name: "Ninoy Aquino International Airport", city: "Manila", country: "PH", timezone: "Asia/Manila" },
      { iata: "CGK", icao: "WIII", name: "Soekarno-Hatta International Airport", city: "Jakarta", country: "ID", timezone: "Asia/Jakarta" },
      { iata: "HAN", icao: "VVNB", name: "Noi Bai International Airport", city: "Hanoi", country: "VN", timezone: "Asia/Bangkok" },
      { iata: "BLR", icao: "VOBL", name: "Kempegowda International Airport", city: "Bengaluru", country: "IN", timezone: "Asia/Kolkata" },
      { iata: "CAN", icao: "ZGGG", name: "Guangzhou Baiyun International Airport", city: "Guangzhou", country: "CN", timezone: "Asia/Shanghai" },
      { iata: "LIM", icao: "SPJC", name: "Jorge Chavez International Airport", city: "Lima", country: "PE", timezone: "America/Lima" },
      { iata: "SCL", icao: "SCEL", name: "Arturo Merino Benitez International Airport", city: "Santiago", country: "CL", timezone: "America/Santiago" },
      { iata: "PTY", icao: "MPTO", name: "Tocumen International Airport", city: "Panama City", country: "PA", timezone: "America/Panama" },
      { iata: "GIG", icao: "SBGL", name: "Rio de Janeiro/Galeao International Airport", city: "Rio de Janeiro", country: "BR", timezone: "America/Sao_Paulo" },
    ] satisfies readonly AirportRef[]
  ).map((a) => [a.iata, a]),
);

const CURATED_ROUTE_DURATIONS_MIN: Readonly<Record<string, number>> = {
  "IST-LHR": 245,
  "LHR-IST": 235,
  "IST-LGW": 245,
  "LGW-IST": 235,
  "IST-CDG": 225,
  "CDG-IST": 210,
  "IST-AMS": 225,
  "AMS-IST": 210,
  "IST-FRA": 200,
  "FRA-IST": 185,
  "IST-BER": 185,
  "BER-IST": 175,
  "IST-DXB": 265,
  "DXB-IST": 285,
  "IST-JFK": 645,
  "JFK-IST": 600,
  "IST-AYT": 75,
  "AYT-IST": 75,
  "IST-ADB": 65,
  "ADB-IST": 65,
  "IST-ESB": 65,
  "ESB-IST": 65,
  "IST-BJV": 75,
  "BJV-IST": 75,
  "IST-DLM": 75,
  "DLM-IST": 75,
  "JFK-LHR": 430,
  "LHR-JFK": 475,
  "JFK-CDG": 450,
  "CDG-JFK": 495,
  "JFK-FRA": 475,
  "FRA-JFK": 525,
  "JFK-LAX": 365,
  "LAX-JFK": 320,
  "LHR-CDG": 80,
  "CDG-LHR": 80,
  "LHR-AMS": 80,
  "AMS-LHR": 80,
  "LHR-FRA": 95,
  "FRA-LHR": 95,
  "LHR-MAD": 145,
  "MAD-LHR": 145,
  "LHR-BCN": 130,
  "BCN-LHR": 130,
  "LHR-DXB": 420,
  "DXB-LHR": 455,
  "LHR-SIN": 780,
  "SIN-LHR": 820,
  "LHR-HND": 820,
  "HND-LHR": 860,
  "LHR-AYT": 250,
  "AYT-LHR": 265,
  "LHR-DLM": 245,
  "DLM-LHR": 260,
  "LHR-BJV": 240,
  "BJV-LHR": 255,
  "SFO-HND": 670,
  "HND-SFO": 575,
  "SIN-SYD": 470,
  "SYD-SIN": 495,
  "DXB-SIN": 445,
  "SIN-DXB": 465,
};

export interface DuffelAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface DuffelCtx {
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
  repriced?: boolean;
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

interface ResolvedDuffelAirport {
  id: string;
  iata_code: string;
  icao_code: string;
  name: string;
  city_name: string;
  iata_country_code: string;
  time_zone: string;
  type: "airport";
}

function lookupKnownAirport(iata: string): AirportRef | undefined {
  const code = iata.toUpperCase();
  return AIRPORT_MAP.get(code) ?? EXTRA_DUFFEL_AIRPORTS.get(code);
}

function resolveAirport(iata: string, allowMagicDestination = false): ResolvedDuffelAirport | null {
  const code = iata.toUpperCase();
  const known = lookupKnownAirport(code);
  if (known) {
    return {
      id: `arp_${code.toLowerCase()}`,
      iata_code: known.iata,
      icao_code: known.icao,
      name: known.name,
      city_name: known.city,
      iata_country_code: known.country,
      time_zone: known.timezone,
      type: "airport",
    };
  }
  if (allowMagicDestination && DUFFEL_MAGIC_DESTINATIONS.has(code)) {
    return {
      id: `arp_${code.toLowerCase()}`,
      iata_code: code,
      icao_code: `Z${code}`,
      name: `TK Magic Fixture Airport (${code})`,
      city_name: `Magic Fixture ${code}`,
      iata_country_code: "GB",
      time_zone: "UTC",
      type: "airport",
    };
  }
  return null;
}

function computeSegmentDurationMinutes(
  origin: ResolvedDuffelAirport,
  destination: ResolvedDuffelAirport,
  depUtcMs: number,
): number {
  const routeKey = `${origin.iata_code}-${destination.iata_code}`;
  const curated = CURATED_ROUTE_DURATIONS_MIN[routeKey];
  if (curated !== undefined) {
    return curated;
  }
  if (origin.iata_code === destination.iata_code) {
    return 60;
  }
  if (DUFFEL_MAGIC_DESTINATIONS.has(destination.iata_code)) {
    return 195;
  }
  const originOffsetMin = getTimeZoneOffsetMinutes(depUtcMs, origin.time_zone);
  const destOffsetMin = getTimeZoneOffsetMinutes(depUtcMs, destination.time_zone);
  const offsetDiffHours = Math.abs(destOffsetMin - originOffsetMin) / 60;
  const routeHash = hashStringToSeed(`${origin.iata_code}:${destination.iata_code}`);
  if (origin.iata_country_code === destination.iata_country_code && offsetDiffHours <= 1) {
    return 65 + (routeHash % 11) * 5;
  }
  const baseMin = Math.round((95 + Math.min(offsetDiffHours, 12) * 55) / 5) * 5;
  const jitterMin = (routeHash % 9) * 5;
  return Math.max(75, Math.min(900, baseMin + jitterMin));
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
  const parsed = await readLimitedJsonBody<Record<string, unknown>>(
    ctx.request,
    MAX_REQUEST_BODY_BYTES,
  );

  if (!parsed.ok) {
    return duffelError(ctx, parsed.status, {
      type: "invalid_request_error",
      code: parsed.status === 413 ? "payload_too_large" : "invalid_json",
      title: parsed.status === 413 ? "Payload too large" : "Invalid JSON payload",
      message: parsed.error,
    });
  }

  const payload = asObject(parsed.data.data);
  if (!payload) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Missing data envelope",
      message: "Duffel API requests must wrap payload inside a top-level 'data' object.",
      field: "data",
    });
  }

  const slices = asArray(payload.slices);
  if (!slices || slices.length === 0 || slices.length > 6) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Invalid slices",
      message: "Provide between 1 and 6 slices with origin, destination, and departure_date.",
      field: "data.slices",
    });
  }

  const todayIso = todayIsoUtc(new Date(ctx.nowMs));
  const resolvedSlicePairs: Array<{
    origin: ResolvedDuffelAirport;
    destination: ResolvedDuffelAirport;
    departureDate: string;
  }> = [];
  for (let i = 0; i < slices.length; i++) {
    const s = asObject(slices[i]);
    if (!s) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_slice",
        title: "Invalid slice object",
        message: `Slice ${i} must be an object with origin, destination, and departure_date.`,
        field: `data.slices[${i}]`,
      });
    }
    const rawOriginStr = asNonEmptyString(s.origin);
    const rawOrigin = rawOriginStr ? rawOriginStr.toUpperCase() : "";
    if (!rawOrigin || !/^[A-Z]{3}$/.test(rawOrigin)) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_iata_code",
        title: "Invalid origin IATA code",
        message: `Slice ${i} origin must be a 3-letter IATA airport code.`,
        field: `data.slices[${i}].origin`,
      });
    }
    const originAirport = resolveAirport(rawOrigin, false);
    if (!originAirport) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_iata_code",
        title: "Unknown origin IATA airport code",
        message: `Slice ${i} origin '${rawOrigin}' is not a recognized IATA airport code in this sandbox.`,
        field: `data.slices[${i}].origin`,
      });
    }

    const rawDestStr = asNonEmptyString(s.destination);
    const rawDest = rawDestStr ? rawDestStr.toUpperCase() : "";
    if (!rawDest || !/^[A-Z0-9]{3}$/.test(rawDest)) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_iata_code",
        title: "Invalid destination IATA code",
        message: `Slice ${i} destination must be a 3-character IATA airport code.`,
        field: `data.slices[${i}].destination`,
      });
    }
    const destAirport = resolveAirport(rawDest, true);
    if (!destAirport) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_iata_code",
        title: "Unknown destination IATA airport code",
        message: `Slice ${i} destination '${rawDest}' is not a recognized IATA airport code in this sandbox.`,
        field: `data.slices[${i}].destination`,
      });
    }

    const depDate = asNonEmptyString(s.departure_date);
    if (!depDate || !parseIsoDate(depDate) || depDate < todayIso) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_departure_date",
        title: "Invalid departure_date",
        message: `Slice ${i} departure_date must be a valid YYYY-MM-DD date on or after ${todayIso}.`,
        field: `data.slices[${i}].departure_date`,
      });
    }
    resolvedSlicePairs.push({
      origin: originAirport,
      destination: destAirport,
      departureDate: depDate,
    });
  }

  const passengers = asArray(payload.passengers);
  if (!passengers || passengers.length === 0 || passengers.length > 9) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "validation_required",
      title: "Invalid passengers",
      message: "Provide between 1 and 9 passenger entries.",
      field: "data.passengers",
    });
  }

  const normalizedPax: Array<{ id: string; type: string; age?: number }> = [];
  for (let i = 0; i < passengers.length; i++) {
    const p = asObject(passengers[i]);
    if (!p) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_passenger",
        title: "Invalid passenger object",
        message: `Passenger ${i} must be an object.`,
        field: `data.passengers[${i}]`,
      });
    }
    const typeCheck = asOptionalString(p.type);
    if (!typeCheck.ok) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_passenger_type",
        title: "Invalid passenger type",
        message: `Passenger ${i} type must be a string.`,
        field: `data.passengers[${i}].type`,
      });
    }
    let age: number | undefined;
    if (p.age !== undefined && p.age !== null) {
      const parsedAge = asFiniteNumber(p.age);
      if (parsedAge === null || parsedAge < 0 || parsedAge > 120) {
        return duffelError(ctx, 422, {
          type: "validation_error",
          code: "invalid_passenger_age",
          title: "Invalid passenger age",
          message: `Passenger ${i} age must be a finite number between 0 and 120.`,
          field: `data.passengers[${i}].age`,
        });
      }
      age = parsedAge;
    }
    const type = typeCheck.value ?? (age !== undefined && age < 12 ? "child" : "adult");
    if (!ALLOWED_PAX_TYPES.has(type)) {
      return duffelError(ctx, 422, {
        type: "validation_error",
        code: "invalid_passenger_type",
        title: "Invalid passenger type",
        message: `Passenger ${i} type must be adult, child, or infant_without_seat.`,
        field: `data.passengers[${i}].type`,
      });
    }
    normalizedPax.push({
      id: `pas_tk_${i + 1}`,
      type,
      ...(age !== undefined ? { age } : {}),
    });
  }

  const cabinCheck = asOptionalString(payload.cabin_class);
  if (!cabinCheck.ok) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "invalid_cabin_class",
      title: "Invalid cabin_class",
      message: "cabin_class must be a string (economy, premium_economy, business, or first).",
      field: "data.cabin_class",
    });
  }
  const cabinClass = (cabinCheck.value ?? "economy").toLowerCase();
  if (!ALLOWED_CABINS.has(cabinClass)) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "invalid_cabin_class",
      title: "Invalid cabin_class",
      message: "cabin_class must be economy, premium_economy, business, or first.",
      field: "data.cabin_class",
    });
  }

  const currencyCheck = asOptionalString(payload.currency);
  if (!currencyCheck.ok) {
    return duffelError(ctx, 422, {
      type: "validation_error",
      code: "invalid_currency",
      title: "Invalid currency",
      message: "currency must be a 3-letter ISO 4217 string.",
      field: "data.currency",
    });
  }
  const currency = (currencyCheck.value ?? "EUR").toUpperCase();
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
  const destCodes = resolvedSlicePairs.map((s) => s.destination.iata_code);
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
    const extraDelay = computeTimeoutExtraDelayMs(ctx.control, ctx.appliedLatencyMs);
    if (extraDelay > 0) {
      await ctx.sleep(extraDelay);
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
          slices: resolvedSlicePairs.map((s) => ({
            origin: s.origin,
            destination: s.destination,
            departure_date: s.departureDate,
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
    hashStringToSeed(`${ctx.sessionId}:${resolvedSlicePairs.map((s) => `${s.origin.iata_code}-${s.destination.iata_code}-${s.departureDate}`).join("|")}:${cabinClass}`);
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
  const pendingOffers: SessionStoreEntry<StoredDuffelOffer>[] = [];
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

    const builtSlices = resolvedSlicePairs.map((s, sIdx) => {
      const { origin, destination, departureDate } = s;
      const depHourNum = tier.depHour + (sIdx % 3);
      const depUtcMs = zonedWallClockToUtcMs(departureDate, depHourNum, 15, 0, origin.time_zone);
      const durationMin = computeSegmentDurationMinutes(origin, destination, depUtcMs);
      const arrUtcMs = depUtcMs + durationMin * 60_000;
      const durationIso = formatIsoDurationMinutes(durationMin);
      const departingAt = formatWallClockInZone(depUtcMs, origin.time_zone);
      const arrivingAt = formatWallClockInZone(arrUtcMs, destination.time_zone);
      const flightNum = randomDigits(rng, 3);

      return {
        id: `sli_tk_${t}_${sIdx}`,
        origin,
        destination,
        duration: durationIso,
        fare_brand_name: tier.name,
        segments: [
          {
            id: `seg_tk_${t}_${sIdx}`,
            origin,
            destination,
            departing_at: departingAt,
            arriving_at: arrivingAt,
            duration: durationIso,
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

    pendingOffers.push({
      key: `df_offer:${offerId}`,
      value: offer,
      ttlSeconds: OFFER_TTL_SECONDS,
    });
    offersOut.push(offer);
  }

  await setManyEntries(ctx.store, ctx.sessionId, pendingOffers);

  return jsonResponse(
    {
      data: {
        id: offerRequestId,
        live_mode: false,
        created_at: createdAt,
        cabin_class: cabinClass,
        slices: resolvedSlicePairs.map((s) => ({
          origin: s.origin,
          destination: s.destination,
          departure_date: s.departureDate,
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
  const parsed = await readLimitedJsonBody<Record<string, unknown>>(
    ctx.request,
    MAX_REQUEST_BODY_BYTES,
  );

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

  const payload = asObject(parsed.data.data);
  if (!payload) {
    return duffelError(ctx, 400, {
      type: "invalid_request_error",
      code: "invalid_json",
      title: "Invalid order payload",
      message: "Missing top-level 'data' object envelope.",
    });
  }

  const selectedOffers = asArray(payload.selected_offers);
  const rawOfferId = selectedOffers?.[0];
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

  const candidateOrderId = randomTokenId("ord_tk", 10);
  const payloadHash = await sha256Hex(
    JSON.stringify({
      offerId,
      type: payload.type ?? "instant",
      passengers: payload.passengers ?? null,
      payments: payload.payments ?? null,
      metadata: payload.metadata ?? null,
    }),
  );

  const idemStorageKey = idempotencyKey ? `df_idem:${idempotencyKey}` : null;
  let claimedIdem = false;

  if (idemStorageKey && idempotencyKey) {
    for (let claimAttempt = 0; claimAttempt < 3; claimAttempt++) {
      claimedIdem = await ctx.store.setIfAbsent<StoredDuffelIdemRecord>(
        ctx.sessionId,
        idemStorageKey,
        { status: "pending", orderId: candidateOrderId, payloadHash },
        ORDER_TTL_SECONDS,
      );
      if (claimedIdem) break;

      let rec = await ctx.store.get<StoredDuffelIdemRecord | string>(ctx.sessionId, idemStorageKey);
      let releasedByPrevious = false;
      for (let poll = 0; poll < IDEM_POLL_ATTEMPTS; poll++) {
        if (rec === null) {
          releasedByPrevious = true;
          break;
        }
        if (typeof rec === "string") {
          const existingOrder = await ctx.store.get<StoredDuffelOrder>(
            ctx.sessionId,
            `df_order:${rec}`,
          );
          if (existingOrder) {
            return jsonResponse({ data: existingOrder }, { ...duffelMeta(ctx), status: 201 });
          }
        } else if (rec && typeof rec === "object") {
          if (rec.payloadHash !== payloadHash) {
            return duffelError(ctx, 409, {
              type: "invalid_state_error",
              code: "idempotency_conflict",
              title: "Idempotency key conflict",
              message: `Idempotency-Key '${idempotencyKey}' was already used with a different order payload.`,
            });
          }
          if (rec.status === "completed") {
            const existingOrder = await ctx.store.get<StoredDuffelOrder>(
              ctx.sessionId,
              `df_order:${rec.orderId}`,
            );
            if (existingOrder) {
              return jsonResponse({ data: existingOrder }, { ...duffelMeta(ctx), status: 201 });
            }
          }
        }
        await sleepMs(IDEM_POLL_DELAY_MS);
        rec = await ctx.store.get<StoredDuffelIdemRecord | string>(ctx.sessionId, idemStorageKey);
      }

      if (releasedByPrevious) {
        continue;
      }

      if (rec && typeof rec === "object") {
        if (rec.payloadHash !== payloadHash) {
          return duffelError(ctx, 409, {
            type: "invalid_state_error",
            code: "idempotency_conflict",
            title: "Idempotency key conflict",
            message: `Idempotency-Key '${idempotencyKey}' was already used with a different order payload.`,
          });
        }
        if (rec.status === "completed") {
          const existingOrder = await ctx.store.get<StoredDuffelOrder>(
            ctx.sessionId,
            `df_order:${rec.orderId}`,
          );
          if (existingOrder) {
            return jsonResponse({ data: existingOrder }, { ...duffelMeta(ctx), status: 201 });
          }
        }
      }

      return duffelError(ctx, 409, {
        type: "invalid_state_error",
        code: "idempotency_in_progress",
        title: "Order creation already in progress",
        message: `Order creation for Idempotency-Key '${idempotencyKey}' is currently in progress. Retry shortly.`,
      });
    }

    if (!claimedIdem) {
      return duffelError(ctx, 409, {
        type: "invalid_state_error",
        code: "idempotency_in_progress",
        title: "Order creation already in progress",
        message: `Order creation for Idempotency-Key '${idempotencyKey}' is currently in progress. Retry shortly.`,
      });
    }
  }

  let orderCommitted = false;
  try {
    return await withSessionLock(
      ctx.store,
      ctx.sessionId,
      `df_offer_lk:${offerId}`,
      async () => {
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

        if (
          !offer.repriced &&
          (ctx.control.scenario === "price-changed" || offer.magicBehavior === "price-changed")
        ) {
          const prevTotalAmount = offer.total_amount;
          const newTotalMinor = applyPercentMinor(offer.total_minor, 12);
          const newBaseMinor = applyPercentMinor(offer.base_minor, 12);
          const newTaxMinor = newTotalMinor - newBaseMinor;
          const newTotal = formatMinorUnits(newTotalMinor, offer.total_currency);

          offer.base_minor = newBaseMinor;
          offer.base_amount = formatMinorUnits(newBaseMinor, offer.base_currency);
          offer.tax_minor = newTaxMinor;
          offer.tax_amount = formatMinorUnits(newTaxMinor, offer.tax_currency);
          offer.total_minor = newTotalMinor;
          offer.total_amount = newTotal;
          offer.magicBehavior = "none";
          offer.repriced = true;

          await ctx.store.set(ctx.sessionId, `df_offer:${offerId}`, offer, OFFER_TTL_SECONDS);

          return duffelError(ctx, 422, {
            type: "airline_error",
            code: "offer_price_changed",
            title: "Offer price changed",
            message: `Fare repriced by airline from ${prevTotalAmount} ${offer.total_currency} to ${newTotal} ${offer.total_currency}. Re-fetch the offer before booking.`,
            scenarioApplied: ctx.control.scenario ?? "magic:price-changed",
          });
        }

        const orderTypeRaw = payload.type ?? "instant";
        if (orderTypeRaw !== "instant" && orderTypeRaw !== "hold") {
          return duffelError(ctx, 422, {
            type: "validation_error",
            code: "invalid_order_type",
            title: "Invalid order type",
            message: "Order type must be 'instant' or 'hold'.",
            field: "data.type",
          });
        }
        const orderType: "instant" | "hold" = orderTypeRaw;

        const passengers = asArray(payload.passengers);
        if (!passengers || passengers.length !== offer.passengers.length) {
          return duffelError(ctx, 422, {
            type: "validation_error",
            code: "passenger_count_mismatch",
            title: "Passenger count mismatch",
            message: `Expected ${offer.passengers.length} passenger(s) matching the offer.`,
            field: "data.passengers",
          });
        }

        const validatedPassengers: Array<{
          id?: string;
          given_name: string;
          family_name: string;
          born_on: string;
          email?: string;
          phone_number?: string;
          title?: string;
          gender?: string;
        }> = [];

        for (let i = 0; i < passengers.length; i++) {
          const p = asObject(passengers[i]);
          if (!p) {
            return duffelError(ctx, 422, {
              type: "validation_error",
              code: "invalid_passenger",
              title: "Invalid passenger details",
              message: `Passenger ${i} must be an object with given_name, family_name, and born_on.`,
              field: `data.passengers[${i}]`,
            });
          }
          const givenName = asNonEmptyString(p.given_name);
          const familyName = asNonEmptyString(p.family_name);
          const bornOn = asNonEmptyString(p.born_on);
          if (!givenName || !familyName || !bornOn || !parseIsoDate(bornOn)) {
            return duffelError(ctx, 422, {
              type: "validation_error",
              code: "invalid_passenger",
              title: "Invalid passenger details",
              message: `Passenger ${i} requires string given_name, family_name, and born_on (YYYY-MM-DD).`,
              field: `data.passengers[${i}]`,
            });
          }
          const idCheck = asOptionalString(p.id);
          const emailCheck = asOptionalString(p.email);
          const phoneCheck = asOptionalString(p.phone_number);
          const titleCheck = asOptionalString(p.title);
          const genderCheck = asOptionalString(p.gender);
          if (!idCheck.ok || !emailCheck.ok || !phoneCheck.ok || !titleCheck.ok || !genderCheck.ok) {
            return duffelError(ctx, 422, {
              type: "validation_error",
              code: "invalid_passenger",
              title: "Invalid passenger details",
              message: `Passenger ${i} optional fields (id, email, phone_number, title, gender) must be strings.`,
              field: `data.passengers[${i}]`,
            });
          }
          validatedPassengers.push({
            id: idCheck.value,
            given_name: givenName,
            family_name: familyName,
            born_on: bornOn,
            email: emailCheck.value,
            phone_number: phoneCheck.value,
            title: titleCheck.value,
            gender: genderCheck.value,
          });
        }

        if (orderType === "instant") {
          const payments = asArray(payload.payments);
          const payment = payments ? asObject(payments[0]) : null;
          const payAmount = payment ? asNonEmptyString(payment.amount) : null;
          const payCurrency = payment ? asNonEmptyString(payment.currency) : null;
          const payTypeCheck = payment ? asOptionalString(payment.type) : { ok: false as const };
          if (!payment || !payAmount || !payCurrency || !payTypeCheck.ok) {
            return duffelError(ctx, 422, {
              type: "validation_error",
              code: "payment_required",
              title: "Payment required for instant order",
              message: "Instant orders require payments[0] with string type, amount, and currency matching the offer.",
              field: "data.payments",
            });
          }
          if (
            payCurrency.toUpperCase() !== offer.total_currency ||
            payAmount !== offer.total_amount
          ) {
            return duffelError(ctx, 422, {
              type: "validation_error",
              code: "payment_amount_mismatch",
              title: "Payment amount or currency mismatch",
              message: `Expected ${offer.total_amount} ${offer.total_currency}, received ${payAmount} ${payCurrency}.`,
              field: "data.payments[0]",
            });
          }
        }

        let metadata: Record<string, string> = {};
        if (payload.metadata !== undefined && payload.metadata !== null) {
          const metaObj = asObject(payload.metadata);
          if (!metaObj) {
            return duffelError(ctx, 422, {
              type: "validation_error",
              code: "invalid_metadata",
              title: "Invalid metadata",
              message: "data.metadata must be a JSON object of string key-value pairs.",
              field: "data.metadata",
            });
          }
          const cleanMeta: Record<string, string> = {};
          for (const [k, v] of Object.entries(metaObj)) {
            if (typeof v !== "string") {
              return duffelError(ctx, 422, {
                type: "validation_error",
                code: "invalid_metadata",
                title: "Invalid metadata value",
                message: `data.metadata.${k} must be a string.`,
                field: `data.metadata.${k}`,
              });
            }
            cleanMeta[k] = v;
          }
          metadata = cleanMeta;
        }

        const declined =
          ctx.control.scenario === "payment-failed" ||
          validatedPassengers.some((p) => p.email?.trim().toLowerCase() === "decline@mock.travelkit.dev");
        if (declined) {
          return duffelError(ctx, 402, {
            type: "payment_error",
            code: "insufficient_balance",
            title: "Payment failed",
            message: "Simulated payment failure: insufficient balance or declined instrument.",
            scenarioApplied: ctx.control.scenario ?? "magic:payment-failed",
          });
        }

        const orderId = candidateOrderId;
        const rng = createPrng(hashStringToSeed(`${ctx.sessionId}:${orderId}`));
        const nowIso = new Date(ctx.nowMs).toISOString();
        const pnr = randomPnr(rng);

        const storedPassengers = validatedPassengers.map((p, idx) => ({
          id: p.id ?? offer.passengers[idx]!.id,
          type: offer.passengers[idx]!.type,
          given_name: p.given_name,
          family_name: p.family_name,
          born_on: p.born_on,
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
          metadata,
        };

        // Persist order BEFORE marking offer consumed so StorageValueTooLargeError (413)
        // never leaves the offer marked consumed or the idempotency record completed.
        await ctx.store.set(ctx.sessionId, `df_order:${orderId}`, order, ORDER_TTL_SECONDS);
        offer.consumedByOrderId = orderId;
        await ctx.store.set(ctx.sessionId, `df_offer:${offerId}`, offer, OFFER_TTL_SECONDS);
        if (idemStorageKey) {
          await ctx.store.set<StoredDuffelIdemRecord>(
            ctx.sessionId,
            idemStorageKey,
            { status: "completed", orderId, payloadHash },
            ORDER_TTL_SECONDS,
          );
        }
        orderCommitted = true;

        await recordSessionWebhookEvent(ctx.store, ctx.sessionId, {
          provider: "duffel",
          eventType: "order.created",
          resourceId: orderId,
          nowMs: ctx.nowMs,
          fallbackSessionId: ctx.control.sessionId ? null : "default",
          payload: {
            type: "order.created",
            created_at: nowIso,
            live_mode: false,
            api_version: "v2",
            data: {
              order_id: orderId,
              booking_reference: pnr,
              order_type: orderType,
              total_amount: offer.total_amount,
              total_currency: offer.total_currency,
            },
          },
        });

        return jsonResponse({ data: order }, { ...duffelMeta(ctx), status: 201 });
      },
      {
        onContention: () =>
          duffelError(ctx, 409, {
            type: "invalid_state_error",
            code: "offer_booking_in_progress",
            title: "Offer booking in progress",
            message: `Concurrent booking in progress for offer '${offerId}'. Retry shortly.`,
          }),
      },
    );
  } finally {
    if (claimedIdem && idemStorageKey && !orderCommitted) {
      await ctx.store.delete(ctx.sessionId, idemStorageKey).catch(() => {});
    }
  }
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
  if (
    order.type === "hold" &&
    !order.cancelled_at &&
    order.payment_status.awaiting_payment &&
    order.payment_status.payment_required_by &&
    Date.parse(order.payment_status.payment_required_by) <= ctx.nowMs
  ) {
    const nowIso = new Date(ctx.nowMs).toISOString();
    order.cancelled_at = nowIso;
    order.synced_at = nowIso;
    order.payment_status.awaiting_payment = false;
    await ctx.store.set(ctx.sessionId, `df_order:${orderId}`, order, ORDER_TTL_SECONDS);
    await recordSessionWebhookEvent(ctx.store, ctx.sessionId, {
      provider: "duffel",
      eventType: "order.cancelled",
      resourceId: order.id,
      nowMs: ctx.nowMs,
      fallbackSessionId: ctx.control.sessionId ? null : "default",
      payload: {
        type: "order.cancelled",
        created_at: nowIso,
        live_mode: false,
        api_version: "v2",
        data: {
          order_id: order.id,
          reason: "hold_payment_expired",
          payment_required_by: order.payment_status.payment_required_by,
        },
      },
    });
  }
  return jsonResponse({ data: order }, duffelMeta(ctx));
}

async function handleCreateCancellation(ctx: DuffelCtx): Promise<Response> {
  const parsed = await readLimitedJsonBody<Record<string, unknown>>(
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
  const dataObj = asObject(parsed.data.data);
  const rawOrderId = dataObj?.order_id;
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
  const isUnpaid =
    order.payment_status?.awaiting_payment === true || order.payment_status?.paid_at === null;
  const refundMinor = order.refundable && !isUnpaid ? order.total_minor : 0;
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
  const initialCancellation = await ctx.store.get<StoredOrderCancellation>(
    ctx.sessionId,
    `df_cancel:${cancelId}`,
  );
  if (!initialCancellation) {
    return duffelError(ctx, 404, {
      type: "invalid_request_error",
      code: "not_found",
      title: "Order cancellation not found",
      message: `Order cancellation '${cancelId}' was not found.`,
    });
  }

  return withSessionLock(
    ctx.store,
    ctx.sessionId,
    `df_cxl_lk:${initialCancellation.order_id}`,
    async () => {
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
      if (order.cancelled_at) {
        return duffelError(ctx, 409, {
          type: "invalid_state_error",
          code: "already_cancelled",
          title: "Order already cancelled",
          message: `Order '${order.id}' was already cancelled at ${order.cancelled_at}.`,
        });
      }
      if (ctx.nowMs > Date.parse(cancellation.expires_at)) {
        return duffelError(ctx, 422, {
          type: "invalid_state_error",
          code: "cancellation_expired",
          title: "Order cancellation expired",
          message: `Cancellation quote '${cancelId}' expired at ${cancellation.expires_at}. Create a new cancellation quote.`,
        });
      }

      const nowIso = new Date(ctx.nowMs).toISOString();
      cancellation.confirmed_at = nowIso;
      order.cancelled_at = nowIso;
      order.synced_at = nowIso;
      if (order.payment_status?.awaiting_payment) {
        order.payment_status.awaiting_payment = false;
      }

      await ctx.store.set(ctx.sessionId, `df_cancel:${cancelId}`, cancellation, ORDER_TTL_SECONDS);
      await ctx.store.set(ctx.sessionId, `df_order:${order.id}`, order, ORDER_TTL_SECONDS);

      await recordSessionWebhookEvent(ctx.store, ctx.sessionId, {
        provider: "duffel",
        eventType: "order.cancelled",
        resourceId: order.id,
        nowMs: ctx.nowMs,
        fallbackSessionId: ctx.control.sessionId ? null : "default",
        payload: {
          type: "order.cancelled",
          created_at: nowIso,
          live_mode: false,
          api_version: "v2",
          data: {
            order_id: order.id,
            order_cancellation_id: cancelId,
            refund_amount: cancellation.refund_amount,
            refund_currency: cancellation.refund_currency,
          },
        },
      });

      return jsonResponse({ data: cancellation }, duffelMeta(ctx));
    },
    {
      onContention: () =>
        duffelError(ctx, 409, {
          type: "invalid_state_error",
          code: "cancellation_in_progress",
          title: "Cancellation already in progress",
          message: `Concurrent cancellation in progress for order '${initialCancellation.order_id}'. Retry shortly.`,
        }),
    },
  );
}

export function createDuffelHandler(options: DuffelAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleDuffelRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") {
      return buildPreflightResponse();
    }

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizeDuffelPath(url.pathname);
    const control = parseMockControlHeaders(request.headers);
    const requestId = randomTokenId("tk_df_req", 8);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "duffel",
        providerVersion: "v2",
      });
    }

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
      realNowMs,
    );
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );

    const ctx: DuffelCtx = {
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
      await sleep(control.latencyMs);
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
      const extraDelay = computeTimeoutExtraDelayMs(control, ctx.appliedLatencyMs);
      if (extraDelay > 0) {
        await sleep(extraDelay);
      }
      return duffelError(ctx, 504, {
        type: "airline_error",
        code: "airline_timeout",
        title: "Airline timeout",
        message: "Simulated 504 timeout.",
        scenarioApplied: "timeout",
      });
    }

    const methodNotAllowed = (allow: string) =>
      duffelError(ctx, 405, {
        type: "invalid_request_error",
        code: "method_not_allowed",
        title: "Method not allowed",
        message: `HTTP method ${request.method} is not allowed for ${path}. Allowed: ${allow}.`,
        headers: { Allow: allow },
      });

    if (path === "/air/offer_requests") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleCreateOfferRequest(ctx);
    }

    const getOfferMatch = /^\/air\/offers\/([^/]+)$/.exec(path);
    if (getOfferMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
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

    if (path === "/air/orders") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleCreateOrder(ctx);
    }

    const getOrderMatch = /^\/air\/orders\/([^/]+)$/.exec(path);
    if (getOrderMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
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

    if (path === "/air/order_cancellations") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      return handleCreateCancellation(ctx);
    }

    const confirmCancelMatch = /^\/air\/order_cancellations\/([^/]+)\/actions\/confirm$/.exec(path);
    if (confirmCancelMatch) {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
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
