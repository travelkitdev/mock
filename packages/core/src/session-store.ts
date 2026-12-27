/**
 * Session-scoped key/value & rate-limit storage abstraction.
 * - In Cloudflare Workers: backed by a Cloudflare Durable Object per session (TTL 30 min).
 * - In local tests / MSW / Node: backed by InMemorySessionStore.
 */

export const MAX_IDEMPOTENCY_KEY_LENGTH = 255;
export const MAX_STORAGE_KEY_BYTES = 1024;
export const MAX_STORAGE_VALUE_BYTES = 32 * 1024;
export const MAX_KEYS_PER_SESSION = 500;
export const MAX_CLOCK_OFFSET_SECONDS = 365 * 24 * 60 * 60;
export const MAX_CLOCK_OFFSET_MS = MAX_CLOCK_OFFSET_SECONDS * 1000;
export const CLOCK_OFFSET_STORAGE_KEY = "__tk_clock_offset_ms";
export const SESSION_LOCK_KEY_PREFIX = "__tk_lock:";

const LEGACY_LOCK_KEY_RE = /(?:^|[:_])(?:lk|lock)(?:$|:)/i;

const EPHEMERAL_SESSION_KEY_PREFIXES: readonly string[] = [
  "quote:",
  "book:",
  "df_offer:",
  "hb_rate:",
  "bk_block:",
  "bk_prev:",
  "era_off:",
  "abg_quote:",
  "octo_avail:",
  "rh_offer:",
  "rh_pb:",
];

const STATEFUL_SESSION_KEY_PREFIXES: readonly string[] = [
  "itinerary:",
  "ref:",
  "df_order:",
  "df_cancel:",
  "df_idem:",
  "hb_book:",
  "hb_cref:",
  "bk_order:",
  "bk_ref:",
  "bk_idem:",
  "gyg_book:",
  "gyg_cart:",
  "ap_res:",
  "ap_seq:",
  "ap_idem:",
  "awx_card:",
  "awx_req:",
  "awx_single_used:",
  "era_bk:",
  "era_idem:",
  "abg_res:",
  "abg_idem:",
  "ama_ord:",
  "ama_idem:",
  "octo_bk:",
  "octo_idem:",
  "rh_ord:",
  "al_sim:",
  "al_idem_ord:",
];

/**
 * Identifies session lock keys so storage backends route them to a dedicated
 * non-evictable lock namespace that cannot be evicted when a session hits its key cap.
 */
export function isSessionLockKey(key: string): boolean {
  return key.startsWith(SESSION_LOCK_KEY_PREFIX) || LEGACY_LOCK_KEY_RE.test(key);
}

/**
 * Identifies critical system/lock keys that should not be chosen for capacity eviction.
 */
export function isProtectedSessionKey(key: string): boolean {
  return (
    isSessionLockKey(key) ||
    key === CLOCK_OFFSET_STORAGE_KEY ||
    key === "tk_webhook_log" ||
    key.startsWith("tk_clock")
  );
}

/**
 * Identifies ephemeral search/offer/quote/availability cache keys that should be evicted FIRST
 * when a session reaches its key cap.
 */
