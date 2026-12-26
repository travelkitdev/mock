import {
  MAX_REQUEST_BODY_BYTES,
  appendItemToBoundedList,
  buildPreflightResponse,
  hmacSha256Hex,
  invalidScenarioResponse,
  jsonResponse,
  parseMockControlHeaders,
  randomTokenId,
  readLimitedJsonBody,
  timingSafeEqual,
  withSessionLock,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export type WebhookProvider =
  | "expedia-rapid"
  | "duffel"
  | "hotelbeds"
  | "apaleo"
  | "airwallex"
  | "avis-budget";

export type WebhookProviderId = WebhookProvider;

export const WEBHOOK_PROVIDERS: readonly WebhookProvider[] = [
  "expedia-rapid",
  "duffel",
  "hotelbeds",
  "apaleo",
  "airwallex",
  "avis-budget",
] as const;

const WEBHOOK_PROVIDER_SET = new Set<string>(WEBHOOK_PROVIDERS);

export function isWebhookProvider(value: unknown): value is WebhookProvider {
  return typeof value === "string" && WEBHOOK_PROVIDER_SET.has(value);
}

export interface WebhookEventSpec {
  readonly provider: WebhookProvider;
  readonly eventType: string;
  readonly description: string;
  readonly signatureHeader: string;
  readonly signingFormula: string;
}

export const WEBHOOK_EVENT_SPECS: readonly WebhookEventSpec[] = [
  {
    provider: "expedia-rapid",
    eventType: "itinerary.hotel.cancel",
    description: "Supplier or property initiated cancellation of a confirmed Rapid itinerary.",
    signatureHeader: "Authorization",
    signingFormula:
      "EAN-WEBHOOK signature=HMAC_SHA256(secret, timestamp + '.' + rawBody),timestamp=<ts> (simulated; live Expedia Rapid Notification Service uses HTTP MAC auth)",
  },
  {
    provider: "expedia-rapid",
    eventType: "itinerary.hotel.modify",
    description: "Property modified check-in/out dates or room assignment on an active itinerary.",
    signatureHeader: "Authorization",
    signingFormula:
      "EAN-WEBHOOK signature=HMAC_SHA256(secret, timestamp + '.' + rawBody),timestamp=<ts> (simulated; live Expedia Rapid Notification Service uses HTTP MAC auth)",
  },
  {
    provider: "duffel",
    eventType: "order.airline_initiated_change_detected",
    description: "Airline changed flight schedule or aircraft — requires passenger acknowledgement.",
    signatureHeader: "X-Duffel-Signature",
    signingFormula: "t=<ts>,v1=HMAC_SHA256(secret, ts + '.' + rawBody)",
  },
  {
    provider: "duffel",
    eventType: "order.cancelled",
    description: "Flight order was cancelled by airline or confirmed cancellation action.",
    signatureHeader: "X-Duffel-Signature",
    signingFormula: "t=<ts>,v1=HMAC_SHA256(secret, ts + '.' + rawBody)",
  },
  {
    provider: "hotelbeds",
    eventType: "booking.cancelled_by_hotel",
    description: "Bedbank hotel reported involuntary cancellation or relocation.",
    signatureHeader: "X-Hotelbeds-Signature",
    signingFormula: "HMAC_SHA256(secret, rawBody) (simulated signature for mock testing)",
  },
  {
    provider: "apaleo",
    eventType: "reservation.checked-in",
    description: "PMS marked guest reservation as checked in and opened active folio.",
    signatureHeader: "X-Apaleo-Signature",
    signingFormula: "HMAC_SHA256(secret, rawBody) (simulated signature for mock testing)",
  },
  {
    provider: "apaleo",
    eventType: "reservation.canceled",
    description: "PMS transitioned reservation to Canceled status.",
    signatureHeader: "X-Apaleo-Signature",
    signingFormula: "HMAC_SHA256(secret, rawBody) (simulated signature for mock testing)",
  },
  {
    provider: "airwallex",
    eventType: "issuing.card.transaction.authorized",
    description: "Hotel or airline merchant authorized a charge against a Travel Virtual Card.",
    signatureHeader: "x-signature",
    signingFormula:
      "HMAC_SHA256(secret, x-timestamp + rawBody) where x-timestamp is Unix epoch milliseconds (13 digits)",
  },
  {
    provider: "airwallex",
    eventType: "issuing.card.transaction.declined",
    description: "Virtual Card charge declined due to currency lock or amount limit ceiling.",
    signatureHeader: "x-signature",
    signingFormula:
      "HMAC_SHA256(secret, x-timestamp + rawBody) where x-timestamp is Unix epoch milliseconds (13 digits)",
  },
  {
    provider: "avis-budget",
    eventType: "car.reservation.confirmed",
    description: "Car rental branch confirmed ACRISS vehicle allocation for pickup.",
    signatureHeader: "X-ABG-Signature",
    signingFormula: "HMAC_SHA256(secret, rawBody) (simulated signature for mock testing)",
  },
  {
    provider: "avis-budget",
    eventType: "car.reservation.cancelled",
    description: "Car rental reservation was cancelled prior to scheduled pickup.",
    signatureHeader: "X-ABG-Signature",
    signingFormula: "HMAC_SHA256(secret, rawBody) (simulated signature for mock testing)",
  },
];

const WEBHOOK_EVENTS_BY_PROVIDER: ReadonlyMap<WebhookProviderId, readonly string[]> = new Map(
  WEBHOOK_PROVIDERS.map((provider) => [
    provider,
    Object.freeze(
      WEBHOOK_EVENT_SPECS.filter((spec) => spec.provider === provider).map((spec) => spec.eventType),
    ),
  ]),
);

const WEBHOOK_EVENT_SETS_BY_PROVIDER: ReadonlyMap<WebhookProviderId, ReadonlySet<string>> = new Map(
  WEBHOOK_PROVIDERS.map((provider) => [
    provider,
    new Set(WEBHOOK_EVENTS_BY_PROVIDER.get(provider) ?? []),
  ]),
);

export function getSupportedWebhookEventTypes(provider: WebhookProviderId): readonly string[] {
  return WEBHOOK_EVENTS_BY_PROVIDER.get(provider) ?? [];
}

export function isSupportedWebhookEventType(
  provider: WebhookProviderId,
  eventType: string,
): boolean {
  return WEBHOOK_EVENT_SETS_BY_PROVIDER.get(provider)?.has(eventType) ?? false;
}

export interface GeneratedWebhookEvent {
  readonly eventId: string;
  readonly provider: WebhookProvider;
  readonly eventType: string;
  readonly timestampSeconds: number;
  readonly timestampMs: number;
  readonly headers: Record<string, string>;
  readonly rawBody: string;
  readonly payload: Record<string, unknown>;
  readonly curlReplayCommand: string;
}

export interface RecordedWebhookEvent {
  readonly id: string;
  readonly provider: string;
  readonly eventType: string;
  readonly resourceId: string;
  readonly headers: Record<string, string>;
  readonly rawBody: string;
  readonly payload: Record<string, unknown>;
  readonly virtualTimestamp: string;
  readonly virtualTimestampMs: number;
}

export const SESSION_WEBHOOK_LOG_KEY = "tk_webhook_log";
const SESSION_WEBHOOK_LOG_LOCK_KEY = "tk_webhook_log_lk";
const SESSION_WEBHOOK_LOG_TTL_SECONDS = 30 * 60;
const MAX_RECORDED_WEBHOOK_EVENTS = 25;
const MAX_WEBHOOK_LOG_BYTES = 24 * 1024;

function buildProviderPayload(
  provider: WebhookProvider,
  eventType: string,
  eventId: string,
  resourceId: string,
  nowIso: string,
): Record<string, unknown> {
  if (provider === "expedia-rapid") {
    return {
      event_id: eventId,
      event_type: eventType,
      event_time: nowIso,
      affiliate_reference_id: `TK-REF-${resourceId.slice(-4)}`,
      itinerary_id: resourceId,
      message: `Simulated Expedia Rapid v3 webhook (${eventType}) by TravelKit Mock Platform.`,
    };
  }
  if (provider === "duffel") {
    return {
      id: eventId,
      type: eventType,
      created_at: nowIso,
      live_mode: false,
      api_version: "v2",
      data: {
        order_id: resourceId,
        action_required: eventType === "order.airline_initiated_change_detected",
        reason: "schedule_change_plus_90_minutes",
      },
    };
  }
  if (provider === "hotelbeds") {
    return {
      eventId,
      type: eventType,
      timestamp: nowIso,
      booking: {
        reference: resourceId,
        status: eventType.includes("cancel") ? "CANCELLED" : "MODIFIED",
      },
    };
  }
  if (provider === "apaleo") {
    return {
      id: eventId,
      topic: "Reservation",
      type: eventType,
      timestamp: nowIso,
      data: {
        entityId: resourceId,
        propertyId: "MUC",
      },
    };
  }
  if (provider === "avis-budget") {
    return {
      event_id: eventId,
      event_type: eventType,
      timestamp: nowIso,
      data: {
        confirmation_number: resourceId,
        brand: "Avis",
        vehicle_class_code: "CDAR",
        status: eventType.includes("cancelled") ? "Cancelled" : "Confirmed",
      },
    };
  }
  if (provider === "airwallex") {
    return {
      id: eventId,
      name: eventType,
      created_at: nowIso,
      data: {
        card_id: resourceId,
        merchant_name: "TK Demo Bosphorus Grand Hotel",
        amount: 320.0,
        currency: "EUR",
        status: eventType.includes("declined") ? "DECLINED" : "APPROVED",
        ...(eventType.includes("declined") ? { decline_reason: "CURRENCY_NOT_ALLOWED" } : {}),
      },
    };
  }
  throw new Error(
    `Unsupported webhook provider '${String(provider)}'. Supported: ${WEBHOOK_PROVIDERS.join(", ")}.`,
  );
}

function escapeSingleBash(s: string): string {
  return s.replace(/'/g, "'\\''");
}

export async function generateSignedWebhookEvent(input: {
  provider: WebhookProvider;
  eventType: string;
  secret?: string;
  resourceId?: string;
  targetUrlHint?: string;
  nowMs?: number;
}): Promise<GeneratedWebhookEvent> {
  if (!isWebhookProvider(input.provider)) {
    throw new Error(
      `Unsupported webhook provider '${String(input.provider)}'. Supported: ${WEBHOOK_PROVIDERS.join(", ")}.`,
    );
  }
  if (
    typeof input.eventType !== "string" ||
    !isSupportedWebhookEventType(input.provider, input.eventType)
  ) {
    const supported = getSupportedWebhookEventTypes(input.provider);
    throw new Error(
      `Unsupported webhook eventType '${String(input.eventType)}' for provider '${input.provider}'. Supported events: ${supported.join(", ")}.`,
    );
  }

  const nowMs = Math.trunc(input.nowMs ?? Date.now());
  const tsSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowMs).toISOString();
  const secret = input.secret?.trim() || "whsec_tk_demo";
  const eventId = randomTokenId("evt_tk", 8);
  const resourceId =
    input.resourceId?.trim() ||
    (input.provider === "expedia-rapid"
      ? "9001827364512"
      : input.provider === "duffel"
        ? "ord_tk_demo_001"
        : input.provider === "hotelbeds"
          ? "123-4567890"
          : input.provider === "apaleo"
            ? "TK123456-1"
            : input.provider === "avis-budget"
              ? "ABG10293847TR"
              : "tk_vcc_demo_001");

  const payload = buildProviderPayload(input.provider, input.eventType, eventId, resourceId, nowIso);
  const rawBody = JSON.stringify(payload);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-TravelKit-Mock-Webhook": "true",
    "X-TravelKit-Event-Id": eventId,
  };

  if (input.provider === "expedia-rapid") {
    const sig = await hmacSha256Hex(secret, `${tsSec}.${rawBody}`);
    headers["Authorization"] = `EAN-WEBHOOK signature=${sig},timestamp=${tsSec}`;
  } else if (input.provider === "duffel") {
    const sig = await hmacSha256Hex(secret, `${tsSec}.${rawBody}`);
    headers["X-Duffel-Signature"] = `t=${tsSec},v1=${sig}`;
  } else if (input.provider === "hotelbeds") {
    headers["X-Hotelbeds-Signature"] = await hmacSha256Hex(secret, rawBody);
  } else if (input.provider === "apaleo") {
    headers["X-Apaleo-Signature"] = await hmacSha256Hex(secret, rawBody);
  } else if (input.provider === "avis-budget") {
    headers["X-ABG-Signature"] = await hmacSha256Hex(secret, rawBody);
  } else if (input.provider === "airwallex") {
    // Official Airwallex webhook spec emits x-timestamp in Unix epoch milliseconds (13 digits).
    headers["x-timestamp"] = String(nowMs);
    headers["x-signature"] = await hmacSha256Hex(secret, `${nowMs}${rawBody}`);
  }

  const target = input.targetUrlHint?.trim() || "http://127.0.0.1:3000/webhooks";
  const curlLines = [
    `curl -X POST '${escapeSingleBash(target)}' \\`,
    ...Object.entries(headers).map(([k, v]) => `  -H '${escapeSingleBash(`${k}: ${v}`)}' \\`),
    `  -d '${escapeSingleBash(rawBody)}'`,
  ];

  return {
    eventId,
    provider: input.provider,
    eventType: input.eventType,
    timestampSeconds: tsSec,
    timestampMs: nowMs,
    headers,
    rawBody,
    payload,
    curlReplayCommand: curlLines.join("\n"),
  };
}

