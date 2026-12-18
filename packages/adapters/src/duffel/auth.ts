import type { AuthMode } from "@travelkit/mock-core";

export const DUFFEL_DEMO_TOKEN = "duffel_test_tk_demo";
export const DUFFEL_REQUIRED_VERSION = "v2";

export interface VerifiedDuffelAuth {
  readonly ok: true;
  readonly tokenId: string;
  readonly permissive: boolean;
}

export interface FailedDuffelAuth {
  readonly ok: false;
  readonly status: 400 | 401;
  readonly code: string;
  readonly title: string;
  readonly message: string;
  readonly hint: string;
}

export type DuffelAuthResult = VerifiedDuffelAuth | FailedDuffelAuth;

export function verifyDuffelAuth(
  headers: Headers,
  options: { authMode: AuthMode },
): DuffelAuthResult {
  if (options.authMode === "permissive") {
    return { ok: true, tokenId: DUFFEL_DEMO_TOKEN, permissive: true };
  }

  const version = headers.get("duffel-version")?.trim();
  if (!version || version !== DUFFEL_REQUIRED_VERSION) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_version",
      title: "Unsupported or missing Duffel-Version header",
      message: "Header 'Duffel-Version: v2' is required on all Duffel Air API v2 requests.",
      hint: "missing-or-invalid-duffel-version",
    };
  }

  const auth = headers.get("authorization")?.trim();
  if (!auth) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      title: "Missing Authorization header",
      message: `Authorization header is required. Use 'Bearer ${DUFFEL_DEMO_TOKEN}' or any 'Bearer duffel_test_tk_<name>' demo token.`,
      hint: "missing-authorization-header",
    };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(auth);
  if (!match) {
    return {
      ok: false,
      status: 401,
      code: "unauthorized",
      title: "Malformed Authorization header",
      message: "Expected 'Authorization: Bearer duffel_test_tk_demo'.",
      hint: "malformed-bearer-header",
    };
  }

  const token = match[1]!;
  if (!/^duffel_test_tk_[a-zA-Z0-9_-]{2,64}$/.test(token)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request_error",
      title: "Non-demo Duffel token rejected",
      message:
        "Refusing non-demo Duffel token on mock.travelkit.dev. Use 'duffel_test_tk_demo' or any 'duffel_test_tk_<name>' token so real live/test Duffel credentials are never sent to the mock server.",
      hint: "non-demo-token-blocked",
    };
  }

  return { ok: true, tokenId: token, permissive: false };
}
