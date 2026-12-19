import { sha512Hex, timingSafeEqual, type AuthMode } from "@travelkit/mock-core";

export const DEMO_API_KEY = "tk_demo_key";
export const DEMO_SHARED_SECRET = "tk_demo_secret";
export const MAX_TIMESTAMP_DRIFT_SECONDS = 300;

export interface VerifiedEanAuth {
  readonly ok: true;
  readonly apiKey: string;
  readonly permissive: boolean;
}

export interface FailedEanAuth {
  readonly ok: false;
  readonly status: 400 | 401;
  readonly type: "invalid_input" | "unauthorized";
  readonly message: string;
  readonly hint: string;
  readonly headerName: "Accept" | "Authorization" | "Customer-Ip";
}

export type EanAuthResult = VerifiedEanAuth | FailedEanAuth;

/**
 * Resolves the expected shared secret for a TravelKit demo key.
 * - `tk_demo_key` -> `tk_demo_secret`
 * - any `tk_<name>` -> `tk_<name>_secret`
 * Non-`tk_` keys are refused to prevent real Expedia credentials from ever being sent to the mock.
 */
export function resolveDemoSecret(apiKey: string): string | null {
  if (apiKey === DEMO_API_KEY) return DEMO_SHARED_SECRET;
  if (/^tk_[a-zA-Z0-9_-]{2,64}$/.test(apiKey)) {
    return `${apiKey}_secret`;
  }
  return null;
}

/**
 * Helper for developers & test suites to construct an exact Expedia Rapid v3 EAN Authorization header:
 * `EAN apikey=<KEY>,signature=SHA512(apiKey + secret + timestamp),timestamp=<UNIX_SEC>`
 */
export async function createEanAuthHeader(
  apiKey: string = DEMO_API_KEY,
  sharedSecret: string = DEMO_SHARED_SECRET,
  timestampSeconds: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  const ts = String(Math.floor(timestampSeconds));
  const signature = await sha512Hex(`${apiKey}${sharedSecret}${ts}`);
  return `EAN apikey=${apiKey},signature=${signature},timestamp=${ts}`;
}

interface ParsedEanHeader {
  apikey: string;
  signature: string;
  timestamp: string;
}

function parseEanAuthorizationHeader(headerValue: string): ParsedEanHeader | null {
  const trimmed = headerValue.trim();
  if (!/^EAN\s+/i.test(trimmed)) return null;

  const rest = trimmed.replace(/^EAN\s+/i, "");
  const parts = rest.split(",");
  const map = new Map<string, string>();

  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) return null;
    const key = part.slice(0, eqIndex).trim().toLowerCase();
    const val = part.slice(eqIndex + 1).trim();
    if (!val) return null;
    map.set(key, val);
  }

  const apikey = map.get("apikey");
  const signature = map.get("signature");
  const timestamp = map.get("timestamp");
  if (!apikey || !signature || !timestamp) return null;

  return { apikey, signature, timestamp };
}

const IPV4_RE =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_RE = /^[0-9a-fA-F:]+$/;

export function isValidIpAddress(ip: string): boolean {
  const trimmed = ip.trim();
  if (IPV4_RE.test(trimmed)) return true;
  if (trimmed.includes(":") && IPV6_RE.test(trimmed) && trimmed.length >= 2 && trimmed.length <= 45) {
    return true;
  }
  return false;
}

export async function verifyExpediaRapidAuth(
  headers: Headers,
  options: {
    authMode: AuthMode;
    requireCustomerIp: boolean;
    nowMs?: number;
  },
): Promise<EanAuthResult> {
  if (options.authMode === "permissive") {
    return { ok: true, apiKey: DEMO_API_KEY, permissive: true };
  }

  const accept = headers.get("accept");
  if (accept && !accept.includes("application/json") && !accept.includes("*/*")) {
    return {
      ok: false,
      status: 400,
      type: "invalid_input",
      message: "Accept header must include 'application/json'.",
      hint: "invalid-accept-header",
      headerName: "Accept",
    };
  }

  const authHeader = headers.get("authorization");
  if (!authHeader) {
    return {
      ok: false,
      status: 401,
      type: "unauthorized",
      message: `Authorization header is required. Expected: 'EAN apikey=<KEY>,signature=SHA512(apiKey+secret+timestamp),timestamp=<UNIX_SEC>'. Demo credentials: apikey='${DEMO_API_KEY}', secret='${DEMO_SHARED_SECRET}' (or any 'tk_<name>' key with secret 'tk_<name>_secret').`,
      hint: "missing-authorization-header",
      headerName: "Authorization",
    };
  }

  const parsed = parseEanAuthorizationHeader(authHeader);
  if (!parsed) {
    return {
      ok: false,
      status: 401,
      type: "unauthorized",
      message:
        "Malformed EAN Authorization header. Expected: 'EAN apikey=<KEY>,signature=<SHA512_HEX>,timestamp=<UNIX_SEC>'.",
      hint: "malformed-ean-header",
      headerName: "Authorization",
    };
  }

  const expectedSecret = resolveDemoSecret(parsed.apikey);
  if (!expectedSecret) {
    return {
      ok: false,
      status: 400,
      type: "invalid_input",
      message:
        "Refusing non-demo API key on mock.travelkit.dev. Use 'tk_demo_key' (secret: 'tk_demo_secret') or any 'tk_<name>' key (secret: 'tk_<name>_secret') so real provider credentials are never sent to the mock server.",
      hint: "non-demo-api-key-blocked",
      headerName: "Authorization",
    };
  }

  if (!/^\d{9,12}$/.test(parsed.timestamp)) {
    return {
      ok: false,
      status: 401,
      type: "unauthorized",
      message: "The authentication timestamp must be a UNIX epoch in seconds.",
      hint: "invalid-timestamp-format",
      headerName: "Authorization",
    };
  }

  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000);
  const tsSec = Number.parseInt(parsed.timestamp, 10);
  if (Math.abs(nowSec - tsSec) > MAX_TIMESTAMP_DRIFT_SECONDS) {
    return {
      ok: false,
      status: 401,
      type: "unauthorized",
      message: "The authentication signature is invalid or has expired.",
      hint: "timestamp-expired",
      headerName: "Authorization",
    };
  }

  if (!/^[a-fA-F0-9]{128}$/.test(parsed.signature)) {
    return {
      ok: false,
      status: 401,
      type: "unauthorized",
      message: "The authentication signature must be a 128-character hex SHA-512 digest.",
      hint: "invalid-signature-length",
      headerName: "Authorization",
    };
  }

  const expectedSignature = await sha512Hex(`${parsed.apikey}${expectedSecret}${parsed.timestamp}`);
  if (!timingSafeEqual(parsed.signature.toLowerCase(), expectedSignature)) {
    return {
      ok: false,
      status: 401,
      type: "unauthorized",
      message: "The authentication signature is invalid or has expired.",
      hint: "signature-mismatch",
      headerName: "Authorization",
    };
  }

  if (options.requireCustomerIp) {
    const customerIp = headers.get("customer-ip");
    if (!customerIp || !isValidIpAddress(customerIp)) {
      return {
        ok: false,
        status: 400,
        type: "invalid_input",
        message: "Header 'Customer-Ip' is required and must be a valid IPv4 or IPv6 address.",
        hint: "missing-or-invalid-customer-ip",
        headerName: "Customer-Ip",
      };
    }
  }

  return { ok: true, apiKey: parsed.apikey, permissive: false };
}
