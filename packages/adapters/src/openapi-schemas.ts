import { KNOWN_SCENARIOS } from "@travelkit/mock-core";
import { AIRALO_DEMO_CLIENT_ID, AIRALO_DEMO_CLIENT_SECRET } from "./airalo/index.js";
import { AIRWALLEX_DEMO_API_KEY, AIRWALLEX_DEMO_CLIENT_ID } from "./airwallex/index.js";
import { AMADEUS_DEMO_CLIENT_ID, AMADEUS_DEMO_CLIENT_SECRET } from "./amadeus-self-service/index.js";
import { APALEO_DEMO_CLIENT_ID, APALEO_DEMO_CLIENT_SECRET } from "./apaleo/index.js";
import { ABG_DEMO_CLIENT_ID, ABG_DEMO_CLIENT_SECRET } from "./avis-budget/index.js";
import { ERA_DEMO_CLIENT_ID, ERA_DEMO_CLIENT_SECRET } from "./rail-europe/index.js";
import { WEBHOOK_PROVIDERS } from "./webhooks/index.js";

export type OpenApiSchemaObject = Readonly<Record<string, unknown>>;

export interface OpenApiParameterSpec {
  readonly name: string;
  readonly in: "query" | "header" | "path";
  readonly required: boolean;
  readonly description: string;
  readonly schema: OpenApiSchemaObject;
  readonly example?: unknown;
}

export interface OpenApiRequestBodySpec {
  readonly required: boolean;
  readonly description?: string;
  readonly contentTypes: readonly ("application/json" | "application/x-www-form-urlencoded")[];
  readonly schemaRef: string;
}

export interface OpenApiEndpointContract {
  readonly pathParameters?: Readonly<
    Record<
      string,
      {
        readonly description: string;
        readonly schema?: OpenApiSchemaObject;
        readonly example?: unknown;
      }
    >
  >;
  readonly queryParameters?: readonly OpenApiParameterSpec[];
  readonly headerParameters?: readonly OpenApiParameterSpec[];
  readonly requestBody?: OpenApiRequestBodySpec;
  readonly successSchemaRef?: string;
}

function ref(name: string): OpenApiSchemaObject {
  return { $ref: `#/components/schemas/${name}` };
}

const ISO_DATE_SCHEMA: OpenApiSchemaObject = {
  type: "string",
  format: "date",
  pattern: "^\\d{4}-\\d{2}-\\d{2}$",
};

const ISO_CURRENCY_SCHEMA: OpenApiSchemaObject = {
  type: "string",
  minLength: 3,
  maxLength: 3,
  pattern: "^[A-Z]{3}$",
  description: "3-letter ISO 4217 currency code",
};

const ISO_COUNTRY_SCHEMA: OpenApiSchemaObject = {
  type: "string",
  minLength: 2,
  maxLength: 2,
  pattern: "^[A-Za-z]{2}$",
  description: "2-letter ISO 3166-1 alpha-2 country code",
};

const STORAGE_ID_SCHEMA: OpenApiSchemaObject = {
  type: "string",
  minLength: 1,
  maxLength: 256,
};

const IDEMPOTENCY_KEY_HEADER: OpenApiParameterSpec = {
  name: "Idempotency-Key",
  in: "header",
  required: false,
  description: "Optional idempotency key (1-256 chars) to safely retry write requests within the active session.",
  schema: STORAGE_ID_SCHEMA,
  example: "tk-idem-001",
};

const EXPEDIA_CUSTOMER_IP_HEADER: OpenApiParameterSpec = {
  name: "Customer-Ip",
  in: "header",
  required: true,
  description: "End-user IPv4 or IPv6 address required on Expedia Rapid shopping, price-check, and booking requests.",
  schema: { type: "string", minLength: 2, maxLength: 45 },
  example: "203.0.113.10",
};

const EXPEDIA_ACCEPT_HEADER: OpenApiParameterSpec = {
  name: "Accept",
  in: "header",
  required: false,
  description: "Media type header; must include 'application/json' when provided.",
  schema: { type: "string", default: "application/json" },
  example: "application/json",
};

const EXPEDIA_TOKEN_QUERY: OpenApiParameterSpec = {
  name: "token",
  in: "query",
  required: true,
  description: "HATEOAS token extracted from the prior step's link href.",
  schema: STORAGE_ID_SCHEMA,
  example: "tk_er_pc_demo01",
};

