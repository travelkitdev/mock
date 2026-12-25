import { createUnifiedMockHandler } from "@travelkit/mock-adapters";
import {
  InMemorySessionStore,
  MAX_REQUEST_BODY_BYTES,
  StorageValueTooLargeError,
  bytesToHex,
  jsonResponse,
  normalizeIpForRateLimit,
  readLimitedBodyBytes,
  redactLogText,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";
import { BookingSessionDO, DurableObjectSessionStore, type RateLimitBinding } from "./session-do.js";

export { BookingSessionDO };

export interface AnalyticsEngineDataset {
  writeDataPoint(data?: {
    blobs?: (string | ArrayBuffer | null)[];
    doubles?: number[];
    indexes?: (string | ArrayBuffer | null)[];
  }): void;
}

export interface MockWorkerEnv {
  BOOKING_SESSIONS?: DurableObjectNamespace;
  MOCK_IP_LIMITER?: RateLimitBinding;
  MOCK_SESSION_LIMITER?: RateLimitBinding;
  MOCK_ANALYTICS?: AnalyticsEngineDataset;
  SESSION_HASH_SECRET?: string;
}

type AnalyticsProvider =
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
  | "airalo"
  | "webhooks"
  | "discovery"
  | "other";

const KNOWN_PROVIDER_SEGMENTS: ReadonlySet<string> = new Set([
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
]);

const DISCOVERY_ROOT_SEGMENTS: ReadonlySet<string> = new Set([
  "health",
  "openapi.json",
  "index.json",
  "llms.txt",
  "robots.txt",
  "og.png",
  "favicon.ico",
  "favicon.svg",
  "copy.js",
]);

const ALWAYS_ID_PARENT_SEGMENTS: ReadonlySet<string> = new Set([
  "itineraries",
  "regions",
  "rooms",
  "rates",
  "bookings",
  "reservations",
  "folios",
  "reservation-actions",
  "order_cancellations",
  "tours",
  "flight-orders",
  "sims",
]);

const KNOWN_STATIC_SEGMENTS: ReadonlySet<string> = new Set([
  // Providers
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
  // Discovery & webhooks
  "health",
  "openapi.json",
  "index.json",
  "llms.txt",
  "robots.txt",
  "og.png",
  "favicon.ico",
  "favicon.svg",
  "copy.js",
  "_endpoints",
  "_webhooks",
  "events",
  "preview",
  // Versions & namespaces
  "v1",
  "v2",
  "v3",
  "1.0",
  "3.1",
  "3.3",
  "v3.1",
  "v3.3",
  "demand",
  "api",
  "air",
  "hotel-api",
  "booking",
  "finance",
  "cars",
  "connect",
  "oauth",
  "oauth2",
  "oauth20",
  "assets",
  // Resource & static action segments
  "regions",
  "properties",
  "content",
  "availability",
  "availabilities",
  "rooms",
  "rates",
  "itineraries",
  "offer_requests",
  "offers",
  "orders",
  "order_cancellations",
  "actions",
  "confirm",
  "hotels",
  "checkrates",
  "bookings",
  "accommodations",
  "search",
  "create",
  "details",
  "cancel",
  "tours",
  "carts",
  "token",
  "reservations",
  "folios",
  "reservation-actions",
  "authentication",
  "login",
  "issuing",
  "cards",
  "update",
  "simulation",
  "authorizations",
  "simulate",
  "point-to-point",
  "searches",
  "checkout",
  "refunds",
  "locations",
  "keyword",
  "catalog",
  "vehicles",
  "reservation",
  "security",
  "shopping",
  "flight-offers",
  "pricing",
  "flight-orders",
  "capabilities",
  "products",
  "b2b",
  "serp",
  "region",
  "hp",
  "hotel",
  "prebook",
  "order",
  "form",
  "finish",
  "packages",
  "topups",
  "sims",
  "instructions",
  "usage",
]);

const MAX_OPERATION_LENGTH = 80;
const MAX_OPERATION_SEGMENTS = 12;

function classifyAnalyticsProvider(segments: readonly string[]): AnalyticsProvider {
  if (segments.length === 0) return "discovery";
  const first = segments[0]!;
  const second = segments[1];

  if (segments.length === 1 && DISCOVERY_ROOT_SEGMENTS.has(first)) {
    return "discovery";
  }
  if (segments.length === 2 && second === "_endpoints") {
    return "discovery";
  }
  if (first === "_webhooks") {
    return "webhooks";
  }
  if (KNOWN_PROVIDER_SEGMENTS.has(first)) {
    return first as AnalyticsProvider;
  }
  if (first === "v3") return "expedia-rapid";
  if (first === "air") return "duffel";
  if (first === "hotel-api") return "hotelbeds";
  if (
    first === "3.1" ||
    first === "3.3" ||
    (first === "demand" && (second === "v3.1" || second === "v3.3"))
  ) {
    return "booking-com";
  }
  if (first === "1" && (second === "tours" || second === "carts" || second === "bookings")) {
    return "getyourguide";
  }
  if (
    (first === "connect" && second === "token") ||
    (first === "booking" && second === "v1") ||
    (first === "finance" && second === "v1")
  ) {
    return "apaleo";
  }
  if (
    first === "api" &&
    second === "v1" &&
    (segments[2] === "authentication" || segments[2] === "issuing" || segments[2] === "simulation")
  ) {
    return "airwallex";
  }
  if (
    ((first === "oauth20" || first === "oauth2") && second === "token") ||
    (first === "offers" && second === "point-to-point") ||
    first === "bookings"
  ) {
    return "rail-europe";
  }
  if ((first === "oauth" && second === "token" && segments[2] === "v2") || first === "cars") {
    return "avis-budget";
  }
  if (
    (first === "v1" && (second === "security" || second === "shopping" || second === "booking")) ||
    (first === "v2" && second === "shopping")
  ) {
    return "amadeus-self-service";
  }
  if (first === "capabilities" || first === "products") {
    return "octo";
  }
  if (first === "api" && second === "b2b" && segments[2] === "v3") {
    return "ratehawk";
  }
  if (first === "v2" && (second === "token" || second === "packages" || second === "orders" || second === "sims")) {
    return "airalo";
  }
  return "other";
}

function normalizeAnalyticsOperation(
  segments: readonly string[],
  provider: AnalyticsProvider,
): string {
  if (segments.length === 0) return "/";
  const limit = Math.min(segments.length, MAX_OPERATION_SEGMENTS);
  const normalized: string[] = [];

  for (let i = 0; i < limit; i++) {
    const seg = segments[i]!;
    const prev = i > 0 ? normalized[i - 1] : undefined;
    const prevPrev = i > 1 ? normalized[i - 2] : undefined;
    const next = i + 1 < segments.length ? segments[i + 1] : undefined;

    if (prev && ALWAYS_ID_PARENT_SEGMENTS.has(prev)) {
      normalized.push("{id}");
    } else if (prev === "v2" && prevPrev === "reservation") {
      normalized.push("{id}");
    } else if (
      prev === "{id}" &&
      prevPrev === "properties" &&
      i >= 3 &&
      normalized[i - 3] === "assets"
    ) {
      normalized.push("{id}");
    } else if (prev === "properties") {
      normalized.push(seg === "availability" || seg === "content" ? seg : "{id}");
    } else if (prev === "orders") {
      normalized.push(
        provider === "booking-com" &&
          (seg === "preview" || seg === "create" || seg === "details" || seg === "cancel")
          ? seg
          : "{id}",
      );
    } else if (prev === "cards") {
      normalized.push(seg === "create" ? seg : "{id}");
    } else if (prev === "offers") {
      normalized.push(seg === "point-to-point" ? seg : "{id}");
    } else if (
      seg === "1" &&
      ((i === 0 && (next === "tours" || next === "carts" || next === "bookings")) ||
        (i === 1 && prev === "getyourguide"))
    ) {
      normalized.push("1");
    } else if (KNOWN_STATIC_SEGMENTS.has(seg)) {
      normalized.push(seg);
    } else {
      normalized.push("{id}");
    }
  }

  const template = `/${normalized.join("/")}`;
  return template.length > MAX_OPERATION_LENGTH
    ? template.slice(0, MAX_OPERATION_LENGTH)
    : template;
}

function sanitizeAnalyticsHeader(
  raw: string | null,
  stripRe: RegExp,
  fallback: string,
  maxLength = 32,
): string {
  if (!raw) return fallback;
  const cleaned = raw.trim().toLowerCase().replace(stripRe, "").slice(0, maxLength);
  return cleaned || fallback;
}

function recordAnalyticsEvent(
  analytics: AnalyticsEngineDataset,
  request: Request,
  status: number,
  startMs: number,
): void {
  try {
    let segments: string[] = [];
    let urlValid = true;
    try {
      const pathname = new URL(request.url).pathname;
      segments = pathname
        .split("/")
        .filter((s) => s.length > 0)
        .map((s) => s.toLowerCase());
    } catch {
      urlValid = false;
    }

    const provider: AnalyticsProvider = urlValid ? classifyAnalyticsProvider(segments) : "other";
    const operation = urlValid ? normalizeAnalyticsOperation(segments, provider) : "/invalid";
    const scenario = sanitizeAnalyticsHeader(
      request.headers.get("X-TravelKit-Scenario"),
      /[^a-z0-9_-]/g,
      "default",
      32,
    );
    const rawAuthMode = request.headers.get("X-TravelKit-Auth-Mode")?.trim().toLowerCase();
    const authMode = rawAuthMode === "permissive" ? "permissive" : "strict";
    const source = sanitizeAnalyticsHeader(
      request.headers.get("X-TravelKit-Source"),
      /[^a-z0-9._-]/g,
      "direct",
      32,
    );
    const httpMethod =
      request.method.trim().toUpperCase().replace(/[^A-Z]/g, "").slice(0, 12) || "UNKNOWN";
    const latencyMs = Math.max(0, Date.now() - startMs);

    analytics.writeDataPoint({
      blobs: [provider, operation, scenario, authMode, source, httpMethod],
      doubles: [latencyMs, status],
      indexes: [provider],
    });
  } catch {
    // Privacy-first telemetry must never throw or interfere with HTTP responses.
  }
}

const fallbackStore = new InMemorySessionStore();
const IP_RATE_LIMIT_PER_MINUTE = 300;
const MAX_SESSIONS_PER_IP_PER_MINUTE = 20;
const IP_WINDOW_MS = 60_000;
const MAX_IP_BUCKETS = 5_000;
const SESSION_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;
const ipBuckets = new Map<string, { count: number; sessions: Set<string>; resetAt: number }>();

const textEncoder = new TextEncoder();
let warnedMissingSecret = false;
let cachedEnvSecret: string | null = null;
let cachedEnvKey: Promise<CryptoKey> | null = null;

class MissingSessionHashSecretError extends Error {
  constructor() {
    super("SESSION_HASH_SECRET is not configured on the Mock Worker.");
    this.name = "MissingSessionHashSecretError";
  }
}

function getSessionHmacKey(secret?: string): Promise<CryptoKey> {
  const trimmed = secret?.trim();
  if (trimmed) {
    if (cachedEnvKey && cachedEnvSecret === trimmed) {
      return cachedEnvKey;
    }
    cachedEnvSecret = trimmed;
    cachedEnvKey = crypto.subtle.importKey(
      "raw",
      textEncoder.encode(trimmed),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return cachedEnvKey;
  }
  if (!warnedMissingSecret) {
    warnedMissingSecret = true;
    console.error(
      JSON.stringify({
        level: "error",
        event: "mock_missing_session_hash_secret",
        message:
          "SESSION_HASH_SECRET is not configured; refusing anonymous IP session requests with HTTP 503. Set it via wrangler secret put SESSION_HASH_SECRET.",
      }),
    );
  }
  throw new MissingSessionHashSecretError();
}

async function hashIp(ip: string, secret?: string): Promise<string> {
  const key = await getSessionHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, textEncoder.encode(ip));
  return bytesToHex(new Uint8Array(sig)).slice(0, 24);
}

class NamespacedSessionStore implements SessionStore {
  constructor(
    private readonly inner: SessionStore,
    private readonly namespace: "u" | "ip",
    private readonly fixedId?: string,
  ) {}

  private qualify(sessionId: string): string {
    return `${this.namespace}:${this.fixedId ?? sessionId}`;
  }

  get<T>(sessionId: string, key: string): Promise<T | null> {
    return this.inner.get<T>(this.qualify(sessionId), key);
  }

  set<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<void> {
    return this.inner.set<T>(this.qualify(sessionId), key, value, ttlSeconds);
  }

  delete(sessionId: string, key: string): Promise<void> {
    return this.inner.delete(this.qualify(sessionId), key);
  }

  checkRateLimit(
    sessionId: string,
    limitPerMinute: number,
    nowMs?: number,
  ): Promise<RateLimitState> {
    return this.inner.checkRateLimit(this.qualify(sessionId), limitPerMinute, nowMs);
  }
}

function resolveStore(env: MockWorkerEnv): SessionStore {
  if (env.BOOKING_SESSIONS) {
    return new DurableObjectSessionStore(env.BOOKING_SESSIONS, env.MOCK_SESSION_LIMITER);
  }
  return fallbackStore;
}

function checkIpLimits(
  ip: string,
  sessionId: string | null,
  nowMs: number,
): { allowed: boolean; reason?: "rate_limit" | "session_cardinality"; retryAfterSec: number } {
  let entry = ipBuckets.get(ip);
  if (!entry || nowMs >= entry.resetAt) {
    if (ipBuckets.size >= MAX_IP_BUCKETS) {
      for (const [k, v] of ipBuckets.entries()) {
        if (nowMs >= v.resetAt) {
          ipBuckets.delete(k);
        }
      }
      while (ipBuckets.size >= MAX_IP_BUCKETS) {
        const oldestKey = ipBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        ipBuckets.delete(oldestKey);
      }
    }
    entry = { count: 0, sessions: new Set<string>(), resetAt: nowMs + IP_WINDOW_MS };
    ipBuckets.set(ip, entry);
  }
  const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - nowMs) / 1000));
  if (sessionId && !entry.sessions.has(sessionId)) {
    if (entry.sessions.size >= MAX_SESSIONS_PER_IP_PER_MINUTE) {
      return { allowed: false, reason: "session_cardinality", retryAfterSec };
    }
    entry.sessions.add(sessionId);
  }
  entry.count += 1;
  if (entry.count > IP_RATE_LIMIT_PER_MINUTE) {
    return { allowed: false, reason: "rate_limit", retryAfterSec };
  }
  return { allowed: true, retryAfterSec: 0 };
}

