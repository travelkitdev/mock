/**
 * TravelKit mock control header parsing (`X-TravelKit-*`).
 */

export const MAX_LATENCY_MS = 5000;

export type KnownScenario =
  | "happy-path"
  | "empty-result"
  | "price-changed"
  | "sold-out"
  | "token-expired"
  | "payment-failed"
  | "rate-limit"
  | "timeout"
  | "upstream-500";

export type AuthMode = "strict" | "permissive";

export interface MockControlHeaders {
  readonly scenario: KnownScenario | null;
  readonly seed: number | null;
  readonly latencyMs: number;
  readonly sessionId: string | null;
  readonly authMode: AuthMode;
}

const KNOWN_SCENARIOS = new Set<string>([
  "happy-path",
  "empty-result",
  "price-changed",
  "sold-out",
  "token-expired",
  "payment-failed",
  "rate-limit",
  "timeout",
  "upstream-500",
]);

export function parseMockControlHeaders(headers: Headers): MockControlHeaders {
  const rawScenario = headers.get("x-travelkit-scenario")?.trim().toLowerCase() ?? null;
  const scenario =
    rawScenario && KNOWN_SCENARIOS.has(rawScenario) ? (rawScenario as KnownScenario) : null;

  const rawSeed = headers.get("x-travelkit-seed")?.trim();
  const parsedSeed = rawSeed && /^-?\d+$/.test(rawSeed) ? Number.parseInt(rawSeed, 10) : null;

  const rawLatency = headers.get("x-travelkit-latency")?.trim();
  let latencyMs = 0;
  if (rawLatency && /^\d+$/.test(rawLatency)) {
    latencyMs = Math.min(MAX_LATENCY_MS, Math.max(0, Number.parseInt(rawLatency, 10)));
  }

  const rawSession = headers.get("x-travelkit-session")?.trim() ?? null;
  const cleanedSession = rawSession ? rawSession.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) : null;
  const sessionId = cleanedSession && cleanedSession.length > 0 ? cleanedSession : null;

  const rawAuthMode = headers.get("x-travelkit-auth-mode")?.trim().toLowerCase();
  const authMode: AuthMode = rawAuthMode === "permissive" ? "permissive" : "strict";

  return {
    scenario,
    seed: parsedSeed,
    latencyMs,
    sessionId,
    authMode,
  };
}
