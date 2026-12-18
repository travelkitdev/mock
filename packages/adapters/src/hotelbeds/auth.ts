import { sha256Hex, timingSafeEqual, type AuthMode } from "@travelkit/mock-core";

export const HOTELBEDS_DEMO_API_KEY = "tk_hb_demo_key";
export const HOTELBEDS_DEMO_SECRET = "tk_hb_demo_secret";
export const HOTELBEDS_CLOCK_SKEW_SECONDS = 60;

export interface VerifiedHotelbedsAuth {
  readonly ok: true;
  readonly apiKey: string;
  readonly permissive: boolean;
}

export interface FailedHotelbedsAuth {
  readonly ok: false;
  readonly status: 400 | 401;
  readonly code: string;
  readonly message: string;
  readonly hint: string;
}

export type HotelbedsAuthResult = VerifiedHotelbedsAuth | FailedHotelbedsAuth;

export function resolveHotelbedsDemoSecret(apiKey: string): string | null {
  if (apiKey === HOTELBEDS_DEMO_API_KEY) return HOTELBEDS_DEMO_SECRET;
  if (/^tk_[a-zA-Z0-9_-]{2,64}$/.test(apiKey)) {
    return `${apiKey}_secret`;
  }
  return null;
}

/**
 * Computes Hotelbeds Hotel API 1.0 `X-Signature`:
 * `SHA256(apiKey + secret + Math.floor(Date.now() / 1000))`
 */
export async function createHotelbedsSignature(
  apiKey: string = HOTELBEDS_DEMO_API_KEY,
  secret: string = HOTELBEDS_DEMO_SECRET,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  return sha256Hex(`${apiKey}${secret}${Math.floor(timestampSeconds)}`);
}

export async function verifyHotelbedsAuth(
  headers: Headers,
  options: { authMode: AuthMode; nowMs?: number },
): Promise<HotelbedsAuthResult> {
  if (options.authMode === "permissive") {
    return { ok: true, apiKey: HOTELBEDS_DEMO_API_KEY, permissive: true };
  }

  const apiKey = headers.get("api-key")?.trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: `Header 'Api-key' is required. Use '${HOTELBEDS_DEMO_API_KEY}' (secret: '${HOTELBEDS_DEMO_SECRET}') or any 'tk_<name>' demo key.`,
      hint: "missing-api-key-header",
    };
  }

  const expectedSecret = resolveHotelbedsDemoSecret(apiKey);
  if (!expectedSecret) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_DATA",
      message:
        "Refusing non-demo Hotelbeds API key on mock.travelkit.dev. Use 'tk_hb_demo_key' (secret: 'tk_hb_demo_secret') or any 'tk_<name>' key (secret: 'tk_<name>_secret').",
      hint: "non-demo-api-key-blocked",
    };
  }

  const providedSig = headers.get("x-signature")?.trim().toLowerCase();
  if (!providedSig) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message:
        "Header 'X-Signature' is required: lowercase hex SHA-256 of (apiKey + secret + unixTimestampSeconds).",
      hint: "missing-x-signature-header",
    };
  }

  if (!/^[a-f0-9]{64}$/.test(providedSig)) {
    return {
      ok: false,
      status: 401,
      code: "UNAUTHORIZED",
      message: "Header 'X-Signature' must be a 64-character hex SHA-256 digest.",
      hint: "invalid-signature-length",
    };
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  // Check offset 0 first, then alternating ±1, ±2, ... ±60s so synced clocks match on the 1st hash.
  for (let delta = 0; delta <= HOTELBEDS_CLOCK_SKEW_SECONDS; delta++) {
    const candidates = delta === 0 ? [nowSec] : [nowSec - delta, nowSec + delta];
    for (const ts of candidates) {
      const expected = await sha256Hex(`${apiKey}${expectedSecret}${ts}`);
      if (timingSafeEqual(providedSig, expected)) {
        return { ok: true, apiKey, permissive: false };
      }
    }
  }

  return {
    ok: false,
    status: 401,
    code: "UNAUTHORIZED",
    message:
      "Invalid or expired 'X-Signature'. Ensure SHA-256(apiKey + secret + unixSeconds) uses UTC epoch seconds within ±60s.",
    hint: "signature-mismatch-or-expired",
  };
}
