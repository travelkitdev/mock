import { jsonResponse, type JsonResponseOptions } from "./http.js";
import { MAX_CLOCK_OFFSET_SECONDS } from "./session-store.js";

/**
 * TravelKit mock control header parsing (`X-TravelKit-*`).
 */

export const MAX_LATENCY_MS = 5000;
export const DEFAULT_TIMEOUT_SCENARIO_DELAY_MS = 3500;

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

export const KNOWN_SCENARIOS: readonly KnownScenario[] = [
  "happy-path",
  "empty-result",
  "price-changed",
  "sold-out",
  "token-expired",
  "payment-failed",
  "rate-limit",
  "timeout",
  "upstream-500",
] as const;

export type AuthMode = "strict" | "permissive";

export interface MockControlHeaders {
  readonly scenario: KnownScenario | null;
  readonly invalidScenario: string | null;
  readonly seed: number | null;
  readonly latencyMs: number;
  readonly latencyExplicit: boolean;
  readonly sessionId: string | null;
  readonly authMode: AuthMode;
  readonly clockOffsetSeconds: number;
}

const KNOWN_SCENARIO_SET = new Set<string>(KNOWN_SCENARIOS);

export function parseMockControlHeaders(headers: Headers): MockControlHeaders {
  const rawScenario = headers.get("x-travelkit-scenario")?.trim().toLowerCase() ?? null;
  const hasScenario = Boolean(rawScenario && rawScenario.length > 0);
  const scenario =
    hasScenario && rawScenario && KNOWN_SCENARIO_SET.has(rawScenario)
      ? (rawScenario as KnownScenario)
      : null;
  const invalidScenario =
    hasScenario && rawScenario && !KNOWN_SCENARIO_SET.has(rawScenario) ? rawScenario : null;

  const rawSeed = headers.get("x-travelkit-seed")?.trim();
  const parsedSeed = rawSeed && /^-?\d+$/.test(rawSeed) ? Number.parseInt(rawSeed, 10) : null;

  const rawLatency = headers.get("x-travelkit-latency")?.trim();
  let latencyMs = 0;
  let latencyExplicit = false;
  if (rawLatency && /^\d+$/.test(rawLatency)) {
    latencyMs = Math.min(MAX_LATENCY_MS, Math.max(0, Number.parseInt(rawLatency, 10)));
    latencyExplicit = true;
  }

  const rawSession = headers.get("x-travelkit-session")?.trim() ?? null;
  const cleanedSession = rawSession ? rawSession.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64) : null;
  const sessionId = cleanedSession && cleanedSession.length > 0 ? cleanedSession : null;

  const rawAuthMode = headers.get("x-travelkit-auth-mode")?.trim().toLowerCase();
  const authMode: AuthMode = rawAuthMode === "permissive" ? "permissive" : "strict";

  const rawClockOffset = headers.get("x-travelkit-clock-offset-seconds")?.trim();
  let clockOffsetSeconds = 0;
  if (rawClockOffset && /^\d+$/.test(rawClockOffset)) {
    const parsedOffset = Number.parseInt(rawClockOffset, 10);
    if (Number.isFinite(parsedOffset) && parsedOffset > 0) {
      clockOffsetSeconds = Math.min(MAX_CLOCK_OFFSET_SECONDS, parsedOffset);
    }
  }

  return {
    scenario,
    invalidScenario,
    seed: parsedSeed,
    latencyMs,
    latencyExplicit,
    sessionId,
    authMode,
    clockOffsetSeconds,
  };
}

/**
 * Computes any remaining artificial delay for timeout scenarios (`X-TravelKit-Scenario: timeout`
 * and magic timeout fixtures such as `99004` / `TO1`).
 * - Defaults to `DEFAULT_TIMEOUT_SCENARIO_DELAY_MS` (3500ms) when `X-TravelKit-Latency` is absent.
 * - Honors an explicit `X-TravelKit-Latency` (including `0` for instant tests) without double-sleeping.
 */
export function computeTimeoutExtraDelayMs(
  control: MockControlHeaders,
  appliedLatencyMs: number,
  defaultTimeoutDelayMs: number = DEFAULT_TIMEOUT_SCENARIO_DELAY_MS,
): number {
  const targetDelay = control.latencyExplicit
    ? Math.min(control.latencyMs, MAX_LATENCY_MS)
    : Math.min(Math.max(0, defaultTimeoutDelayMs), MAX_LATENCY_MS);
  return Math.max(0, targetDelay - appliedLatencyMs);
}

/**
 * Builds a standard HTTP 400 response when an unrecognized `X-TravelKit-Scenario` value is sent.
 */
export function invalidScenarioResponse(
  invalidScenario: string,
  options: Omit<JsonResponseOptions, "status"> = {},
): Response {
  return jsonResponse(
    {
      type: "invalid_scenario",
      message: `Unknown X-TravelKit-Scenario '${invalidScenario}'. Valid scenarios: ${KNOWN_SCENARIOS.join(", ")}.`,
      validScenarios: [...KNOWN_SCENARIOS],
    },
    { ...options, status: 400 },
  );
}
