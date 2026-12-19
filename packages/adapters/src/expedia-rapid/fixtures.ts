import { BOARD_TYPES, ROOM_TYPES } from "@travelkit/mock-core";

export type MagicBehavior =
  | "none"
  | "price-changed"
  | "sold-out"
  | "rate-limit"
  | "timeout"
  | "empty-result";

export interface SyntheticRoomFixture {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly maxAdults: number;
  readonly maxChildren: number;
  readonly maxTotal: number;
  readonly areaSqm: number;
  readonly bedGroupId: string;
  readonly bedGroupDescription: string;
  readonly nightlyMultiplier: number;
}

export interface SyntheticPropertyFixture {
  readonly propertyId: string;
  readonly name: string;
  readonly city: string;
  readonly countryCode: string;
  readonly postalCode: string;
  readonly addressLine1: string;
  readonly latitude: number;
  readonly longitude: number;
  readonly starRating: string;
  readonly guestScore: string;
  readonly baseNightlyUsd: number;
  readonly taxPercent: number;
  readonly localCurrency: string;
  readonly magicBehavior: MagicBehavior;
  readonly rooms: readonly SyntheticRoomFixture[];
}

function buildRooms(propertyNum: number): readonly SyntheticRoomFixture[] {
  const dbl = ROOM_TYPES.find((r) => r.code === "DBL") ?? ROOM_TYPES[0]!;
  const kng = ROOM_TYPES.find((r) => r.code === "KNG") ?? ROOM_TYPES[1]!;
  const jst = ROOM_TYPES.find((r) => r.code === "JST") ?? ROOM_TYPES[2]!;

  return [
    {
      id: `${propertyNum}01`,
      code: dbl.code,
      name: `Standard ${dbl.name}`,
      maxAdults: 2,
      maxChildren: 1,
      maxTotal: 3,
      areaSqm: 26,
      bedGroupId: "bg_queen",
      bedGroupDescription: "1 Queen Bed",
      nightlyMultiplier: 1.0,
    },
    {
      id: `${propertyNum}02`,
      code: kng.code,
      name: `Deluxe ${kng.name}, City View`,
      maxAdults: 3,
      maxChildren: 2,
      maxTotal: 4,
      areaSqm: 36,
      bedGroupId: "bg_king",
      bedGroupDescription: "1 King Bed",
      nightlyMultiplier: 1.35,
    },
    {
      id: `${propertyNum}03`,
      code: jst.code,
      name: `Executive ${jst.name}`,
      maxAdults: 4,
      maxChildren: 2,
      maxTotal: 6,
      areaSqm: 54,
      bedGroupId: "bg_king_sofa",
      bedGroupDescription: "1 King Bed and 1 Sofa Bed",
      nightlyMultiplier: 1.95,
    },
  ];
}

