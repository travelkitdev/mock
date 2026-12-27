import type { RateLimitState } from "./session-store.js";

export const CORS_ALLOW_HEADERS = [
  "Accept",
  "Accept-Encoding",
  "Api-key",
  "Authorization",
  "client_id",
  "Content-Type",
  "Customer-Ip",
  "Customer-Session-Id",
  "Duffel-Version",
  "Idempotency-Key",
  "Octo-Capabilities",
  "Test",
  "User-Agent",
  "X-Access-Token",
  "X-Affiliate-Id",
  "X-Api-Key",
  "X-Client-Id",
  "X-Point-Of-Sale",
  "X-Signature",
  "X-TravelKit-Auth-Mode",
  "X-TravelKit-Clock-Offset-Seconds",
  "X-TravelKit-Latency",
  "X-TravelKit-Scenario",
  "X-TravelKit-Seed",
  "X-TravelKit-Session",
  "X-TravelKit-Source",
].join(", ");

export const CORS_EXPOSE_HEADERS = [
  "Allow",
  "Link",
  "Rate-Limit-Limit",
  "Rate-Limit-Remaining",
  "Rate-Limit-Reset",
  "Retry-After",
  "X-TravelKit-Auth-Hint",
  "X-TravelKit-Mock",
  "X-TravelKit-Provider",
  "X-TravelKit-Provider-Version",
  "X-TravelKit-RateLimit-Reason",
  "X-TravelKit-Scenario-Applied",
  "X-TravelKit-Session",
  "X-TravelKit-Session-Hint",
  "X-TravelKit-Session-Source",
  "X-TravelKit-Virtual-Time",
].join(", ");

export function isValidCorsOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "null") return null;
  try {
    const parsed = new URL(trimmed);
    if (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.origin === trimmed
    ) {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

export function appendVaryHeader(headers: Headers, token: string): void {
  const existing = headers.get("Vary");
  if (!existing) {
    headers.set("Vary", token);
    return;
  }
  const parts = existing
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === token.toLowerCase())) {
    parts.push(token);
    headers.set("Vary", parts.join(", "));
  }
}

export function applyCorsHeaders(headers: Headers, rawOrigin?: string | null): void {
  const validOrigin = isValidCorsOrigin(rawOrigin);
  if (validOrigin) {
    headers.set("Access-Control-Allow-Origin", validOrigin);
    headers.set("Access-Control-Allow-Credentials", "true");
    appendVaryHeader(headers, "Origin");
  } else {
    headers.set("Access-Control-Allow-Origin", "*");
    headers.delete("Access-Control-Allow-Credentials");
  }
  headers.set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  headers.set("Access-Control-Allow-Headers", CORS_ALLOW_HEADERS);
  headers.set("Access-Control-Expose-Headers", CORS_EXPOSE_HEADERS);
  headers.set("Access-Control-Max-Age", "86400");
}

export function buildPreflightResponse(rawOrigin?: string | null): Response {
  const headers = new Headers();
  applyCorsHeaders(headers, rawOrigin);
  return new Response(null, { status: 204, headers });
}

export interface JsonResponseOptions {
  status?: number;
  headers?: Record<string, string>;
  provider?: string;
  providerVersion?: string;
  sessionId?: string;
  scenarioApplied?: string | null;
  rateLimit?: RateLimitState;
}

export function jsonResponse(body: unknown, options: JsonResponseOptions = {}): Response {
  const status = options.status ?? 200;
  const headers = new Headers(options.headers);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cache-Control", "no-store");
  headers.set("X-TravelKit-Mock", "true");

  if (options.provider) headers.set("X-TravelKit-Provider", options.provider);
  if (options.providerVersion) {
    headers.set("X-TravelKit-Provider-Version", options.providerVersion);
  }
  if (options.sessionId) headers.set("X-TravelKit-Session", options.sessionId);
  if (options.scenarioApplied) {
    headers.set("X-TravelKit-Scenario-Applied", options.scenarioApplied);
  }
  if (options.rateLimit) {
    headers.set("Rate-Limit-Limit", String(options.rateLimit.limit));
    headers.set("Rate-Limit-Remaining", String(options.rateLimit.remaining));
    headers.set("Rate-Limit-Reset", String(options.rateLimit.resetEpochSeconds));
  }

  applyCorsHeaders(headers);

  if (status === 204) {
    headers.delete("Content-Type");
    return new Response(null, { status: 204, headers });
  }

  return new Response(JSON.stringify(body), { status, headers });
}

