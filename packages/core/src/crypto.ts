/**
 * Web Crypto helpers (SHA-512, HMAC-SHA256, constant-time compare).
 * 100% Web Standard API — runs identically in Cloudflare Workers, Node 22+, Deno, Bun, and Browsers.
 */

const encoder = new TextEncoder();

export async function sha512Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-512", encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(input));
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

/**
 * Constant-time string comparison to avoid timing side-channels when validating signatures.
 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function randomTokenId(prefix: string, byteLength = 16): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return `${prefix}_${bytesToHex(bytes)}`;
}

/**
 * Generates cryptographically random decimal digits via Web Crypto CSPRNG
 * using rejection sampling to eliminate modulo bias.
 */
export function cryptoRandomDigits(length: number, leadingNonZero = false): string {
  let out = "";
  const buf = new Uint8Array(Math.max(16, length * 2));
  while (out.length < length) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < length; i++) {
      const b = buf[i]!;
      if (out.length === 0 && leadingNonZero) {
        if (b >= 243) continue; // 243 = 27 * 9 -> uniform 1..9
        out += String((b % 9) + 1);
      } else {
        if (b >= 250) continue; // 250 = 25 * 10 -> uniform 0..9
        out += String(b % 10);
      }
    }
  }
  return out;
}

/**
 * Canonical JSON serialization with sorted object keys so semantically identical
 * payloads hash identically regardless of property insertion order.
 */
export function canonicalJsonStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJsonStringify(item))).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  const pairs: string[] = [];
  for (const k of keys) {
    const v = obj[k];
    if (v === undefined) continue;
    pairs.push(`${JSON.stringify(k)}:${canonicalJsonStringify(v)}`);
  }
  return `{${pairs.join(",")}}`;
}

const DEFAULT_DEMO_TOKEN_SIGNING_KEY = "travelkit-sandbox-stateless-token-v1";

function toBase64Url(input: string): string {
  const bytes = encoder.encode(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(input: string): string | null {
  try {
    const padded = input.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(input.length / 4) * 4, "=");
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

/**
 * Mints a stateless, HMAC-SHA256-signed demo OAuth access token.
 * Eliminates shared global token stores and cross-user eviction while preserving
 * cryptographic signature validation and strict TTL expiry across isolates.
 */
export async function mintSignedDemoToken(
  prefix: string,
  payload: { provider: string; clientId: string; expMs: number },
  signingKey: string = DEFAULT_DEMO_TOKEN_SIGNING_KEY,
): Promise<string> {
  const nonce = bytesToHex(crypto.getRandomValues(new Uint8Array(6)));
  const encoded = toBase64Url(
    JSON.stringify({ p: payload.provider, c: payload.clientId, e: payload.expMs, n: nonce }),
  );
  const sig = (await hmacSha256Hex(signingKey, `${prefix}.${encoded}`)).slice(0, 32);
  return `${prefix}_${encoded}.${sig}`;
}

export async function verifySignedDemoToken(
  token: string,
  expectedPrefix: string,
  expectedProvider: string,
  nowMs: number,
  signingKey: string = DEFAULT_DEMO_TOKEN_SIGNING_KEY,
): Promise<
  | { ok: true; clientId: string; expMs: number }
  | { ok: false; reason: "malformed" | "invalid_signature" | "expired" }
> {
  const lead = `${expectedPrefix}_`;
  if (!token.startsWith(lead)) return { ok: false, reason: "malformed" };
  const rest = token.slice(lead.length);
  const dotIdx = rest.lastIndexOf(".");
  if (dotIdx <= 0 || dotIdx === rest.length - 1) return { ok: false, reason: "malformed" };

  const encoded = rest.slice(0, dotIdx);
  const sig = rest.slice(dotIdx + 1);
  const expectedSig = (await hmacSha256Hex(signingKey, `${expectedPrefix}.${encoded}`)).slice(0, 32);
  if (!timingSafeEqual(sig, expectedSig)) return { ok: false, reason: "invalid_signature" };

  const decoded = fromBase64Url(encoded);
  if (!decoded) return { ok: false, reason: "malformed" };
  try {
    const parsed = JSON.parse(decoded) as { p?: unknown; c?: unknown; e?: unknown };
    if (
      parsed.p !== expectedProvider ||
      typeof parsed.c !== "string" ||
      !parsed.c ||
      typeof parsed.e !== "number"
    ) {
      return { ok: false, reason: "malformed" };
    }
    if (parsed.e <= nowMs) return { ok: false, reason: "expired" };
    return { ok: true, clientId: parsed.c, expMs: parsed.e };
  } catch {
    return { ok: false, reason: "malformed" };
  }
}