const CITY_SEEDS: ReadonlyArray<{
  propertyId: string;
  name: string;
  city: string;
  countryCode: string;
  postalCode: string;
  addressLine1: string;
  latitude: number;
  longitude: number;
  starRating: string;
  guestScore: string;
  baseNightlyUsd: number;
  taxPercent: number;
  localCurrency: string;
  magicBehavior?: MagicBehavior;
}> = [
  {
    propertyId: "10001",
    name: "TK Demo Bosphorus Grand Hotel",
    city: "Istanbul",
    countryCode: "TR",
    postalCode: "34347",
    addressLine1: "120 Synthetic Waterfront Blvd",
    latitude: 41.0422,
    longitude: 29.0094,
    starRating: "5.0",
    guestScore: "4.7",
    baseNightlyUsd: 185,
    taxPercent: 12,
    localCurrency: "EUR",
  },
  {
    propertyId: "10002",
    name: "TK Demo Galata Boutique Suites",
    city: "Istanbul",
    countryCode: "TR",
    postalCode: "34420",
    addressLine1: "45 Demo Tower Street",
    latitude: 41.0256,
    longitude: 28.9741,
    starRating: "4.0",
    guestScore: "4.5",
    baseNightlyUsd: 125,
    taxPercent: 12,
    localCurrency: "EUR",
  },
  {
    propertyId: "10003",
    name: "TK Demo Thames Riverside Inn",
    city: "London",
    countryCode: "GB",
    postalCode: "SE1 7PB",
    addressLine1: "88 Mock Embankment Road",
    latitude: 51.5033,
    longitude: -0.1195,
    starRating: "4.5",
    guestScore: "4.6",
    baseNightlyUsd: 240,
    taxPercent: 20,
    localCurrency: "GBP",
  },
  {
    propertyId: "10004",
    name: "TK Demo Kensington Garden House",
    city: "London",
    countryCode: "GB",
    postalCode: "SW7 5BD",
    addressLine1: "14 Sample Cromwell Way",
    latitude: 51.4952,
    longitude: -0.1765,
    starRating: "4.0",
    guestScore: "4.4",
    baseNightlyUsd: 195,
    taxPercent: 20,
    localCurrency: "GBP",
  },
  {
    propertyId: "10005",
    name: "TK Demo Seine Lumiere Hotel",
    city: "Paris",
    countryCode: "FR",
    postalCode: "75008",
    addressLine1: "72 Rue de Demo",
    latitude: 48.8698,
    longitude: 2.3078,
    starRating: "5.0",
    guestScore: "4.8",
    baseNightlyUsd: 310,
    taxPercent: 15,
    localCurrency: "EUR",
  },
  {
    propertyId: "10006",
    name: "TK Demo Marais Courtyard",
    city: "Paris",
    countryCode: "FR",
    postalCode: "75004",
    addressLine1: "19 Rue Exemple",
    latitude: 48.8566,
    longitude: 2.3522,
    starRating: "4.0",
    guestScore: "4.5",
    baseNightlyUsd: 215,
    taxPercent: 15,
    localCurrency: "EUR",
  },
  {
    propertyId: "10007",
    name: "TK Demo Midtown Skyline Plaza",
    city: "New York",
    countryCode: "US",
    postalCode: "10019",
    addressLine1: "550 Synthetic Avenue",
    latitude: 40.7614,
    longitude: -73.9776,
    starRating: "4.5",
    guestScore: "4.4",
    baseNightlyUsd: 290,
    taxPercent: 15,
    localCurrency: "USD",
  },
  {
    propertyId: "10008",
    name: "TK Demo SoHo Loft Collective",
    city: "New York",
    countryCode: "US",
    postalCode: "10013",
    addressLine1: "310 Demo Mercer St",
    latitude: 40.7233,
    longitude: -74.003,
    starRating: "4.0",
    guestScore: "4.6",
    baseNightlyUsd: 265,
    taxPercent: 15,
    localCurrency: "USD",
  },
  {
    propertyId: "10009",
    name: "TK Demo Shibuya Horizon Hotel",
    city: "Tokyo",
    countryCode: "JP",
    postalCode: "150-0002",
    addressLine1: "2-15-8 Demo Dogenzaka",
    latitude: 35.6595,
    longitude: 139.7004,
    starRating: "4.5",
    guestScore: "4.8",
    baseNightlyUsd: 190,
    taxPercent: 10,
    localCurrency: "JPY",
  },
  {
    propertyId: "10010",
    name: "TK Demo Ginza Zen Residence",
    city: "Tokyo",
    countryCode: "JP",
    postalCode: "104-0061",
    addressLine1: "6-4-12 Sample Chuo",
    latitude: 35.6717,
    longitude: 139.7649,
    starRating: "5.0",
    guestScore: "4.9",
    baseNightlyUsd: 280,
    taxPercent: 10,
    localCurrency: "JPY",
  },
  {
    propertyId: "10011",
    name: "TK Demo Eixample Sol Hotel",
    city: "Barcelona",
    countryCode: "ES",
    postalCode: "08007",
    addressLine1: "108 Carrer de Demo",
    latitude: 41.3917,
    longitude: 2.1649,
    starRating: "4.0",
    guestScore: "4.5",
    baseNightlyUsd: 170,
    taxPercent: 10,
    localCurrency: "EUR",
  },
  {
    propertyId: "10012",
    name: "TK Demo Marina Palms Tower",
    city: "Dubai",
    countryCode: "AE",
    postalCode: "00000",
    addressLine1: "Plot 44 Synthetic Marina Walk",
    latitude: 25.0805,
    longitude: 55.1403,
    starRating: "5.0",
    guestScore: "4.7",
    baseNightlyUsd: 250,
    taxPercent: 17,
    localCurrency: "AED",
  },
  {
    propertyId: "10013",
    name: "TK Demo Canal House Nine",
    city: "Amsterdam",
    countryCode: "NL",
    postalCode: "1016",
    addressLine1: "212 Demo Keizersgracht",
    latitude: 52.3702,
    longitude: 4.8852,
    starRating: "4.0",
    guestScore: "4.6",
    baseNightlyUsd: 210,
    taxPercent: 16,
    localCurrency: "EUR",
  },
  {
    propertyId: "10014",
    name: "TK Demo Trastevere Heritage",
    city: "Rome",
    countryCode: "IT",
    postalCode: "00153",
    addressLine1: "33 Via di Esempio",
    latitude: 41.8897,
    longitude: 12.4694,
    starRating: "4.0",
    guestScore: "4.5",
    baseNightlyUsd: 180,
    taxPercent: 12,
    localCurrency: "EUR",
  },
  {
    propertyId: "10015",
    name: "TK Demo Bayfront Orchid Suites",
    city: "Singapore",
    countryCode: "SG",
    postalCode: "018956",
    addressLine1: "10 Demo Bayfront Ave",
    latitude: 1.2834,
    longitude: 103.8607,
    starRating: "5.0",
    guestScore: "4.8",
    baseNightlyUsd: 270,
    taxPercent: 19,
    localCurrency: "SGD",
  },
  {
    propertyId: "10016",
    name: "TK Demo Antalya Coast Resort",
    city: "Antalya",
    countryCode: "TR",
    postalCode: "07230",
    addressLine1: "500 Demo Lara Beach Rd",
    latitude: 36.8569,
    longitude: 30.8588,
    starRating: "5.0",
    guestScore: "4.6",
    baseNightlyUsd: 160,
    taxPercent: 12,
    localCurrency: "EUR",
  },
  {
    propertyId: "10017",
    name: "TK Demo Mitte Design Hotel",
    city: "Berlin",
    countryCode: "DE",
    postalCode: "10117",
    addressLine1: "60 Beispielstrasse",
    latitude: 52.52,
    longitude: 13.405,
    starRating: "4.0",
    guestScore: "4.5",
    baseNightlyUsd: 150,
    taxPercent: 12,
    localCurrency: "EUR",
  },
  {
    propertyId: "10018",
    name: "TK Demo Lisbon Miradouro Inn",
    city: "Lisbon",
    countryCode: "PT",
    postalCode: "1200-096",
    addressLine1: "17 Rua Exemplo",
    latitude: 38.7117,
    longitude: -9.1426,
    starRating: "4.0",
    guestScore: "4.6",
    baseNightlyUsd: 155,
    taxPercent: 10,
    localCurrency: "EUR",
  },
  {
    propertyId: "10019",
    name: "TK Demo Sydney Harbour Quay",
    city: "Sydney",
    countryCode: "AU",
    postalCode: "2000",
    addressLine1: "99 Sample George St",
    latitude: -33.8615,
    longitude: 151.2099,
    starRating: "4.5",
    guestScore: "4.7",
    baseNightlyUsd: 225,
    taxPercent: 10,
    localCurrency: "AUD",
  },
  {
    propertyId: "10020",
    name: "TK Demo Zurich Alpine Lodge",
    city: "Zurich",
    countryCode: "CH",
    postalCode: "8001",
    addressLine1: "25 Muster Bahnhofstrasse",
    latitude: 47.3769,
    longitude: 8.5417,
    starRating: "5.0",
    guestScore: "4.8",
    baseNightlyUsd: 330,
    taxPercent: 8,
    localCurrency: "CHF",
  },
  // Magic test properties — trigger deterministic edge-cases without requiring custom headers!
  {
    propertyId: "99001",
    name: "TK Magic Fixture — Price Changed Hotel",
    city: "Istanbul",
    countryCode: "TR",
    postalCode: "34000",
    addressLine1: "1 Magic Price-Change Way",
    latitude: 41.0082,
    longitude: 28.9784,
    starRating: "4.0",
    guestScore: "4.2",
    baseNightlyUsd: 150,
    taxPercent: 12,
    localCurrency: "USD",
    magicBehavior: "price-changed",
  },
  {
    propertyId: "99002",
    name: "TK Magic Fixture — Sold Out Hotel",
    city: "London",
    countryCode: "GB",
    postalCode: "W1D 1BS",
    addressLine1: "2 Magic Sold-Out Lane",
    latitude: 51.5152,
    longitude: -0.1419,
    starRating: "4.0",
    guestScore: "4.1",
    baseNightlyUsd: 180,
    taxPercent: 20,
    localCurrency: "USD",
    magicBehavior: "sold-out",
  },
  {
    propertyId: "99003",
    name: "TK Magic Fixture — Rate Limit Hotel",
    city: "New York",
    countryCode: "US",
    postalCode: "10001",
    addressLine1: "3 Magic Throttle Ave",
    latitude: 40.7505,
    longitude: -73.9934,
    starRating: "4.0",
    guestScore: "4.0",
    baseNightlyUsd: 200,
    taxPercent: 15,
    localCurrency: "USD",
    magicBehavior: "rate-limit",
  },
  {
    propertyId: "99004",
    name: "TK Magic Fixture — Slow / Timeout Hotel",
    city: "Paris",
    countryCode: "FR",
    postalCode: "75001",
    addressLine1: "4 Magic Latency Blvd",
    latitude: 48.8606,
    longitude: 2.3376,
    starRating: "4.0",
    guestScore: "4.0",
    baseNightlyUsd: 200,
    taxPercent: 15,
    localCurrency: "USD",
    magicBehavior: "timeout",
  },
  {
    propertyId: "99005",
    name: "TK Magic Fixture — Empty Availability Hotel",
    city: "Berlin",
    countryCode: "DE",
    postalCode: "10115",
    addressLine1: "5 Magic Empty Platz",
    latitude: 52.5326,
    longitude: 13.3849,
    starRating: "3.5",
    guestScore: "3.9",
    baseNightlyUsd: 110,
    taxPercent: 12,
    localCurrency: "USD",
    magicBehavior: "empty-result",
  },
];