async function executeWorkerRequest(
  request: Request,
  env: MockWorkerEnv,
  options?: { sessionStore?: SessionStore; now?: () => number },
): Promise<Response> {
  try {
    const nowMs = options?.now?.() ?? Date.now();
    const clientIp = request.headers.get("CF-Connecting-IP")?.trim() ?? null;
    const rateLimitIp = clientIp ? normalizeIpForRateLimit(clientIp) : null;
    const rawSessionHeader = request.headers.get("X-TravelKit-Session")?.trim() ?? null;

    if (rawSessionHeader) {
      if (!SESSION_ID_RE.test(rawSessionHeader)) {
        return jsonResponse(
          {
            type: "invalid_session_id",
            message: "X-TravelKit-Session must be 1-64 characters matching [a-zA-Z0-9._-].",
          },
          { status: 400 },
        );
      }
      if (/^ip-/i.test(rawSessionHeader)) {
        return jsonResponse(
          {
            type: "invalid_session_id",
            message: "X-TravelKit-Session cannot use the reserved 'ip-' prefix.",
          },
          { status: 400 },
        );
      }
    }

    if (rateLimitIp && request.method !== "OPTIONS") {
      // 1. Cloudflare edge-level Rate Limiting binding (distributed across isolates in the PoP)
      if (env.MOCK_IP_LIMITER) {
        const edgeRl = await env.MOCK_IP_LIMITER.limit({ key: `ip:${rateLimitIp}` });
        if (!edgeRl.success) {
          return jsonResponse(
            {
              type: "rate_limit_exceeded",
              message: `IP rate limit of ${IP_RATE_LIMIT_PER_MINUTE} requests/minute exceeded on mock.travelkit.dev.`,
            },
            {
              status: 429,
              headers: { "Retry-After": "60" },
            },
          );
        }
      }

      // 2. Session cardinality & isolate fallback guard (IPv6 normalized to /64)
      const rl = checkIpLimits(rateLimitIp, rawSessionHeader, nowMs);
      if (!rl.allowed) {
        if (rl.reason === "session_cardinality") {
          return jsonResponse(
            {
              type: "session_limit_exceeded",
              message: `At most ${MAX_SESSIONS_PER_IP_PER_MINUTE} distinct X-TravelKit-Session IDs per minute are allowed per IP on mock.travelkit.dev.`,
            },
            {
              status: 429,
              headers: { "Retry-After": String(rl.retryAfterSec) },
            },
          );
        }
        return jsonResponse(
          {
            type: "rate_limit_exceeded",
            message: `IP rate limit of ${IP_RATE_LIMIT_PER_MINUTE} requests/minute exceeded on mock.travelkit.dev.`,
          },
          {
            status: 429,
            headers: { "Retry-After": String(rl.retryAfterSec) },
          },
        );
      }
    }

    // Worker-level streaming UTF-8 byte body limit on write methods before dispatch.
    const hasBodyMethod =
      request.method === "POST" || request.method === "PUT" || request.method === "PATCH";
    let boundedBodyBuffer: ArrayBuffer | undefined;
    if (hasBodyMethod) {
      const bodyRes = await readLimitedBodyBytes(request, MAX_REQUEST_BODY_BYTES);
      if (!bodyRes.ok) {
        return jsonResponse(
          {
            type: "payload_too_large",
            message: bodyRes.error,
          },
          { status: 413 },
        );
      }
      if (bodyRes.byteLength > 0) {
        boundedBodyBuffer = bodyRes.bytes.slice().buffer;
      }
    }

    // Isolate anonymous visitors using shared demo credentials by deriving an HMAC-SHA256
    // IP-scoped session whenever CF-Connecting-IP is present and X-TravelKit-Session is absent.
    // Client-supplied sessions ("u:") and IP-derived anonymous sessions ("ip:") live in disjoint
    // internal storage namespaces (using ':', which SESSION_ID_RE rejects on user headers).
    // When CF-Connecting-IP and X-TravelKit-Session are both absent (e.g. local unit tests),
    // the base store is passed through directly.
    const baseStore = options?.sessionStore ?? resolveStore(env);
    let store: SessionStore = baseStore;
    let anonIpHash: string | null = null;

    if (rawSessionHeader) {
      store = new NamespacedSessionStore(baseStore, "u");
    } else if (rateLimitIp) {
      // Hash the /64-normalized IP (IPv4 unchanged, IPv4-mapped collapsed to IPv4, IPv6 -> /64)
      // so rotating IPv6 interface identifiers within a /64 cannot evade anonymous session
      // isolation or per-session rate limits.
      anonIpHash = await hashIp(rateLimitIp, env.SESSION_HASH_SECRET);
      store = new NamespacedSessionStore(baseStore, "ip", anonIpHash);
    }

    let scopedRequest = request;
    if (hasBodyMethod || anonIpHash) {
      const headers = new Headers(request.headers);
      if (anonIpHash) {
        headers.set("X-TravelKit-Session", `ip-${anonIpHash}`);
      }
      scopedRequest = new Request(
        request.url,
        hasBodyMethod
          ? { method: request.method, headers, body: boundedBodyBuffer }
          : { method: request.method, headers },
      );
    }

    const handler = createUnifiedMockHandler({
      sessionStore: store,
      rateLimitPerMinute: 120,
      now: options?.now,
      baseOrigin: "https://mock.travelkit.dev",
    });
    return await handler(scopedRequest);
  } catch (err) {
    if (err instanceof MissingSessionHashSecretError) {
      return jsonResponse(
        {
          type: "service_unavailable",
          message: "Mock Worker session secret is not configured. Retry shortly or pass an explicit X-TravelKit-Session header.",
        },
        { status: 503 },
      );
    }
    if (err instanceof StorageValueTooLargeError) {
      return jsonResponse(
        {
          type: "payload_too_large",
          message: err.message,
        },
        { status: 413 },
      );
    }
    let pathname = "/";
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      pathname = "<invalid-url>";
    }
    const errorName = err instanceof Error ? err.name : typeof err;
    const rawMessage = err instanceof Error ? err.message : String(err);
    console.error(
      JSON.stringify({
        event: "mock_unhandled_error",
        source: "worker",
        method: request.method,
        pathname: redactLogText(pathname, 200),
        errorName,
        errorMessage: redactLogText(rawMessage, 250),
      }),
    );
    return jsonResponse(
      {
        type: "internal_error",
        message: "Unexpected error while handling mock request.",
      },
      { status: 500 },
    );
  }
}

export async function handleWorkerRequest(
  request: Request,
  env: MockWorkerEnv = {},
  options?: { sessionStore?: SessionStore; now?: () => number },
): Promise<Response> {
  const startMs = Date.now();
  const response = await executeWorkerRequest(request, env, options);
  if (request.method.toUpperCase() !== "OPTIONS" && env.MOCK_ANALYTICS) {
    recordAnalyticsEvent(env.MOCK_ANALYTICS, request, response.status, startMs);
  }
  return response;
}

const worker: ExportedHandler<MockWorkerEnv> = {
  async fetch(request: Request, env: MockWorkerEnv): Promise<Response> {
    return handleWorkerRequest(request, env);
  },
};

export default worker;
