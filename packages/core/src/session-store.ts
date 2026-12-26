/**
 * Session-scoped key/value & rate-limit storage abstraction.
 * - In Cloudflare Workers: backed by a Cloudflare Durable Object per session (TTL 30 min).
 * - In local tests / MSW / Node: backed by InMemorySessionStore.
 */

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
export const MAX_STORAGE_KEY_BYTES = 1024;
export const MAX_STORAGE_VALUE_BYTES = 32 * 1024;
export const MAX_CLOCK_OFFSET_SECONDS = 365 * 24 * 60 * 60;
export const MAX_CLOCK_OFFSET_MS = MAX_CLOCK_OFFSET_SECONDS * 1000;
export const CLOCK_OFFSET_STORAGE_KEY = "__tk_clock_offset_ms";

export class StorageValueTooLargeError extends RangeError {
  readonly status = 413;

  constructor(message: string) {
    super(message);
    this.name = "StorageValueTooLargeError";
  }
}

export type StorageValueValidationResult =
  | { readonly ok: true; readonly byteLength: number }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

const storageTextEncoder = new TextEncoder();

export function validateStorageValue(
  value: unknown,
  maxBytes: number = MAX_STORAGE_VALUE_BYTES,
): StorageValueValidationResult {
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { ok: false, status: 400, error: "Storage value must be JSON-serializable." };
  }
  if (serialized === undefined) {
    return { ok: false, status: 400, error: "Storage value must not be undefined." };
  }
  const byteLength = storageTextEncoder.encode(serialized).byteLength;
  if (byteLength > maxBytes) {
    return {
      ok: false,
      status: 413,
      error: `Storage value exceeds ${maxBytes}-byte UTF-8 limit.`,
    };
  }
  return { ok: true, byteLength };
}

// Rejects ASCII control characters (0x00-0x1F, including NUL/CR/LF/TAB) and DEL (0x7F).
const STORAGE_KEY_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;

export type StorageKeyValidationResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: string };

export type OptionalStorageKeyValidationResult =
  | { readonly ok: true; readonly value: string | undefined }
  | { readonly ok: false; readonly error: string };

/**
 * Validates a required user-supplied idempotency key, client reference, token, or resource ID
 * before interpolating it into a session storage key.
 */
