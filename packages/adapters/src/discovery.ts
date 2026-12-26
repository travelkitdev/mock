import { KNOWN_SCENARIOS } from "@travelkit/mock-core";
import { AIRALO_DEMO_CLIENT_ID, AIRALO_DEMO_CLIENT_SECRET } from "./airalo/index.js";
import { AIRWALLEX_DEMO_API_KEY, AIRWALLEX_DEMO_CLIENT_ID } from "./airwallex/index.js";
import { AMADEUS_DEMO_CLIENT_ID, AMADEUS_DEMO_CLIENT_SECRET } from "./amadeus-self-service/index.js";
import { APALEO_DEMO_CLIENT_ID, APALEO_DEMO_CLIENT_SECRET } from "./apaleo/index.js";
import { ABG_DEMO_CLIENT_ID, ABG_DEMO_CLIENT_SECRET } from "./avis-budget/index.js";
import { BOOKING_DEMO_AFFILIATE_ID, BOOKING_DEMO_TOKEN } from "./booking-com/index.js";
import { DUFFEL_DEMO_TOKEN } from "./duffel/index.js";
import {
  DEMO_API_KEY as EXPEDIA_DEMO_API_KEY,
  DEMO_SHARED_SECRET as EXPEDIA_DEMO_SHARED_SECRET,
} from "./expedia-rapid/index.js";
import { GYG_DEMO_TOKEN } from "./getyourguide/index.js";
import { HOTELBEDS_DEMO_API_KEY, HOTELBEDS_DEMO_SECRET } from "./hotelbeds/index.js";
import { OCTO_DEMO_TOKEN } from "./octo/index.js";
import {
  ENDPOINT_OPENAPI_CONTRACTS,
  OPENAPI_COMPONENTS_SCHEMAS,
} from "./openapi-schemas.js";
import {
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
} from "./rail-europe/index.js";
import { RATEHAWK_DEMO_API_KEY, RATEHAWK_DEMO_KEY_ID } from "./ratehawk/index.js";

export type MockProviderId =
  | "expedia-rapid"
  | "duffel"
  | "hotelbeds"
  | "booking-com"
  | "getyourguide"
  | "apaleo"
  | "airwallex"
  | "rail-europe"
  | "avis-budget"
  | "amadeus-self-service"
  | "octo"
  | "ratehawk"
  | "airalo";

export const ALL_PROVIDER_IDS: readonly MockProviderId[] = [
  "expedia-rapid",
  "duffel",
  "hotelbeds",
  "booking-com",
  "getyourguide",
  "apaleo",
  "airwallex",
  "rail-europe",
  "avis-budget",
  "amadeus-self-service",
  "octo",
  "ratehawk",
  "airalo",
] as const;

export const API_PAGE_SLUGS: Readonly<Record<MockProviderId, string>> = {
  "expedia-rapid": "expedia-group-rapid-api",
  duffel: "duffel-api",
  hotelbeds: "hotelbeds-api-suite",
  "booking-com": "booking-com-demand-api",
  getyourguide: "getyourguide-partner-api",
  apaleo: "apaleo-pms-api",
  airwallex: "airwallex-api",
  "rail-europe": "rail-europe-era-api",
  "avis-budget": "avis-budget-api",
  "amadeus-self-service": "amadeus-enterprise-apis",
  octo: "octo-open-connectivity-api",
  ratehawk: "ratehawk-etg-api",
  airalo: "airalo-partner-api",
};

export const CONTROL_HEADERS = [
  "X-TravelKit-Session",
  "X-TravelKit-Seed",
  "X-TravelKit-Scenario",
  "X-TravelKit-Latency",
  "X-TravelKit-Auth-Mode",
] as const;

export const CONTROL_HEADER_DOCS: Readonly<Record<(typeof CONTROL_HEADERS)[number], string>> = {
  "X-TravelKit-Session":
    "Per-session state isolation ID (1-64 chars matching [a-zA-Z0-9._-], cannot start with reserved 'ip-'; ~30 min inactivity TTL).",
  "X-TravelKit-Seed":
    "Deterministic integer seed for repeatable synthetic pricing, schedules, and seeded tokens.",
  "X-TravelKit-Scenario": `Deterministic failure/edge-case trigger. Unknown values return HTTP 400 (type: 'invalid_scenario'). Valid: ${KNOWN_SCENARIOS.join(", ")}.`,
  "X-TravelKit-Latency":
    "Artificial delay in milliseconds (0-5000, applied after auth and rate-limit checks). Pass 0 to bypass the default 3500ms timeout scenario delay.",
  "X-TravelKit-Auth-Mode":
    "'strict' (default; enforces cryptographic auth and refuses non-demo credentials) or 'permissive' (bypasses credential checks for local/CI convenience; never send live credentials).",
};

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface ProviderEndpointSpec {
  readonly method: HttpMethod;
  readonly path: string;
  readonly summary: string;
  readonly authRequired: boolean;
  readonly hasJsonBody?: boolean;
  readonly responses: readonly number[];
}

export interface ProviderMagicFixtureSpec {
  readonly trigger: string;
  readonly behavior: string;
}

export interface ProviderDiscoverySpec {
  readonly id: MockProviderId;
  readonly name: string;
  readonly vertical: string;
  readonly tier: "contract-shaped";
  readonly providerVersion: string;
  readonly apiSlug: string;
  readonly authScheme: string;
  readonly demoAuthHint: string;
  readonly requiredHeaders: readonly string[];
  readonly demoCredentials: Readonly<Record<string, string>>;
  readonly openApiSecurity: ReadonlyArray<Readonly<Record<string, readonly string[]>>>;
  readonly endpoints: readonly ProviderEndpointSpec[];
  readonly magicFixtures: readonly ProviderMagicFixtureSpec[];
  readonly coverageAndLimitations: readonly string[];
}