export function isEphemeralSessionKey(key: string): boolean {
  return EPHEMERAL_SESSION_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Identifies durable stateful booking/order/reservation/card/SIM/itinerary/cart/cancellation/
 * idempotency keys that must be spared while any ephemeral or unclassified keys exist.
 */
export function isStatefulSessionKey(key: string): boolean {
  return STATEFUL_SESSION_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/**
 * Returns the eviction tier for a session key (lower number = evicted first):
 * - 0: Ephemeral search/quote/offer/availability cache keys
 * - 1: Unclassified / general keys
 * - 2: Stateful booking/order/reservation/card/SIM/itinerary/cart/cancellation/idempotency keys
 * - 3: Critical system keys (webhook log, virtual clock, locks)
 */
export function getSessionKeyEvictionPriority(key: string): number {
  if (isProtectedSessionKey(key)) return 3;
  if (isStatefulSessionKey(key)) return 2;
  if (isEphemeralSessionKey(key)) return 0;
  return 1;
}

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

export interface AppendToListOptions {
  readonly maxItems?: number;
  readonly maxBytes?: number;
}

export type BoundedListAppendResult<T> =
  | { readonly ok: true; readonly list: T[] }
  | { readonly ok: false; readonly status: 400 | 413; readonly error: string };

/**
 * Pure helper that appends `item` to an existing list (if any), enforces FIFO `maxItems`
 * and UTF-8 `maxBytes` limits, and validates the resulting array fits within storage bounds.
 */
export function appendItemToBoundedList<T>(
  existing: unknown,
  item: T,
  options?: AppendToListOptions,
): BoundedListAppendResult<T> {
  const itemCheck = validateStorageValue(item);
  if (!itemCheck.ok) {
    return itemCheck;
  }

  const list: T[] = Array.isArray(existing)
    ? [...(existing as T[]), structuredClone(item)]
    : [structuredClone(item)];

  const maxItems =
    options?.maxItems !== undefined && Number.isInteger(options.maxItems) && options.maxItems >= 1
      ? options.maxItems
      : null;
  if (maxItems !== null) {
    while (list.length > maxItems) {
      list.shift();
    }
  }

  const maxBytes =
    options?.maxBytes !== undefined && Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.min(MAX_STORAGE_VALUE_BYTES, Math.trunc(options.maxBytes))
      : MAX_STORAGE_VALUE_BYTES;

  while (list.length > 1 && storageTextEncoder.encode(JSON.stringify(list)).byteLength > maxBytes) {
    list.shift();
  }

  const finalCheck = validateStorageValue(list, MAX_STORAGE_VALUE_BYTES);
  if (!finalCheck.ok) {
    return finalCheck;
  }
  return { ok: true, list };
}

export interface SessionStoreEntry<T = unknown> {
  readonly key: string;
  readonly value: T;
  readonly ttlSeconds: number;
}

export interface SessionStore {
  get<T>(sessionId: string, key: string): Promise<T | null>;
  set<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<void>;
  /**
   * Batches multiple session writes into a single storage/RPC operation when supported by the
   * underlying store (e.g. a single Durable Object RPC + batched `storage.put`).
   */
  setMany?(sessionId: string, entries: ReadonlyArray<SessionStoreEntry>): Promise<void>;
  /**
   * Atomically sets `key` only if it does not currently exist (or has expired).
   * Returns `true` if inserted, `false` if an unexpired value already existed.
   */
  setIfAbsent<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<boolean>;
  /**
   * Atomically appends `item` to a JSON array stored at `key`, enforcing optional
   * `maxItems` and `maxBytes` FIFO trimming without read-modify-write races.
   */
  appendToList?<T>(
    sessionId: string,
    key: string,
    item: T,
    ttlSeconds: number,
    options?: AppendToListOptions,
  ): Promise<void>;
  delete(sessionId: string, key: string): Promise<void>;
  listKeys?(sessionId: string, prefix?: string): Promise<string[]>;
  listSessions?(): Promise<string[]>;
  getClockOffsetMs?(sessionId: string): Promise<number>;
  setClockOffsetMs?(sessionId: string, offsetMs: number): Promise<number>;
  advanceClockMs?(sessionId: string, deltaMs: number): Promise<number>;
  checkRateLimit(sessionId: string, limitPerMinute: number, nowMs?: number): Promise<RateLimitState>;
}

/**
 * Writes multiple entries using `store.setMany` when available, falling back to sequential
 * `store.set` calls for minimal custom `SessionStore` implementations.
 */
export async function setManyEntries(
  store: SessionStore,
  sessionId: string,
  entries: ReadonlyArray<SessionStoreEntry>,
): Promise<void> {
  if (entries.length === 0) return;
  if (store.setMany) {
    await store.setMany(sessionId, entries);
    return;
  }
  for (const entry of entries) {
    await store.set(sessionId, entry.key, entry.value, entry.ttlSeconds);
  }
}

export interface SessionLockOptions<T> {
  readonly ttlSeconds?: number;
  readonly maxAttempts?: number;
  readonly pollDelayMs?: number;
  readonly onContention?: () => T | Promise<T>;
}

/**
 * Serializes a read-modify-write critical section across concurrent requests or isolates
 * using atomic `SessionStore.setIfAbsent` and guaranteed `delete` cleanup in `finally`.
 */
export async function withSessionLock<T>(
  store: SessionStore,
  sessionId: string,
  lockKey: string,
  fn: () => Promise<T>,
  options?: SessionLockOptions<T>,
): Promise<T> {
  const ttlSeconds = options?.ttlSeconds ?? 5;
  const maxAttempts = options?.maxAttempts ?? 200;
  const pollDelayMs = options?.pollDelayMs ?? 5;
  const lockToken = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  let acquired = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    acquired = await store.setIfAbsent(sessionId, lockKey, { lockToken }, ttlSeconds);
    if (acquired) break;
    await new Promise<void>((resolve) => setTimeout(resolve, pollDelayMs));
  }

  if (!acquired) {
    if (options?.onContention) {
      return await options.onContention();
    }
    throw new Error(`Timed out acquiring session lock '${lockKey}'.`);
  }

  try {
    return await fn();
  } finally {
    await store.delete(sessionId, lockKey).catch(() => {});
  }
}

/**
 * Acquires multiple session locks in deterministic lexicographical order (deadlock-free)
 * and releases all of them in reverse order upon completion.
 */
export async function withSessionLocks<T>(
  store: SessionStore,
  sessionId: string,
  lockKeys: readonly string[],
  fn: () => Promise<T>,
  options?: SessionLockOptions<T>,
): Promise<T> {
  const ordered = Array.from(new Set(lockKeys.filter((k) => k.length > 0))).sort();
  if (ordered.length === 0) {
    return fn();
  }
  const runAt = (index: number): Promise<T> => {
    if (index >= ordered.length) return fn();
    return withSessionLock(store, sessionId, ordered[index]!, () => runAt(index + 1), options);
  };
  return runAt(0);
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
  private readonly locks = new Map<string, Map<string, StoredEntry>>();
  private readonly clockOffsets = new Map<string, number>();
  private readonly buckets = new Map<string, RateBucket>();
  private readonly maxKeysPerSession: number;
  private readonly maxSessions: number;

  constructor(options?: { maxKeysPerSession?: number; maxSessions?: number }) {
    this.maxKeysPerSession = options?.maxKeysPerSession ?? MAX_KEYS_PER_SESSION;
    this.maxSessions = options?.maxSessions ?? 2000;
  }

  private getLockMap(sessionId: string, create: boolean): Map<string, StoredEntry> | undefined {
    let map = this.locks.get(sessionId);
    if (!map && create) {
      map = new Map<string, StoredEntry>();
      this.locks.set(sessionId, map);
    }
    return map;
  }

  private evictToFit(map: Map<string, StoredEntry>, incomingKeys: ReadonlySet<string>): void {
    let existingDisjointCount = 0;
    for (const k of map.keys()) {
      if (!incomingKeys.has(k)) {
        existingDisjointCount += 1;
      }
    }
    const evictCount = existingDisjointCount + incomingKeys.size - this.maxKeysPerSession;
    if (evictCount <= 0) return;

    const candidates: Array<{ key: string; priority: number; order: number }> = [];
    let order = 0;
    for (const k of map.keys()) {
      if (!incomingKeys.has(k)) {
        candidates.push({
          key: k,
          priority: getSessionKeyEvictionPriority(k),
          order,
        });
      }
      order += 1;
    }
    candidates.sort((a, b) => a.priority - b.priority || a.order - b.order);
    const limit = Math.min(evictCount, candidates.length);
    for (let i = 0; i < limit; i++) {
      map.delete(candidates[i]!.key);
    }
  }

  private evictOneIfFull(map: Map<string, StoredEntry>, incomingKey: string): void {
    if (map.has(incomingKey) || map.size < this.maxKeysPerSession) return;
    this.evictToFit(map, new Set([incomingKey]));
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
    if (isSessionLockKey(key)) {
      const lockMap = this.locks.get(sessionId);
      if (!lockMap) return null;
      const entry = lockMap.get(key);
      if (!entry) return null;
      if (entry.expiresAtMs <= Date.now()) {
        lockMap.delete(key);
        if (lockMap.size === 0) this.locks.delete(sessionId);
        return null;
      }
      return entry.value as T;
    }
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
    if (isSessionLockKey(key)) {
      const lockMap = this.getLockMap(sessionId, true)!;
      this.pruneExpired(lockMap, nowMs);
      lockMap.set(key, {
        value: structuredClone(value),
        expiresAtMs: nowMs + ttlSeconds * 1000,
      });
      return;
    }
    const map = this.getSessionMap(sessionId, nowMs);
    this.pruneExpired(map, nowMs);
    this.evictOneIfFull(map, key);

    map.set(key, {
      value: structuredClone(value),
      expiresAtMs: nowMs + ttlSeconds * 1000,
    });
  }

  async setMany(sessionId: string, entries: ReadonlyArray<SessionStoreEntry>): Promise<void> {
    if (entries.length === 0) return;

    // Validate all entries before mutating storage so partial writes never occur.
    const validatedLocks = new Map<string, { value: unknown; ttlSeconds: number }>();
    const validatedKv = new Map<string, { value: unknown; ttlSeconds: number }>();
    for (const entry of entries) {
      if (typeof entry.key !== "string" || entry.key.length === 0) {
        throw new RangeError("Storage key must be a non-empty string.");
      }
      if (typeof entry.ttlSeconds !== "number" || !Number.isFinite(entry.ttlSeconds)) {
        throw new RangeError("ttlSeconds must be a finite number.");
      }
      const valueCheck = validateStorageValue(entry.value);
      if (!valueCheck.ok) {
        if (valueCheck.status === 413) {
          throw new StorageValueTooLargeError(valueCheck.error);
        }
        throw new RangeError(valueCheck.error);
      }
      const target = isSessionLockKey(entry.key) ? validatedLocks : validatedKv;
      // Preserve last-write order for duplicate keys
      target.delete(entry.key);
      target.set(entry.key, { value: entry.value, ttlSeconds: entry.ttlSeconds });
    }

    const nowMs = Date.now();

    if (validatedLocks.size > 0) {
      const lockMap = this.getLockMap(sessionId, true)!;
      this.pruneExpired(lockMap, nowMs);
      for (const [k, rec] of validatedLocks.entries()) {
        lockMap.set(k, {
          value: structuredClone(rec.value),
          expiresAtMs: nowMs + rec.ttlSeconds * 1000,
        });
      }
    }

    if (validatedKv.size > 0) {
      const map = this.getSessionMap(sessionId, nowMs);
      this.pruneExpired(map, nowMs);

      // If a single batch alone exceeds maxKeysPerSession, retain the highest-priority / newest entries.
      let kvToWrite = Array.from(validatedKv.entries());
      if (kvToWrite.length > this.maxKeysPerSession) {
        kvToWrite = kvToWrite
          .map(([k, rec], idx) => ({ k, rec, priority: getSessionKeyEvictionPriority(k), idx }))
          .sort((a, b) => b.priority - a.priority || b.idx - a.idx)
          .slice(0, this.maxKeysPerSession)
          .sort((a, b) => a.idx - b.idx)
          .map(({ k, rec }) => [k, rec] as [string, { value: unknown; ttlSeconds: number }]);
      }

      const incomingKeySet = new Set(kvToWrite.map(([k]) => k));
      this.evictToFit(map, incomingKeySet);
      for (const [k, rec] of kvToWrite) {
        map.set(k, {
          value: structuredClone(rec.value),
          expiresAtMs: nowMs + rec.ttlSeconds * 1000,
        });
      }
    }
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
    if (isSessionLockKey(key)) {
      const lockMap = this.getLockMap(sessionId, true)!;
      const existing = lockMap.get(key);
      if (existing) {
        if (existing.expiresAtMs > nowMs) {
          return false;
        }
        lockMap.delete(key);
      }
      this.pruneExpired(lockMap, nowMs);
      lockMap.set(key, {
        value: structuredClone(value),
        expiresAtMs: nowMs + ttlSeconds * 1000,
      });
      return true;
    }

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
    this.evictOneIfFull(map, key);

    map.set(key, {
      value: structuredClone(value),
      expiresAtMs: nowMs + ttlSeconds * 1000,
    });
    return true;
  }

  async appendToList<T>(
    sessionId: string,
    key: string,
    item: T,
    ttlSeconds: number,
    options?: AppendToListOptions,
  ): Promise<void> {
    // Perform read-modify-write synchronously before any microtask yield so parallel
    // Promise.all callers append without losing updates.
    const nowMs = Date.now();
    const map = this.getSessionMap(sessionId, nowMs);
    this.pruneExpired(map, nowMs);

    const existingEntry = map.get(key);
    const existingVal =
      existingEntry && existingEntry.expiresAtMs > nowMs ? existingEntry.value : undefined;
    const bounded = appendItemToBoundedList(existingVal, item, options);
    if (!bounded.ok) {
      if (bounded.status === 413) {
        throw new StorageValueTooLargeError(bounded.error);
      }
      throw new RangeError(bounded.error);
    }

    this.evictOneIfFull(map, key);

    map.set(key, {
      value: bounded.list,
      expiresAtMs: nowMs + ttlSeconds * 1000,
    });
  }

  async listKeys(sessionId: string, prefix: string = ""): Promise<string[]> {
    const nowMs = Date.now();
    const out: string[] = [];
    const map = this.sessions.get(sessionId);
    if (map) {
      this.pruneExpired(map, nowMs);
      if (map.size === 0) {
        this.sessions.delete(sessionId);
      } else {
        for (const k of map.keys()) {
          if (!prefix || k.startsWith(prefix)) {
            out.push(k);
          }
        }
      }
    }
    if (prefix) {
      const lockMap = this.locks.get(sessionId);
      if (lockMap) {
        this.pruneExpired(lockMap, nowMs);
        if (lockMap.size === 0) {
          this.locks.delete(sessionId);
        } else {
          for (const k of lockMap.keys()) {
            if (k.startsWith(prefix)) {
              out.push(k);
            }
          }
        }
      }
    }
    return out;
  }

  async listSessions(): Promise<string[]> {
    const nowMs = Date.now();
    this.pruneExpiredSessions(nowMs);
    return Array.from(this.sessions.keys());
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
    if (isSessionLockKey(key)) {
      const lockMap = this.locks.get(sessionId);
      if (!lockMap) return;
      lockMap.delete(key);
      if (lockMap.size === 0) {
        this.locks.delete(sessionId);
      }
      return;
    }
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