async function signWebhookHeadersForProvider(
  provider: string,
  eventId: string,
  rawBody: string,
  secret: string,
  nowMs: number,
): Promise<Record<string, string>> {
  const tsMs = Math.trunc(nowMs);
  const tsSec = Math.floor(tsMs / 1000);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-TravelKit-Mock-Webhook": "true",
    "X-TravelKit-Event-Id": eventId,
  };

  if (provider === "expedia-rapid") {
    const sig = await hmacSha256Hex(secret, `${tsSec}.${rawBody}`);
    headers["Authorization"] = `EAN-WEBHOOK signature=${sig},timestamp=${tsSec}`;
  } else if (provider === "duffel") {
    const sig = await hmacSha256Hex(secret, `${tsSec}.${rawBody}`);
    headers["X-Duffel-Signature"] = `t=${tsSec},v1=${sig}`;
  } else if (provider === "hotelbeds") {
    headers["X-Hotelbeds-Signature"] = await hmacSha256Hex(secret, rawBody);
  } else if (provider === "apaleo") {
    headers["X-Apaleo-Signature"] = await hmacSha256Hex(secret, rawBody);
  } else if (provider === "avis-budget") {
    headers["X-ABG-Signature"] = await hmacSha256Hex(secret, rawBody);
  } else if (provider === "airwallex") {
    headers["x-timestamp"] = String(tsMs);
    headers["x-signature"] = await hmacSha256Hex(secret, `${tsMs}${rawBody}`);
  } else {
    const sig = await hmacSha256Hex(secret, `${tsSec}.${rawBody}`);
    headers["X-TravelKit-Webhook-Signature"] = `t=${tsSec},v1=${sig}`;
  }

  return headers;
}