export const PROVIDER_DISCOVERY_SPECS: readonly ProviderDiscoverySpec[] = [
  {
    id: "expedia-rapid",
    name: "Expedia Group Rapid API",
    vertical: "lodging",
    tier: "contract-shaped",
    providerVersion: "v3",
    apiSlug: API_PAGE_SLUGS["expedia-rapid"],
    authScheme: "EAN SHA-512 Signature",
    demoAuthHint: `Authorization: EAN apikey=${EXPEDIA_DEMO_API_KEY},signature=SHA512(apiKey+secret+timestamp),timestamp=<UNIX_SEC> (secret: ${EXPEDIA_DEMO_SHARED_SECRET}) + Customer-Ip on shopping/booking`,
    requiredHeaders: ["Authorization", "Accept", "Customer-Ip (shopping/booking)"],
    demoCredentials: {
      apikey: EXPEDIA_DEMO_API_KEY,
      secret: EXPEDIA_DEMO_SHARED_SECRET,
      customerIp: "203.0.113.10",
    },
    openApiSecurity: [{ ExpediaEanSignature: [] }],
    endpoints: [
      {
        method: "GET",
        path: "/v3/regions",
        summary: "List synthetic regions with optional type, country_code, ancestor_id, and include filters",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v3/regions/{region_id}",
        summary: "Retrieve a synthetic region by ID including associated property_ids",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v3/properties/content",
        summary: "Retrieve paginated synthetic property content, rooms, amenities, policies, and SVG hero links",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v3/properties/availability",
        summary: "Shop multi-room occupancy availability with nightly breakdowns and HATEOAS price_check links",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v3/properties/{property_id}/rooms/{room_id}/rates/{rate_id}",
        summary: "Perform price check using availability token and mint a one-time booking token link",
        authRequired: true,
        responses: [200, 400, 401, 410, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/v3/itineraries",
        summary: "Create a booking itinerary from a price-check book token (idempotent on same token + affiliate_reference_id)",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v3/itineraries/{itinerary_id}",
        summary: "Retrieve a booked itinerary using its retrieval token",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "DELETE",
        path: "/v3/itineraries/{itinerary_id}",
        summary: "Cancel all active rooms on an itinerary",
        authRequired: true,
        responses: [204, 400, 401, 404, 409, 429, 500, 504],
      },
      {
        method: "DELETE",
        path: "/v3/itineraries/{itinerary_id}/rooms/{confirmation_id}",
        summary: "Cancel an individual room on a multi-room itinerary",
        authRequired: true,
        responses: [204, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "property_id=99001", behavior: "price_changed (+12%) on Price Check" },
      { trigger: "property_id=99002", behavior: "sold_out on Price Check" },
      { trigger: "property_id=99003", behavior: "429 Too Many Requests with Retry-After" },
      { trigger: "property_id=99004", behavior: "504 Gateway Timeout (3500ms default delay)" },
      { trigger: "property_id=99005", behavior: "200 OK with empty availability []" },
      { trigger: "email=decline@mock.travelkit.dev or card ending 0002", behavior: "402 payment_failed on book" },
    ],
    coverageAndLimitations: [
      "Covers core Rapid v3 Geography, Content, Shopping, Price Check, Booking, Retrieve, and Room/Itinerary Cancel flows.",
      "Also mounted at root /v3/* paths so HATEOAS links resolved via new URL(href, BASE_URL) work out of the box.",
      "Rate-level and unverified property amenities use tk_synthetic_* IDs alongside verified Rapid IDs (8, 9, 115).",
      "Replaying POST /v3/itineraries with the identical token and affiliate_reference_id returns HTTP 201 with original links.",
      "Passing X-TravelKit-Seed deterministically derives availability, price_check, book, and retrieve tokens.",
    ],
  },
  {
    id: "duffel",
    name: "Duffel Air API",
    vertical: "flights",
    tier: "contract-shaped",
    providerVersion: "v2",
    apiSlug: API_PAGE_SLUGS.duffel,
    authScheme: "Bearer Token + Duffel-Version",
    demoAuthHint: `Authorization: Bearer ${DUFFEL_DEMO_TOKEN} + Duffel-Version: v2`,
    requiredHeaders: ["Authorization", "Duffel-Version"],
    demoCredentials: {
      token: DUFFEL_DEMO_TOKEN,
      duffelVersion: "v2",
    },
    openApiSecurity: [{ DuffelBearer: [], DuffelVersion: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/air/offer_requests",
        summary: "Create a flight offer request with IANA timezone-accurate schedules and priced offers",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 413, 422, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/air/offers/{id}",
        summary: "Retrieve a priced offer by ID within the current session",
        authRequired: true,
        responses: [200, 400, 401, 404, 410, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/air/orders",
        summary: "Book an instant or hold flight order from a selected offer (supports Idempotency-Key)",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 409, 413, 422, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/air/orders/{id}",
        summary: "Retrieve a booked flight order including e-ticket documents and PNR",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/air/order_cancellations",
        summary: "Quote an order cancellation and compute refundable amount",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 404, 409, 413, 422, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/air/order_cancellations/{id}/actions/confirm",
        summary: "Confirm a pending order cancellation quote",
        authRequired: true,
        responses: [200, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "destination=RL1", behavior: "429 rate_limit_exceeded" },
      { trigger: "destination=TO1", behavior: "504 airline_timeout (3500ms default delay)" },
      { trigger: "destination=EM1", behavior: "201 Created with offers: []" },
      { trigger: "destination=PC1", behavior: "422 offer_price_changed on order creation" },
      { trigger: "destination=SO1", behavior: "422 offer_no_longer_available on order creation" },
      { trigger: "passenger email=decline@mock.travelkit.dev", behavior: "402 insufficient_balance" },
    ],
    coverageAndLimitations: [
      "Covers Duffel Air v2 Offer Requests, Offers, Orders (instant & hold), and two-step Order Cancellations.",
      "Segment departing_at/arriving_at timestamps use real IANA timezone DST math so UTC arrival minus UTC departure matches ISO 8601 duration.",
      "Rejects unknown IATA airport codes (e.g. QQQ) with 422 invalid_iata_code while recognizing 150+ real airports plus magic destination codes.",
      "Seat maps, paid ancillaries, and order change requests are not simulated.",
    ],
  },
  {
    id: "hotelbeds",
    name: "Hotelbeds Hotel API",
    vertical: "bedbank",
    tier: "contract-shaped",
    providerVersion: "1.0",
    apiSlug: API_PAGE_SLUGS.hotelbeds,
    authScheme: "Api-key + SHA-256 X-Signature",
    demoAuthHint: `Api-key: ${HOTELBEDS_DEMO_API_KEY} + X-Signature: SHA256(apiKey+secret+unixSec) (secret: ${HOTELBEDS_DEMO_SECRET})`,
    requiredHeaders: ["Api-key", "X-Signature"],
    demoCredentials: {
      apiKey: HOTELBEDS_DEMO_API_KEY,
      secret: HOTELBEDS_DEMO_SECRET,
    },
    openApiSecurity: [{ HotelbedsApiKey: [], HotelbedsSignature: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/hotel-api/1.0/hotels",
        summary: "Search bedbank hotel availability returning BOOKABLE and RECHECK rateKeys",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/hotel-api/1.0/checkrates",
        summary: "Revalidate a RECHECK rateKey into a confirmed BOOKABLE rateKey",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/hotel-api/1.0/bookings",
        summary: "Confirm a bedbank booking from a BOOKABLE rateKey (idempotent on clientReference)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 402, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/hotel-api/1.0/bookings/{reference}",
        summary: "Retrieve booking status and details by Hotelbeds reference",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "DELETE",
        path: "/hotel-api/1.0/bookings/{reference}",
        summary: "Cancel a booking (requires ?cancellationFlag=CANCELLATION)",
        authRequired: true,
        responses: [200, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "hotel code 99001", behavior: "+12% price update on POST /checkrates" },
      { trigger: "hotel code 99002", behavior: "409 PRODUCT_NOT_AVAILABLE on POST /checkrates" },
      { trigger: "hotel code 99003", behavior: "429 QUOTA_EXCEEDED on availability" },
      { trigger: "hotel code 99004", behavior: "504 TIMEOUT (3500ms default delay)" },
      { trigger: "hotel code 99005", behavior: "200 OK with empty hotels list" },
      { trigger: "holder.surname=DECLINE", behavior: "402 PAYMENT_ERROR on booking" },
    ],
    coverageAndLimitations: [
      "Enforces ±60s UTC SHA-256 X-Signature window and RECHECK -> /checkrates -> /bookings state transitions.",
      "Hotel Content API static catalog endpoints and booking modification (PUT) are not simulated.",
    ],
  },
  {
    id: "booking-com",
    name: "Booking.com Demand API",
    vertical: "lodging-demand",
    tier: "contract-shaped",
    providerVersion: "v3.3 / v3.1",
    apiSlug: API_PAGE_SLUGS["booking-com"],
    authScheme: "Bearer Token + X-Affiliate-Id",
    demoAuthHint: `Authorization: Bearer ${BOOKING_DEMO_TOKEN} + X-Affiliate-Id: ${BOOKING_DEMO_AFFILIATE_ID}`,
    requiredHeaders: ["Authorization", "X-Affiliate-Id"],
    demoCredentials: {
      token: BOOKING_DEMO_TOKEN,
      affiliateId: BOOKING_DEMO_AFFILIATE_ID,
    },
    openApiSecurity: [{ BookingBearer: [], BookingAffiliateId: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/3.3/accommodations/search",
        summary: "Search accommodations (v3.3 primary; validates optional booker.{country,platform} and guests.number_of_rooms; also mounted at /demand/v3.3/*)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.3/accommodations/availability",
        summary: "Check single-accommodation product availability (v3.3 primary)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.3/orders/preview",
        summary: "Preview a selected accommodation product and obtain an order_token (v3.3 primary)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.3/orders/create",
        summary: "Create an accommodation order from order_token (v3.3 primary)",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.3/orders/details",
        summary: "Retrieve order status and booking details (v3.3 primary)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 404, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.3/orders/cancel",
        summary: "Cancel a booked accommodation order (v3.3 primary)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 404, 409, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.1/accommodations/search",
        summary: "Search accommodations (v3.1 legacy compatible alias; also mounted at /demand/v3.1/*)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.1/accommodations/availability",
        summary: "Check single-accommodation product availability (v3.1 legacy compatible alias)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.1/orders/preview",
        summary: "Preview a selected accommodation product and obtain an order_token (v3.1 legacy compatible alias)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.1/orders/create",
        summary: "Create an accommodation order from order_token (v3.1 legacy compatible alias)",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.1/orders/details",
        summary: "Retrieve order status and booking details (v3.1 legacy compatible alias)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 404, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/3.1/orders/cancel",
        summary: "Cancel a booked accommodation order (v3.1 legacy compatible alias)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 404, 409, 413, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "accommodation=99001", behavior: "price_changed: true (+12%) on /orders/preview" },
      { trigger: "accommodation=99002", behavior: "409 sold_out on /orders/preview" },
      { trigger: "accommodation=99003", behavior: "429 rate_limit_exceeded on search/availability" },
      { trigger: "accommodation=99005", behavior: "200 OK with empty data: []" },
      { trigger: "booker.email=decline@mock.travelkit.dev", behavior: "402 payment_failed on /orders/create" },
    ],
    coverageAndLimitations: [
      "Supports v3.3 primary (/3.3/* and /demand/v3.3/*) alongside v3.1 legacy compatible routes (/3.1/* and /demand/v3.1/*).",
      "Validates optional booker.{country,platform} and guests.{number_of_adults,number_of_rooms} and scales pricing by room count.",
      "Static accommodation details/reviews bulk endpoints and payment-card vaulting are not simulated.",
    ],
  },
  {
    id: "getyourguide",
    name: "GetYourGuide Partner API",
    vertical: "activities",
    tier: "contract-shaped",
    providerVersion: "v1",
    apiSlug: API_PAGE_SLUGS.getyourguide,
    authScheme: "X-Access-Token Header",
    demoAuthHint: `X-Access-Token: ${GYG_DEMO_TOKEN}`,
    requiredHeaders: ["X-Access-Token"],
    demoCredentials: {
      accessToken: GYG_DEMO_TOKEN,
    },
    openApiSecurity: [{ GetYourGuideToken: [] }],
    endpoints: [
      {
        method: "GET",
        path: "/1/tours",
        summary: "Search synthetic tours and activities with optional ?q= keyword filter",
        authRequired: true,
        responses: [200, 401, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/1/tours/{tour_id}/availability",
        summary: "Fetch available start times and vacancy counts for a tour date (alias: /availabilities)",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/1/carts",
        summary: "Hold a tour time slot in a temporary shopping cart",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 409, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/1/bookings",
        summary: "Confirm a held cart into a booking with synthetic voucher code",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/1/bookings/{booking_id}",
        summary: "Retrieve a confirmed or cancelled activity booking",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "DELETE",
        path: "/1/bookings/{booking_id}",
        summary: "Cancel a confirmed activity booking",
        authRequired: true,
        responses: [200, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "tour_id=99001", behavior: "price_changed: true (+12%) on POST /1/carts" },
      { trigger: "tour_id=99002", behavior: "409 NO_AVAILABILITY on POST /1/carts" },
      { trigger: "tour_id=99003", behavior: "429 RATE_LIMIT_EXCEEDED on availability" },
      { trigger: "tour_id=99005", behavior: "200 OK with empty availabilities: []" },
      { trigger: "traveler.email=decline@mock.travelkit.dev", behavior: "402 PAYMENT_FAILED on booking" },
    ],
    coverageAndLimitations: [
      "Non-tk_* tokens return HTTP 401 UNAUTHORIZED with X-TravelKit-Auth-Hint: non-demo-token-blocked.",
      "Covers tour discovery, slot availability, cart hold, booking confirmation, retrieval, and cancellation.",
    ],
  },
  {
    id: "apaleo",
    name: "Apaleo PMS API",
    vertical: "pms",
    tier: "contract-shaped",
    providerVersion: "v1",
    apiSlug: API_PAGE_SLUGS.apaleo,
    authScheme: "OAuth2 client_credentials (Bearer)",
    demoAuthHint: `POST /apaleo/connect/token (client_id=${APALEO_DEMO_CLIENT_ID}, client_secret=${APALEO_DEMO_CLIENT_SECRET}) -> Authorization: Bearer <access_token>`,
    requiredHeaders: ["Authorization (Bearer token from /connect/token)"],
    demoCredentials: {
      clientId: APALEO_DEMO_CLIENT_ID,
      clientSecret: APALEO_DEMO_CLIENT_SECRET,
      tokenEndpoint: "/apaleo/connect/token",
    },
    openApiSecurity: [{ ApaleoBearer: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/connect/token",
        summary: "Mint a stateless signed OAuth2 Bearer access token (client_credentials; live uses identity.apaleo.com)",
        authRequired: false,
        hasJsonBody: false,
        responses: [200, 400, 401, 413, 429],
      },
      {
        method: "GET",
        path: "/booking/v1/offers",
        summary: "Query PMS room offers for a propertyId, arrival, departure, and adults count",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/booking/v1/bookings",
        summary: "Create a PMS booking and reservation with automatic folio creation (supports Idempotency-Key)",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 413, 422, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/booking/v1/reservations/{id}",
        summary: "Retrieve a PMS reservation by ID",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/finance/v1/folios/{id}",
        summary: "Retrieve a guest folio showing charges and Open/Closed balance state",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "PUT",
        path: "/booking/v1/reservation-actions/{id}/cancel",
        summary: "Cancel a reservation and close its associated folio",
        authRequired: true,
        responses: [204, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "propertyId=TKRL", behavior: "429 Too Many Requests on offers" },
      { trigger: "propertyId=TKEM", behavior: "200 OK with empty offers: []" },
      { trigger: "propertyId=TKPC", behavior: "+12% adjusted offer total" },
      { trigger: "ratePlanId prefix TKSO", behavior: "422 Sold Out on booking" },
      {
        trigger: "propertyId=TKCF (book the returned rate plan for at least two nights)",
        behavior: "Cancellation reverses the room charge and retains one night as a fee on the closed folio.",
      },
      { trigger: "booker.email=decline@mock.travelkit.dev", behavior: "402 Payment Failed" },
    ],
    coverageAndLimitations: [
      "Mounts /connect/token on the same host for sandbox convenience (live Apaleo uses identity.apaleo.com).",
      "Covers offers, booking creation, reservation lookup, folio inspection, and cancellation actions.",
    ],
  },
  {
    id: "airwallex",
    name: "Airwallex Issuing API",
    vertical: "payments-vcc",
    tier: "contract-shaped",
    providerVersion: "v1",
    apiSlug: API_PAGE_SLUGS.airwallex,
    authScheme: "API Key Login -> Bearer Token",
    demoAuthHint: `POST /airwallex/api/v1/authentication/login (x-client-id: ${AIRWALLEX_DEMO_CLIENT_ID}, x-api-key: ${AIRWALLEX_DEMO_API_KEY}) -> Authorization: Bearer <token>`,
    requiredHeaders: ["Authorization (Bearer token from /api/v1/authentication/login)"],
    demoCredentials: {
      clientId: AIRWALLEX_DEMO_CLIENT_ID,
      apiKey: AIRWALLEX_DEMO_API_KEY,
      loginEndpoint: "/airwallex/api/v1/authentication/login",
    },
    openApiSecurity: [{ AirwallexBearer: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/api/v1/authentication/login",
        summary: "Authenticate with x-client-id and x-api-key to obtain a Bearer token",
        authRequired: false,
        responses: [201, 400, 401, 429],
      },
      {
        method: "POST",
        path: "/api/v1/issuing/cards/create",
        summary: "Issue a synthetic SINGLE_USE or MULTI_USE Travel Virtual Card (static documentation test PANs only)",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/api/v1/simulation/issuing/create",
        summary: "Simulate a merchant authorization enforcing currency lock, remaining limit, and single-use auto-close (alias: /api/v1/issuing/authorizations/simulate)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 402, 404, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/api/v1/issuing/cards/{card_id}",
        summary: "Retrieve a virtual card including remaining limit and up to 50 recent transactions",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/api/v1/issuing/cards/{card_id}/update",
        summary: "Transition virtual card status between ACTIVE, INACTIVE, and CLOSED",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 404, 413, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "disallowed currency on simulate", behavior: "402 DECLINED (CURRENCY_NOT_ALLOWED)" },
      { trigger: "amount > remaining limit", behavior: "402 DECLINED (LIMIT_EXCEEDED)" },
      { trigger: "second charge on SINGLE_USE card", behavior: "402 DECLINED (CARD_CLOSED)" },
      { trigger: "X-TravelKit-Scenario: payment-failed", behavior: "402 DECLINED (SCENARIO_DECLINED)" },
    ],
    coverageAndLimitations: [
      "Emits only static universally recognized documentation test PANs (4242424242424242, 4111111111111111) and CVV 000.",
      "Supports ISO 4217 0/2/3 minor-unit currencies (e.g. JPY, EUR, KWD) and caps stored transactions at 50 per card.",
    ],
  },
  {
    id: "rail-europe",
    name: "Rail Europe ERA API",
    vertical: "rail",
    tier: "contract-shaped",
    providerVersion: "era-v1",
    apiSlug: API_PAGE_SLUGS["rail-europe"],
    authScheme: "OAuth2 client_credentials + X-Point-Of-Sale",
    demoAuthHint: `POST /rail-europe/oauth20/token (client_id=${ERA_DEMO_CLIENT_ID}, client_secret=${ERA_DEMO_CLIENT_SECRET}) -> Authorization: Bearer <token> + X-Point-Of-Sale: ${ERA_DEMO_POS}`,
    requiredHeaders: ["Authorization", "X-Point-Of-Sale"],
    demoCredentials: {
      clientId: ERA_DEMO_CLIENT_ID,
      clientSecret: ERA_DEMO_CLIENT_SECRET,
      pointOfSale: ERA_DEMO_POS,
      tokenEndpoint: "/rail-europe/oauth20/token",
    },
    openApiSecurity: [{ RailEuropeBearer: [], RailEuropePos: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/oauth20/token",
        summary: "Mint a signed OAuth2 Bearer token (alias: /oauth2/token; live uses auth.era.raileurope.com)",
        authRequired: false,
        responses: [200, 400, 401, 413, 429],
      },
      {
        method: "POST",
        path: "/offers/point-to-point/searches",
        summary: "Search point-to-point rail offers using UIC station codes or FR:paris / GB:london aliases",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/bookings",
        summary: "Prebook a rail offer by offerLocation",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/bookings/{id}",
        summary: "Retrieve a rail booking and ticket details",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/bookings/{id}/checkout/confirm",
        summary: "Confirm and invoice a PREBOOKED rail booking with coach/seat tickets",
        authRequired: true,
        responses: [200, 400, 401, 402, 404, 409, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/bookings/{id}/refunds",
        summary: "Refund a rail booking",
        authRequired: true,
        responses: [201, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "destination.code=99001", behavior: "priceChanged: true (+12%) on prebook" },
      { trigger: "destination.code=99002", behavior: "409 seats_unavailable on prebook" },
      { trigger: "destination.code=99003", behavior: "429 rate_limit_exceeded on search" },
      { trigger: "destination.code=99005", behavior: "200 OK with empty offers: []" },
    ],
    coverageAndLimitations: [
      "Validates Authorization (401) before X-Point-Of-Sale (400) so unauthenticated requests always receive 401.",
      "Covers point-to-point search, prebook, checkout confirmation, retrieval, and full refund flows.",
    ],
  },
  {
    id: "avis-budget",
    name: "Avis Budget Group Cars API",
    vertical: "car-rental",
    tier: "contract-shaped",
    providerVersion: "v2",
    apiSlug: API_PAGE_SLUGS["avis-budget"],
    authScheme: "OAuth2 client_credentials + client_id",
    demoAuthHint: `POST /avis-budget/oauth/token/v2 (client_id=${ABG_DEMO_CLIENT_ID}, client_secret=${ABG_DEMO_CLIENT_SECRET}) -> Authorization: Bearer <token> + client_id: ${ABG_DEMO_CLIENT_ID}`,
    requiredHeaders: ["Authorization", "client_id"],
    demoCredentials: {
      clientId: ABG_DEMO_CLIENT_ID,
      clientSecret: ABG_DEMO_CLIENT_SECRET,
      tokenEndpoint: "/avis-budget/oauth/token/v2",
    },
    openApiSecurity: [{ AvisBudgetBearer: [], AvisBudgetClientId: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/oauth/token/v2",
        summary: "Mint a signed OAuth2 Bearer token bound to client_id",
        authRequired: false,
        responses: [200, 400, 401, 413, 429],
      },
      {
        method: "GET",
        path: "/cars/locations/v2/keyword",
        summary: "Search airport car-rental branch locations by keyword, brand, and country_code",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/cars/catalog/v2/vehicles",
        summary: "Search ACRISS vehicle classes with pay_now/pay_later totals and one-way fees",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/cars/reservation/v2",
        summary: "Create a car rental reservation from a search rate_code",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 409, 410, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/cars/reservation/v2/{confirmation_number}",
        summary: "Retrieve a car rental reservation by confirmation number",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "DELETE",
        path: "/cars/reservation/v2/{confirmation_number}",
        summary: "Cancel an active car rental reservation",
        authRequired: true,
        responses: [200, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "pickup_location=LIMIT", behavior: "429 RATE_LIMIT_EXCEEDED on vehicle search" },
      { trigger: "pickup_location=EMPTY", behavior: "200 OK with empty vehicles: []" },
      { trigger: "pickup_location=SOLDOUT", behavior: "409 VEHICLE_UNAVAILABLE on booking" },
      { trigger: "pickup_location=RATECHG", behavior: "409 RATE_CHANGED (+15%) on booking" },
      { trigger: "driver.email=decline@mock.travelkit.dev", behavior: "402 PAYMENT_DECLINED on booking" },
    ],
    coverageAndLimitations: [
      "Supports Avis, Budget, and Payless brands with standard ACRISS vehicle class codes.",
      "Covers OAuth2 token minting, keyword location search, vehicle quotes, reservation create, retrieve, and cancel.",
    ],
  },
  {
    id: "amadeus-self-service",
    name: "Amadeus Self-Service Compatibility Mock",
    vertical: "flights",
    tier: "contract-shaped",
    providerVersion: "v2",
    apiSlug: API_PAGE_SLUGS["amadeus-self-service"],
    authScheme: "OAuth2 client_credentials",
    demoAuthHint: `POST /amadeus-self-service/v1/security/oauth2/token (client_id=${AMADEUS_DEMO_CLIENT_ID}, client_secret=${AMADEUS_DEMO_CLIENT_SECRET}) -> Authorization: Bearer <token>`,
    requiredHeaders: ["Authorization"],
    demoCredentials: {
      clientId: AMADEUS_DEMO_CLIENT_ID,
      clientSecret: AMADEUS_DEMO_CLIENT_SECRET,
      tokenEndpoint: "/amadeus-self-service/v1/security/oauth2/token",
    },
    openApiSecurity: [{ AmadeusBearer: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/v1/security/oauth2/token",
        summary: "Mint a signed OAuth2 Bearer token matching the retired Amadeus Self-Service token shape",
        authRequired: false,
        responses: [200, 400, 401, 413, 429],
      },
      {
        method: "GET",
        path: "/v2/shopping/flight-offers",
        summary: "Search synthetic Amadeus v2 flight offers by originLocationCode, destinationLocationCode and departureDate",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/v1/shopping/flight-offers/pricing",
        summary: "Reprice selected flight offers (supports +12% price-changed and sold-out fixtures)",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/v1/booking/flight-orders",
        summary: "Create a synthetic stateful flight order and PNR reference with Idempotency-Key support",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v1/booking/flight-orders/{id}",
        summary: "Retrieve a stored synthetic flight order by ID",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "DELETE",
        path: "/v1/booking/flight-orders/{id}",
        summary: "Cancel a stored synthetic flight order",
        authRequired: true,
        responses: [204, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "destinationLocationCode=PC1", behavior: "+12% PRICE DISCREPANCY warning on /v1/shopping/flight-offers/pricing" },
      { trigger: "destinationLocationCode=SO1", behavior: "400 NO FARE APPLICABLE / SEGMENT SELL FAILURE" },
      { trigger: "destinationLocationCode=EM1", behavior: "200 OK with empty data: []" },
      { trigger: "destinationLocationCode=RL1", behavior: "429 RATE LIMIT EXCEEDED" },
      { trigger: "travelers[0].contact.emailAddress=decline@mock.travelkit.dev", behavior: "402 PAYMENT FAILED on order creation" },
    ],
    coverageAndLimitations: [
      "Independent synthetic compatibility shim for the retired July 2026 Amadeus Self-Service API — not affiliated with Amadeus IT Group.",
      "Covers OAuth2 token minting, Flight Offers Search v2, Flight Offers Price v1, and Flight Create/Get/Delete Orders v1.",
    ],
  },
  {
    id: "octo",
    name: "OCTO Open Connectivity Standard",
    vertical: "activities",
    tier: "contract-shaped",
    providerVersion: "core-v1",
    apiSlug: API_PAGE_SLUGS.octo,
    authScheme: "Bearer Token + Octo-Capabilities",
    demoAuthHint: `Authorization: Bearer ${OCTO_DEMO_TOKEN} (optional header: Octo-Capabilities: octo/pricing)`,
    requiredHeaders: ["Authorization"],
    demoCredentials: {
      token: OCTO_DEMO_TOKEN,
      capabilities: "octo/pricing",
    },
    openApiSecurity: [{ OctoBearer: [] }],
    endpoints: [
      {
        method: "GET",
        path: "/capabilities",
        summary: "List supported OCTO capabilities (octo/pricing, octo/content)",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/products",
        summary: "List synthetic OCTO tour and activity products with options, units and pricingFrom",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/availability",
        summary: "Check real-time departure time slots, vacancies and unit pricing",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/bookings",
        summary: "Create a temporary ON_HOLD OCTO booking reservation",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/bookings/{uuid}/confirm",
        summary: "Confirm an ON_HOLD booking and issue digital QR voucher",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 402, 404, 409, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/bookings/{uuid}",
        summary: "Retrieve an OCTO booking by uuid",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/bookings/{uuid}/cancel",
        summary: "Cancel an OCTO booking by uuid",
        authRequired: true,
        responses: [200, 400, 401, 404, 409, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "productId=prod_tk_pricechange", behavior: "+12% pricing delta on availability and booking hold" },
      { trigger: "productId=prod_tk_soldout", behavior: "SOLD_OUT availability and 400 AVAILABILITY_NOT_AVAILABLE on hold" },
      { trigger: "productId=prod_tk_empty", behavior: "200 OK with empty availability []" },
      { trigger: "contact.emailAddress=decline@mock.travelkit.dev", behavior: "402 PAYMENT_FAILED on confirm" },
    ],
    coverageAndLimitations: [
      "Implements OCTO Core v1 + octo/pricing capability header for tours and activities connectivity.",
      "Covers capabilities, products, availability, ON_HOLD booking, confirm with QR voucher, retrieve and cancel.",
    ],
  },
  {
    id: "ratehawk",
    name: "RateHawk / ETG B2B Hotel API v3",
    vertical: "lodging",
    tier: "contract-shaped",
    providerVersion: "v3",
    apiSlug: API_PAGE_SLUGS.ratehawk,
    authScheme: "HTTP Basic (KEY_ID:API_KEY)",
    demoAuthHint: `Authorization: Basic base64(${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY})`,
    requiredHeaders: ["Authorization"],
    demoCredentials: {
      keyId: RATEHAWK_DEMO_KEY_ID,
      apiKey: RATEHAWK_DEMO_API_KEY,
    },
    openApiSecurity: [{ RateHawkBasic: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/search/serp/region",
        summary: "Search synthetic B2B hotel rates inside a region_id",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/search/hp",
        summary: "Retrieve hotelpage room rates and book_hash values for a hotel id",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/hotel/prebook",
        summary: "Re-check live availability and final price for a book_hash",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 422, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/hotel/order/booking/form",
        summary: "Initialize a stateful ETG booking order form by partner_order_id",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/hotel/order/booking/finish",
        summary: "Finalize an ETG hotel booking with guest names and payment type",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 402, 404, 413, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/hotel/order/cancel",
        summary: "Cancel a confirmed ETG booking order by partner_order_id",
        authRequired: true,
        hasJsonBody: true,
        responses: [200, 400, 401, 404, 409, 413, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "hash includes 'price_changed'", behavior: "changes.price_changed: true (+12%) on /hotel/prebook" },
      { trigger: "hash includes 'sold_out'", behavior: "422 no_available_rates on /hotel/prebook" },
      { trigger: "region_id=99004", behavior: "200 OK with empty hotels: []" },
      { trigger: "region_id=99005", behavior: "429 endpoint_exceeded_limit" },
      { trigger: "user.email=decline@mock.travelkit.dev", behavior: "402 insufficient_b2b_balance on finish" },
    ],
    coverageAndLimitations: [
      "Independent synthetic simulation of Emerging Travel Group / RateHawk B2B API v3 (HTTP Basic auth).",
      "Covers SERP region search, hotelpage, prebook, booking form, finish and order cancellation.",
    ],
  },
  {
    id: "airalo",
    name: "Airalo Partner eSIM API v2",
    vertical: "esim",
    tier: "contract-shaped",
    providerVersion: "v2",
    apiSlug: API_PAGE_SLUGS.airalo,
    authScheme: "OAuth2 client_credentials",
    demoAuthHint: `POST /airalo/v2/token (client_id=${AIRALO_DEMO_CLIENT_ID}, client_secret=${AIRALO_DEMO_CLIENT_SECRET}) -> Authorization: Bearer <token>`,
    requiredHeaders: ["Authorization"],
    demoCredentials: {
      clientId: AIRALO_DEMO_CLIENT_ID,
      clientSecret: AIRALO_DEMO_CLIENT_SECRET,
      tokenEndpoint: "/airalo/v2/token",
    },
    openApiSecurity: [{ AiraloBearer: [] }],
    endpoints: [
      {
        method: "POST",
        path: "/v2/token",
        summary: "Mint a signed OAuth2 Bearer access token for partner eSIM endpoints",
        authRequired: false,
        responses: [200, 400, 401, 413, 429],
      },
      {
        method: "GET",
        path: "/v2/packages",
        summary: "List local, regional and global travel eSIM data packages with filter[country] and filter[type]",
        authRequired: true,
        responses: [200, 400, 401, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/v2/orders",
        summary: "Provision one or more synthetic travel eSIM ICCIDs and LPA QR payloads",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 402, 413, 422, 429, 500, 504],
      },
      {
        method: "POST",
        path: "/v2/orders/topups",
        summary: "Add a synthetic top-up data bundle to an existing provisioned ICCID",
        authRequired: true,
        hasJsonBody: true,
        responses: [201, 400, 401, 404, 413, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v2/sims/{iccid}/instructions",
        summary: "Retrieve iOS and Android QR and manual SM-DP+ installation instructions for a provisioned ICCID",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
      {
        method: "GET",
        path: "/v2/sims/{iccid}/usage",
        summary: "Check remaining and total MB data balance for a provisioned ICCID",
        authRequired: true,
        responses: [200, 400, 401, 404, 429, 500, 504],
      },
    ],
    magicFixtures: [
      { trigger: "filter[country]=ZZ", behavior: "200 OK with empty packages data: []" },
      { trigger: "filter[country]=RL", behavior: "429 rate limit on packages search" },
      { trigger: "package_id=pkg_tk_soldout", behavior: "422 out of stock on order creation" },
      { trigger: "X-TravelKit-Scenario: payment-failed", behavior: "402 partner credit balance declined on order creation" },
    ],
    coverageAndLimitations: [
      "Independent synthetic simulation of Airalo Partner API v2 — generates demo 89010000* ICCIDs and mock.smdp.travelkit.dev LPA payloads.",
      "Covers OAuth2 token minting, package catalog filtering, instant eSIM provisioning, install instructions, usage polling and top-ups.",
    ],
  },
];

const PROVIDER_SPEC_MAP: ReadonlyMap<MockProviderId, ProviderDiscoverySpec> = new Map(
  PROVIDER_DISCOVERY_SPECS.map((spec) => [spec.id, spec]),
);

export function isMockProviderId(value: string): value is MockProviderId {
  return PROVIDER_SPEC_MAP.has(value as MockProviderId);
}

export function getProviderDiscoverySpec(providerId: MockProviderId): ProviderDiscoverySpec {
  return PROVIDER_SPEC_MAP.get(providerId)!;
}

export function buildProviderCatalogIndex(baseOrigin = "https://mock.travelkit.dev") {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");
  return {
    service: "TravelKit Mock Platform",
    domain: "mock.travelkit.dev",
    docs: "https://travelkit.dev/mock",
    openapiUrl: `${cleanOrigin}/openapi.json`,
    session: {
      header: "X-TravelKit-Session",
      ttlSeconds: 1800,
      isolation: "per-session",
    },
    rateLimits: {
      perSessionPerMinute: 120,
      perIpPerMinute: 300,
      maxSessionsPerIpPerMinute: 20,
    },
    controlHeaders: [...CONTROL_HEADERS],
    validScenarios: [...KNOWN_SCENARIOS],
    webhooks: {
      events: `${cleanOrigin}/_webhooks/events`,
      preview: `${cleanOrigin}/_webhooks/preview`,
    },
    notice:
      "All responses are synthetic mock data for travel API integration and CI/CD testing. Never send real provider credentials.",
    disclaimer:
      "Independent, unofficial contract-shaped developer sandboxes built by TravelKit (Bobin Technology) — not affiliated with, sponsored by, or endorsed by Expedia Group, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, or Avis Budget Group.",
    providers: PROVIDER_DISCOVERY_SPECS.map((spec) => ({
      id: spec.id,
      name: spec.name,
      vertical: spec.vertical,
      tier: spec.tier,
      providerVersion: spec.providerVersion,
      baseUrl: `${cleanOrigin}/${spec.id}`,
      docsUrl: `https://travelkit.dev/apis/${spec.apiSlug}`,
      playgroundUrl: `https://travelkit.dev/mock?provider=${spec.id}`,
      endpointsUrl: `${cleanOrigin}/${spec.id}/_endpoints`,
      authScheme: spec.authScheme,
      demoAuthHint: spec.demoAuthHint,
      supportedOperations: spec.endpoints.map((ep) => `${ep.method} ${ep.path}`),
    })),
  };
}

export function buildProviderEndpointsDoc(
  providerId: MockProviderId,
  baseOrigin = "https://mock.travelkit.dev",
) {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");
  const spec = getProviderDiscoverySpec(providerId);
  return {
    provider: spec.id,
    name: spec.name,
    vertical: spec.vertical,
    tier: spec.tier,
    providerVersion: spec.providerVersion,
    baseUrl: `${cleanOrigin}/${spec.id}`,
    docsUrl: `https://travelkit.dev/apis/${spec.apiSlug}`,
    playgroundUrl: `https://travelkit.dev/mock?provider=${spec.id}`,
    openapiUrl: `${cleanOrigin}/openapi.json`,
    auth: {
      scheme: spec.authScheme,
      requiredHeaders: [...spec.requiredHeaders],
      demoHint: spec.demoAuthHint,
      demoCredentials: { ...spec.demoCredentials },
      permissiveModeHeader: "X-TravelKit-Auth-Mode: permissive",
      safetyNote:
        "Strict auth mode refuses non-demo credentials by design. Never send real live or sandbox provider credentials.",
    },
    endpoints: spec.endpoints.map((ep) => ({
      method: ep.method,
      path: ep.path,
      fullPath: `/${spec.id}${ep.path}`,
      summary: ep.summary,
      authRequired: ep.authRequired,
      responses: [...ep.responses],
    })),
    controlHeaders: { ...CONTROL_HEADER_DOCS },
    validScenarios: [...KNOWN_SCENARIOS],
    magicFixtures: spec.magicFixtures.map((f) => ({ ...f })),
    coverageAndLimitations: [...spec.coverageAndLimitations],
  };
}

const STATUS_DESCRIPTIONS: Readonly<Record<number, string>> = {
  200: "OK — synthetic response",
  201: "Created — synthetic resource created",
  204: "No Content — action completed",
  400: "Bad Request — validation error, malformed input, or invalid X-TravelKit-Scenario",
  401: "Unauthorized — missing, malformed, or expired authentication credentials",
  402: "Payment Required — simulated payment failure or card decline",
  404: "Not Found — resource not found in the active session",
  405: "Method Not Allowed — unsupported HTTP method for this route (see Allow header)",
  409: "Conflict — duplicate reference, token already consumed, sold out, or already cancelled",
  410: "Gone — quote, offer, cart, or booking token expired",
  413: "Payload Too Large — request body or stored object exceeded sandbox size limits",
  422: "Unprocessable Entity — domain validation error or fare/availability state error",
  429: "Too Many Requests — mock quota or simulated rate limit exceeded",
  500: "Internal Server Error — simulated upstream 500 error",
  504: "Gateway Timeout — simulated upstream timeout (3500ms default delay)",
};

function extractPathParams(pathTemplate: string): string[] {
  const out: string[] = [];
  const re = /\{([^}]+)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(pathTemplate)) !== null) {
    out.push(match[1]!);
  }
  return out;
}

function schemaRef(name: string) {
  return { $ref: `#/components/schemas/${name}` };
}

function errorResponseObj(code: number) {
  return {
    description: STATUS_DESCRIPTIONS[code] ?? `HTTP ${code}`,
    content: {
      "application/json": {
        schema: schemaRef("ErrorResponse"),
      },
    },
  };
}

export function buildOpenApiDocument(baseOrigin = "https://mock.travelkit.dev") {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");

  const paths: Record<string, Record<string, unknown>> = {
    "/": {
      get: {
        tags: ["Platform Discovery"],
        operationId: "getPlatformIndex",
        summary: "Retrieve HTML landing page (Accept: text/html) or JSON provider catalog index",
        responses: {
          "200": {
            description: "JSON discovery index or HTML landing page",
            content: {
              "application/json": { schema: schemaRef("PlatformIndex") },
              "text/html": {
                schema: {
                  type: "string",
                  description: "Interactive HTML landing page for mock.travelkit.dev",
                },
              },
            },
          },
          "405": errorResponseObj(405),
        },
      },
    },
    "/index.json": {
      get: {
        tags: ["Platform Discovery"],
        operationId: "getCatalogIndexJson",
        summary: "Retrieve machine-readable provider catalog manifest, rate limits, and control headers",
        responses: {
          "200": {
            description: "Provider catalog index JSON",
            content: { "application/json": { schema: schemaRef("PlatformIndex") } },
          },
          "405": errorResponseObj(405),
        },
      },
    },
    "/openapi.json": {
      get: {
        tags: ["Platform Discovery"],
        operationId: "getOpenApiDocument",
        summary: `Retrieve this OpenAPI 3.1.0 specification for all ${ALL_PROVIDER_IDS.length} mock providers`,
        responses: {
          "200": {
            description: "OpenAPI 3.1.0 JSON document",
            content: { "application/json": { schema: schemaRef("OpenApiDocument") } },
          },
          "405": errorResponseObj(405),
        },
      },
    },
    "/health": {
      get: {
        tags: ["Platform Discovery"],
        operationId: "getHealth",
        summary: "Health check returning active providers and UTC timestamp",
        responses: {
          "200": {
            description: "Service healthy",
            content: { "application/json": { schema: schemaRef("HealthStatus") } },
          },
          "405": errorResponseObj(405),
        },
      },
    },
    "/_webhooks/events": {
      get: {
        tags: ["Webhooks"],
        operationId: "listWebhookEvents",
        summary: "List supported signed webhook event specs across 6 travel providers",
        responses: {
          "200": {
            description: "Webhook event specs",
            content: { "application/json": { schema: schemaRef("WebhookEventsResponse") } },
          },
          "400": errorResponseObj(400),
          "405": errorResponseObj(405),
          "429": errorResponseObj(429),
        },
      },
    },
    "/_webhooks/preview": {
      post: {
        tags: ["Webhooks"],
        operationId: "previewSignedWebhook",
        summary: "Generate a preview-only HMAC-SHA256 signed webhook payload and cURL replay command (no outbound calls)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: schemaRef("WebhookPreviewRequest"),
            },
          },
        },
        responses: {
          "200": {
            description: "Generated signed webhook preview",
            content: { "application/json": { schema: schemaRef("WebhookPreviewResponse") } },
          },
          "400": errorResponseObj(400),
          "405": errorResponseObj(405),
          "413": errorResponseObj(413),
          "429": errorResponseObj(429),
        },
      },
    },
  };

  const controlParamRefs = [
    { $ref: "#/components/parameters/XTravelKitSession" },
    { $ref: "#/components/parameters/XTravelKitSeed" },
    { $ref: "#/components/parameters/XTravelKitScenario" },
    { $ref: "#/components/parameters/XTravelKitLatency" },
    { $ref: "#/components/parameters/XTravelKitAuthMode" },
  ];

  for (const spec of PROVIDER_DISCOVERY_SPECS) {
    // Unauthenticated static endpoint discovery route per provider
    paths[`/${spec.id}/_endpoints`] = {
      get: {
        tags: ["Platform Discovery", spec.name],
        operationId: `getEndpoints_${spec.id.replaceAll("-", "_")}`,
        summary: `Unauthenticated endpoint, auth, magic-fixture, and coverage discovery for ${spec.name}`,
        responses: {
          "200": {
            description: `${spec.name} static discovery document`,
            content: { "application/json": { schema: schemaRef("ProviderEndpointsDoc") } },
          },
          "405": errorResponseObj(405),
        },
      },
    };

    for (const ep of spec.endpoints) {
      const fullPath = `/${spec.id}${ep.path}`;
      const methodKey = ep.method.toLowerCase();
      const contract = ENDPOINT_OPENAPI_CONTRACTS[`${ep.method} ${fullPath}`];

      const pathParams = extractPathParams(ep.path).map((name) => {
        const meta = contract?.pathParameters?.[name];
        return {
          name,
          in: "path",
          required: true,
          ...(meta?.description ? { description: meta.description } : {}),
          schema: meta?.schema ?? { type: "string", minLength: 1 },
          ...(meta?.example !== undefined ? { example: meta.example } : {}),
        };
      });

      const queryParams = (contract?.queryParameters ?? []).map((p) => ({
        name: p.name,
        in: p.in,
        required: p.required,
        description: p.description,
        schema: p.schema,
        ...(p.example !== undefined ? { example: p.example } : {}),
      }));

      const headerParams = (contract?.headerParameters ?? []).map((p) => ({
        name: p.name,
        in: p.in,
        required: p.required,
        description: p.description,
        schema: p.schema,
        ...(p.example !== undefined ? { example: p.example } : {}),
      }));

      const responsesObj: Record<string, unknown> = {};
      for (const code of ep.responses) {
        if (code === 204) {
          responsesObj[String(code)] = { description: STATUS_DESCRIPTIONS[code] ?? "No Content" };
        } else if (code >= 200 && code < 300) {
          const successSchema = contract?.successSchemaRef
            ? schemaRef(contract.successSchemaRef)
            : schemaRef("ErrorResponse");
          responsesObj[String(code)] = {
            description: STATUS_DESCRIPTIONS[code] ?? `HTTP ${code}`,
            content: { "application/json": { schema: successSchema } },
          };
        } else {
          responsesObj[String(code)] = errorResponseObj(code);
        }
      }
      if (!responsesObj["405"]) {
        responsesObj["405"] = errorResponseObj(405);
      }

      const opSlug = ep.path
        .replace(/^\/+/, "")
        .replace(/[^a-zA-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");

      const operation: Record<string, unknown> = {
        tags: [spec.name],
        operationId: `${spec.id.replaceAll("-", "_")}_${methodKey}_${opSlug}`,
        summary: ep.summary,
        parameters: [...pathParams, ...queryParams, ...headerParams, ...controlParamRefs],
        responses: responsesObj,
      };
      if (ep.authRequired) {
        operation.security = spec.openApiSecurity;
      }
      if (contract?.requestBody) {
        const content: Record<string, { schema: { $ref: string } }> = {};
        for (const contentType of contract.requestBody.contentTypes) {
          content[contentType] = { schema: schemaRef(contract.requestBody.schemaRef) };
        }
        operation.requestBody = {
          required: contract.requestBody.required,
          ...(contract.requestBody.description ? { description: contract.requestBody.description } : {}),
          content,
        };
      }

      paths[fullPath] = {
        ...(paths[fullPath] ?? {}),
        [methodKey]: operation,
      };
    }
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "TravelKit Mock Platform API",
      version: "0.2.0",
      description:
        "Independent, unofficial contract-shaped stateful travel API sandboxes for 13 travel providers plus signed webhook simulation. Synthetic data only — never send real provider credentials.",
      license: {
        name: "MIT",
        url: "https://github.com/travelkitdev/mock/blob/main/LICENSE",
      },
      contact: {
        name: "TravelKit",
        url: "https://travelkit.dev/mock",
      },
    },
    servers: [
      {
        url: cleanOrigin,
        description: "TravelKit Mock Platform",
      },
    ],
    tags: [
      { name: "Platform Discovery", description: "Unauthenticated manifest, OpenAPI, health, and per-provider endpoint discovery" },
      { name: "Webhooks", description: "Preview-only HMAC-SHA256 signed webhook generator" },
      ...PROVIDER_DISCOVERY_SPECS.map((s) => ({
        name: s.name,
        description: `${s.vertical} contract-shaped sandbox (${s.providerVersion}) — ${s.demoAuthHint}`,
      })),
    ],
    components: {
      schemas: OPENAPI_COMPONENTS_SCHEMAS,
      securitySchemes: {
        ExpediaEanSignature: {
          type: "apiKey",
          in: "header",
          name: "Authorization",
          description: `EAN apikey=${EXPEDIA_DEMO_API_KEY},signature=SHA512(apiKey+secret+timestamp),timestamp=<UNIX_SEC> (secret: ${EXPEDIA_DEMO_SHARED_SECRET})`,
        },
        DuffelBearer: {
          type: "http",
          scheme: "bearer",
          description: `Demo token: ${DUFFEL_DEMO_TOKEN}`,
        },
        DuffelVersion: {
          type: "apiKey",
          in: "header",
          name: "Duffel-Version",
          description: "Required header value: v2",
        },
        HotelbedsApiKey: {
          type: "apiKey",
          in: "header",
          name: "Api-key",
          description: `Demo key: ${HOTELBEDS_DEMO_API_KEY}`,
        },
        HotelbedsSignature: {
          type: "apiKey",
          in: "header",
          name: "X-Signature",
          description: `SHA256(apiKey + secret + unixTimestampSeconds) (demo secret: ${HOTELBEDS_DEMO_SECRET})`,
        },
        BookingBearer: {
          type: "http",
          scheme: "bearer",
          description: `Demo token: ${BOOKING_DEMO_TOKEN}`,
        },
        BookingAffiliateId: {
          type: "apiKey",
          in: "header",
          name: "X-Affiliate-Id",
          description: `Numeric demo affiliate ID: ${BOOKING_DEMO_AFFILIATE_ID}`,
        },
        GetYourGuideToken: {
          type: "apiKey",
          in: "header",
          name: "X-Access-Token",
          description: `Demo token: ${GYG_DEMO_TOKEN}`,
        },
        ApaleoBearer: {
          type: "http",
          scheme: "bearer",
          description: "OAuth2 access_token minted via POST /apaleo/connect/token",
        },
        AirwallexBearer: {
          type: "http",
          scheme: "bearer",
          description: "Bearer token minted via POST /airwallex/api/v1/authentication/login",
        },
        RailEuropeBearer: {
          type: "http",
          scheme: "bearer",
          description: "OAuth2 access_token minted via POST /rail-europe/oauth20/token",
        },
        RailEuropePos: {
          type: "apiKey",
          in: "header",
          name: "X-Point-Of-Sale",
          description: `Demo point of sale: ${ERA_DEMO_POS}`,
        },
        AvisBudgetBearer: {
          type: "http",
          scheme: "bearer",
          description: "OAuth2 access_token minted via POST /avis-budget/oauth/token/v2",
        },
        AvisBudgetClientId: {
          type: "apiKey",
          in: "header",
          name: "client_id",
          description: `Demo client ID: ${ABG_DEMO_CLIENT_ID}`,
        },
        AmadeusBearer: {
          type: "http",
          scheme: "bearer",
          description: "OAuth2 access_token minted via POST /amadeus-self-service/v1/security/oauth2/token",
        },
        OctoBearer: {
          type: "http",
          scheme: "bearer",
          description: `Demo OCTO Bearer token: ${OCTO_DEMO_TOKEN}`,
        },
        RateHawkBasic: {
          type: "http",
          scheme: "basic",
          description: `HTTP Basic auth with demo credentials ${RATEHAWK_DEMO_KEY_ID}:${RATEHAWK_DEMO_API_KEY}`,
        },
        AiraloBearer: {
          type: "http",
          scheme: "bearer",
          description: "OAuth2 access_token minted via POST /airalo/v2/token",
        },
      },
      parameters: {
        XTravelKitSession: {
          name: "X-TravelKit-Session",
          in: "header",
          required: false,
          description: CONTROL_HEADER_DOCS["X-TravelKit-Session"],
          schema: { type: "string", pattern: "^[a-zA-Z0-9._-]{1,64}$" },
        },
        XTravelKitSeed: {
          name: "X-TravelKit-Seed",
          in: "header",
          required: false,
          description: CONTROL_HEADER_DOCS["X-TravelKit-Seed"],
          schema: { type: "integer" },
        },
        XTravelKitScenario: {
          name: "X-TravelKit-Scenario",
          in: "header",
          required: false,
          description: CONTROL_HEADER_DOCS["X-TravelKit-Scenario"],
          schema: { type: "string", enum: [...KNOWN_SCENARIOS] },
        },
        XTravelKitLatency: {
          name: "X-TravelKit-Latency",
          in: "header",
          required: false,
          description: CONTROL_HEADER_DOCS["X-TravelKit-Latency"],
          schema: { type: "integer", minimum: 0, maximum: 5000 },
        },
        XTravelKitAuthMode: {
          name: "X-TravelKit-Auth-Mode",
          in: "header",
          required: false,
          description: CONTROL_HEADER_DOCS["X-TravelKit-Auth-Mode"],
          schema: { type: "string", enum: ["strict", "permissive"], default: "strict" },
        },
      },
    },
    paths,
  };
}