export const SYNTHETIC_PROPERTIES: readonly SyntheticPropertyFixture[] = CITY_SEEDS.map((seed) => ({
  ...seed,
  magicBehavior: seed.magicBehavior ?? "none",
  rooms: buildRooms(Number.parseInt(seed.propertyId, 10)),
}));

export const PROPERTY_BY_ID: ReadonlyMap<string, SyntheticPropertyFixture> = new Map(
  SYNTHETIC_PROPERTIES.map((p) => [p.propertyId, p]),
);

/**
 * Expedia Rapid Lodging property amenities use Expedia's proprietary numeric IDs (fetched
 * dynamically via the Rapid Content References API — distinct from OpenTravel OTA HAC/RMA tables).
 * Verified Rapid IDs below ("8" Elevator, "9" Fitness facilities, "115" Pool) are paired with
 * explicitly prefixed TravelKit synthetic demo IDs so OTA codes are never emitted as Rapid IDs.
 */
export interface RapidAmenityFixture {
  readonly id: string;
  readonly name: string;
}

export const PROPERTY_AMENITIES_DEFAULT: readonly RapidAmenityFixture[] = [
  { id: "8", name: "Elevator" },
  { id: "9", name: "Fitness facilities" },
  { id: "115", name: "Pool" },
  { id: "tk_synthetic_free_wifi", name: "Free Wi-Fi (synthetic demo amenity)" },
  { id: "tk_synthetic_spa", name: "Full-Service Spa (synthetic demo amenity)" },
  { id: "tk_synthetic_business_center", name: "Business Center (synthetic demo amenity)" },
];

export const BOARD_RO = BOARD_TYPES.find((b) => b.code === "RO") ?? {
  code: "RO",
  name: "Room Only",
  mealsIncluded: [],
};

export const BOARD_BB = BOARD_TYPES.find((b) => b.code === "BB") ?? {
  code: "BB",
  name: "Bed and Breakfast",
  mealsIncluded: ["breakfast"],
};

/**
 * Rate-level meal-plan amenities in Expedia Rapid also use Expedia's proprietary numeric
 * reference IDs (fetched from Rapid Content References). Rather than emitting unverified numeric
 * IDs, use explicitly prefixed TravelKit synthetic demo IDs consistent with PROPERTY_AMENITIES_DEFAULT.
 */
export const RATE_AMENITY_ROOM_ONLY: RapidAmenityFixture = {
  id: "tk_synthetic_room_only",
  name: BOARD_RO.name,
};

export const RATE_AMENITY_BREAKFAST: RapidAmenityFixture = {
  id: "tk_synthetic_breakfast",
  name: BOARD_BB.name,
};