async function appendWebhookEventToSession(
  store: SessionStore,
  sessionId: string,
  event: RecordedWebhookEvent,
): Promise<void> {
  try {
    if (store.appendToList) {
      await store.appendToList(
        sessionId,
        SESSION_WEBHOOK_LOG_KEY,
        event,
        SESSION_WEBHOOK_LOG_TTL_SECONDS,
        {
          maxItems: MAX_RECORDED_WEBHOOK_EVENTS,
          maxBytes: MAX_WEBHOOK_LOG_BYTES,
        },
      );
      return;
    }
    await withSessionLock(store, sessionId, SESSION_WEBHOOK_LOG_LOCK_KEY, async () => {
      const existing =
        (await store.get<RecordedWebhookEvent[]>(sessionId, SESSION_WEBHOOK_LOG_KEY)) ?? [];
      const bounded = appendItemToBoundedList(existing, event, {
        maxItems: MAX_RECORDED_WEBHOOK_EVENTS,
        maxBytes: MAX_WEBHOOK_LOG_BYTES,
      });
      if (!bounded.ok) return;
      await store.set(
        sessionId,
        SESSION_WEBHOOK_LOG_KEY,
        bounded.list,
        SESSION_WEBHOOK_LOG_TTL_SECONDS,
      );
    });
  } catch {
    // State-driven webhook logging must never break primary API calls.
  }
}