export const OPENAPI_COMPONENTS_SCHEMAS: Readonly<Record<string, OpenApiSchemaObject>> = {
  // ─── Shared Platform, Discovery, Error & Webhook Schemas ─────────────────
  ErrorResponse: {
    type: "object",
    description:
      "Structured error payload emitted by the TravelKit Mock Platform or the target provider's contract-shaped error envelope.",
    properties: {
      type: { type: "string", description: "Machine-readable error category or Expedia/platform error type." },
      code: { type: "string", description: "Provider-specific error code." },
      message: { type: "string", description: "Human-readable error explanation." },
      title: { type: "string", description: "Short error summary (Apaleo/Duffel style)." },
      label: { type: "string", description: "Error label (Rail Europe ERA style)." },
      error: {
        oneOf: [
          { type: "string" },
          {
            type: "object",
            properties: {
              code: { type: "string" },
              message: { type: "string" },
            },
            required: ["code", "message"],
          },
        ],
      },
      error_description: { type: "string", description: "OAuth2 RFC 6749 error description." },
      messages: { type: "array", items: { type: "string" } },
      errors: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string" },
            code: { type: "string" },
            errorCode: { type: "string" },
            title: { type: "string" },
            message: { type: "string" },
            errorMessage: { type: "string" },
            source: {
              type: "object",
              properties: { field: { type: "string" } },
            },
          },
          additionalProperties: true,
        },
      },
      fields: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            type: { type: "string", enum: ["querystring", "header", "body", "path"] },
            value: { type: "string" },
          },
          required: ["name", "type"],
        },
      },
      request_id: { type: "string" },
      validScenarios: { type: "array", items: { type: "string", enum: [...KNOWN_SCENARIOS] } },
      meta: {
        type: "object",
        properties: {
          status: { type: "integer" },
          request_id: { type: "string" },
        },
      },
      status: {
        type: "object",
        properties: {
          errors: {
            type: "array",
            items: {
              type: "object",
              properties: {
                code: { type: "string" },
                message: { type: "string" },
                details: { type: "object", additionalProperties: true },
              },
            },
          },
        },
      },
      auditData: ref("HotelbedsAuditData"),
    },
    additionalProperties: true,
    example: {
      type: "invalid_input",
      message: "One or more request parameters failed validation.",
    },
  },

  PlatformIndex: {
    type: "object",
    required: [
      "service",
      "domain",
      "docs",
      "openapiUrl",
      "session",
      "rateLimits",
      "controlHeaders",
      "validScenarios",
      "webhooks",
      "notice",
      "disclaimer",
      "providers",
    ],
    properties: {
      service: { type: "string", example: "TravelKit Mock Platform" },
      domain: { type: "string", example: "mock.travelkit.dev" },
      docs: { type: "string", format: "uri", example: "https://travelkit.dev/mock" },
      openapiUrl: { type: "string", format: "uri", example: "https://mock.travelkit.dev/openapi.json" },
      session: {
        type: "object",
        required: ["header", "ttlSeconds", "isolation"],
        properties: {
          header: { type: "string", example: "X-TravelKit-Session" },
          ttlSeconds: { type: "integer", example: 1800 },
          isolation: { type: "string", example: "per-session" },
        },
      },
      rateLimits: {
        type: "object",
        required: ["perSessionPerMinute", "perIpPerMinute", "maxSessionsPerIpPerMinute"],
        properties: {
          perSessionPerMinute: { type: "integer", example: 120 },
          perIpPerMinute: { type: "integer", example: 300 },
          maxSessionsPerIpPerMinute: { type: "integer", example: 20 },
        },
      },
      controlHeaders: { type: "array", items: { type: "string" } },
      validScenarios: { type: "array", items: { type: "string", enum: [...KNOWN_SCENARIOS] } },
      webhooks: {
        type: "object",
        required: ["events", "preview"],
        properties: {
          events: { type: "string", format: "uri" },
          preview: { type: "string", format: "uri" },
        },
      },
      notice: { type: "string" },
      disclaimer: { type: "string" },
      providers: {
        type: "array",
        items: {
          type: "object",
          required: [
            "id",
            "name",
            "vertical",
            "tier",
            "providerVersion",
            "baseUrl",
            "docsUrl",
            "playgroundUrl",
            "endpointsUrl",
            "authScheme",
            "demoAuthHint",
            "supportedOperations",
          ],
          properties: {
            id: { type: "string" },
            name: { type: "string" },
            vertical: { type: "string" },
            tier: { type: "string", enum: ["contract-shaped"] },
            providerVersion: { type: "string" },
            baseUrl: { type: "string", format: "uri" },
            docsUrl: { type: "string", format: "uri" },
            playgroundUrl: { type: "string", format: "uri" },
            endpointsUrl: { type: "string", format: "uri" },
            authScheme: { type: "string" },
            demoAuthHint: { type: "string" },
            supportedOperations: { type: "array", items: { type: "string" } },
          },
        },
      },
    },
  },

  OpenApiDocument: {
    type: "object",
    required: ["openapi", "info", "servers", "tags", "components", "paths"],
    properties: {
      openapi: { type: "string", example: "3.1.0" },
      info: {
        type: "object",
        required: ["title", "version"],
        properties: {
          title: { type: "string" },
          version: { type: "string" },
          description: { type: "string" },
        },
      },
      servers: {
        type: "array",
        items: {
          type: "object",
          required: ["url"],
          properties: {
            url: { type: "string", format: "uri" },
            description: { type: "string" },
          },
        },
      },
      tags: { type: "array", items: { type: "object", additionalProperties: true } },
      components: { type: "object", additionalProperties: true },
      paths: { type: "object", additionalProperties: true },
    },
  },

  HealthStatus: {
    type: "object",
    required: ["status", "service", "providerCount", "providers", "webhooks", "timestamp"],
    properties: {
      status: { type: "string", enum: ["ok"] },
      service: { type: "string", example: "travelkit-mock-api" },
      version: { type: "string", example: "0.2.2" },
      buildSha: { type: "string", example: "dev" },
      buildTimestamp: { type: ["string", "null"], format: "date-time", example: null },
      providerCount: { type: "integer", example: 13 },
      providersManifestDigest: { type: "string", example: "d27867449b578bf4dbcc8d43dcb6cabaad6334701cae6a6e1062f64cfc647f51" },
      providers: { type: "array", items: { type: "string" } },
      webhooks: { type: "boolean", example: true },
      timestamp: { type: "string", format: "date-time" },
    },
    example: {
      status: "ok",
      service: "travelkit-mock-api",
      version: "0.2.2",
      buildSha: "dev",
      buildTimestamp: null,
      providerCount: 13,
      providersManifestDigest: "d27867449b578bf4dbcc8d43dcb6cabaad6334701cae6a6e1062f64cfc647f51",
      providers: ["expedia-rapid", "duffel", "hotelbeds", "booking-com", "getyourguide", "apaleo", "airwallex", "rail-europe", "avis-budget", "amadeus-self-service", "octo", "ratehawk", "airalo"],
      webhooks: true,
      timestamp: "2027-01-15T12:00:00.000Z",
    },
  },

  ProviderEndpointsDoc: {
    type: "object",
    required: [
      "provider",
      "name",
      "vertical",
      "tier",
      "providerVersion",
      "baseUrl",
      "docsUrl",
      "playgroundUrl",
      "openapiUrl",
      "auth",
      "endpoints",
      "controlHeaders",
      "validScenarios",
      "magicFixtures",
      "coverageAndLimitations",
    ],
    properties: {
      provider: { type: "string" },
      name: { type: "string" },
      vertical: { type: "string" },
      tier: { type: "string", enum: ["contract-shaped"] },
      providerVersion: { type: "string" },
      baseUrl: { type: "string", format: "uri" },
      docsUrl: { type: "string", format: "uri" },
      playgroundUrl: { type: "string", format: "uri" },
      openapiUrl: { type: "string", format: "uri" },
      auth: {
        type: "object",
        required: ["scheme", "requiredHeaders", "demoHint", "demoCredentials", "permissiveModeHeader", "safetyNote"],
        properties: {
          scheme: { type: "string" },
          requiredHeaders: { type: "array", items: { type: "string" } },
          demoHint: { type: "string" },
          demoCredentials: { type: "object", additionalProperties: { type: "string" } },
          permissiveModeHeader: { type: "string" },
          safetyNote: { type: "string" },
        },
      },
      endpoints: {
        type: "array",
        items: {
          type: "object",
          required: ["method", "path", "fullPath", "summary", "authRequired", "responses"],
          properties: {
            method: { type: "string", enum: ["GET", "POST", "PUT", "DELETE"] },
            path: { type: "string" },
            fullPath: { type: "string" },
            summary: { type: "string" },
            authRequired: { type: "boolean" },
            responses: { type: "array", items: { type: "integer" } },
          },
        },
      },
      controlHeaders: { type: "object", additionalProperties: { type: "string" } },
      validScenarios: { type: "array", items: { type: "string", enum: [...KNOWN_SCENARIOS] } },
      magicFixtures: {
        type: "array",
        items: {
          type: "object",
          required: ["trigger", "behavior"],
          properties: {
            trigger: { type: "string" },
            behavior: { type: "string" },
          },
        },
      },
      coverageAndLimitations: { type: "array", items: { type: "string" } },
    },
  },

  WebhookEventsResponse: {
    type: "object",
    required: ["notice", "events"],
    properties: {
      notice: { type: "string" },
      events: {
        type: "array",
        items: {
          type: "object",
          required: ["provider", "eventType", "description", "signatureHeader", "signingFormula"],
          properties: {
            provider: { type: "string", enum: [...WEBHOOK_PROVIDERS] },
            eventType: { type: "string" },
            description: { type: "string" },
            signatureHeader: { type: "string" },
            signingFormula: { type: "string" },
          },
        },
      },
    },
  },

  WebhookPreviewRequest: {
    type: "object",
    required: ["provider"],
    properties: {
      provider: {
        type: "string",
        enum: [...WEBHOOK_PROVIDERS],
        description: "Target travel provider whose webhook signature and payload envelope to simulate.",
      },
      eventType: {
        type: "string",
        description: "Supported webhook event type for the chosen provider (defaults to the provider's primary event).",
      },
      secret: {
        type: "string",
        minLength: 1,
        description: "HMAC-SHA256 signing secret (defaults to 'whsec_tk_demo').",
      },
      resourceId: {
        type: "string",
        minLength: 1,
        description: "Synthetic booking, order, card, or itinerary ID to embed in the event payload.",
      },
      targetUrl: {
        type: "string",
        format: "uri",
        description: "Local URL hint embedded in the generated curlReplayCommand (no outbound call is made).",
      },
    },
    example: {
      provider: "duffel",
      eventType: "order.airline_initiated_change_detected",
      secret: "whsec_tk_demo",
      resourceId: "ord_tk_demo_001",
      targetUrl: "http://127.0.0.1:3000/webhooks/duffel",
    },
  },

  WebhookPreviewResponse: {
    type: "object",
    required: [
      "eventId",
      "provider",
      "eventType",
      "timestampSeconds",
      "headers",
      "rawBody",
      "payload",
      "curlReplayCommand",
    ],
    properties: {
      eventId: { type: "string", example: "evt_tk_9a8b7c6d" },
      provider: { type: "string", enum: [...WEBHOOK_PROVIDERS] },
      eventType: { type: "string" },
      timestampSeconds: { type: "integer" },
      headers: { type: "object", additionalProperties: { type: "string" } },
      rawBody: { type: "string" },
      payload: { type: "object", additionalProperties: true },
      curlReplayCommand: { type: "string" },
    },
  },

  // ─── Shared OAuth2 Schemas ───────────────────────────────────────────────
  OAuthTokenResponse: {
    type: "object",
    required: ["access_token", "token_type", "expires_in"],
    properties: {
      access_token: { type: "string", description: "Stateless signed demo Bearer access token." },
      token_type: { type: "string", enum: ["Bearer"] },
      expires_in: { type: "integer", example: 1800 },
      scope: { type: "string" },
    },
    example: {
      access_token: "tk_ap_at_demo_signed_token",
      token_type: "Bearer",
      expires_in: 1800,
    },
  },

  // ─── 1. Expedia Group Rapid API v3 ───────────────────────────────────────
  ExpediaLink: {
    type: "object",
    required: ["method", "href"],
    properties: {
      method: { type: "string", enum: ["GET", "POST", "PUT", "DELETE"] },
      href: { type: "string" },
    },
  },

  ExpediaCurrencyAmount: {
    type: "object",
    required: ["value", "currency"],
    properties: {
      value: { type: "string", example: "185.00" },
      currency: ISO_CURRENCY_SCHEMA,
    },
  },

  ExpediaDualCurrencyAmount: {
    type: "object",
    required: ["billable_currency", "request_currency"],
    properties: {
      billable_currency: ref("ExpediaCurrencyAmount"),
      request_currency: ref("ExpediaCurrencyAmount"),
    },
  },

  ExpediaOccupancyPricing: {
    type: "object",
    required: ["nightly", "totals"],
    properties: {
      nightly: {
        type: "array",
        items: {
          type: "array",
          items: {
            type: "object",
            required: ["type", "value", "currency"],
            properties: {
              type: {
                type: "string",
                enum: ["base_rate", "tax_and_service_fee", "extra_person_fee", "property_fee"],
              },
              value: { type: "string" },
              currency: ISO_CURRENCY_SCHEMA,
            },
          },
        },
      },
      totals: {
        type: "object",
        required: ["inclusive", "exclusive", "property_inclusive"],
        properties: {
          inclusive: ref("ExpediaDualCurrencyAmount"),
          exclusive: ref("ExpediaDualCurrencyAmount"),
          property_inclusive: ref("ExpediaDualCurrencyAmount"),
          inclusive_strikethrough: ref("ExpediaDualCurrencyAmount"),
          marketing_fee: ref("ExpediaDualCurrencyAmount"),
          gross_profit: ref("ExpediaDualCurrencyAmount"),
          minimum_selling_price: ref("ExpediaDualCurrencyAmount"),
        },
      },
    },
  },

  ExpediaCancelPenalty: {
    type: "object",
    required: ["currency", "start", "end"],
    properties: {
      currency: ISO_CURRENCY_SCHEMA,
      start: { type: "string", format: "date-time" },
      end: { type: "string", format: "date-time" },
      nights: { type: "string" },
      percent: { type: "string" },
      amount: { type: "string" },
    },
  },

  ExpediaRegion: {
    type: "object",
    required: ["id", "type", "name", "name_full", "country_code", "coordinates"],
    properties: {
      id: { type: "string", example: "60001" },
      type: { type: "string", enum: ["city", "country"] },
      name: { type: "string", example: "Istanbul" },
      name_full: { type: "string", example: "Istanbul, Turkey" },
      country_code: ISO_COUNTRY_SCHEMA,
      coordinates: {
        type: "object",
        required: ["center_latitude", "center_longitude"],
        properties: {
          center_latitude: { type: "number" },
          center_longitude: { type: "number" },
        },
      },
      ancestors: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "type"],
          properties: {
            id: { type: "string" },
            type: { type: "string" },
          },
        },
      },
      property_ids: { type: "array", items: { type: "string" } },
    },
  },

  ExpediaRegionsMapResponse: {
    type: "object",
    description: "Map keyed by synthetic region_id to ExpediaRegion objects.",
    additionalProperties: ref("ExpediaRegion"),
    example: {
      "60001": {
        id: "60001",
        type: "city",
        name: "Istanbul",
        name_full: "Istanbul, Turkey",
        country_code: "TR",
        coordinates: { center_latitude: 41.0369, center_longitude: 28.985 },
        ancestors: [{ id: "90001", type: "country" }],
        property_ids: ["10001", "10002"],
      },
    },
  },

  ExpediaPropertyContent: {
    type: "object",
    required: ["property_id", "name", "address", "ratings", "location", "rooms", "rates", "images", "supply_source"],
    properties: {
      property_id: { type: "string", example: "10001" },
      name: { type: "string", example: "TK Demo Bosphorus Palace Hotel" },
      address: {
        type: "object",
        properties: {
          line_1: { type: "string" },
          city: { type: "string" },
          postal_code: { type: "string" },
          country_code: ISO_COUNTRY_SCHEMA,
          obfuscation_required: { type: "boolean" },
        },
      },
      ratings: {
        type: "object",
        properties: {
          property: {
            type: "object",
            properties: { rating: { type: "string" }, type: { type: "string" } },
          },
          guest: {
            type: "object",
            properties: { count: { type: "integer" }, overall: { type: "string" } },
          },
        },
      },
      location: {
        type: "object",
        properties: {
          coordinates: {
            type: "object",
            properties: { latitude: { type: "number" }, longitude: { type: "number" } },
          },
        },
      },
      phone: { type: "string" },
      category: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } },
      business_model: {
        type: "object",
        properties: { expedia_collect: { type: "boolean" }, property_collect: { type: "boolean" } },
      },
      checkin: {
        type: "object",
        properties: { begin_time: { type: "string" }, end_time: { type: "string" }, min_age: { type: "integer" } },
      },
      checkout: { type: "object", properties: { time: { type: "string" } } },
      amenities: { type: "object", additionalProperties: { type: "object", properties: { id: { type: "string" }, name: { type: "string" } } } },
      rooms: { type: "object", additionalProperties: true },
      rates: { type: "object", additionalProperties: true },
      descriptions: { type: "object", properties: { location: { type: "string" } } },
      policies: { type: "object", properties: { know_before_you_go: { type: "string" } } },
      images: {
        type: "array",
        items: {
          type: "object",
          properties: {
            caption: { type: "string" },
            hero_image: { type: "boolean" },
            category: { type: "integer" },
            links: { type: "object", additionalProperties: ref("ExpediaLink") },
          },
        },
      },
      supply_source: { type: "string", enum: ["expedia", "vrbo"] },
    },
  },

  ExpediaPropertiesContentMapResponse: {
    type: "object",
    description: "Map keyed by property_id to ExpediaPropertyContent objects.",
    additionalProperties: ref("ExpediaPropertyContent"),
  },

  ExpediaAvailabilityResponse: {
    type: "array",
    description: "List of available synthetic properties with rooms, rates, occupancy pricing, and price_check links.",
    items: {
      type: "object",
      required: ["property_id", "status", "score", "rooms"],
      properties: {
        property_id: { type: "string", example: "10001" },
        status: { type: "string", enum: ["available"] },
        score: { type: "number", example: 9.1 },
        rooms: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "room_name", "rates"],
            properties: {
              id: { type: "string" },
              room_name: { type: "string" },
              rates: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "status", "available_rooms", "refundable", "merchant_of_record", "cancel_penalties", "bed_groups", "occupancy_pricing"],
                  properties: {
                    id: { type: "string" },
                    status: { type: "string", enum: ["available"] },
                    available_rooms: { type: "integer" },
                    refundable: { type: "boolean" },
                    member_deal_available: { type: "boolean" },
                    sale_scenario: {
                      type: "object",
                      properties: {
                        package: { type: "boolean" },
                        member: { type: "boolean" },
                        corporate: { type: "boolean" },
                        distribution: { type: "boolean" },
                      },
                    },
                    merchant_of_record: { type: "string", enum: ["expedia", "property"] },
                    amenities: { type: "object", additionalProperties: true },
                    cancel_penalties: { type: "array", items: ref("ExpediaCancelPenalty") },
                    bed_groups: {
                      type: "object",
                      additionalProperties: {
                        type: "object",
                        properties: {
                          id: { type: "string" },
                          description: { type: "string" },
                          links: {
                            type: "object",
                            properties: { price_check: ref("ExpediaLink") },
                          },
                        },
                      },
                    },
                    occupancy_pricing: {
                      type: "object",
                      additionalProperties: ref("ExpediaOccupancyPricing"),
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },

  ExpediaPriceCheckResponse: {
    type: "object",
    required: ["status"],
    properties: {
      status: { type: "string", enum: ["matched", "price_changed", "sold_out"] },
      occupancy_pricing: {
        type: "object",
        additionalProperties: ref("ExpediaOccupancyPricing"),
      },
      links: {
        type: "object",
        properties: {
          book: ref("ExpediaLink"),
        },
      },
    },
    example: {
      status: "matched",
      links: {
        book: { method: "POST", href: "/v3/itineraries?token=tk_er_bk_demo01" },
      },
    },
  },

  ExpediaCreateItineraryRequest: {
    type: "object",
    required: ["affiliate_reference_id", "email", "rooms"],
    properties: {
      affiliate_reference_id: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description: "Partner-generated unique booking reference used with token for idempotency.",
      },
      hold: {
        type: "boolean",
        default: false,
        description: "Set true to create a held booking without submitting payments.",
      },
      email: { type: "string", format: "email" },
      phone: {
        type: "object",
        properties: {
          country_code: { type: "string", example: "1" },
          area_code: { type: "string", example: "415" },
          number: { type: "string", example: "5550199" },
        },
      },
      rooms: {
        type: "array",
        minItems: 1,
        maxItems: 8,
        description: "Must match the exact number of occupancy entries requested during availability.",
        items: {
          type: "object",
          required: ["given_name", "family_name"],
          properties: {
            given_name: { type: "string", minLength: 1 },
            family_name: { type: "string", minLength: 1 },
            smoking: { type: "boolean", default: false },
            special_request: { type: "string" },
          },
        },
      },
      payments: {
        type: "array",
        minItems: 1,
        description: "Required when hold is false or omitted.",
        items: {
          type: "object",
          required: ["type"],
          properties: {
            type: { type: "string", enum: ["customer_card", "affiliate_collect", "virtual_card"] },
            number: { type: "string", description: "Static test PAN (ending in 0002 triggers 402 payment_failed)." },
            security_code: { type: "string", minLength: 3, maxLength: 4 },
            expiration_month: { type: "string", pattern: "^(0[1-9]|1[0-2])$" },
            expiration_year: { type: "string", pattern: "^\\d{4}$" },
            billing_contact: {
              type: "object",
              properties: {
                given_name: { type: "string" },
                family_name: { type: "string" },
                address: {
                  type: "object",
                  properties: {
                    line_1: { type: "string" },
                    city: { type: "string" },
                    country_code: ISO_COUNTRY_SCHEMA,
                    postal_code: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
    example: {
      affiliate_reference_id: "TK-REF-2027-001",
      email: "ada@example.com",
      phone: { country_code: "1", area_code: "415", number: "5550199" },
      rooms: [{ given_name: "Ada", family_name: "Lovelace", smoking: false }],
      payments: [
        {
          type: "customer_card",
          number: "4242424242424242",
          security_code: "000",
          expiration_month: "12",
          expiration_year: "2028",
        },
      ],
    },
  },

  ExpediaCreateItineraryResponse: {
    type: "object",
    required: ["itinerary_id", "links"],
    properties: {
      itinerary_id: { type: "string", example: "9012345678901" },
      links: {
        type: "object",
        required: ["retrieve", "cancel"],
        properties: {
          retrieve: ref("ExpediaLink"),
          cancel: ref("ExpediaLink"),
        },
      },
    },
  },

  ExpediaItineraryResponse: {
    type: "object",
    required: ["itinerary_id", "property_id", "affiliate_reference_id", "creation_date_time", "email", "rooms", "links"],
    properties: {
      itinerary_id: { type: "string" },
      property_id: { type: "string" },
      affiliate_reference_id: { type: "string" },
      creation_date_time: { type: "string", format: "date-time" },
      email: { type: "string", format: "email" },
      phone: {
        type: "object",
        properties: {
          country_code: { type: "string" },
          area_code: { type: "string" },
          number: { type: "string" },
        },
      },
      billing_contact: { type: "object", additionalProperties: true },
      rooms: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "confirmation_id", "checkin", "checkout", "given_name", "family_name", "status", "rate", "links"],
          properties: {
            id: { type: "string" },
            confirmation_id: { type: "string" },
            bed_group_id: { type: "string" },
            checkin: ISO_DATE_SCHEMA,
            checkout: ISO_DATE_SCHEMA,
            number_of_adults: { type: "integer" },
            child_ages: { type: "array", items: { type: "integer" } },
            given_name: { type: "string" },
            family_name: { type: "string" },
            status: { type: "string", enum: ["booked", "canceled"] },
            smoking: { type: "boolean" },
            special_request: { type: "string" },
            rate: {
              type: "object",
              properties: {
                id: { type: "string" },
                merchant_of_record: { type: "string", enum: ["expedia", "property"] },
                refundable: { type: "boolean" },
                cancel_penalties: { type: "array", items: ref("ExpediaCancelPenalty") },
                pricing: ref("ExpediaOccupancyPricing"),
              },
            },
            links: {
              type: "object",
              properties: { cancel: ref("ExpediaLink") },
            },
          },
        },
      },
      links: {
        type: "object",
        properties: { cancel: ref("ExpediaLink") },
      },
    },
  },

  // ─── 2. Duffel Air API v2 ────────────────────────────────────────────────
  DuffelAirport: {
    type: "object",
    required: ["id", "iata_code", "icao_code", "name", "city_name", "iata_country_code", "time_zone", "type"],
    properties: {
      id: { type: "string", example: "arp_ist" },
      iata_code: { type: "string", minLength: 3, maxLength: 3, example: "IST" },
      icao_code: { type: "string", example: "LTFM" },
      name: { type: "string", example: "Istanbul Airport" },
      city_name: { type: "string", example: "Istanbul" },
      iata_country_code: ISO_COUNTRY_SCHEMA,
      time_zone: { type: "string", example: "Europe/Istanbul" },
      type: { type: "string", enum: ["airport"] },
    },
  },

  DuffelAirline: {
    type: "object",
    required: ["id", "iata_code", "name"],
    properties: {
      id: { type: "string", example: "arl_tk_zz" },
      iata_code: { type: "string", example: "ZZ" },
      name: { type: "string", example: "TravelKit Demo Airways" },
    },
  },

  DuffelOffer: {
    type: "object",
    required: [
      "id",
      "live_mode",
      "created_at",
      "expires_at",
      "owner",
      "base_amount",
      "base_currency",
      "tax_amount",
      "tax_currency",
      "total_amount",
      "total_currency",
      "passengers",
      "slices",
      "conditions",
    ],
    properties: {
      id: { type: "string", example: "off_tk_0123456789" },
      live_mode: { type: "boolean", enum: [false] },
      created_at: { type: "string", format: "date-time" },
      expires_at: { type: "string", format: "date-time" },
      owner: ref("DuffelAirline"),
      base_amount: { type: "string", example: "180.00" },
      base_currency: ISO_CURRENCY_SCHEMA,
      tax_amount: { type: "string", example: "32.40" },
      tax_currency: ISO_CURRENCY_SCHEMA,
      total_amount: { type: "string", example: "212.40" },
      total_currency: ISO_CURRENCY_SCHEMA,
      passengers: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "type"],
          properties: {
            id: { type: "string" },
            type: { type: "string", enum: ["adult", "child", "infant_without_seat"] },
            age: { type: "integer" },
          },
        },
      },
      slices: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "origin", "destination", "duration", "segments"],
          properties: {
            id: { type: "string" },
            origin: ref("DuffelAirport"),
            destination: ref("DuffelAirport"),
            duration: { type: "string", example: "PT4H5M" },
            fare_brand_name: { type: "string" },
            segments: {
              type: "array",
              items: {
                type: "object",
                required: ["id", "origin", "destination", "departing_at", "arriving_at", "duration"],
                properties: {
                  id: { type: "string" },
                  origin: ref("DuffelAirport"),
                  destination: ref("DuffelAirport"),
                  departing_at: { type: "string", format: "date-time" },
                  arriving_at: { type: "string", format: "date-time" },
                  duration: { type: "string" },
                  operating_carrier: ref("DuffelAirline"),
                  marketing_carrier: ref("DuffelAirline"),
                  marketing_carrier_flight_number: { type: "string" },
                  operating_carrier_flight_number: { type: "string" },
                  aircraft: {
                    type: "object",
                    properties: { iata_code: { type: "string" }, name: { type: "string" } },
                  },
                  passengers: { type: "array", items: { type: "object", additionalProperties: true } },
                },
              },
            },
          },
        },
      },
      conditions: {
        type: "object",
        properties: {
          refund_before_departure: {
            type: "object",
            properties: {
              allowed: { type: "boolean" },
              penalty_amount: { type: ["string", "null"] },
              penalty_currency: { type: ["string", "null"] },
            },
          },
          change_before_departure: {
            type: "object",
            properties: {
              allowed: { type: "boolean" },
              penalty_amount: { type: ["string", "null"] },
              penalty_currency: { type: ["string", "null"] },
            },
          },
        },
      },
    },
  },

  DuffelCreateOfferRequest: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["slices", "passengers"],
        properties: {
          slices: {
            type: "array",
            minItems: 1,
            maxItems: 6,
            items: {
              type: "object",
              required: ["origin", "destination", "departure_date"],
              properties: {
                origin: {
                  type: "string",
                  minLength: 3,
                  maxLength: 3,
                  pattern: "^[A-Z]{3}$",
                  description: "3-letter IATA origin airport code.",
                },
                destination: {
                  type: "string",
                  minLength: 3,
                  maxLength: 3,
                  pattern: "^[A-Z0-9]{3}$",
                  description: "3-character IATA destination airport code or magic code (RL1, TO1, EM1, PC1, SO1).",
                },
                departure_date: {
                  ...ISO_DATE_SCHEMA,
                  description: "Future departure date (YYYY-MM-DD).",
                },
              },
            },
          },
          passengers: {
            type: "array",
            minItems: 1,
            maxItems: 9,
            items: {
              type: "object",
              properties: {
                type: {
                  type: "string",
                  enum: ["adult", "child", "infant_without_seat"],
                  default: "adult",
                },
                age: { type: "integer", minimum: 0, maximum: 120 },
              },
            },
          },
          cabin_class: {
            type: "string",
            enum: ["economy", "premium_economy", "business", "first"],
            default: "economy",
          },
          currency: {
            ...ISO_CURRENCY_SCHEMA,
            default: "EUR",
          },
        },
      },
    },
    example: {
      data: {
        slices: [{ origin: "IST", destination: "LHR", departure_date: "2027-06-15" }],
        passengers: [{ type: "adult" }],
        cabin_class: "economy",
        currency: "EUR",
      },
    },
  },

  DuffelOfferRequestResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["id", "live_mode", "created_at", "cabin_class", "slices", "passengers", "offers"],
        properties: {
          id: { type: "string", example: "orq_tk_0123456789" },
          live_mode: { type: "boolean", enum: [false] },
          created_at: { type: "string", format: "date-time" },
          cabin_class: { type: "string", enum: ["economy", "premium_economy", "business", "first"] },
          slices: {
            type: "array",
            items: {
              type: "object",
              properties: {
                origin: ref("DuffelAirport"),
                destination: ref("DuffelAirport"),
                departure_date: ISO_DATE_SCHEMA,
              },
            },
          },
          passengers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                type: { type: "string", enum: ["adult", "child", "infant_without_seat"] },
                age: { type: "integer" },
              },
            },
          },
          offers: { type: "array", items: ref("DuffelOffer") },
        },
      },
    },
  },

  DuffelOfferResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: ref("DuffelOffer"),
    },
  },

  DuffelCreateOrderRequest: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["selected_offers", "passengers"],
        properties: {
          type: { type: "string", enum: ["instant", "hold"], default: "instant" },
          selected_offers: {
            type: "array",
            minItems: 1,
            maxItems: 1,
            items: STORAGE_ID_SCHEMA,
          },
          passengers: {
            type: "array",
            minItems: 1,
            maxItems: 9,
            items: {
              type: "object",
              required: ["given_name", "family_name", "born_on"],
              properties: {
                id: { type: "string", example: "pas_tk_1" },
                given_name: { type: "string", minLength: 1 },
                family_name: { type: "string", minLength: 1 },
                born_on: { ...ISO_DATE_SCHEMA, description: "Passenger date of birth (YYYY-MM-DD)." },
                email: { type: "string", format: "email" },
                phone_number: { type: "string", example: "+442079460000" },
                title: { type: "string", enum: ["mr", "ms", "mrs", "miss", "dr"] },
                gender: { type: "string", enum: ["m", "f"] },
              },
            },
          },
          payments: {
            type: "array",
            description: "Required for instant orders; amount and currency must match offer total_amount and total_currency.",
            items: {
              type: "object",
              required: ["type", "amount", "currency"],
              properties: {
                type: { type: "string", enum: ["balance", "arc_bsp_cash"], default: "balance" },
                amount: { type: "string", example: "212.40" },
                currency: ISO_CURRENCY_SCHEMA,
              },
            },
          },
          metadata: { type: "object", additionalProperties: { type: "string" } },
        },
      },
    },
    example: {
      data: {
        type: "instant",
        selected_offers: ["off_tk_0123456789"],
        passengers: [
          {
            id: "pas_tk_1",
            given_name: "Ada",
            family_name: "Lovelace",
            born_on: "1990-05-12",
            email: "ada@example.com",
            phone_number: "+442079460000",
            title: "ms",
            gender: "f",
          },
        ],
        payments: [{ type: "balance", amount: "212.40", currency: "EUR" }],
      },
    },
  },

  DuffelOrderResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: [
          "id",
          "live_mode",
          "booking_reference",
          "created_at",
          "synced_at",
          "cancelled_at",
          "type",
          "owner",
          "total_amount",
          "total_currency",
          "payment_status",
          "slices",
          "passengers",
          "documents",
        ],
        properties: {
          id: { type: "string", example: "ord_tk_0123456789" },
          live_mode: { type: "boolean", enum: [false] },
          booking_reference: { type: "string", example: "TK9X2P" },
          created_at: { type: "string", format: "date-time" },
          synced_at: { type: "string", format: "date-time" },
          cancelled_at: { type: ["string", "null"], format: "date-time" },
          type: { type: "string", enum: ["instant", "hold"] },
          owner: ref("DuffelAirline"),
          base_amount: { type: "string" },
          base_currency: ISO_CURRENCY_SCHEMA,
          tax_amount: { type: "string" },
          tax_currency: ISO_CURRENCY_SCHEMA,
          total_amount: { type: "string" },
          total_currency: ISO_CURRENCY_SCHEMA,
          refundable: { type: "boolean" },
          payment_status: {
            type: "object",
            properties: {
              awaiting_payment: { type: "boolean" },
              paid_at: { type: ["string", "null"], format: "date-time" },
              payment_required_by: { type: ["string", "null"], format: "date-time" },
            },
          },
          slices: { type: "array", items: { type: "object", additionalProperties: true } },
          passengers: { type: "array", items: { type: "object", additionalProperties: true } },
          documents: {
            type: "array",
            items: {
              type: "object",
              required: ["type", "unique_identifier", "passenger_ids"],
              properties: {
                type: { type: "string", enum: ["electronic_ticket"] },
                unique_identifier: { type: "string" },
                passenger_ids: { type: "array", items: { type: "string" } },
              },
            },
          },
          conditions: { type: "object", additionalProperties: true },
          metadata: { type: "object", additionalProperties: { type: "string" } },
        },
      },
    },
  },

  DuffelCreateOrderCancellationRequest: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["order_id"],
        properties: {
          order_id: { ...STORAGE_ID_SCHEMA, description: "Booked Duffel order ID to quote for cancellation." },
        },
      },
    },
    example: {
      data: { order_id: "ord_tk_0123456789" },
    },
  },

  DuffelOrderCancellationResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: [
          "id",
          "order_id",
          "live_mode",
          "created_at",
          "expires_at",
          "confirmed_at",
          "refund_amount",
          "refund_currency",
          "refund_to",
        ],
        properties: {
          id: { type: "string", example: "ore_tk_0123456789" },
          order_id: { type: "string" },
          live_mode: { type: "boolean", enum: [false] },
          created_at: { type: "string", format: "date-time" },
          expires_at: { type: "string", format: "date-time" },
          confirmed_at: { type: ["string", "null"], format: "date-time" },
          refund_amount: { type: "string" },
          refund_currency: ISO_CURRENCY_SCHEMA,
          refund_to: { type: "string", enum: ["balance", "original_form_of_payment"] },
        },
      },
    },
  },

  // ─── 3. Hotelbeds Hotel API 1.0 ──────────────────────────────────────────
  HotelbedsAuditData: {
    type: "object",
    required: ["processTime", "timestamp", "requestHost", "serverId", "environment", "release", "token"],
    properties: {
      processTime: { type: "string" },
      timestamp: { type: "string" },
      requestHost: { type: "string" },
      serverId: { type: "string" },
      environment: { type: "string" },
      release: { type: "string" },
      token: { type: "string" },
    },
  },

  HotelbedsAvailabilityRequest: {
    type: "object",
    required: ["stay", "occupancies"],
    properties: {
      stay: {
        type: "object",
        required: ["checkIn", "checkOut"],
        properties: {
          checkIn: { ...ISO_DATE_SCHEMA, description: "Future check-in date (YYYY-MM-DD)." },
          checkOut: { ...ISO_DATE_SCHEMA, description: "Check-out date (YYYY-MM-DD), 1-30 nights after checkIn." },
        },
      },
      occupancies: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["rooms", "adults"],
          properties: {
            rooms: { type: "integer", minimum: 1, example: 1 },
            adults: { type: "integer", minimum: 1, example: 2 },
            children: { type: "integer", minimum: 0, default: 0, example: 0 },
          },
        },
      },
      hotels: {
        type: "object",
        properties: {
          hotel: {
            type: "array",
            maxItems: 25,
            items: { type: "integer" },
            description: "Up to 25 unique numeric Hotelbeds hotel codes (e.g. 10001-10005, or magic 99001-99005).",
          },
        },
      },
      destination: {
        type: "object",
        properties: {
          code: { type: "string", minLength: 2, maxLength: 5, example: "IST" },
        },
      },
    },
    example: {
      stay: { checkIn: "2027-06-10", checkOut: "2027-06-12" },
      occupancies: [{ rooms: 1, adults: 2, children: 0 }],
      hotels: { hotel: [10001, 10002] },
    },
  },

  HotelbedsAvailabilityResponse: {
    type: "object",
    required: ["auditData", "hotels"],
    properties: {
      auditData: ref("HotelbedsAuditData"),
      hotels: {
        type: "object",
        required: ["checkIn", "checkOut", "total", "hotels"],
        properties: {
          checkIn: ISO_DATE_SCHEMA,
          checkOut: ISO_DATE_SCHEMA,
          total: { type: "integer" },
          hotels: {
            type: "array",
            items: {
              type: "object",
              required: ["code", "name", "categoryCode", "destinationCode", "currency", "rooms"],
              properties: {
                code: { type: "integer" },
                name: { type: "string" },
                categoryCode: { type: "string" },
                categoryName: { type: "string" },
                destinationCode: { type: "string" },
                destinationName: { type: "string" },
                currency: ISO_CURRENCY_SCHEMA,
                minRate: { type: "string" },
                maxRate: { type: "string" },
                rooms: {
                  type: "array",
                  items: {
                    type: "object",
                    required: ["code", "name", "rates"],
                    properties: {
                      code: { type: "string" },
                      name: { type: "string" },
                      rates: {
                        type: "array",
                        items: {
                          type: "object",
                          required: ["rateKey", "rateClass", "rateType", "net", "boardCode", "boardName"],
                          properties: {
                            rateKey: { type: "string" },
                            rateClass: { type: "string", enum: ["NOR", "NRF"] },
                            rateType: { type: "string", enum: ["BOOKABLE", "RECHECK"] },
                            net: { type: "string" },
                            allotment: { type: "integer" },
                            paymentType: { type: "string" },
                            packaging: { type: "boolean" },
                            boardCode: { type: "string", enum: ["RO", "BB"] },
                            boardName: { type: "string" },
                            rooms: { type: "integer" },
                            adults: { type: "integer" },
                            children: { type: "integer" },
                            cancellationPolicies: {
                              type: "array",
                              items: {
                                type: "object",
                                properties: { amount: { type: "string" }, from: { type: "string", format: "date-time" } },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },

  HotelbedsCheckRatesRequest: {
    type: "object",
    required: ["rooms"],
    properties: {
      rooms: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["rateKey"],
          properties: {
            rateKey: { ...STORAGE_ID_SCHEMA, description: "RECHECK rateKey returned by POST /hotel-api/1.0/hotels." },
          },
        },
      },
    },
    example: {
      rooms: [{ rateKey: "20270610|20270612|W|10001|DBL.ST|NOR|BB|tk_hb_rk_demo01" }],
    },
  },

  HotelbedsCheckRatesResponse: {
    type: "object",
    required: ["auditData", "hotel"],
    properties: {
      auditData: ref("HotelbedsAuditData"),
      hotel: {
        type: "object",
        required: ["code", "name", "checkIn", "checkOut", "currency", "totalNet", "rooms"],
        properties: {
          code: { type: "integer" },
          name: { type: "string" },
          categoryCode: { type: "string" },
          destinationCode: { type: "string" },
          checkIn: ISO_DATE_SCHEMA,
          checkOut: ISO_DATE_SCHEMA,
          currency: ISO_CURRENCY_SCHEMA,
          totalNet: { type: "string" },
          rooms: { type: "array", items: { type: "object", additionalProperties: true } },
        },
      },
    },
  },

  HotelbedsCreateBookingRequest: {
    type: "object",
    required: ["holder", "clientReference", "rooms"],
    properties: {
      holder: {
        type: "object",
        required: ["name", "surname"],
        properties: {
          name: { type: "string", minLength: 1 },
          surname: { type: "string", minLength: 1, description: "Use 'DECLINE' to trigger simulated 402 PAYMENT_ERROR." },
        },
      },
      clientReference: {
        ...STORAGE_ID_SCHEMA,
        description: "Partner idempotency reference for the booking.",
      },
      rooms: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["rateKey"],
          properties: {
            rateKey: { ...STORAGE_ID_SCHEMA, description: "BOOKABLE rateKey from availability or /checkrates." },
            paxes: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  roomId: { type: "integer", minimum: 1, default: 1 },
                  type: { type: "string", enum: ["AD", "CH"], default: "AD" },
                  name: { type: "string" },
                  surname: { type: "string" },
                  age: { type: "integer", minimum: 0, maximum: 120 },
                },
              },
            },
          },
        },
      },
    },
    example: {
      holder: { name: "Ada", surname: "Lovelace" },
      clientReference: "TK-HB-2027-001",
      rooms: [
        {
          rateKey: "20270610|20270612|W|10001|DBL.ST|CHK|BB|tk_hb_chk_demo01",
          paxes: [{ roomId: 1, type: "AD", name: "Ada", surname: "Lovelace" }],
        },
      ],
    },
  },

  HotelbedsBookingResponse: {
    type: "object",
    required: ["auditData", "booking"],
    properties: {
      auditData: ref("HotelbedsAuditData"),
      booking: {
        type: "object",
        required: ["reference", "clientReference", "creationDate", "status", "holder", "hotel", "totalNet", "currency"],
        properties: {
          reference: { type: "string", example: "123-4567890" },
          clientReference: { type: "string" },
          creationDate: ISO_DATE_SCHEMA,
          status: { type: "string", enum: ["CONFIRMED", "CANCELLED"] },
          cancellationReference: { type: "string" },
          holder: {
            type: "object",
            required: ["name", "surname"],
            properties: { name: { type: "string" }, surname: { type: "string" } },
          },
          hotel: { type: "object", additionalProperties: true },
          totalNet: { type: "string" },
          currency: ISO_CURRENCY_SCHEMA,
        },
      },
    },
  },

  // ─── 4. Booking.com Demand API v3.3 / v3.1 ───────────────────────────────
  BookingAccommodationsSearchRequest: {
    type: "object",
    required: ["checkin", "checkout"],
    properties: {
      checkin: {
        ...ISO_DATE_SCHEMA,
        description: "Future check-in date (YYYY-MM-DD).",
        example: "2027-06-10",
      },
      checkout: {
        ...ISO_DATE_SCHEMA,
        description: "Check-out date (YYYY-MM-DD), 1-30 nights after checkin.",
        example: "2027-06-12",
      },
      booker: {
        type: "object",
        description: "Booker context (country and client platform) validated by Demand API v3.3.",
        properties: {
          country: {
            ...ISO_COUNTRY_SCHEMA,
            description: "Valid ISO 3166-1 alpha-2 country code (e.g. 'nl', 'gb', 'tr').",
            example: "nl",
          },
          platform: {
            type: "string",
            enum: ["desktop", "mobile", "tablet", "android", "ios"],
            description: "Client platform used by the booker.",
            example: "desktop",
          },
        },
      },
      guests: {
        type: "object",
        description: "Guest and room occupancy counts used to compute room-scaled totals.",
        properties: {
          number_of_adults: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            default: 2,
            example: 2,
          },
          number_of_rooms: {
            type: "integer",
            minimum: 1,
            maximum: 30,
            default: 1,
            example: 1,
          },
          children: {
            type: "array",
            items: { type: "integer", minimum: 0, maximum: 17 },
            description: "Optional list of child ages (0-17).",
            example: [],
          },
        },
      },
      accommodations: {
        type: "array",
        maxItems: 25,
        items: { type: "integer" },
        description: "Up to 25 unique numeric accommodation IDs (e.g. 10001-10003, or magic 99001-99005).",
        example: [10001, 10002],
      },
      city: {
        type: "integer",
        description: "Optional numeric Booking.com city identifier.",
        example: -2140479,
      },
      currency: {
        ...ISO_CURRENCY_SCHEMA,
        default: "EUR",
        example: "EUR",
      },
    },
    example: {
      checkin: "2027-06-10",
      checkout: "2027-06-12",
      booker: { country: "nl", platform: "desktop" },
      guests: { number_of_adults: 2, number_of_rooms: 1, children: [] },
      accommodations: [10001, 10002],
      currency: "EUR",
    },
  },

  BookingAccommodationsAvailabilityRequest: {
    type: "object",
    required: ["checkin", "checkout"],
    properties: {
      accommodation: {
        type: "integer",
        description: "Single numeric accommodation ID to check availability for.",
        example: 10001,
      },
      accommodations: {
        type: "array",
        maxItems: 25,
        items: { type: "integer" },
        description: "Optional list of up to 25 accommodation IDs if single 'accommodation' is omitted.",
      },
      checkin: {
        ...ISO_DATE_SCHEMA,
        description: "Future check-in date (YYYY-MM-DD).",
      },
      checkout: {
        ...ISO_DATE_SCHEMA,
        description: "Check-out date (YYYY-MM-DD), 1-30 nights after checkin.",
      },
      booker: {
        type: "object",
        properties: {
          country: ISO_COUNTRY_SCHEMA,
          platform: {
            type: "string",
            enum: ["desktop", "mobile", "tablet", "android", "ios"],
          },
        },
      },
      guests: {
        type: "object",
        properties: {
          number_of_adults: { type: "integer", minimum: 1, maximum: 30, default: 2 },
          number_of_rooms: { type: "integer", minimum: 1, maximum: 30, default: 1 },
          children: { type: "array", items: { type: "integer", minimum: 0, maximum: 17 } },
        },
      },
      currency: {
        ...ISO_CURRENCY_SCHEMA,
        default: "EUR",
      },
    },
    example: {
      accommodation: 10001,
      checkin: "2027-06-10",
      checkout: "2027-06-12",
      booker: { country: "nl", platform: "desktop" },
      guests: { number_of_adults: 2, number_of_rooms: 1 },
      currency: "EUR",
    },
  },

  BookingAccommodationsSearchResponse: {
    type: "object",
    required: ["request_id", "data"],
    properties: {
      request_id: { type: "string", example: "tk_bk_req_01234567" },
      data: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "name", "currency", "review_score", "products"],
          properties: {
            id: { type: "integer", example: 10001 },
            name: { type: "string", example: "TK Demo Bosphorus Grand Hotel" },
            currency: ISO_CURRENCY_SCHEMA,
            review_score: { type: "number", example: 9.1 },
            booker: {
              type: "object",
              properties: {
                country: { type: "string" },
                platform: { type: "string", enum: ["desktop", "mobile", "tablet", "android", "ios"] },
              },
            },
            products: {
              type: "array",
              items: {
                type: "object",
                required: ["id", "name", "number_of_rooms", "allocation", "policies", "price"],
                properties: {
                  id: { type: "string", example: "1000101_tk_bk_blk_a1b2c3" },
                  name: { type: "string" },
                  number_of_rooms: { type: "integer" },
                  allocation: {
                    type: "object",
                    properties: {
                      number_of_rooms: { type: "integer" },
                      number_of_adults: { type: "integer" },
                    },
                  },
                  policies: {
                    type: "object",
                    properties: {
                      cancellation: {
                        type: "object",
                        properties: {
                          type: { type: "string" },
                          free_cancellation_until: { type: ["string", "null"], format: "date-time" },
                        },
                      },
                      meal_plan: {
                        type: "object",
                        properties: {
                          meals: { type: "array", items: { type: "string" } },
                          plan: { type: "string" },
                        },
                      },
                    },
                  },
                  price: {
                    type: "object",
                    required: ["book", "total", "currency"],
                    properties: {
                      book: { type: "number" },
                      total: { type: "number" },
                      currency: ISO_CURRENCY_SCHEMA,
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },

  BookingOrderPreviewRequest: {
    type: "object",
    required: ["products"],
    properties: {
      accommodation: { type: "integer", example: 10001 },
      products: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["id"],
          properties: {
            id: { ...STORAGE_ID_SCHEMA, description: "Product/block ID returned by accommodations search or availability." },
            allocation: {
              type: "object",
              properties: {
                number_of_adults: { type: "integer", minimum: 1, maximum: 30 },
              },
            },
          },
        },
      },
    },
    example: {
      accommodation: 10001,
      products: [{ id: "1000101_tk_bk_blk_a1b2c3", allocation: { number_of_adults: 2 } }],
    },
  },

  BookingOrderPreviewResponse: {
    type: "object",
    required: ["request_id", "data"],
    properties: {
      request_id: { type: "string" },
      data: {
        type: "object",
        required: ["order_token", "price_changed", "accommodation", "checkin", "checkout", "number_of_rooms", "price", "policies"],
        properties: {
          order_token: { type: "string", example: "tk_bk_ord_0123456789" },
          price_changed: { type: "boolean" },
          accommodation: { type: "integer" },
          checkin: ISO_DATE_SCHEMA,
          checkout: ISO_DATE_SCHEMA,
          number_of_rooms: { type: "integer" },
          price: {
            type: "object",
            required: ["book", "total", "currency"],
            properties: {
              book: { type: "number" },
              total: { type: "number" },
              currency: ISO_CURRENCY_SCHEMA,
            },
          },
          policies: { type: "object", additionalProperties: true },
        },
      },
    },
  },

  BookingOrderCreateRequest: {
    type: "object",
    required: ["order_token", "booker"],
    properties: {
      order_token: { ...STORAGE_ID_SCHEMA, description: "Single-use order_token obtained from /orders/preview." },
      reservation_reference: {
        ...STORAGE_ID_SCHEMA,
        description: "Optional partner reference for idempotent order creation.",
      },
      booker: {
        type: "object",
        required: ["first_name", "last_name", "email"],
        properties: {
          first_name: { type: "string", minLength: 1 },
          last_name: { type: "string", minLength: 1 },
          email: {
            type: "string",
            format: "email",
            description: "Use 'decline@mock.travelkit.dev' to trigger 402 payment_failed.",
          },
        },
      },
      payment: {
        type: "object",
        properties: {
          method: { type: "string", example: "card" },
        },
      },
    },
    example: {
      order_token: "tk_bk_ord_0123456789",
      reservation_reference: "TK-BK-2027-001",
      booker: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
      payment: { method: "card" },
    },
  },

  BookingOrderLookupRequest: {
    type: "object",
    required: ["order"],
    properties: {
      order: { ...STORAGE_ID_SCHEMA, description: "Order ID returned by /orders/create (e.g. bk_ord_1234567890)." },
      order_id: { ...STORAGE_ID_SCHEMA, description: "Accepted alias for 'order'." },
    },
    example: {
      order: "bk_ord_1234567890",
    },
  },

  BookingOrderResponse: {
    type: "object",
    required: ["request_id", "data"],
    properties: {
      request_id: { type: "string" },
      data: {
        type: "object",
        required: [
          "order_id",
          "reservation_id",
          "pin_code",
          "status",
          "accommodation_id",
          "accommodation_name",
          "checkin",
          "checkout",
          "number_of_rooms",
          "booker",
          "price",
          "created_at",
        ],
        properties: {
          order_id: { type: "string", example: "bk_ord_1234567890" },
          reservation_id: { type: "integer", example: 4829103847 },
          pin_code: { type: "string", example: "4821" },
          status: { type: "string", enum: ["booked", "cancelled"] },
          accommodation_id: { type: "integer" },
          accommodation_name: { type: "string" },
          checkin: ISO_DATE_SCHEMA,
          checkout: ISO_DATE_SCHEMA,
          number_of_rooms: { type: "integer" },
          booker: {
            type: "object",
            properties: {
              first_name: { type: "string" },
              last_name: { type: "string" },
              email: { type: "string", format: "email" },
            },
          },
          price: {
            type: "object",
            properties: { total: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
          },
          created_at: { type: "string", format: "date-time" },
          cancelled_at: { type: "string", format: "date-time" },
        },
      },
    },
  },

  // ─── 5. GetYourGuide Partner API v1 ──────────────────────────────────────
  GetYourGuideToursResponse: {
    type: "object",
    required: ["_metadata", "data"],
    properties: {
      _metadata: {
        type: "object",
        required: ["totalCount"],
        properties: { totalCount: { type: "integer" } },
      },
      data: {
        type: "object",
        required: ["tours"],
        properties: {
          tours: {
            type: "array",
            items: {
              type: "object",
              required: ["tour_id", "title", "city", "country", "duration_minutes", "price"],
              properties: {
                tour_id: { type: "integer", example: 50001 },
                title: { type: "string" },
                city: { type: "string" },
                country: ISO_COUNTRY_SCHEMA,
                duration_minutes: { type: "integer" },
                price: {
                  type: "object",
                  properties: {
                    values: { type: "object", properties: { amount: { type: "number" } } },
                    currency: ISO_CURRENCY_SCHEMA,
                  },
                },
              },
            },
          },
        },
      },
    },
  },

  GetYourGuideAvailabilityResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["availabilities"],
        properties: {
          tour_id: { type: "integer" },
          availabilities: {
            type: "array",
            items: {
              type: "object",
              required: ["start_time", "vacancies", "retail_price", "currency"],
              properties: {
                start_time: { type: "string", format: "date-time" },
                vacancies: { type: "integer", minimum: 0 },
                retail_price: { type: "number" },
                currency: ISO_CURRENCY_SCHEMA,
              },
            },
          },
        },
      },
    },
  },

  GetYourGuideCreateCartRequest: {
    type: "object",
    required: ["tour_id", "start_time"],
    properties: {
      tour_id: {
        type: "integer",
        description: "Numeric tour ID (e.g. 50001-50003, or magic 99001-99005).",
      },
      start_time: {
        type: "string",
        format: "date-time",
        description: "ISO 8601 start time from tour availability.",
      },
      participants: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        default: 2,
      },
    },
    example: {
      tour_id: 50001,
      start_time: "2027-06-15T10:00:00Z",
      participants: 2,
    },
  },

  GetYourGuideCartResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["cart_id", "tour_id", "start_time", "participants", "total_price", "currency", "price_changed", "expires_at"],
        properties: {
          cart_id: { type: "string", example: "tk_gyg_cart_01234567" },
          tour_id: { type: "integer" },
          start_time: { type: "string", format: "date-time" },
          participants: { type: "integer" },
          total_price: { type: "number" },
          currency: ISO_CURRENCY_SCHEMA,
          price_changed: { type: "boolean" },
          expires_at: { type: "string", format: "date-time" },
        },
      },
    },
  },

  GetYourGuideCreateBookingRequest: {
    type: "object",
    required: ["cart_id", "traveler"],
    properties: {
      cart_id: { ...STORAGE_ID_SCHEMA, description: "Held shopping cart ID returned by POST /1/carts." },
      traveler: {
        type: "object",
        required: ["first_name", "last_name", "email"],
        properties: {
          first_name: { type: "string", minLength: 1 },
          last_name: { type: "string", minLength: 1 },
          email: {
            type: "string",
            format: "email",
            description: "Use 'decline@mock.travelkit.dev' to trigger 402 PAYMENT_FAILED.",
          },
        },
      },
    },
    example: {
      cart_id: "tk_gyg_cart_01234567",
      traveler: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" },
    },
  },

  GetYourGuideBookingResponse: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        required: ["booking"],
        properties: {
          booking: {
            type: "object",
            required: [
              "booking_id",
              "booking_hash",
              "status",
              "tour_id",
              "tour_title",
              "start_time",
              "participants",
              "traveler",
              "total_price",
              "currency",
              "voucher_code",
              "created_at",
            ],
            properties: {
              booking_id: { type: "string", example: "GYG123456789" },
              booking_hash: { type: "string" },
              status: { type: "string", enum: ["confirmed", "cancelled"] },
              tour_id: { type: "integer" },
              tour_title: { type: "string" },
              start_time: { type: "string", format: "date-time" },
              participants: { type: "integer" },
              traveler: {
                type: "object",
                properties: {
                  first_name: { type: "string" },
                  last_name: { type: "string" },
                  email: { type: "string", format: "email" },
                },
              },
              total_price: { type: "number" },
              currency: ISO_CURRENCY_SCHEMA,
              voucher_code: { type: "string", example: "TK-VCH-123456" },
              created_at: { type: "string", format: "date-time" },
              cancelled_at: { type: "string", format: "date-time" },
            },
          },
        },
      },
    },
  },

  // ─── 6. Apaleo PMS API v1 ────────────────────────────────────────────────
  ApaleoOAuthTokenRequest: {
    type: "object",
    required: ["grant_type"],
    properties: {
      grant_type: { type: "string", enum: ["client_credentials"] },
      client_id: {
        type: "string",
        description: `Demo client ID (${APALEO_DEMO_CLIENT_ID} or any tk_<name>). Optional when sent via HTTP Basic Authorization header.`,
      },
      client_secret: {
        type: "string",
        description: `Demo client secret (${APALEO_DEMO_CLIENT_SECRET} or tk_<name>_secret). Optional when sent via HTTP Basic Authorization header.`,
      },
    },
    example: {
      grant_type: "client_credentials",
      client_id: APALEO_DEMO_CLIENT_ID,
      client_secret: APALEO_DEMO_CLIENT_SECRET,
    },
  },

  ApaleoOffersResponse: {
    type: "object",
    required: ["property", "offers"],
    properties: {
      property: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string", example: "MUC" },
          name: { type: "string" },
        },
      },
      offers: {
        type: "array",
        items: {
          type: "object",
          required: ["arrival", "departure", "unitGroup", "ratePlan", "availableUnits", "totalGrossAmount"],
          properties: {
            arrival: { type: "string", format: "date-time" },
            departure: { type: "string", format: "date-time" },
            unitGroup: {
              type: "object",
              properties: { id: { type: "string" }, code: { type: "string" }, name: { type: "string" } },
            },
            ratePlan: {
              type: "object",
              properties: {
                id: { type: "string" },
                code: { type: "string" },
                name: { type: "string" },
                isSubjectToCityTax: { type: "boolean" },
              },
            },
            availableUnits: { type: "integer", minimum: 0 },
            totalGrossAmount: {
              type: "object",
              required: ["amount", "currency"],
              properties: { amount: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
            },
          },
        },
      },
    },
  },

  ApaleoCreateBookingRequest: {
    type: "object",
    required: ["booker", "reservations"],
    properties: {
      booker: {
        type: "object",
        required: ["lastName"],
        properties: {
          firstName: { type: "string" },
          lastName: { type: "string", minLength: 1 },
          email: {
            type: "string",
            format: "email",
            description: "Use 'decline@mock.travelkit.dev' to trigger 402 Payment Failed.",
          },
        },
      },
      reservations: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["arrival", "departure", "ratePlanId"],
          properties: {
            arrival: { ...ISO_DATE_SCHEMA, description: "Arrival date (YYYY-MM-DD or ISO date-time)." },
            departure: { ...ISO_DATE_SCHEMA, description: "Departure date (YYYY-MM-DD or ISO date-time)." },
            adults: { type: "integer", minimum: 1, maximum: 50, default: 2 },
            ratePlanId: {
              type: "string",
              minLength: 1,
              description: "Rate plan ID from GET /booking/v1/offers (prefix TKSO triggers 422 Sold Out).",
            },
            primaryGuest: {
              type: "object",
              properties: {
                firstName: { type: "string" },
                lastName: { type: "string" },
                email: { type: "string", format: "email" },
              },
            },
          },
        },
      },
    },
    example: {
      booker: { firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" },
      reservations: [
        {
          arrival: "2027-06-10",
          departure: "2027-06-12",
          adults: 2,
          ratePlanId: "MUC-FLEX-BB",
        },
      ],
    },
  },

  ApaleoCreateBookingResponse: {
    type: "object",
    required: ["id", "reservationIds"],
    properties: {
      id: { type: "string", example: "TK123456" },
      reservationIds: {
        type: "array",
        items: {
          type: "object",
          required: ["id"],
          properties: { id: { type: "string", example: "TK123456-1" } },
        },
      },
    },
  },

  ApaleoReservationResponse: {
    type: "object",
    required: [
      "id",
      "bookingId",
      "propertyId",
      "status",
      "arrival",
      "departure",
      "adults",
      "ratePlanId",
      "totalGrossAmount",
      "primaryGuest",
      "folioId",
      "created",
    ],
    properties: {
      id: { type: "string", example: "TK123456-1" },
      bookingId: { type: "string", example: "TK123456" },
      propertyId: { type: "string", example: "MUC" },
      status: { type: "string", enum: ["Confirmed", "Canceled"] },
      arrival: { type: "string" },
      departure: { type: "string" },
      adults: { type: "integer" },
      ratePlanId: { type: "string" },
      totalGrossAmount: {
        type: "object",
        properties: { amount: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
      },
      primaryGuest: {
        type: "object",
        properties: {
          firstName: { type: "string" },
          lastName: { type: "string" },
          email: { type: "string", format: "email" },
        },
      },
      folioId: { type: "string", example: "TK123456-1-1" },
      created: { type: "string", format: "date-time" },
      canceled: { type: "string", format: "date-time" },
    },
  },

  ApaleoFolioResponse: {
    type: "object",
    required: ["id", "reservationId", "status", "balance", "charges"],
    properties: {
      id: { type: "string", example: "TK123456-1-1" },
      reservationId: { type: "string", example: "TK123456-1" },
      status: { type: "string", enum: ["Open", "Closed"] },
      balance: {
        type: "object",
        required: ["amount", "currency"],
        properties: { amount: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
      },
      charges: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "serviceType", "name", "amount"],
          properties: {
            id: { type: "string" },
            serviceType: { type: "string" },
            name: { type: "string" },
            amount: {
              type: "object",
              properties: { amount: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
            },
          },
        },
      },
    },
  },

  // ─── 7. Airwallex Issuing API v1 ─────────────────────────────────────────
  AirwallexLoginResponse: {
    type: "object",
    required: ["token", "expires_at"],
    properties: {
      token: { type: "string", description: "Signed demo Airwallex Bearer token." },
      expires_at: { type: "string", format: "date-time" },
    },
    example: {
      token: "tk_awx_at_demo_signed_token",
      expires_at: "2027-01-15T12:30:00.000Z",
    },
  },

  AirwallexCreateCardRequest: {
    type: "object",
    required: ["request_id"],
    properties: {
      request_id: { ...STORAGE_ID_SCHEMA, description: "Unique idempotency request ID." },
      form_factor: { type: "string", enum: ["VIRTUAL"], default: "VIRTUAL" },
      usage: { type: "string", enum: ["SINGLE_USE", "MULTI_USE"], default: "SINGLE_USE" },
      authorization_controls: {
        type: "object",
        properties: {
          transaction_limits: {
            type: "object",
            properties: {
              currency: { ...ISO_CURRENCY_SCHEMA, default: "EUR" },
              limits: {
                type: "array",
                minItems: 1,
                items: {
                  type: "object",
                  required: ["amount"],
                  properties: {
                    amount: { type: "number", exclusiveMinimum: 0, example: 500 },
                    interval: { type: "string", enum: ["PER_TRANSACTION", "DAILY", "ALL_TIME"], default: "ALL_TIME" },
                  },
                },
              },
            },
          },
          allowed_currencies: {
            type: "array",
            minItems: 1,
            items: ISO_CURRENCY_SCHEMA,
          },
        },
      },
      metadata: {
        type: "object",
        properties: {
          booking_reference: { type: "string" },
        },
      },
    },
    example: {
      request_id: "tk-vcc-req-001",
      form_factor: "VIRTUAL",
      usage: "SINGLE_USE",
      authorization_controls: {
        transaction_limits: { currency: "EUR", limits: [{ amount: 500, interval: "ALL_TIME" }] },
        allowed_currencies: ["EUR"],
      },
      metadata: { booking_reference: "TK-HOTEL-001" },
    },
  },

  AirwallexVirtualCard: {
    type: "object",
    required: [
      "card_id",
      "card_number",
      "last4",
      "expiry_month",
      "expiry_year",
      "cvv",
      "card_status",
      "form_factor",
      "usage",
      "currency",
      "limit_minor",
      "remaining_minor",
      "allowed_currencies",
      "transactions",
      "created_at",
    ],
    properties: {
      card_id: { type: "string", example: "tk_vcc_01234567" },
      card_number: { type: "string", enum: ["4242424242424242", "4111111111111111"] },
      last4: { type: "string", example: "4242" },
      expiry_month: { type: "integer", minimum: 1, maximum: 12 },
      expiry_year: { type: "integer" },
      cvv: { type: "string", example: "000" },
      card_status: { type: "string", enum: ["ACTIVE", "INACTIVE", "CLOSED"] },
      form_factor: { type: "string", enum: ["VIRTUAL"] },
      usage: { type: "string", enum: ["SINGLE_USE", "MULTI_USE"] },
      currency: ISO_CURRENCY_SCHEMA,
      limit_minor: { type: "integer", minimum: 0 },
      remaining_minor: { type: "integer", minimum: 0 },
      allowed_currencies: { type: "array", items: ISO_CURRENCY_SCHEMA },
      booking_reference: { type: "string" },
      transactions: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          required: ["transaction_id", "merchant_name", "amount", "currency", "status", "created_at"],
          properties: {
            transaction_id: { type: "string" },
            merchant_name: { type: "string" },
            amount: { type: "number" },
            currency: ISO_CURRENCY_SCHEMA,
            status: { type: "string", enum: ["APPROVED", "DECLINED"] },
            decline_reason: { type: "string" },
            created_at: { type: "string", format: "date-time" },
          },
        },
      },
      created_at: { type: "string", format: "date-time" },
    },
  },

  AirwallexSimulateAuthorizationRequest: {
    type: "object",
    required: ["card_id", "amount", "currency"],
    properties: {
      card_id: { ...STORAGE_ID_SCHEMA, description: "Virtual card ID returned by /api/v1/issuing/cards/create." },
      amount: { type: "number", exclusiveMinimum: 0, example: 250.5 },
      currency: ISO_CURRENCY_SCHEMA,
      merchant_name: { type: "string", maxLength: 128, example: "TK Demo Bosphorus Grand Hotel" },
    },
    example: {
      card_id: "tk_vcc_01234567",
      amount: 250.5,
      currency: "EUR",
      merchant_name: "TK Demo Bosphorus Grand Hotel",
    },
  },

  AirwallexSimulateAuthorizationResponse: {
    type: "object",
    required: [
      "transaction_id",
      "merchant_name",
      "amount",
      "currency",
      "status",
      "created_at",
      "card_id",
      "card_status",
      "remaining_limit",
    ],
    properties: {
      transaction_id: { type: "string", example: "tk_tx_01234567" },
      merchant_name: { type: "string" },
      amount: { type: "number" },
      currency: ISO_CURRENCY_SCHEMA,
      status: { type: "string", enum: ["APPROVED", "DECLINED"] },
      decline_reason: {
        type: "string",
        enum: ["CARD_CLOSED", "CURRENCY_NOT_ALLOWED", "LIMIT_EXCEEDED", "SCENARIO_DECLINED"],
      },
      created_at: { type: "string", format: "date-time" },
      card_id: { type: "string" },
      card_status: { type: "string", enum: ["ACTIVE", "INACTIVE", "CLOSED"] },
      remaining_limit: { type: "number" },
    },
  },

  AirwallexUpdateCardRequest: {
    type: "object",
    required: ["card_status"],
    properties: {
      card_status: { type: "string", enum: ["ACTIVE", "INACTIVE", "CLOSED"] },
    },
    example: {
      card_status: "INACTIVE",
    },
  },

  // ─── 8. Rail Europe ERA API v1 ───────────────────────────────────────────
  RailEuropeOAuthTokenRequest: {
    type: "object",
    required: ["grant_type", "client_id", "client_secret"],
    properties: {
      grant_type: { type: "string", enum: ["client_credentials"] },
      client_id: { type: "string", description: `Demo ERA client ID (${ERA_DEMO_CLIENT_ID} or tk_<name>).` },
      client_secret: { type: "string", description: `Demo ERA client secret (${ERA_DEMO_CLIENT_SECRET} or tk_<name>_secret).` },
    },
    example: {
      grant_type: "client_credentials",
      client_id: ERA_DEMO_CLIENT_ID,
      client_secret: ERA_DEMO_CLIENT_SECRET,
    },
  },

  RailEuropeSearchRequest: {
    type: "object",
    required: ["legs"],
    properties: {
      legs: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["origin", "destination", "departure"],
          properties: {
            origin: {
              type: "object",
              required: ["code"],
              properties: {
                code: { type: "string", description: "UIC station code or ERA place alias (e.g. 'FR:paris', '8727100')." },
              },
            },
            destination: {
              type: "object",
              required: ["code"],
              properties: {
                code: { type: "string", description: "UIC station code, ERA alias (e.g. 'GB:london'), or magic 99001-99005." },
              },
            },
            departure: {
              type: "string",
              format: "date-time",
              description: "Local or UTC ISO 8601 departure timestamp.",
              example: "2027-06-15T09:00:00",
            },
          },
        },
      },
      travelers: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          properties: {
            age: { type: "integer", minimum: 0, maximum: 120, example: 32 },
          },
        },
      },
    },
    example: {
      legs: [
        {
          origin: { code: "FR:paris" },
          destination: { code: "GB:london" },
          departure: "2027-06-15T09:00:00",
        },
      ],
      travelers: [{ age: 32 }],
    },
  },

  RailEuropeSearchResponse: {
    type: "object",
    required: ["id", "offers"],
    properties: {
      id: { type: "string", example: "tk_era_srch_01234567" },
      offers: {
        type: "array",
        items: {
          type: "object",
          required: ["id", "location", "origin", "destination", "departure", "arrival", "carrier", "trainNumber", "comfortCategory", "prices"],
          properties: {
            id: { type: "string" },
            location: { type: "string" },
            origin: { type: "object", properties: { code: { type: "string" }, label: { type: "string" } } },
            destination: { type: "object", properties: { code: { type: "string" }, label: { type: "string" } } },
            departure: { type: "string" },
            arrival: { type: "string" },
            carrier: { type: "string" },
            trainNumber: { type: "string" },
            comfortCategory: {
              type: "object",
              properties: {
                code: { type: "string", enum: ["STANDARD", "PREMIER"] },
                label: { type: "string" },
              },
            },
            prices: {
              type: "object",
              properties: {
                total: {
                  type: "object",
                  properties: {
                    billing: {
                      type: "object",
                      properties: { value: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },

  RailEuropePrebookRequest: {
    type: "object",
    required: ["items"],
    properties: {
      items: {
        type: "array",
        minItems: 1,
        items: {
          type: "object",
          required: ["offerLocations"],
          properties: {
            offerLocations: {
              type: "array",
              minItems: 1,
              items: STORAGE_ID_SCHEMA,
            },
          },
        },
      },
      travelers: {
        type: "array",
        items: {
          type: "object",
          properties: {
            firstName: { type: "string" },
            lastName: { type: "string" },
            email: { type: "string", format: "email" },
          },
        },
      },
    },
    example: {
      items: [{ offerLocations: ["/offers/point-to-point/searches/tk_era_srch_01/offers/tk_era_off_01"] }],
      travelers: [{ firstName: "Ada", lastName: "Lovelace", email: "ada@example.com" }],
    },
  },

  RailEuropeBookingResponse: {
    type: "object",
    required: [
      "id",
      "bookingReference",
      "bookingStatus",
      "offerLocation",
      "origin",
      "destination",
      "departure",
      "trainNumber",
      "totalPrice",
      "travelers",
      "tickets",
      "createdAt",
    ],
    properties: {
      id: { type: "string", example: "tk_era_bk_01234567" },
      bookingReference: { type: "string", example: "ERA123456" },
      bookingStatus: { type: "string", enum: ["PREBOOKED", "INVOICED", "REFUNDED"] },
      offerLocation: { type: "string" },
      origin: { type: "string" },
      destination: { type: "string" },
      departure: { type: "string" },
      trainNumber: { type: "string" },
      totalPrice: {
        type: "object",
        properties: { amount: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
      },
      travelers: {
        type: "array",
        items: {
          type: "object",
          properties: {
            firstName: { type: "string" },
            lastName: { type: "string" },
            email: { type: "string", format: "email" },
          },
        },
      },
      tickets: {
        type: "array",
        items: {
          type: "object",
          properties: {
            ticketNumber: { type: "string" },
            coach: { type: "string" },
            seat: { type: "string" },
          },
        },
      },
      priceChanged: { type: "boolean" },
      createdAt: { type: "string", format: "date-time" },
      confirmedAt: { type: "string", format: "date-time" },
      refundedAt: { type: "string", format: "date-time" },
    },
  },

  RailEuropeRefundResponse: {
    type: "object",
    required: ["id", "bookingId", "status", "refundAmount"],
    properties: {
      id: { type: "string", example: "tk_era_ref_01234567" },
      bookingId: { type: "string" },
      status: { type: "string", enum: ["CONFIRMED"] },
      refundAmount: {
        type: "object",
        required: ["amount", "currency"],
        properties: { amount: { type: "number" }, currency: ISO_CURRENCY_SCHEMA },
      },
    },
  },

  // ─── 9. Avis Budget Group Cars API v2 ────────────────────────────────────
  AvisBudgetOAuthTokenRequest: {
    type: "object",
    required: ["grant_type", "client_id", "client_secret"],
    properties: {
      grant_type: { type: "string", enum: ["client_credentials"] },
      client_id: { type: "string", description: `Demo ABG client ID (${ABG_DEMO_CLIENT_ID} or tk_<name>).` },
      client_secret: { type: "string", description: `Demo ABG client secret (${ABG_DEMO_CLIENT_SECRET} or tk_<name>_secret).` },
    },
    example: {
      grant_type: "client_credentials",
      client_id: ABG_DEMO_CLIENT_ID,
      client_secret: ABG_DEMO_CLIENT_SECRET,
    },
  },

  AvisBudgetLocationsResponse: {
    type: "object",
    required: ["locations"],
    properties: {
      locations: {
        type: "array",
        items: {
          type: "object",
          required: ["brand", "code", "name", "airport_location", "address", "hours"],
          properties: {
            brand: { type: "string", enum: ["Avis", "Budget", "Payless"] },
            code: { type: "string", example: "IST" },
            name: { type: "string" },
            airport_location: { type: "boolean" },
            address: {
              type: "object",
              properties: { city: { type: "string" }, country_code: ISO_COUNTRY_SCHEMA },
            },
            hours: { type: "string" },
          },
        },
      },
    },
  },

  AvisBudgetVehiclesResponse: {
    type: "object",
    required: ["reservation", "vehicles"],
    properties: {
      status: {
        type: "object",
        properties: { request_time: { type: "string", format: "date-time" } },
      },
      reservation: {
        type: "object",
        properties: {
          brand: { type: "string", enum: ["Avis", "Budget", "Payless"] },
          pickup_location: {
            oneOf: [
              { type: "string" },
              { type: "object", properties: { code: { type: "string" }, name: { type: "string" } } },
            ],
          },
          dropoff_location: {
            oneOf: [
              { type: "string" },
              { type: "object", properties: { code: { type: "string" } } },
            ],
          },
          pickup_date: { type: "string" },
          dropoff_date: { type: "string" },
          rental_days: { type: "integer" },
        },
      },
      vehicles: {
        type: "array",
        items: {
          type: "object",
          required: ["category", "features", "rate_totals"],
          properties: {
            category: {
              type: "object",
              properties: {
                name: { type: "string" },
                vehicle_class_code: { type: "string", pattern: "^[A-Z]{4}$", example: "CDAR" },
                make_model: { type: "string" },
                vehicle_transmission: { type: "string", enum: ["Automatic", "Manual"] },
                fuel_type: { type: "string" },
                air_conditioned: { type: "boolean" },
                body_type: { type: "string" },
              },
            },
            features: {
              type: "object",
              properties: {
                mileage: { type: "string" },
                fuel_policy: { type: "string" },
                cdw_included: { type: "boolean" },
                free_cancellation_hours: { type: "integer" },
              },
            },
            rate_totals: {
              type: "object",
              properties: {
                rate: {
                  type: "object",
                  properties: {
                    rate_code: { type: "string" },
                    currency: ISO_CURRENCY_SCHEMA,
                    daily_rate: { type: "string" },
                    one_way_fee: { type: "string" },
                  },
                },
                pay_later: {
                  type: "object",
                  properties: { reservation_total: { type: "string" }, currency: ISO_CURRENCY_SCHEMA },
                },
                pay_now: {
                  type: "object",
                  properties: { reservation_total: { type: "string" }, currency: ISO_CURRENCY_SCHEMA },
                },
              },
            },
          },
        },
      },
    },
  },

  AvisBudgetCreateReservationRequest: {
    type: "object",
    required: ["rate_code", "driver"],
    properties: {
      brand: { type: "string", enum: ["Avis", "Budget", "Payless"], default: "Avis" },
      rate_code: { ...STORAGE_ID_SCHEMA, description: "Rate code returned by GET /cars/catalog/v2/vehicles." },
      vehicle_class_code: {
        type: "string",
        minLength: 4,
        maxLength: 4,
        pattern: "^[A-Z]{4}$",
        description: "Optional 4-letter ACRISS class; must match rate_code class when provided.",
      },
      driver: {
        type: "object",
        required: ["first_name", "last_name", "email"],
        properties: {
          first_name: { type: "string", minLength: 1 },
          last_name: { type: "string", minLength: 1 },
          email: {
            type: "string",
            format: "email",
            description: "Use 'decline@mock.travelkit.dev' to trigger 402 PAYMENT_DECLINED.",
          },
          age: { type: "integer", minimum: 18, maximum: 99, example: 32 },
        },
      },
      idempotency_key: {
        ...STORAGE_ID_SCHEMA,
        description: "Optional body idempotency key.",
      },
    },
    example: {
      brand: "Avis",
      rate_code: "TKAVCDAR1234",
      vehicle_class_code: "CDAR",
      driver: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com", age: 32 },
    },
  },

  AvisBudgetReservationResponse: {
    type: "object",
    required: ["reservation"],
    properties: {
      reservation: {
        type: "object",
        required: [
          "confirmationNumber",
          "status",
          "brand",
          "pickupLocation",
          "dropoffLocation",
          "pickupDate",
          "dropoffDate",
          "vehicleClassCode",
          "category",
          "exampleModel",
          "rateCode",
          "total",
          "driver",
          "createdAt",
        ],
        properties: {
          confirmationNumber: { type: "string", example: "ABG10293847TR" },
          status: { type: "string", enum: ["Confirmed", "Cancelled"] },
          brand: { type: "string", enum: ["Avis", "Budget", "Payless"] },
          pickupLocation: { type: "string" },
          dropoffLocation: { type: "string" },
          pickupDate: { type: "string" },
          dropoffDate: { type: "string" },
          vehicleClassCode: { type: "string" },
          category: { type: "string" },
          exampleModel: { type: "string" },
          rateCode: { type: "string" },
          total: {
            type: "object",
            properties: { amount: { type: "string" }, currency: ISO_CURRENCY_SCHEMA },
          },
          driver: {
            type: "object",
            properties: {
              first_name: { type: "string" },
              last_name: { type: "string" },
              email: { type: "string", format: "email" },
              age: { type: "integer" },
            },
          },
          createdAt: { type: "string", format: "date-time" },
          cancelledAt: { type: "string", format: "date-time" },
        },
      },
    },
  },

  // ─── 10. Amadeus Self-Service Compatibility Schemas ──────────────────────
  AmadeusTokenRequest: {
    type: "object",
    required: ["grant_type", "client_id", "client_secret"],
    properties: {
      grant_type: { type: "string", enum: ["client_credentials"] },
      client_id: { type: "string" },
      client_secret: { type: "string" },
    },
    example: {
      grant_type: "client_credentials",
      client_id: AMADEUS_DEMO_CLIENT_ID,
      client_secret: AMADEUS_DEMO_CLIENT_SECRET,
    },
  },
  AmadeusTokenResponse: {
    type: "object",
    properties: {
      type: { type: "string" },
      token_type: { type: "string" },
      access_token: { type: "string" },
      expires_in: { type: "integer" },
      state: { type: "string" },
    },
  },
  AmadeusFlightOffersResponse: {
    type: "object",
    properties: {
      meta: { type: "object", properties: { count: { type: "integer" } } },
      data: {
        type: "array",
        items: {
          type: "object",
          properties: {
            type: { type: "string" },
            id: { type: "string" },
            price: {
              type: "object",
              properties: { currency: ISO_CURRENCY_SCHEMA, total: { type: "string" }, grandTotal: { type: "string" } },
            },
          },
        },
      },
    },
  },
  AmadeusPricingRequest: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["flight-offers-pricing"] },
          flightOffers: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
        },
      },
    },
    example: {
      data: {
        type: "flight-offers-pricing",
        flightOffers: [{ type: "flight-offer", id: "1", price: { currency: "EUR", total: "220.00" } }],
      },
    },
  },
  AmadeusPricingResponse: {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: {
          type: { type: "string" },
          flightOffers: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
        },
      },
      warnings: { type: "array", items: { type: "object", properties: { code: { type: "integer" }, title: { type: "string" } } } },
    },
  },
  AmadeusCreateOrderRequest: {
    type: "object",
    required: ["data"],
    properties: {
      data: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["flight-order"] },
          flightOffers: { type: "array", items: { type: "object", properties: { id: { type: "string" } } } },
          travelers: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: { type: "string" },
                name: { type: "object", properties: { firstName: { type: "string" }, lastName: { type: "string" } } },
              },
            },
          },
        },
      },
    },
    example: {
      data: {
        type: "flight-order",
        flightOffers: [{ type: "flight-offer", id: "1", price: { currency: "EUR", total: "220.00" } }],
        travelers: [{ id: "1", name: { firstName: "ADA", lastName: "LOVELACE" }, contact: { emailAddress: "ada@example.test" } }],
      },
    },
  },
  AmadeusFlightOrderResponse: {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: {
          type: { type: "string" },
          id: { type: "string" },
          status: { type: "string" },
          associatedRecords: { type: "array", items: { type: "object", properties: { reference: { type: "string" } } } },
        },
      },
    },
  },

  // ─── 11. OCTO Open Connectivity Standard Schemas ─────────────────────────
  OctoCapabilitiesResponse: {
    type: "array",
    items: {
      type: "object",
      properties: { id: { type: "string" }, revision: { type: "integer" }, required: { type: "boolean" } },
    },
  },
  OctoProductsResponse: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id: { type: "string" },
        internalName: { type: "string" },
        timeZone: { type: "string" },
      },
    },
  },
  OctoAvailabilityRequest: {
    type: "object",
    required: ["productId", "localDateStart"],
    properties: {
      productId: { type: "string" },
      optionId: { type: "string" },
      localDateStart: ISO_DATE_SCHEMA,
      localDateEnd: ISO_DATE_SCHEMA,
      currency: ISO_CURRENCY_SCHEMA,
    },
    example: {
      productId: "prod_tk_bosphorus_cruise",
      optionId: "opt_standard",
      localDateStart: "2027-06-15",
      localDateEnd: "2027-06-15",
      currency: "EUR",
    },
  },
  OctoAvailabilityResponse: {
    type: "array",
    items: {
      type: "object",
      properties: {
        id: { type: "string" },
        status: { type: "string" },
        vacancies: { type: "integer" },
        localDateTimeStart: { type: "string" },
      },
    },
  },
  OctoCreateBookingRequest: {
    type: "object",
    required: ["productId", "optionId", "availabilityId", "unitItems"],
    properties: {
      productId: { type: "string" },
      optionId: { type: "string" },
      availabilityId: { type: "string" },
      resellerReference: { type: "string" },
      unitItems: { type: "array", items: { type: "object", properties: { unitId: { type: "string" } } } },
    },
    example: {
      productId: "prod_tk_bosphorus_cruise",
      optionId: "opt_standard",
      availabilityId: "2027-06-15T10:00:00Z",
      unitItems: [{ unitId: "unit_adult" }, { unitId: "unit_adult" }],
    },
  },
  OctoConfirmBookingRequest: {
    type: "object",
    properties: {
      resellerReference: { type: "string" },
      contact: {
        type: "object",
        properties: { fullName: { type: "string" }, emailAddress: { type: "string", format: "email" } },
      },
    },
    example: {
      resellerReference: "RES-2027-001",
      contact: { fullName: "Ada Lovelace", emailAddress: "ada@example.test" },
    },
  },
  OctoBookingResponse: {
    type: "object",
    properties: {
      id: { type: "string" },
      uuid: { type: "string" },
      status: { type: "string", enum: ["ON_HOLD", "CONFIRMED", "CANCELLED"] },
      supplierReference: { type: "string" },
      productId: { type: "string" },
      availabilityId: { type: "string" },
    },
  },

  // ─── 12. RateHawk / ETG B2B Hotel API v3 Schemas ─────────────────────────
  RateHawkSerpRequest: {
    type: "object",
    required: ["checkin", "checkout", "region_id"],
    properties: {
      checkin: ISO_DATE_SCHEMA,
      checkout: ISO_DATE_SCHEMA,
      residency: { type: "string" },
      region_id: { type: "integer" },
      currency: ISO_CURRENCY_SCHEMA,
      guests: { type: "array", items: { type: "object", properties: { adults: { type: "integer" } } } },
    },
    example: {
      checkin: "2027-06-10",
      checkout: "2027-06-12",
      residency: "us",
      region_id: 2395,
      currency: "EUR",
      guests: [{ adults: 2, children: [] }],
    },
  },
  RateHawkHpRequest: {
    type: "object",
    required: ["id", "checkin", "checkout"],
    properties: {
      id: { type: "string" },
      checkin: ISO_DATE_SCHEMA,
      checkout: ISO_DATE_SCHEMA,
      currency: ISO_CURRENCY_SCHEMA,
    },
    example: {
      id: "tk_etg_bosphorus_grand",
      checkin: "2027-06-10",
      checkout: "2027-06-12",
      currency: "EUR",
    },
  },
  RateHawkPrebookRequest: {
    type: "object",
    required: ["hash"],
    properties: {
      hash: { type: "string" },
      price_increase_percent: { type: "integer" },
    },
    example: { hash: "h-tk-bosphorus-2-EUR", price_increase_percent: 0 },
  },
  RateHawkBookingFormRequest: {
    type: "object",
    required: ["partner_order_id", "book_hash"],
    properties: {
      partner_order_id: { type: "string" },
      book_hash: { type: "string" },
      language: { type: "string" },
      user_ip: { type: "string" },
    },
    example: {
      partner_order_id: "tk-etg-ord-001",
      book_hash: "p-h-tk-bosphorus-2-EUR",
      language: "en",
      user_ip: "203.0.113.10",
    },
  },
  RateHawkBookingFinishRequest: {
    type: "object",
    required: ["partner"],
    properties: {
      partner: { type: "object", properties: { partner_order_id: { type: "string" } } },
      payment_type: {
        type: "object",
        properties: {
          type: { type: "string", enum: ["deposit"] },
          amount: { type: "string" },
          currency_code: { type: "string" },
        },
      },
      user: { type: "object", properties: { email: { type: "string", format: "email" } } },
      rooms: { type: "array", items: { type: "object", properties: { guests: { type: "array", items: { type: "object", properties: { first_name: { type: "string" }, last_name: { type: "string" } } } } } } },
    },
    example: {
      partner: { partner_order_id: "tk-etg-ord-001" },
      payment_type: { type: "deposit", amount: "257.60", currency_code: "EUR" },
      user: { email: "ada@example.test" },
      rooms: [{ guests: [{ first_name: "Ada", last_name: "Lovelace" }] }],
    },
  },
  RateHawkCancelRequest: {
    type: "object",
    required: ["partner_order_id"],
    properties: { partner_order_id: { type: "string" } },
    example: { partner_order_id: "tk-etg-ord-001" },
  },
  RateHawkEnvelopeResponse: {
    type: "object",
    properties: {
      status: { type: "string", enum: ["ok", "error"] },
      error: { type: ["string", "null"] },
      data: {
        type: "object",
        properties: {
          order_id: { type: "integer" },
          partner_order_id: { type: "string" },
          total_hotels: { type: "integer" },
        },
      },
    },
  },

  // ─── 13. Airalo Partner eSIM API v2 Schemas ──────────────────────────────
  AiraloTokenRequest: {
    type: "object",
    required: ["grant_type", "client_id", "client_secret"],
    properties: {
      grant_type: { type: "string", enum: ["client_credentials"] },
      client_id: { type: "string" },
      client_secret: { type: "string" },
    },
    example: {
      grant_type: "client_credentials",
      client_id: AIRALO_DEMO_CLIENT_ID,
      client_secret: AIRALO_DEMO_CLIENT_SECRET,
    },
  },
  AiraloTokenResponse: {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: { token_type: { type: "string" }, expires_in: { type: "integer" }, access_token: { type: "string" } },
      },
      meta: { type: "object", properties: { message: { type: "string" } } },
    },
  },
  AiraloPackagesResponse: {
    type: "object",
    properties: {
      data: {
        type: "array",
        items: {
          type: "object",
          properties: { slug: { type: "string" }, country_code: { type: "string" }, title: { type: "string" } },
        },
      },
      meta: { type: "object", properties: { message: { type: "string" } } },
    },
  },
  AiraloCreateOrderRequest: {
    type: "object",
    required: ["package_id"],
    properties: {
      package_id: { type: "string" },
      quantity: { type: "integer", minimum: 1, maximum: 10 },
      description: { type: "string" },
    },
    example: { package_id: "moshi-moshi-7days-1gb", quantity: 1, description: "Tokyo trip eSIM" },
  },
  AiraloTopupRequest: {
    type: "object",
    required: ["package_id", "iccid"],
    properties: {
      package_id: { type: "string" },
      iccid: { type: "string" },
    },
    example: { package_id: "moshi-moshi-topup-5gb", iccid: "8901000012345678901" },
  },
  AiraloOrderResponse: {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: {
          id: { type: "integer" },
          code: { type: "string" },
          package_id: { type: "string" },
          currency: ISO_CURRENCY_SCHEMA,
          price: { type: "number" },
        },
      },
      meta: { type: "object", properties: { message: { type: "string" } } },
    },
  },
  AiraloSimResponse: {
    type: "object",
    properties: {
      data: {
        type: "object",
        properties: {
          status: { type: "string" },
          remaining: { type: "integer" },
          total: { type: "integer" },
          expired_at: { type: "string" },
        },
      },
      meta: { type: "object", properties: { message: { type: "string" } } },
    },
  },
};