export const MAX_REQUEST_BODY_BYTES = 64 * 1024;

const LOG_REDACT_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]"],
  [/\b(APIKey|apikey|Signature|signature|secret|token|password|api_key|api-key)=[^,\s&;]+/gi, "$1=[REDACTED]"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[REDACTED_EMAIL]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[REDACTED_NUM]"],
];

/** Redacts tokens, auth parameters, emails, and card/ID-like digit runs before emitting structured logs. */
export function redactLogText(input: string, maxLength = 250): string {
  let out = input.replace(/[\r\n\t]+/g, " ");
  for (const [pattern, replacement] of LOG_REDACT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.length > maxLength ? `${out.slice(0, maxLength - 1)}…` : out;
}

export function safeDecodePathSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

export type LimitedBodyBytesResult =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly byteLength: number }
  | { readonly ok: false; readonly status: 413; readonly error: string };

export type LimitedBodyResult =
  | { readonly ok: true; readonly text: string; readonly byteLength: number }
  | { readonly ok: false; readonly status: 413; readonly error: string };

export type LimitedJsonBodyResult<T> =
  | { readonly ok: true; readonly data: T; readonly rawText: string; readonly byteLength: number }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

export type FlexibleBodyFormat = "json" | "multipart" | "urlencoded";

export type LimitedFlexibleBodyResult<T = Record<string, unknown>> =
  | {
      readonly ok: true;
      readonly data: T;
      readonly format: FlexibleBodyFormat;
      readonly byteLength: number;
    }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

export function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asArray(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

export function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function asOptionalString(
  value: unknown,
): { readonly ok: true; readonly value: string | undefined } | { readonly ok: false } {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (typeof value !== "string") return { ok: false };
  return { ok: true, value };
}

export function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function asPositiveInt(value: unknown, max: number = Number.MAX_SAFE_INTEGER): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max
    ? value
    : null;
}

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder();

export async function readLimitedBodyBytes(
  request: Request,
  maxBytes: number = MAX_REQUEST_BODY_BYTES,
): Promise<LimitedBodyBytesResult> {
  const rawCl = request.headers.get("content-length")?.trim();
  if (rawCl && /^\d+$/.test(rawCl)) {
    const declared = Number.parseInt(rawCl, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      if (request.body) {
        await request.body.cancel().catch(() => {});
      }
      return {
        ok: false,
        status: 413,
        error: `Request body exceeds ${maxBytes}-byte limit.`,
      };
    }
  }

  if (!request.body) {
    const fallbackText = await request.text();
    const encoded = utf8Encoder.encode(fallbackText);
    if (encoded.byteLength > maxBytes) {
      return {
        ok: false,
        status: 413,
        error: `Request body exceeds ${maxBytes}-byte limit.`,
      };
    }
    return { ok: true, bytes: encoded, byteLength: encoded.byteLength };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return {
          ok: false,
          status: 413,
          error: `Request body exceeds ${maxBytes}-byte limit.`,
        };
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // already released
    }
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, bytes: combined, byteLength: totalBytes };
}

export async function readLimitedBody(
  request: Request,
  maxBytes: number = MAX_REQUEST_BODY_BYTES,
): Promise<LimitedBodyResult> {
  const res = await readLimitedBodyBytes(request, maxBytes);
  if (!res.ok) return res;
  return {
    ok: true,
    text: utf8Decoder.decode(res.bytes),
    byteLength: res.byteLength,
  };
}

export async function readLimitedJsonBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes: number = MAX_REQUEST_BODY_BYTES,
): Promise<LimitedJsonBodyResult<T>> {
  const res = await readLimitedBody(request, maxBytes);
  if (!res.ok) return res;
  try {
    const parsed: unknown = JSON.parse(res.text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, status: 400, error: "Request body must be a JSON object." };
    }
    return {
      ok: true,
      data: parsed as T,
      rawText: res.text,
      byteLength: res.byteLength,
    };
  } catch {
    return { ok: false, status: 400, error: "Request body must be valid JSON." };
  }
}