export function validateStorageKeyPart(
  raw: string,
  fieldName: string,
  maxLength: number = MAX_IDEMPOTENCY_KEY_LENGTH,
): StorageKeyValidationResult {
  if (STORAGE_KEY_CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      error: `${fieldName} must not contain control characters.`,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `${fieldName} must not be empty.`,
    };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `${fieldName} must be at most ${maxLength} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

/**
 * Validates an optional user-supplied idempotency key or reference before interpolating it into
 * a session storage key. Returns `{ ok: true, value: undefined }` when omitted or blank.
 */
export function validateOptionalStorageKeyPart(
  raw: unknown,
  fieldName: string,
  maxLength: number = MAX_IDEMPOTENCY_KEY_LENGTH,
): OptionalStorageKeyValidationResult {
  if (raw === undefined || raw === null) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: `${fieldName} must be a string.`,
    };
  }
  if (STORAGE_KEY_CONTROL_CHAR_RE.test(raw)) {
    return {
      ok: false,
      error: `${fieldName} must not contain control characters.`,
    };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: undefined };
  }
  if (trimmed.length > maxLength) {
    return {
      ok: false,
      error: `${fieldName} must be at most ${maxLength} characters.`,
    };
  }
  return { ok: true, value: trimmed };
}

export interface RateLimitState {
  readonly limit: number;
  readonly remaining: number;
  readonly resetEpochSeconds: number;
  readonly exceeded: boolean;
}

export interface SessionStore {
  get<T>(sessionId: string, key: string): Promise<T | null>;
  set<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<void>;
  /**
   * Atomically sets `key` only if it does not currently exist (or has expired).
   * Returns `true` if inserted, `false` if an unexpired value already existed.
   */
  setIfAbsent<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<boolean>;
  delete(sessionId: string, key: string): Promise<void>;
  listKeys?(sessionId: string, prefix?: string): Promise<string[]>;
  getClockOffsetMs?(sessionId: string): Promise<number>;
  setClockOffsetMs?(sessionId: string, offsetMs: number): Promise<number>;
  advanceClockMs?(sessionId: string, deltaMs: number): Promise<number>;
  checkRateLimit(sessionId: string, limitPerMinute: number, nowMs?: number): Promise<RateLimitState>;
}

export function clampClockOffsetMs(offsetMs: number): number {
  if (!Number.isFinite(offsetMs) || offsetMs <= 0) return 0;
  return Math.min(MAX_CLOCK_OFFSET_MS, Math.trunc(offsetMs));
}

export async function getSessionClockOffsetMs(
  store: SessionStore,
  sessionId: string,
): Promise<number> {
  if (store.getClockOffsetMs) {
    return clampClockOffsetMs(await store.getClockOffsetMs(sessionId));
  }
  const stored = await store.get<number>(sessionId, CLOCK_OFFSET_STORAGE_KEY);
  return typeof stored === "number" ? clampClockOffsetMs(stored) : 0;
}

export async function setSessionClockOffsetMs(
  store: SessionStore,
  sessionId: string,
  offsetMs: number,
): Promise<number> {
  const clamped = clampClockOffsetMs(offsetMs);
  if (store.setClockOffsetMs) {
    return clampClockOffsetMs(await store.setClockOffsetMs(sessionId, clamped));
  }
  if (clamped === 0) {
    await store.delete(sessionId, CLOCK_OFFSET_STORAGE_KEY);
  } else {
    await store.set(sessionId, CLOCK_OFFSET_STORAGE_KEY, clamped, 30 * 60);
  }
  return clamped;
}

export async function advanceSessionClockMs(
  store: SessionStore,
  sessionId: string,
  deltaMs: number,
): Promise<number> {
  const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? Math.trunc(deltaMs) : 0;
  if (store.advanceClockMs) {
    return clampClockOffsetMs(await store.advanceClockMs(sessionId, safeDelta));
  }
  const current = await getSessionClockOffsetMs(store, sessionId);
  return setSessionClockOffsetMs(store, sessionId, current + safeDelta);
}

export async function resolveVirtualNowMs(
  store: SessionStore,
  sessionId: string,
  baseNowMs: number,
  headerOffsetSeconds: number = 0,
  fallbackSessionId?: string | null,
): Promise<{ nowMs: number; sessionOffsetMs: number; headerOffsetMs: number; totalOffsetMs: number }> {
  let sessionOffsetMs = await getSessionClockOffsetMs(store, sessionId);
  if (sessionOffsetMs === 0 && fallbackSessionId && fallbackSessionId !== sessionId) {
    sessionOffsetMs = await getSessionClockOffsetMs(store, fallbackSessionId);
  }
  const headerOffsetMs = clampClockOffsetMs(headerOffsetSeconds * 1000);
  const totalOffsetMs = clampClockOffsetMs(sessionOffsetMs + headerOffsetMs);
  return {
    nowMs: baseNowMs + totalOffsetMs,
    sessionOffsetMs,
    headerOffsetMs,
    totalOffsetMs,
  };
}

interface StoredEntry {
  value: unknown;
  expiresAtMs: number;
}

interface RateBucket {
  windowStartSec: number;
  count: number;
}

export class InMemorySessionStore implements SessionStore {
  private readonly sessions = new Map<string, Map<string, StoredEntry>>();
  private readonly clockOffsets = new Map<string, number>();
  private readonly buckets = new Map<string, RateBucket>();
  private readonly maxKeysPerSession: number;
  private readonly maxSessions: number;

  constructor(options?: { maxKeysPerSession?: number; maxSessions?: number }) {
    this.maxKeysPerSession = options?.maxKeysPerSession ?? 200;
    this.maxSessions = options?.maxSessions ?? 2000;
  }

  private pruneExpiredSessions(nowMs: number): void {
    for (const [sid, map] of this.sessions.entries()) {
      this.pruneExpired(map, nowMs);
      if (map.size === 0) {
        this.sessions.delete(sid);
      }
    }
  }

  private getSessionMap(sessionId: string, nowMs: number): Map<string, StoredEntry> {
    let map = this.sessions.get(sessionId);
    if (map) {
      // Refresh insertion order for oldest-session eviction
      this.sessions.delete(sessionId);
      this.sessions.set(sessionId, map);
      return map;
    }

    if (this.sessions.size >= this.maxSessions) {
      this.pruneExpiredSessions(nowMs);
      while (this.sessions.size >= this.maxSessions) {
        const oldestSession = this.sessions.keys().next().value;
        if (oldestSession === undefined) break;
        this.sessions.delete(oldestSession);
      }
    }

    map = new Map<string, StoredEntry>();
    this.sessions.set(sessionId, map);
    return map;
  }

  private pruneExpired(map: Map<string, StoredEntry>, nowMs: number): void {
    for (const [k, entry] of map.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        map.delete(k);
      }
    }
  }

  async get<T>(sessionId: string, key: string): Promise<T | null> {
    const map = this.sessions.get(sessionId);
    if (!map) return null;
    const entry = map.get(key);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      map.delete(key);
      if (map.size === 0) {
        this.sessions.delete(sessionId);
      }
      return null;
    }
    return entry.value as T;
  }

  async set<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<void> {
    const valueCheck = validateStorageValue(value);
    if (!valueCheck.ok) {
      if (valueCheck.status === 413) {
        throw new StorageValueTooLargeError(valueCheck.error);
      }
      throw new RangeError(valueCheck.error);
    }
    const nowMs = Date.now();
    const map = this.getSessionMap(sessionId, nowMs);
    this.pruneExpired(map, nowMs);

    if (!map.has(key) && map.size >= this.maxKeysPerSession) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }

    map.set(key, {
      value: structuredClone(value),
      expiresAtMs: nowMs + ttlSeconds * 1000,
    });
  }

  async setIfAbsent<T>(
    sessionId: string,
    key: string,
    value: T,
    ttlSeconds: number,
  ): Promise<boolean> {
    // Check and insert synchronously before any microtask yield so parallel Promise.all
    // callers in Node serialize atomically with zero race condition.
    const valueCheck = validateStorageValue(value);
    if (!valueCheck.ok) {
      if (valueCheck.status === 413) {
        throw new StorageValueTooLargeError(valueCheck.error);
      }
      throw new RangeError(valueCheck.error);
    }
    const nowMs = Date.now();
    const existingMap = this.sessions.get(sessionId);
    if (existingMap) {
      const existing = existingMap.get(key);
      if (existing) {
        if (existing.expiresAtMs > nowMs) {
          return false;
        }
        existingMap.delete(key);
      }
    }

    const map = this.getSessionMap(sessionId, nowMs);
    this.pruneExpired(map, nowMs);

    if (!map.has(key) && map.size >= this.maxKeysPerSession) {
      const oldestKey = map.keys().next().value;
      if (oldestKey !== undefined) {
        map.delete(oldestKey);
      }
    }

    map.set(key, {
      value: structuredClone(value),
      expiresAtMs: nowMs + ttlSeconds * 1000,
    });
    return true;
  }

  async listKeys(sessionId: string, prefix: string = ""): Promise<string[]> {
    const map = this.sessions.get(sessionId);
    if (!map) return [];
    const nowMs = Date.now();
    this.pruneExpired(map, nowMs);
    if (map.size === 0) {
      this.sessions.delete(sessionId);
      return [];
    }
    const out: string[] = [];
    for (const k of map.keys()) {
      if (!prefix || k.startsWith(prefix)) {
        out.push(k);
      }
    }
    return out;
  }

  async getClockOffsetMs(sessionId: string): Promise<number> {
    return this.clockOffsets.get(sessionId) ?? 0;
  }

  async setClockOffsetMs(sessionId: string, offsetMs: number): Promise<number> {
    const clamped = clampClockOffsetMs(offsetMs);
    if (clamped === 0) {
      this.clockOffsets.delete(sessionId);
      return 0;
    }
    if (!this.clockOffsets.has(sessionId) && this.clockOffsets.size >= this.maxSessions) {
      const oldest = this.clockOffsets.keys().next().value;
      if (oldest !== undefined) {
        this.clockOffsets.delete(oldest);
      }
    }
    this.clockOffsets.set(sessionId, clamped);
    return clamped;
  }

  async advanceClockMs(sessionId: string, deltaMs: number): Promise<number> {
    const current = this.clockOffsets.get(sessionId) ?? 0;
    const safeDelta = Number.isFinite(deltaMs) && deltaMs > 0 ? Math.trunc(deltaMs) : 0;
    return this.setClockOffsetMs(sessionId, current + safeDelta);
  }

  async delete(sessionId: string, key: string): Promise<void> {
    const map = this.sessions.get(sessionId);
    if (!map) return;
    map.delete(key);
    if (map.size === 0) {
      this.sessions.delete(sessionId);
    }
  }

  async checkRateLimit(
    sessionId: string,
    limitPerMinute: number,
    nowMs: number = Date.now(),
  ): Promise<RateLimitState> {
    const nowSec = Math.floor(nowMs / 1000);
    const windowStartSec = Math.floor(nowSec / 60) * 60;
    const resetEpochSeconds = windowStartSec + 60;

    if (!this.buckets.has(sessionId) && this.buckets.size >= this.maxSessions) {
      for (const [sid, b] of this.buckets.entries()) {
        if (b.windowStartSec !== windowStartSec) {
          this.buckets.delete(sid);
        }
      }
      while (this.buckets.size >= this.maxSessions) {
        const oldestSid = this.buckets.keys().next().value;
        if (oldestSid === undefined) break;
        this.buckets.delete(oldestSid);
      }
    }

    let bucket = this.buckets.get(sessionId);
    if (!bucket || bucket.windowStartSec !== windowStartSec) {
      bucket = { windowStartSec, count: 0 };
      this.buckets.set(sessionId, bucket);
    }

    bucket.count += 1;
    const exceeded = bucket.count > limitPerMinute;
    const remaining = Math.max(0, limitPerMinute - bucket.count);

    return {
      limit: limitPerMinute,
      remaining,
      resetEpochSeconds,
      exceeded,
    };
  }
}