const BOOKING_SEARCH_CONTRACT: OpenApiEndpointContract = {
  requestBody: {
    required: true,
    contentTypes: ["application/json"],
    schemaRef: "BookingAccommodationsSearchRequest",
  },
  successSchemaRef: "BookingAccommodationsSearchResponse",
};

const BOOKING_AVAILABILITY_CONTRACT: OpenApiEndpointContract = {
  requestBody: {
    required: true,
    contentTypes: ["application/json"],
    schemaRef: "BookingAccommodationsAvailabilityRequest",
  },
  successSchemaRef: "BookingAccommodationsSearchResponse",
};

const BOOKING_PREVIEW_CONTRACT: OpenApiEndpointContract = {
  requestBody: {
    required: true,
    contentTypes: ["application/json"],
    schemaRef: "BookingOrderPreviewRequest",
  },
  successSchemaRef: "BookingOrderPreviewResponse",
};

const BOOKING_CREATE_CONTRACT: OpenApiEndpointContract = {
  headerParameters: [IDEMPOTENCY_KEY_HEADER],
  requestBody: {
    required: true,
    contentTypes: ["application/json"],
    schemaRef: "BookingOrderCreateRequest",
  },
  successSchemaRef: "BookingOrderResponse",
};

const BOOKING_LOOKUP_CONTRACT: OpenApiEndpointContract = {
  requestBody: {
    required: true,
    contentTypes: ["application/json"],
    schemaRef: "BookingOrderLookupRequest",
  },
  successSchemaRef: "BookingOrderResponse",
};