/**
 * Reads a bounded request body supporting `application/json`, `multipart/form-data`,
 * and `application/x-www-form-urlencoded` in both Node 22+ and Cloudflare `workerd`.
 * Enforces `maxBytes` via streaming byte reader before parsing.
 */
export async function readFlexibleBody<T = Record<string, unknown>>(
  request: Request,
  maxBytes: number = MAX_REQUEST_BODY_BYTES,
  options?: { defaultToFormUrlEncoded?: boolean },
): Promise<LimitedFlexibleBodyResult<T>> {
  const bytesRes = await readLimitedBodyBytes(request, maxBytes);
  if (!bytesRes.ok) return bytesRes;

  const rawContentType = request.headers.get("content-type") ?? "";
  const contentType = rawContentType.toLowerCase();

  if (contentType.includes("multipart/form-data")) {
    try {
      const syntheticReq = new Request("https://local.invalid/", {
        method: "POST",
        headers: { "Content-Type": rawContentType },
        body: bytesRes.bytes.slice().buffer,
      });
      const formData = await syntheticReq.formData();
      const out: Record<string, unknown> = {};
      formData.forEach((value, key) => {
        out[key] = value;
      });
      return {
        ok: true,
        data: out as T,
        format: "multipart",
        byteLength: bytesRes.byteLength,
      };
    } catch {
      return {
        ok: false,
        status: 400,
        error: "Request body must be valid multipart/form-data.",
      };
    }
  }

  const text = utf8Decoder.decode(bytesRes.bytes);

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const params = new URLSearchParams(text);
    const out: Record<string, string> = {};
    params.forEach((value, key) => {
      out[key] = value;
    });
    return {
      ok: true,
      data: out as T,
      format: "urlencoded",
      byteLength: bytesRes.byteLength,
    };
  }

  if (contentType.includes("application/json") || !options?.defaultToFormUrlEncoded) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return { ok: false, status: 400, error: "Request body must be a JSON object." };
      }
      return {
        ok: true,
        data: parsed as T,
        format: "json",
        byteLength: bytesRes.byteLength,
      };
    } catch {
      return { ok: false, status: 400, error: "Request body must be valid JSON." };
    }
  }

  const params = new URLSearchParams(text);
  const out: Record<string, string> = {};
  params.forEach((value, key) => {
    out[key] = value;
  });
  return {
    ok: true,
    data: out as T,
    format: "urlencoded",
    byteLength: bytesRes.byteLength,
  };
}

export async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

function parseIpv4Octets(raw: string): [number, number, number, number] | null {
  const parts = raw.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number.parseInt(part, 10);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function parseIpv6Groups(raw: string): number[] | null {
  const doubleColonParts = raw.split("::");
  if (doubleColonParts.length > 2) return null;

  const expandSide = (side: string): number[] | null => {
    if (side === "") return [];
    const tokens = side.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const octets = parseIpv4Octets(token);
        if (!octets) return null;
        groups.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  if (doubleColonParts.length === 1) {
    const groups = expandSide(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = expandSide(doubleColonParts[0]!);
  const right = expandSide(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Normalizes a client IP for rate limiting:
 * - IPv4 addresses are returned as-is.
 * - IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`) are collapsed to their IPv4 form.
 * - All other IPv6 addresses are normalized to their canonical `/64` prefix so rotating
 *   interface identifiers within a single `/64` allocation cannot bypass IP rate limits.
 */
export function normalizeIpForRateLimit(rawIp: string): string {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  if (!trimmed.includes(":")) return trimmed;

  const groups = parseIpv6Groups(trimmed);
  if (!groups) return trimmed;

  // Collapse IPv4-mapped IPv6 (::ffff:0:0/96) to canonical IPv4 dotted quad.
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const g6 = groups[6]!;
    const g7 = groups[7]!;
    return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`;
  }

  return `${groups[0]!.toString(16)}:${groups[1]!.toString(16)}:${groups[2]!.toString(16)}:${groups[3]!.toString(16)}::/64`;
}