export async function recordSessionWebhookEvent(
  store: SessionStore,
  sessionId: string,
  input: {
    provider: string;
    eventType: string;
    resourceId: string;
    nowMs: number;
    payload?: Record<string, unknown>;
    secret?: string;
    fallbackSessionId?: string | null;
  },
): Promise<RecordedWebhookEvent> {
  const tsMs = Math.trunc(input.nowMs);
  const nowIso = new Date(tsMs).toISOString();
  const secret = input.secret?.trim() || "whsec_tk_demo";
  const eventId = randomTokenId("evt_tk", 8);

  let payload: Record<string, unknown>;
  if (input.payload) {
    payload = {
      event_id: eventId,
      event_type: input.eventType,
      provider: input.provider,
      resource_id: input.resourceId,
      occurred_at: nowIso,
      ...input.payload,
    };
  } else if (
    isWebhookProvider(input.provider) &&
    isSupportedWebhookEventType(input.provider, input.eventType)
  ) {
    payload = buildProviderPayload(
      input.provider,
      input.eventType,
      eventId,
      input.resourceId,
      nowIso,
    );
  } else {
    payload = {
      event_id: eventId,
      event_type: input.eventType,
      provider: input.provider,
      resource_id: input.resourceId,
      occurred_at: nowIso,
    };
  }

  const rawBody = JSON.stringify(payload);
  const headers = await signWebhookHeadersForProvider(
    input.provider,
    eventId,
    rawBody,
    secret,
    tsMs,
  );

  const event: RecordedWebhookEvent = {
    id: eventId,
    provider: input.provider,
    eventType: input.eventType,
    resourceId: input.resourceId,
    headers,
    rawBody,
    payload,
    virtualTimestamp: nowIso,
    virtualTimestampMs: tsMs,
  };

  await appendWebhookEventToSession(store, sessionId, event);
  if (input.fallbackSessionId && input.fallbackSessionId !== sessionId) {
    await appendWebhookEventToSession(store, input.fallbackSessionId, event);
  }
  return event;
}