export const ENDPOINT_OPENAPI_CONTRACTS: Readonly<Record<string, OpenApiEndpointContract>> = {
  // ─── 1. Expedia Rapid v3 ─────────────────────────────────────────────────
  "GET /expedia-rapid/v3/regions": {
    headerParameters: [EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        name: "language",
        in: "query",
        required: true,
        description: "BCP 47 language tag (e.g. en-US).",
        schema: { type: "string", minLength: 2 },
        example: "en-US",
      },
      {
        name: "type",
        in: "query",
        required: false,
        description: "Optional region type filter (comma-separated or repeated: city, country).",
        schema: { type: "string", enum: ["city", "country"] },
        example: "city",
      },
      {
        name: "country_code",
        in: "query",
        required: false,
        description: "Optional ISO 3166-1 alpha-2 country code filter (comma-separated or repeated).",
        schema: { type: "string", pattern: "^[A-Za-z]{2}(,[A-Za-z]{2})*$" },
        example: "TR",
      },
      {
        name: "ancestor_id",
        in: "query",
        required: false,
        description: "Optional parent region ID filter.",
        schema: { type: "string" },
        example: "90001",
      },
      {
        name: "include",
        in: "query",
        required: false,
        description: "Optional response sections to include (property_ids, details).",
        schema: { type: "string" },
        example: "property_ids",
      },
    ],
    successSchemaRef: "ExpediaRegionsMapResponse",
  },
  "GET /expedia-rapid/v3/regions/{region_id}": {
    pathParameters: {
      region_id: { description: "Synthetic region ID (e.g. 60001 or 90001).", example: "60001" },
    },
    headerParameters: [EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        name: "language",
        in: "query",
        required: true,
        description: "BCP 47 language tag (e.g. en-US).",
        schema: { type: "string", minLength: 2 },
        example: "en-US",
      },
      {
        name: "include",
        in: "query",
        required: false,
        description: "Optional response sections to include (property_ids, details).",
        schema: { type: "string" },
        example: "property_ids",
      },
    ],
    successSchemaRef: "ExpediaRegion",
  },
  "GET /expedia-rapid/v3/properties/content": {
    headerParameters: [EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        name: "language",
        in: "query",
        required: true,
        description: "BCP 47 language tag (e.g. en-US).",
        schema: { type: "string", minLength: 2 },
        example: "en-US",
      },
      {
        name: "supply_source",
        in: "query",
        required: false,
        description: "Supply source filter.",
        schema: { type: "string", enum: ["expedia", "vrbo"], default: "expedia" },
        example: "expedia",
      },
      {
        name: "property_id",
        in: "query",
        required: false,
        description: "Up to 25 unique property IDs (repeated or comma-separated).",
        schema: { type: "string" },
        example: "10001",
      },
      {
        name: "token",
        in: "query",
        required: false,
        description: "Numeric pagination offset cursor returned in Link rel=\"next\".",
        schema: { type: "string", pattern: "^\\d+$" },
        example: "10",
      },
    ],
    successSchemaRef: "ExpediaPropertiesContentMapResponse",
  },
  "GET /expedia-rapid/v3/properties/availability": {
    headerParameters: [EXPEDIA_CUSTOMER_IP_HEADER, EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        name: "checkin",
        in: "query",
        required: true,
        description: "Future check-in date (YYYY-MM-DD).",
        schema: ISO_DATE_SCHEMA,
        example: "2027-06-10",
      },
      {
        name: "checkout",
        in: "query",
        required: true,
        description: "Check-out date (YYYY-MM-DD), 1-28 nights after checkin.",
        schema: ISO_DATE_SCHEMA,
        example: "2027-06-12",
      },
      {
        name: "currency",
        in: "query",
        required: true,
        description: "3-letter ISO 4217 currency code.",
        schema: ISO_CURRENCY_SCHEMA,
        example: "EUR",
      },
      {
        name: "country_code",
        in: "query",
        required: true,
        description: "2-letter ISO 3166-1 alpha-2 point-of-sale country code.",
        schema: ISO_COUNTRY_SCHEMA,
        example: "TR",
      },
      {
        name: "language",
        in: "query",
        required: true,
        description: "BCP 47 language tag.",
        schema: { type: "string", minLength: 2 },
        example: "en-US",
      },
      {
        name: "occupancy",
        in: "query",
        required: true,
        description: "Room occupancy '<adults>' or '<adults>-<childAge1>,<childAge2>'. Repeat up to 8 times for multi-room stays.",
        schema: { type: "string", pattern: "^[1-9]\\d*(?:-\\d+(?:,\\d+)*)?$" },
        example: "2",
      },
      {
        name: "property_id",
        in: "query",
        required: true,
        description: "1-25 unique property IDs (repeated or comma-separated; magic IDs 99001-99005).",
        schema: { type: "string" },
        example: "10001",
      },
      {
        name: "sales_channel",
        in: "query",
        required: true,
        description: "Booking distribution channel.",
        schema: {
          type: "string",
          enum: ["website", "agent_tool", "mobile_app", "mobile_web", "cache", "meta"],
        },
        example: "website",
      },
      {
        name: "sales_environment",
        in: "query",
        required: true,
        description: "Packaging environment.",
        schema: { type: "string", enum: ["hotel_package", "hotel_only", "loyalty"] },
        example: "hotel_only",
      },
    ],
    successSchemaRef: "ExpediaAvailabilityResponse",
  },
  "GET /expedia-rapid/v3/properties/{property_id}/rooms/{room_id}/rates/{rate_id}": {
    pathParameters: {
      property_id: { description: "Synthetic property ID.", example: "10001" },
      room_id: { description: "Room ID from availability response.", example: "101" },
      rate_id: { description: "Rate ID from availability response (201 or 202).", example: "202" },
    },
    headerParameters: [EXPEDIA_CUSTOMER_IP_HEADER, EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        ...EXPEDIA_TOKEN_QUERY,
        description: "Price-check token extracted from availability links.price_check.href.",
      },
    ],
    successSchemaRef: "ExpediaPriceCheckResponse",
  },
  "POST /expedia-rapid/v3/itineraries": {
    headerParameters: [EXPEDIA_CUSTOMER_IP_HEADER, EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        ...EXPEDIA_TOKEN_QUERY,
        description: "Single-use booking token extracted from price-check links.book.href.",
        example: "tk_er_bk_demo01",
      },
    ],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "ExpediaCreateItineraryRequest",
    },
    successSchemaRef: "ExpediaCreateItineraryResponse",
  },
  "GET /expedia-rapid/v3/itineraries/{itinerary_id}": {
    pathParameters: {
      itinerary_id: { description: "Booked Expedia Rapid itinerary ID.", example: "9012345678901" },
    },
    headerParameters: [EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        ...EXPEDIA_TOKEN_QUERY,
        description: "Itinerary retrieval token extracted from booking links.retrieve.href.",
        example: "tk_er_it_demo01",
      },
    ],
    successSchemaRef: "ExpediaItineraryResponse",
  },
  "DELETE /expedia-rapid/v3/itineraries/{itinerary_id}": {
    pathParameters: {
      itinerary_id: { description: "Booked Expedia Rapid itinerary ID.", example: "9012345678901" },
    },
    headerParameters: [EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        ...EXPEDIA_TOKEN_QUERY,
        description: "Itinerary cancellation token extracted from links.cancel.href.",
        example: "tk_er_it_demo01",
      },
    ],
  },
  "DELETE /expedia-rapid/v3/itineraries/{itinerary_id}/rooms/{confirmation_id}": {
    pathParameters: {
      itinerary_id: { description: "Booked Expedia Rapid itinerary ID.", example: "9012345678901" },
      confirmation_id: { description: "Room confirmation ID on the itinerary.", example: "TK12345678" },
    },
    headerParameters: [EXPEDIA_ACCEPT_HEADER],
    queryParameters: [
      {
        ...EXPEDIA_TOKEN_QUERY,
        description: "Room cancellation token extracted from room links.cancel.href.",
        example: "tk_er_it_demo01",
      },
    ],
  },

  // ─── 2. Duffel Air API v2 ────────────────────────────────────────────────
  "POST /duffel/air/offer_requests": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "DuffelCreateOfferRequest",
    },
    successSchemaRef: "DuffelOfferRequestResponse",
  },
  "GET /duffel/air/offers/{id}": {
    pathParameters: {
      id: { description: "Offer ID from POST /air/offer_requests.", example: "off_tk_0123456789" },
    },
    successSchemaRef: "DuffelOfferResponse",
  },
  "POST /duffel/air/orders": {
    headerParameters: [IDEMPOTENCY_KEY_HEADER],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "DuffelCreateOrderRequest",
    },
    successSchemaRef: "DuffelOrderResponse",
  },
  "GET /duffel/air/orders/{id}": {
    pathParameters: {
      id: { description: "Order ID from POST /air/orders.", example: "ord_tk_0123456789" },
    },
    successSchemaRef: "DuffelOrderResponse",
  },
  "POST /duffel/air/order_cancellations": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "DuffelCreateOrderCancellationRequest",
    },
    successSchemaRef: "DuffelOrderCancellationResponse",
  },
  "POST /duffel/air/order_cancellations/{id}/actions/confirm": {
    pathParameters: {
      id: { description: "Order cancellation quote ID from POST /air/order_cancellations.", example: "ore_tk_0123456789" },
    },
    successSchemaRef: "DuffelOrderCancellationResponse",
  },

  // ─── 3. Hotelbeds Hotel API 1.0 ──────────────────────────────────────────
  "POST /hotelbeds/hotel-api/1.0/hotels": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "HotelbedsAvailabilityRequest",
    },
    successSchemaRef: "HotelbedsAvailabilityResponse",
  },
  "POST /hotelbeds/hotel-api/1.0/checkrates": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "HotelbedsCheckRatesRequest",
    },
    successSchemaRef: "HotelbedsCheckRatesResponse",
  },
  "POST /hotelbeds/hotel-api/1.0/bookings": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "HotelbedsCreateBookingRequest",
    },
    successSchemaRef: "HotelbedsBookingResponse",
  },
  "GET /hotelbeds/hotel-api/1.0/bookings/{reference}": {
    pathParameters: {
      reference: { description: "Hotelbeds booking reference.", example: "123-4567890" },
    },
    successSchemaRef: "HotelbedsBookingResponse",
  },
  "DELETE /hotelbeds/hotel-api/1.0/bookings/{reference}": {
    pathParameters: {
      reference: { description: "Hotelbeds booking reference to cancel.", example: "123-4567890" },
    },
    queryParameters: [
      {
        name: "cancellationFlag",
        in: "query",
        required: true,
        description: "Required Hotelbeds cancellation flag; must be set to 'CANCELLATION'.",
        schema: { type: "string", enum: ["CANCELLATION"] },
        example: "CANCELLATION",
      },
    ],
    successSchemaRef: "HotelbedsBookingResponse",
  },

  // ─── 4. Booking.com Demand API v3.3 / v3.1 ───────────────────────────────
  "POST /booking-com/3.3/accommodations/search": BOOKING_SEARCH_CONTRACT,
  "POST /booking-com/3.3/accommodations/availability": BOOKING_AVAILABILITY_CONTRACT,
  "POST /booking-com/3.3/orders/preview": BOOKING_PREVIEW_CONTRACT,
  "POST /booking-com/3.3/orders/create": BOOKING_CREATE_CONTRACT,
  "POST /booking-com/3.3/orders/details": BOOKING_LOOKUP_CONTRACT,
  "POST /booking-com/3.3/orders/cancel": BOOKING_LOOKUP_CONTRACT,
  "POST /booking-com/3.1/accommodations/search": BOOKING_SEARCH_CONTRACT,
  "POST /booking-com/3.1/accommodations/availability": BOOKING_AVAILABILITY_CONTRACT,
  "POST /booking-com/3.1/orders/preview": BOOKING_PREVIEW_CONTRACT,
  "POST /booking-com/3.1/orders/create": BOOKING_CREATE_CONTRACT,
  "POST /booking-com/3.1/orders/details": BOOKING_LOOKUP_CONTRACT,
  "POST /booking-com/3.1/orders/cancel": BOOKING_LOOKUP_CONTRACT,

  // ─── 5. GetYourGuide Partner API v1 ──────────────────────────────────────
  "GET /getyourguide/1/tours": {
    queryParameters: [
      {
        name: "q",
        in: "query",
        required: false,
        description: "Optional case-insensitive keyword filter matching tour title or city.",
        schema: { type: "string" },
        example: "Istanbul",
      },
    ],
    successSchemaRef: "GetYourGuideToursResponse",
  },
  "GET /getyourguide/1/tours/{tour_id}/availability": {
    pathParameters: {
      tour_id: {
        description: "Numeric synthetic tour ID (50001-50003, or magic 99001-99005).",
        schema: { type: "integer" },
        example: 50001,
      },
    },
    queryParameters: [
      {
        name: "date",
        in: "query",
        required: false,
        description: "Target availability date (YYYY-MM-DD; defaults to current UTC date).",
        schema: ISO_DATE_SCHEMA,
        example: "2027-06-15",
      },
    ],
    successSchemaRef: "GetYourGuideAvailabilityResponse",
  },
  "POST /getyourguide/1/carts": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "GetYourGuideCreateCartRequest",
    },
    successSchemaRef: "GetYourGuideCartResponse",
  },
  "POST /getyourguide/1/bookings": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "GetYourGuideCreateBookingRequest",
    },
    successSchemaRef: "GetYourGuideBookingResponse",
  },
  "GET /getyourguide/1/bookings/{booking_id}": {
    pathParameters: {
      booking_id: { description: "Confirmed GetYourGuide booking ID.", example: "GYG123456789" },
    },
    successSchemaRef: "GetYourGuideBookingResponse",
  },
  "DELETE /getyourguide/1/bookings/{booking_id}": {
    pathParameters: {
      booking_id: { description: "Confirmed GetYourGuide booking ID to cancel.", example: "GYG123456789" },
    },
    successSchemaRef: "GetYourGuideBookingResponse",
  },

  // ─── 6. Apaleo PMS API v1 ────────────────────────────────────────────────
  "POST /apaleo/connect/token": {
    headerParameters: [
      {
        name: "Authorization",
        in: "header",
        required: false,
        description: "Optional HTTP Basic auth header (Basic base64(client_id:client_secret)) as an alternative to body client_id/client_secret.",
        schema: { type: "string" },
      },
    ],
    requestBody: {
      required: true,
      description: "OAuth2 client_credentials token request (supports form-urlencoded or JSON).",
      contentTypes: ["application/x-www-form-urlencoded", "application/json"],
      schemaRef: "ApaleoOAuthTokenRequest",
    },
    successSchemaRef: "OAuthTokenResponse",
  },
  "GET /apaleo/booking/v1/offers": {
    queryParameters: [
      {
        name: "propertyId",
        in: "query",
        required: false,
        description: "PMS property code (default 'MUC'; magic codes: TKRL, TKEM, TKPC, TKSO).",
        schema: { type: "string", default: "MUC" },
        example: "MUC",
      },
      {
        name: "arrival",
        in: "query",
        required: true,
        description: "Future arrival date (YYYY-MM-DD).",
        schema: ISO_DATE_SCHEMA,
        example: "2027-06-10",
      },
      {
        name: "departure",
        in: "query",
        required: true,
        description: "Departure date (YYYY-MM-DD), at least 1 night after arrival.",
        schema: ISO_DATE_SCHEMA,
        example: "2027-06-12",
      },
      {
        name: "adults",
        in: "query",
        required: false,
        description: "Adult guest count (integer 1-50, default 2).",
        schema: { type: "integer", minimum: 1, maximum: 50, default: 2 },
        example: 2,
      },
    ],
    successSchemaRef: "ApaleoOffersResponse",
  },
  "POST /apaleo/booking/v1/bookings": {
    headerParameters: [IDEMPOTENCY_KEY_HEADER],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "ApaleoCreateBookingRequest",
    },
    successSchemaRef: "ApaleoCreateBookingResponse",
  },
  "GET /apaleo/booking/v1/reservations/{id}": {
    pathParameters: {
      id: { description: "Apaleo reservation ID (e.g. TK123456-1).", example: "TK123456-1" },
    },
    successSchemaRef: "ApaleoReservationResponse",
  },
  "GET /apaleo/finance/v1/folios/{id}": {
    pathParameters: {
      id: { description: "Apaleo guest folio ID (e.g. TK123456-1-1).", example: "TK123456-1-1" },
    },
    successSchemaRef: "ApaleoFolioResponse",
  },
  "PUT /apaleo/booking/v1/reservation-actions/{id}/cancel": {
    pathParameters: {
      id: { description: "Apaleo reservation ID to cancel.", example: "TK123456-1" },
    },
  },

  // ─── 7. Airwallex Issuing API v1 ─────────────────────────────────────────
  "POST /airwallex/api/v1/authentication/login": {
    headerParameters: [
      {
        name: "x-client-id",
        in: "header",
        required: true,
        description: `Demo Airwallex client ID (${AIRWALLEX_DEMO_CLIENT_ID} or tk_<name>).`,
        schema: { type: "string", minLength: 1 },
        example: AIRWALLEX_DEMO_CLIENT_ID,
      },
      {
        name: "x-api-key",
        in: "header",
        required: true,
        description: `Demo Airwallex API key (${AIRWALLEX_DEMO_API_KEY} or tk_<name>_key).`,
        schema: { type: "string", minLength: 1 },
        example: AIRWALLEX_DEMO_API_KEY,
      },
    ],
    successSchemaRef: "AirwallexLoginResponse",
  },
  "POST /airwallex/api/v1/issuing/cards/create": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AirwallexCreateCardRequest",
    },
    successSchemaRef: "AirwallexVirtualCard",
  },
  "POST /airwallex/api/v1/simulation/issuing/create": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AirwallexSimulateAuthorizationRequest",
    },
    successSchemaRef: "AirwallexSimulateAuthorizationResponse",
  },
  "GET /airwallex/api/v1/issuing/cards/{card_id}": {
    pathParameters: {
      card_id: { description: "Virtual card ID returned by /api/v1/issuing/cards/create.", example: "tk_vcc_01234567" },
    },
    successSchemaRef: "AirwallexVirtualCard",
  },
  "POST /airwallex/api/v1/issuing/cards/{card_id}/update": {
    pathParameters: {
      card_id: { description: "Virtual card ID to update.", example: "tk_vcc_01234567" },
    },
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AirwallexUpdateCardRequest",
    },
    successSchemaRef: "AirwallexVirtualCard",
  },

  // ─── 8. Rail Europe ERA API v1 ───────────────────────────────────────────
  "POST /rail-europe/oauth20/token": {
    requestBody: {
      required: true,
      description: "OAuth2 client_credentials token request (supports form-urlencoded or JSON).",
      contentTypes: ["application/x-www-form-urlencoded", "application/json"],
      schemaRef: "RailEuropeOAuthTokenRequest",
    },
    successSchemaRef: "OAuthTokenResponse",
  },
  "POST /rail-europe/offers/point-to-point/searches": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RailEuropeSearchRequest",
    },
    successSchemaRef: "RailEuropeSearchResponse",
  },
  "POST /rail-europe/bookings": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RailEuropePrebookRequest",
    },
    successSchemaRef: "RailEuropeBookingResponse",
  },
  "GET /rail-europe/bookings/{id}": {
    pathParameters: {
      id: { description: "Rail Europe booking ID.", example: "tk_era_bk_01234567" },
    },
    successSchemaRef: "RailEuropeBookingResponse",
  },
  "POST /rail-europe/bookings/{id}/checkout/confirm": {
    pathParameters: {
      id: { description: "PREBOOKED Rail Europe booking ID to confirm and invoice.", example: "tk_era_bk_01234567" },
    },
    successSchemaRef: "RailEuropeBookingResponse",
  },
  "POST /rail-europe/bookings/{id}/refunds": {
    pathParameters: {
      id: { description: "Rail Europe booking ID to refund.", example: "tk_era_bk_01234567" },
    },
    successSchemaRef: "RailEuropeRefundResponse",
  },

  // ─── 9. Avis Budget Group Cars API v2 ────────────────────────────────────
  "POST /avis-budget/oauth/token/v2": {
    requestBody: {
      required: true,
      description: "OAuth2 client_credentials token request (supports form-urlencoded or JSON).",
      contentTypes: ["application/x-www-form-urlencoded", "application/json"],
      schemaRef: "AvisBudgetOAuthTokenRequest",
    },
    successSchemaRef: "OAuthTokenResponse",
  },
  "GET /avis-budget/cars/locations/v2/keyword": {
    queryParameters: [
      {
        name: "keyword",
        in: "query",
        required: false,
        description: "City, airport name, or IATA code search text.",
        schema: { type: "string" },
        example: "Istanbul",
      },
      {
        name: "brand",
        in: "query",
        required: false,
        description: "Rental brand filter.",
        schema: { type: "string", enum: ["Avis", "Budget", "Payless"], default: "Avis" },
        example: "Avis",
      },
      {
        name: "country_code",
        in: "query",
        required: false,
        description: "Optional ISO 3166-1 alpha-2 country code filter.",
        schema: ISO_COUNTRY_SCHEMA,
        example: "TR",
      },
    ],
    successSchemaRef: "AvisBudgetLocationsResponse",
  },
  "GET /avis-budget/cars/catalog/v2/vehicles": {
    queryParameters: [
      {
        name: "pickup_location",
        in: "query",
        required: true,
        description: "Pickup IATA airport/branch code (or magic code: LIMIT, EMPTY, SOLDOUT, RATECHG).",
        schema: { type: "string", minLength: 2, maxLength: 10 },
        example: "IST",
      },
      {
        name: "dropoff_location",
        in: "query",
        required: false,
        description: "Drop-off IATA airport/branch code (defaults to pickup_location; differs adds one-way fee).",
        schema: { type: "string", minLength: 2, maxLength: 10 },
        example: "IST",
      },
      {
        name: "pickup_date",
        in: "query",
        required: true,
        description: "Pickup date or ISO timestamp starting with YYYY-MM-DD.",
        schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:Z|[+-]\\d{2}:\\d{2})?)?$" },
        example: "2027-06-10T10:00:00",
      },
      {
        name: "dropoff_date",
        in: "query",
        required: true,
        description: "Drop-off date or ISO timestamp starting with YYYY-MM-DD (1-90 days after pickup_date).",
        schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:Z|[+-]\\d{2}:\\d{2})?)?$" },
        example: "2027-06-13T10:00:00",
      },
      {
        name: "brand",
        in: "query",
        required: false,
        description: "Rental brand.",
        schema: { type: "string", enum: ["Avis", "Budget", "Payless"], default: "Avis" },
        example: "Avis",
      },
      {
        name: "vehicle_class_code",
        in: "query",
        required: false,
        description: "Optional 4-letter ACRISS vehicle class filter (e.g. CDAR, ECMR, IFAR).",
        schema: { type: "string", minLength: 4, maxLength: 4, pattern: "^[A-Z]{4}$" },
        example: "CDAR",
      },
      {
        name: "currency",
        in: "query",
        required: false,
        description: "3-letter ISO 4217 quote currency (default EUR).",
        schema: { ...ISO_CURRENCY_SCHEMA, default: "EUR" },
        example: "EUR",
      },
    ],
    successSchemaRef: "AvisBudgetVehiclesResponse",
  },
  "POST /avis-budget/cars/reservation/v2": {
    headerParameters: [IDEMPOTENCY_KEY_HEADER],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AvisBudgetCreateReservationRequest",
    },
    successSchemaRef: "AvisBudgetReservationResponse",
  },
  "GET /avis-budget/cars/reservation/v2/{confirmation_number}": {
    pathParameters: {
      confirmation_number: { description: "Avis Budget confirmation number.", example: "ABG10293847TR" },
    },
    successSchemaRef: "AvisBudgetReservationResponse",
  },
  "DELETE /avis-budget/cars/reservation/v2/{confirmation_number}": {
    pathParameters: {
      confirmation_number: { description: "Avis Budget confirmation number to cancel.", example: "ABG10293847TR" },
    },
    successSchemaRef: "AvisBudgetReservationResponse",
  },

  // ─── 10. Amadeus Self-Service Compatibility Mock ─────────────────────────
  "POST /amadeus-self-service/v1/security/oauth2/token": {
    requestBody: {
      required: true,
      contentTypes: ["application/x-www-form-urlencoded", "application/json"],
      schemaRef: "AmadeusTokenRequest",
    },
    successSchemaRef: "AmadeusTokenResponse",
  },
  "GET /amadeus-self-service/v2/shopping/flight-offers": {
    queryParameters: [
      { name: "originLocationCode", in: "query", required: true, description: "3-letter IATA origin code.", schema: { type: "string" }, example: "IST" },
      { name: "destinationLocationCode", in: "query", required: true, description: "3-letter IATA destination (or magic PC1/SO1/EM1/RL1).", schema: { type: "string" }, example: "LHR" },
      { name: "departureDate", in: "query", required: true, description: "Future departure date (YYYY-MM-DD).", schema: ISO_DATE_SCHEMA, example: "2027-06-15" },
      { name: "returnDate", in: "query", required: false, description: "Optional return date (YYYY-MM-DD).", schema: ISO_DATE_SCHEMA, example: "2027-06-20" },
      { name: "adults", in: "query", required: false, description: "Number of adult travelers (1-9).", schema: { type: "integer", default: 1 }, example: 1 },
      { name: "currencyCode", in: "query", required: false, description: "ISO 4217 currency code.", schema: ISO_CURRENCY_SCHEMA, example: "EUR" },
    ],
    successSchemaRef: "AmadeusFlightOffersResponse",
  },
  "POST /amadeus-self-service/v1/shopping/flight-offers/pricing": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AmadeusPricingRequest",
    },
    successSchemaRef: "AmadeusPricingResponse",
  },
  "POST /amadeus-self-service/v1/booking/flight-orders": {
    headerParameters: [IDEMPOTENCY_KEY_HEADER],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AmadeusCreateOrderRequest",
    },
    successSchemaRef: "AmadeusFlightOrderResponse",
  },
  "GET /amadeus-self-service/v1/booking/flight-orders/{id}": {
    pathParameters: { id: { description: "Synthetic flight order ID.", example: "eJzTd9f3ama_demo01" } },
    successSchemaRef: "AmadeusFlightOrderResponse",
  },
  "DELETE /amadeus-self-service/v1/booking/flight-orders/{id}": {
    pathParameters: { id: { description: "Synthetic flight order ID to cancel.", example: "eJzTd9f3ama_demo01" } },
  },

  // ─── 11. OCTO Open Connectivity Standard ─────────────────────────────────
  "GET /octo/capabilities": {
    successSchemaRef: "OctoCapabilitiesResponse",
  },
  "GET /octo/products": {
    successSchemaRef: "OctoProductsResponse",
  },
  "POST /octo/availability": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "OctoAvailabilityRequest",
    },
    successSchemaRef: "OctoAvailabilityResponse",
  },
  "POST /octo/bookings": {
    headerParameters: [IDEMPOTENCY_KEY_HEADER],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "OctoCreateBookingRequest",
    },
    successSchemaRef: "OctoBookingResponse",
  },
  "POST /octo/bookings/{uuid}/confirm": {
    pathParameters: { uuid: { description: "OCTO booking UUID.", example: "octo_demo123456" } },
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "OctoConfirmBookingRequest",
    },
    successSchemaRef: "OctoBookingResponse",
  },
  "GET /octo/bookings/{uuid}": {
    pathParameters: { uuid: { description: "OCTO booking UUID.", example: "octo_demo123456" } },
    successSchemaRef: "OctoBookingResponse",
  },
  "POST /octo/bookings/{uuid}/cancel": {
    pathParameters: { uuid: { description: "OCTO booking UUID to cancel.", example: "octo_demo123456" } },
    successSchemaRef: "OctoBookingResponse",
  },

  // ─── 12. RateHawk / ETG B2B Hotel API v3 ─────────────────────────────────
  "POST /ratehawk/search/serp/region": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RateHawkSerpRequest",
    },
    successSchemaRef: "RateHawkEnvelopeResponse",
  },
  "POST /ratehawk/search/hp": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RateHawkHpRequest",
    },
    successSchemaRef: "RateHawkEnvelopeResponse",
  },
  "POST /ratehawk/hotel/prebook": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RateHawkPrebookRequest",
    },
    successSchemaRef: "RateHawkEnvelopeResponse",
  },
  "POST /ratehawk/hotel/order/booking/form": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RateHawkBookingFormRequest",
    },
    successSchemaRef: "RateHawkEnvelopeResponse",
  },
  "POST /ratehawk/hotel/order/booking/finish": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RateHawkBookingFinishRequest",
    },
    successSchemaRef: "RateHawkEnvelopeResponse",
  },
  "POST /ratehawk/hotel/order/cancel": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "RateHawkCancelRequest",
    },
    successSchemaRef: "RateHawkEnvelopeResponse",
  },

  // ─── 13. Airalo Partner eSIM API v2 ──────────────────────────────────────
  "POST /airalo/v2/token": {
    requestBody: {
      required: true,
      contentTypes: ["application/x-www-form-urlencoded", "application/json"],
      schemaRef: "AiraloTokenRequest",
    },
    successSchemaRef: "AiraloTokenResponse",
  },
  "GET /airalo/v2/packages": {
    queryParameters: [
      { name: "filter[country]", in: "query", required: false, description: "2-letter country code (JP, TR, EU, or magic ZZ/RL).", schema: { type: "string" }, example: "JP" },
      { name: "filter[type]", in: "query", required: false, description: "Package scope: local, regional, or global.", schema: { type: "string", enum: ["local", "regional", "global"] }, example: "local" },
    ],
    successSchemaRef: "AiraloPackagesResponse",
  },
  "POST /airalo/v2/orders": {
    headerParameters: [IDEMPOTENCY_KEY_HEADER],
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AiraloCreateOrderRequest",
    },
    successSchemaRef: "AiraloOrderResponse",
  },
  "POST /airalo/v2/orders/topups": {
    requestBody: {
      required: true,
      contentTypes: ["application/json"],
      schemaRef: "AiraloTopupRequest",
    },
    successSchemaRef: "AiraloOrderResponse",
  },
  "GET /airalo/v2/sims/{iccid}/instructions": {
    pathParameters: { iccid: { description: "Synthetic eSIM ICCID.", example: "8901000012345678901" } },
    successSchemaRef: "AiraloSimResponse",
  },
  "GET /airalo/v2/sims/{iccid}/usage": {
    pathParameters: { iccid: { description: "Synthetic eSIM ICCID.", example: "8901000012345678901" } },
    successSchemaRef: "AiraloSimResponse",
  },
};
