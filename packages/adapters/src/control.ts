import {
  MAX_CLOCK_OFFSET_SECONDS,
  MAX_REQUEST_BODY_BYTES,
  advanceSessionClockMs,
  asFiniteNumber,
  buildPreflightResponse,
  getSessionClockOffsetMs,
  invalidScenarioResponse,
  jsonResponse,
  parseMockControlHeaders,
  readLimitedJsonBody,
  resolveVirtualNowMs,
  setSessionClockOffsetMs,
  withSessionLock,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import {
  clearSessionWebhookEvents,
  getSessionWebhookEvents,
  recordSessionWebhookEvent,
  type RecordedWebhookEvent,
} from "./webhooks/index.js";

const DEFAULT_CONTROL_SESSION = "default";
const EXPIRATION_RECORD_TTL_SECONDS = 30 * 60;
// Matches provider-credential default session namespaces (never user-supplied X-TravelKit-Session,
// because parseMockControlHeaders strips colons from header values).
const PROVIDER_DEFAULT_SESSION_RE =
  /^(?:er|df|hb|bk|gyg|ap|awx|era|abg|ama|octo|rh|airalo):/;

interface ExpirableOctoBooking {
  uuid: string;
  status: "ON_HOLD" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
  utcUpdatedAt: string;
  utcExpiresAt: string | null;
  productId?: string;
  optionId?: string;
  availabilityId?: string;
  unitItems?: Array<{ uuid: string; unitId: string; status: string }>;
}

interface StoredOctoAvailabilitySlot {
  available: boolean;
  status: "AVAILABLE" | "SOLD_OUT";
  vacancies: number;
  capacity: number;
}

async function collectControlTargetSessions(
  store: SessionStore,
  explicitSessionId: string | null,
): Promise<string[]> {
  if (explicitSessionId) return [explicitSessionId];
  const targets = new Set<string>([DEFAULT_CONTROL_SESSION]);
  if (store.listSessions) {
    const active = await store.listSessions();
    for (const sid of active) {
      if (PROVIDER_DEFAULT_SESSION_RE.test(sid)) {
        targets.add(sid);
      }
    }
  }
  return Array.from(targets);
}

interface ExpirableDuffelOrder {
  id: string;
  type: "instant" | "hold";
  cancelled_at: string | null;
  synced_at?: string;
  payment_status?: {
    awaiting_payment: boolean;
    paid_at: string | null;
    payment_required_by: string | null;
  };
}

interface ExpirableDuffelCancellation {
  id: string;
  order_id: string;
  expires_at: string;
  confirmed_at: string | null;
  expired_notified?: boolean;
}

interface ExpirableRateHawkOrder {
  order_id: number;
  partner_order_id: string;
  status: "form" | "confirmed" | "cancelled" | "expired";
  expires_at?: string;
}

/**
 * Scans session storage for held bookings/quotes whose expiry timestamp has passed
 * under `virtualNowMs`, transitions their state to expired/cancelled, and appends
 * signed state-driven webhook events to the session webhook log.
 */
export async function flushSessionExpirations(
  store: SessionStore,
  sessionId: string,
  virtualNowMs: number,
  fallbackSessionId?: string | null,
): Promise<RecordedWebhookEvent[]> {
  if (!store.listKeys) return [];
  const keys = await store.listKeys(sessionId);
  const nowIso = new Date(virtualNowMs).toISOString();
  const newlyEmitted: RecordedWebhookEvent[] = [];

  for (const key of keys) {
    if (key.startsWith("octo_bk:")) {
      const booking = await store.get<ExpirableOctoBooking>(sessionId, key);
      if (
        booking &&
        booking.status === "ON_HOLD" &&
        booking.utcExpiresAt !== null &&
        Date.parse(booking.utcExpiresAt) <= virtualNowMs
      ) {
        booking.status = "EXPIRED";
        booking.utcUpdatedAt = nowIso;
        if (Array.isArray(booking.unitItems)) {
          booking.unitItems = booking.unitItems.map((u) => ({ ...u, status: "EXPIRED" }));
        }
        await store.set(sessionId, key, booking, EXPIRATION_RECORD_TTL_SECONDS);
        if (booking.productId && booking.optionId && booking.availabilityId && Array.isArray(booking.unitItems)) {
          const availKey = `octo_avail:${booking.productId}:${booking.optionId}:${booking.availabilityId}`;
          await withSessionLock(store, sessionId, `octo_avail_lk:${availKey}`, async () => {
            const slot = await store.get<StoredOctoAvailabilitySlot>(sessionId, availKey);
            if (!slot) return;
            slot.vacancies = Math.min(slot.capacity, slot.vacancies + booking.unitItems!.length);
            slot.available = slot.vacancies > 0;
            slot.status = slot.vacancies > 0 ? "AVAILABLE" : "SOLD_OUT";
            await store.set(sessionId, availKey, slot, EXPIRATION_RECORD_TTL_SECONDS);
          }).catch(() => {});
        }
        const evt = await recordSessionWebhookEvent(store, sessionId, {
          provider: "octo",
          eventType: "booking.expired",
          resourceId: booking.uuid,
          nowMs: virtualNowMs,
          fallbackSessionId,
          payload: {
            booking_uuid: booking.uuid,
            product_id: booking.productId ?? null,
            status: "EXPIRED",
            expired_at: booking.utcExpiresAt,
          },
        });
        newlyEmitted.push(evt);
      }
    } else if (key.startsWith("df_order:")) {
      const order = await store.get<ExpirableDuffelOrder>(sessionId, key);
      if (
        order &&
        order.type === "hold" &&
        !order.cancelled_at &&
        order.payment_status?.awaiting_payment &&
        order.payment_status.payment_required_by &&
        Date.parse(order.payment_status.payment_required_by) <= virtualNowMs
      ) {
        order.cancelled_at = nowIso;
        order.synced_at = nowIso;
        order.payment_status.awaiting_payment = false;
        await store.set(sessionId, key, order, EXPIRATION_RECORD_TTL_SECONDS);
        const evt = await recordSessionWebhookEvent(store, sessionId, {
          provider: "duffel",
          eventType: "order.cancelled",
          resourceId: order.id,
          nowMs: virtualNowMs,
          fallbackSessionId,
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
        newlyEmitted.push(evt);
      }
    } else if (key.startsWith("df_cancel:")) {
      const cxl = await store.get<ExpirableDuffelCancellation>(sessionId, key);
      if (
        cxl &&
        !cxl.confirmed_at &&
        !cxl.expired_notified &&
        Date.parse(cxl.expires_at) <= virtualNowMs
      ) {
        cxl.expired_notified = true;
        await store.set(sessionId, key, cxl, EXPIRATION_RECORD_TTL_SECONDS);
        const evt = await recordSessionWebhookEvent(store, sessionId, {
          provider: "duffel",
          eventType: "order_cancellation.expired",
          resourceId: cxl.id,
          nowMs: virtualNowMs,
          fallbackSessionId,
          payload: {
            order_cancellation_id: cxl.id,
            order_id: cxl.order_id,
            expires_at: cxl.expires_at,
          },
        });
        newlyEmitted.push(evt);
      }
    } else if (key.startsWith("rh_ord:")) {
      const order = await store.get<ExpirableRateHawkOrder>(sessionId, key);
      if (
        order &&
        order.status === "form" &&
        order.expires_at &&
        Date.parse(order.expires_at) <= virtualNowMs
      ) {
        order.status = "expired";
        await store.set(sessionId, key, order, EXPIRATION_RECORD_TTL_SECONDS);
        const evt = await recordSessionWebhookEvent(store, sessionId, {
          provider: "ratehawk",
          eventType: "order.expired",
          resourceId: order.partner_order_id,
          nowMs: virtualNowMs,
          fallbackSessionId,
          payload: {
            order_id: order.order_id,
            partner_order_id: order.partner_order_id,
            status: "expired",
            expires_at: order.expires_at,
          },
        });
        newlyEmitted.push(evt);
      }
    }
  }

  return newlyEmitted;
}

export async function handleControlEndpoint(
  request: Request,
  baseNowMs: number,
  options: { sessionStore: SessionStore; rateLimitPerMinute?: number },
): Promise<Response> {
  if (request.method === "OPTIONS") return buildPreflightResponse();

  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const control = parseMockControlHeaders(request.headers);

  if (control.invalidScenario) {
    return invalidScenarioResponse(control.invalidScenario);
  }

  const sessionId = control.sessionId ?? DEFAULT_CONTROL_SESSION;
  const rateLimit: RateLimitState = await options.sessionStore.checkRateLimit(
    sessionId,
    options.rateLimitPerMinute ?? 300,
    baseNowMs,
  );
  if (rateLimit.exceeded) {
    const retryAfter = Math.max(1, rateLimit.resetEpochSeconds - Math.floor(baseNowMs / 1000));
    return jsonResponse(
      { type: "rate_limit_exceeded", message: "Rate limit exceeded for control endpoints." },
      {
        status: 429,
        sessionId,
        rateLimit,
        headers: { "Retry-After": String(retryAfter), "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  // 1. GET /_control/clock
  if (path === "/_control/clock") {
    if (request.method !== "GET") {
      return jsonResponse(
        { type: "method_not_allowed", message: `HTTP method ${request.method} not allowed for ${path}. Allowed: GET, OPTIONS.` },
        { status: 405, sessionId, rateLimit, headers: { Allow: "GET, OPTIONS" } },
      );
    }
    const resolved = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      baseNowMs,
      control.clockOffsetSeconds,
    );
    const virtualNow = new Date(resolved.nowMs).toISOString();
    return jsonResponse(
      {
        sessionId,
        realNow: new Date(baseNowMs).toISOString(),
        virtualNow,
        offsetSeconds: Math.floor(resolved.sessionOffsetMs / 1000),
        headerOffsetSeconds: Math.floor(resolved.headerOffsetMs / 1000),
        totalOffsetSeconds: Math.floor(resolved.totalOffsetMs / 1000),
        maxOffsetSeconds: MAX_CLOCK_OFFSET_SECONDS,
      },
      {
        sessionId,
        rateLimit,
        headers: { "X-TravelKit-Virtual-Time": virtualNow },
      },
    );
  }

  // 2. POST /_control/advance-time
  if (path === "/_control/advance-time") {
    if (request.method !== "POST") {
      return jsonResponse(
        { type: "method_not_allowed", message: `HTTP method ${request.method} not allowed for ${path}. Allowed: POST, OPTIONS.` },
        { status: 405, sessionId, rateLimit, headers: { Allow: "POST, OPTIONS" } },
      );
    }
    const parsed = await readLimitedJsonBody<{ seconds?: unknown }>(request, MAX_REQUEST_BODY_BYTES);
    if (!parsed.ok) {
      return jsonResponse({ type: "invalid_request", message: parsed.error }, { status: parsed.status, sessionId, rateLimit });
    }
    const rawSeconds = asFiniteNumber(parsed.data.seconds);
    if (rawSeconds === null || rawSeconds < 0) {
      return jsonResponse(
        {
          type: "invalid_request",
          message: `Field 'seconds' must be a non-negative finite number (clamped to ${MAX_CLOCK_OFFSET_SECONDS}s / 365 days).`,
        },
        { status: 400, sessionId, rateLimit },
      );
    }
    const deltaMs = Math.round(rawSeconds * 1000);
    const newOffsetMs = await advanceSessionClockMs(options.sessionStore, sessionId, deltaMs);
    const resolved = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      baseNowMs,
      control.clockOffsetSeconds,
    );
    const targetSessions = await collectControlTargetSessions(
      options.sessionStore,
      control.sessionId,
    );
    const flushedEvents: RecordedWebhookEvent[] = [];
    for (const targetSid of targetSessions) {
      const targetEvents = await flushSessionExpirations(
        options.sessionStore,
        targetSid,
        resolved.nowMs,
        control.sessionId ? null : DEFAULT_CONTROL_SESSION,
      );
      flushedEvents.push(...targetEvents);
    }
    const virtualNow = new Date(resolved.nowMs).toISOString();

    return jsonResponse(
      {
        sessionId,
        advancedSeconds: rawSeconds,
        offsetSeconds: Math.floor(newOffsetMs / 1000),
        totalOffsetSeconds: Math.floor(resolved.totalOffsetMs / 1000),
        virtualNow,
        flushedExpirations: flushedEvents.length,
        events: flushedEvents,
      },
      {
        sessionId,
        rateLimit,
        headers: { "X-TravelKit-Virtual-Time": virtualNow },
      },
    );
  }

  // 3. POST /_control/reset-time
  if (path === "/_control/reset-time") {
    if (request.method !== "POST") {
      return jsonResponse(
        { type: "method_not_allowed", message: `HTTP method ${request.method} not allowed for ${path}. Allowed: POST, OPTIONS.` },
        { status: 405, sessionId, rateLimit, headers: { Allow: "POST, OPTIONS" } },
      );
    }
    await setSessionClockOffsetMs(options.sessionStore, sessionId, 0);
    const virtualNow = new Date(baseNowMs).toISOString();
    return jsonResponse(
      {
        sessionId,
        offsetSeconds: 0,
        virtualNow,
      },
      {
        sessionId,
        rateLimit,
        headers: { "X-TravelKit-Virtual-Time": virtualNow },
      },
    );
  }

  // 4. GET / DELETE /_control/webhooks
  if (path === "/_control/webhooks") {
    if (request.method !== "GET" && request.method !== "DELETE") {
      return jsonResponse(
        { type: "method_not_allowed", message: `HTTP method ${request.method} not allowed for ${path}. Allowed: GET, DELETE, OPTIONS.` },
        { status: 405, sessionId, rateLimit, headers: { Allow: "GET, DELETE, OPTIONS" } },
      );
    }
    if (request.method === "DELETE") {
      await clearSessionWebhookEvents(options.sessionStore, sessionId);
      return jsonResponse({ sessionId, cleared: true }, { sessionId, rateLimit });
    }

    const filterProvider = url.searchParams.get("provider")?.trim().toLowerCase() ?? "";
    const filterEventType = url.searchParams.get("eventType")?.trim().toLowerCase() ?? "";
    const allEvents = await getSessionWebhookEvents(options.sessionStore, sessionId);
    const events = allEvents.filter((e) => {
      if (filterProvider && e.provider.toLowerCase() !== filterProvider) return false;
      if (filterEventType && e.eventType.toLowerCase() !== filterEventType) return false;
      return true;
    });

    const currentOffsetMs = await getSessionClockOffsetMs(options.sessionStore, sessionId);
    const virtualNow = new Date(baseNowMs + currentOffsetMs).toISOString();
    return jsonResponse(
      {
        sessionId,
        count: events.length,
        virtualNow,
        events,
      },
      {
        sessionId,
        rateLimit,
        headers: { "X-TravelKit-Virtual-Time": virtualNow },
      },
    );
  }

  // 5. POST /_control/webhooks/flush-expirations
  if (path === "/_control/webhooks/flush-expirations") {
    if (request.method !== "POST") {
      return jsonResponse(
        { type: "method_not_allowed", message: `HTTP method ${request.method} not allowed for ${path}. Allowed: POST, OPTIONS.` },
        { status: 405, sessionId, rateLimit, headers: { Allow: "POST, OPTIONS" } },
      );
    }
    const resolved = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      baseNowMs,
      control.clockOffsetSeconds,
    );
    const targetSessions = await collectControlTargetSessions(
      options.sessionStore,
      control.sessionId,
    );
    const flushedEvents: RecordedWebhookEvent[] = [];
    for (const targetSid of targetSessions) {
      const targetEvents = await flushSessionExpirations(
        options.sessionStore,
        targetSid,
        resolved.nowMs,
        control.sessionId ? null : DEFAULT_CONTROL_SESSION,
      );
      flushedEvents.push(...targetEvents);
    }
    const virtualNow = new Date(resolved.nowMs).toISOString();
    return jsonResponse(
      {
        sessionId,
        virtualNow,
        flushedCount: flushedEvents.length,
        events: flushedEvents,
      },
      {
        sessionId,
        rateLimit,
        headers: { "X-TravelKit-Virtual-Time": virtualNow },
      },
    );
  }

  return jsonResponse(
    {
      type: "not_found",
      message: `Unknown control endpoint: ${request.method} ${path}. Supported: GET /_control/clock, POST /_control/advance-time, POST /_control/reset-time, GET /_control/webhooks, POST /_control/webhooks/flush-expirations.`,
    },
    { status: 404, sessionId, rateLimit },
  );
}