export async function getSessionWebhookEvents(
  store: SessionStore,
  sessionId: string,
): Promise<RecordedWebhookEvent[]> {
  const existing = await store.get<RecordedWebhookEvent[]>(sessionId, SESSION_WEBHOOK_LOG_KEY);
  return Array.isArray(existing) ? existing : [];
}

export async function clearSessionWebhookEvents(
  store: SessionStore,
  sessionId: string,
): Promise<void> {
  await store.delete(sessionId, SESSION_WEBHOOK_LOG_KEY);
}

export interface VerifyWebhookSignatureOptions {
  nowMs?: number;
  toleranceSeconds?: number;
}

/**
 * Verifies a signed webhook event generated by `generateSignedWebhookEvent` using TravelKit's
 * mock/simulated HMAC-SHA256 signing conventions for local development and CI tests.
 *
 * Not intended as a drop-in verifier for live providers — production integrations must verify
 * webhook signatures according to each live provider's official documentation or SDK.
 */
export async function verifyWebhookSignature(
  provider: WebhookProvider,
  headers: Record<string, string> | Headers,
  rawBody: string,
  secret: string,
  options?: VerifyWebhookSignatureOptions,
): Promise<boolean> {
  if (!isWebhookProvider(provider)) {
    throw new Error(
      `Unsupported webhook provider '${String(provider)}'. Supported: ${WEBHOOK_PROVIDERS.join(", ")}.`,
    );
  }

  const get = (name: string): string | null => {
    if (headers instanceof Headers) return headers.get(name);
    const lower = name.toLowerCase();
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === lower) return v;
    }
    return null;
  };

  const nowMsVal = options?.nowMs ?? Date.now();
  const nowSec = Math.floor(nowMsVal / 1000);
  const toleranceSeconds = options?.toleranceSeconds ?? 300;
  const isFreshTimestampSec = (rawTs: string): boolean => {
    if (!/^\d+$/.test(rawTs)) return false;
    const ts = Number.parseInt(rawTs, 10);
    if (!Number.isSafeInteger(ts)) return false;
    return Math.abs(nowSec - ts) <= toleranceSeconds;
  };
  const isFreshTimestampMs = (rawTs: string): boolean => {
    if (!/^\d+$/.test(rawTs)) return false;
    const tsMs = Number.parseInt(rawTs, 10);
    if (!Number.isSafeInteger(tsMs)) return false;
    return Math.abs(nowMsVal - tsMs) <= toleranceSeconds * 1000;
  };

  if (provider === "expedia-rapid") {
    const auth = get("authorization") ?? "";
    const sigMatch = /signature=([a-f0-9]{64})/i.exec(auth);
    const tsMatch = /timestamp=(\d+)/i.exec(auth);
    if (!sigMatch || !tsMatch || !isFreshTimestampSec(tsMatch[1]!)) return false;
    const expected = await hmacSha256Hex(secret, `${tsMatch[1]}.${rawBody}`);
    return timingSafeEqual(sigMatch[1]!.toLowerCase(), expected);
  }

  if (provider === "duffel") {
    const sigHeader = get("x-duffel-signature") ?? get("duffel-signature") ?? "";
    const tMatch = /t=(\d+)/.exec(sigHeader);
    const v1Match = /v1=([a-f0-9]{64})/i.exec(sigHeader);
    if (!tMatch || !v1Match || !isFreshTimestampSec(tMatch[1]!)) return false;
    const expected = await hmacSha256Hex(secret, `${tMatch[1]}.${rawBody}`);
    return timingSafeEqual(v1Match[1]!.toLowerCase(), expected);
  }

  if (provider === "hotelbeds") {
    const sig = get("x-hotelbeds-signature")?.toLowerCase();
    if (!sig) return false;
    return timingSafeEqual(sig, await hmacSha256Hex(secret, rawBody));
  }

  if (provider === "apaleo") {
    const sig = get("x-apaleo-signature")?.toLowerCase();
    if (!sig) return false;
    return timingSafeEqual(sig, await hmacSha256Hex(secret, rawBody));
  }

  if (provider === "avis-budget") {
    const sig = get("x-abg-signature")?.toLowerCase();
    if (!sig) return false;
    return timingSafeEqual(sig, await hmacSha256Hex(secret, rawBody));
  }

  // provider === "airwallex": x-timestamp is Unix epoch milliseconds (13 digits).
  const ts = get("x-timestamp");
  const sig = get("x-signature")?.toLowerCase();
  if (!ts || !sig || !isFreshTimestampMs(ts)) return false;
  return timingSafeEqual(sig, await hmacSha256Hex(secret, `${ts}${rawBody}`));
}

export async function handleWebhookEndpoint(
  request: Request,
  nowMs: number = Date.now(),
  options?: { sessionStore?: SessionStore; rateLimitPerMinute?: number },
): Promise<Response> {
  if (request.method === "OPTIONS") return buildPreflightResponse();
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const control = parseMockControlHeaders(request.headers);

  if (control.invalidScenario) {
    return invalidScenarioResponse(control.invalidScenario);
  }

  let rateLimit: RateLimitState | undefined;
  if (options?.sessionStore) {
    const sessionId = control.sessionId ?? "webhooks:default";
    rateLimit = await options.sessionStore.checkRateLimit(
      sessionId,
      options.rateLimitPerMinute ?? 300,
      nowMs,
    );
    if (rateLimit.exceeded) {
      const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(nowMs / 1000));
      return jsonResponse(
        { error: "Rate limit exceeded for webhook endpoints." },
        {
          status: 429,
          rateLimit,
          headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
        },
      );
    }
  }

  if (path === "/_webhooks/events") {
    if (request.method !== "GET") {
      return jsonResponse(
        { error: `HTTP method ${request.method} is not allowed for ${path}. Allowed: GET, OPTIONS.` },
        { status: 405, rateLimit, headers: { Allow: "GET, OPTIONS" } },
      );
    }
    return jsonResponse(
      {
        notice:
          "Preview-only signed webhook generator on mock.travelkit.dev (no outbound HTTP calls, zero SSRF risk). Use `npx @travelkit/mock-cli webhook` to deliver directly to localhost.",
        events: WEBHOOK_EVENT_SPECS,
      },
      { rateLimit },
    );
  }

  if (path === "/_webhooks/preview") {
    if (request.method !== "POST") {
      return jsonResponse(
        { error: `HTTP method ${request.method} is not allowed for ${path}. Allowed: POST, OPTIONS.` },
        { status: 405, rateLimit, headers: { Allow: "POST, OPTIONS" } },
      );
    }
    const parsedBody = await readLimitedJsonBody<{
      provider?: unknown;
      eventType?: unknown;
      secret?: unknown;
      resourceId?: unknown;
      targetUrl?: unknown;
    }>(request, MAX_REQUEST_BODY_BYTES);
    if (!parsedBody.ok) {
      return jsonResponse({ error: parsedBody.error }, { status: parsedBody.status, rateLimit });
    }
    const body = parsedBody.data;

    if (
      (body.provider !== undefined && typeof body.provider !== "string") ||
      (body.eventType !== undefined && typeof body.eventType !== "string") ||
      (body.secret !== undefined && typeof body.secret !== "string") ||
      (body.resourceId !== undefined && typeof body.resourceId !== "string") ||
      (body.targetUrl !== undefined && typeof body.targetUrl !== "string")
    ) {
      return jsonResponse(
        { error: "Fields provider, eventType, secret, resourceId, and targetUrl must be strings when provided." },
        { status: 400, rateLimit },
      );
    }

    if (!isWebhookProvider(body.provider)) {
      return jsonResponse(
        {
          error: "Unsupported provider. See GET /_webhooks/events.",
          supportedProviders: WEBHOOK_PROVIDERS,
        },
        { status: 400, rateLimit },
      );
    }

    const supportedEvents = getSupportedWebhookEventTypes(body.provider);
    const resolvedEventType = body.eventType === undefined ? supportedEvents[0]! : body.eventType;
    if (!isSupportedWebhookEventType(body.provider, resolvedEventType)) {
      return jsonResponse(
        {
          error: `Unsupported eventType '${resolvedEventType}' for provider '${body.provider}'. See GET /_webhooks/events.`,
          provider: body.provider,
          supportedEvents,
        },
        { status: 400, rateLimit },
      );
    }

    const generated = await generateSignedWebhookEvent({
      provider: body.provider,
      eventType: resolvedEventType,
      secret: body.secret,
      resourceId: body.resourceId,
      targetUrlHint: body.targetUrl,
      nowMs,
    });
    return jsonResponse(generated, { rateLimit });
  }

  return jsonResponse(
    { error: `Unknown webhook endpoint: ${request.method} ${path}` },
    { status: 404, rateLimit },
  );
}
