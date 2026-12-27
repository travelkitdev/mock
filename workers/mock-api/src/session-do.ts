import {
  MAX_CLOCK_OFFSET_MS,
  MAX_KEYS_PER_SESSION,
  MAX_STORAGE_KEY_BYTES,
  MAX_STORAGE_VALUE_BYTES,
  StorageValueTooLargeError,
  appendItemToBoundedList,
  clampClockOffsetMs,
  getSessionKeyEvictionPriority,
  isSessionLockKey,
  validateStorageValue,
  type AppendToListOptions,
  type RateLimitState,
  type SessionStore,
  type SessionStoreEntry,
} from "@travelkit/mock-core";

export { MAX_KEYS_PER_SESSION, MAX_STORAGE_VALUE_BYTES };

const SESSION_INACTIVITY_TTL_MS = 30 * 60 * 1000;
const ALARM_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_DO_BATCH_KEYS = 128;
const CLOCK_OFFSET_DO_KEY = "meta:clockOffsetMs";
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const textEncoder = new TextEncoder();

function buildValidatedStorageKey(
  rawKey: unknown,
): { ok: true; storageKey: string; isLock: boolean } | { ok: false; error: string } {
  if (typeof rawKey !== "string" || rawKey.length === 0) {
    return { ok: false, error: "Storage key must be a non-empty string." };
  }
  if (CONTROL_CHAR_RE.test(rawKey)) {
    return { ok: false, error: "Storage key must not contain control characters." };
  }
  const isLock = isSessionLockKey(rawKey);
  const storageKey = isLock ? `lock:${rawKey}` : `kv:${rawKey}`;
  if (textEncoder.encode(storageKey).byteLength > MAX_STORAGE_KEY_BYTES) {
    return {
      ok: false,
      error: `Storage key exceeds ${MAX_STORAGE_KEY_BYTES}-byte UTF-8 limit.`,
    };
  }
  return { ok: true, storageKey, isLock };
}

export interface RateLimitBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface StoredRecord {
  value: unknown;
  expiresAtMs: number;
}

interface RateBucket {
  windowStartSec: number;
  count: number;
}

type DoRpcRequest =
  | { op: "get"; key: string }
  | { op: "set"; key: string; value: unknown; ttlSeconds: number }
  | { op: "setMany"; entries: Array<{ key: string; value: unknown; ttlSeconds: number }> }
  | { op: "setIfAbsent"; key: string; value: unknown; ttlSeconds: number }
  | {
      op: "appendToList";
      key: string;
      item: unknown;
      ttlSeconds: number;
      maxItems?: number;
      maxBytes?: number;
    }
  | { op: "delete"; key: string }
  | { op: "listKeys"; prefix?: string }
  | { op: "getClock" }
  | { op: "setClock"; offsetMs: number }
  | { op: "advanceClock"; deltaMs: number };

/**
 * Cloudflare Durable Object providing isolated, TTL-bounded session state
 * (price-check tokens, booking tokens, itineraries, idempotency refs, virtual clock)
 * for stateful travel API flows on mock.travelkit.dev.
 */
export class BookingSessionDO implements DurableObject {
  private readonly state: DurableObjectState;
  private knownKeys: Set<string> | null = null;
  private lastAlarmSetMs = 0;
  private fallbackSerialQueue: Promise<void> = Promise.resolve();

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  /**
   * Serializes all mutating Durable Object operations so concurrent RPC calls and
   * alarms cannot interleave read-modify-write sequences (setIfAbsent, appendToList,
   * eviction, advanceClock, alarm cleanup).
   * Uses native `state.blockConcurrencyWhile` inside workerd/Miniflare and falls back
   * to an in-instance promise queue for minimal Node test doubles.
   */
  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    if (typeof this.state.blockConcurrencyWhile === "function") {
      return this.state.blockConcurrencyWhile(fn);
    }
    const prev = this.fallbackSerialQueue;
    let release!: () => void;
    this.fallbackSerialQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(fn).finally(() => release());
  }

  private async touchAlarm(nowMs: number): Promise<void> {
    if (nowMs - this.lastAlarmSetMs < ALARM_REFRESH_INTERVAL_MS) return;
    this.lastAlarmSetMs = nowMs;
    await this.state.storage.setAlarm(nowMs + SESSION_INACTIVITY_TTL_MS);
  }

  private async putBatched(records: ReadonlyArray<[string, StoredRecord]>): Promise<void> {
    if (records.length === 0) return;
    if (records.length === 1) {
      const [key, value] = records[0]!;
      await this.state.storage.put<StoredRecord>(key, value);
      return;
    }
    for (let i = 0; i < records.length; i += MAX_DO_BATCH_KEYS) {
      const chunk = records.slice(i, i + MAX_DO_BATCH_KEYS);
      await this.state.storage.put<StoredRecord>(Object.fromEntries(chunk));
    }
  }

  private async deleteBatched(keys: readonly string[]): Promise<void> {
    if (keys.length === 0) return;
    if (keys.length === 1) {
      await this.state.storage.delete(keys[0]!);
      return;
    }
    for (let i = 0; i < keys.length; i += MAX_DO_BATCH_KEYS) {
      await this.state.storage.delete(keys.slice(i, i + MAX_DO_BATCH_KEYS));
    }
  }

  private async ensureKeyCapacityForKeys(
    incomingKvKeys: ReadonlySet<string>,
    nowMs: number,
  ): Promise<void> {
    if (this.knownKeys === null) {
      const existing = await this.state.storage.list<StoredRecord>({ prefix: "kv:" });
      this.knownKeys = new Set(existing.keys());
    }
    let newCount = 0;
    for (const k of incomingKvKeys) {
      if (!this.knownKeys.has(k)) {
        newCount += 1;
      }
    }
    if (this.knownKeys.size + newCount <= MAX_KEYS_PER_SESSION) {
      return;
    }

    const existingKeys = await this.state.storage.list<StoredRecord>({ prefix: "kv:" });
    this.knownKeys = new Set(existingKeys.keys());

    const expiredKeys: string[] = [];
    const unexpiredCandidates: Array<{ storageKey: string; priority: number; expiresAtMs: number }> = [];

    for (const [k, v] of existingKeys.entries()) {
      if (v.expiresAtMs <= nowMs) {
        expiredKeys.push(k);
        continue;
      }
      if (incomingKvKeys.has(k)) {
        continue;
      }
      const rawKey = k.startsWith("kv:") ? k.slice(3) : k;
      unexpiredCandidates.push({
        storageKey: k,
        priority: getSessionKeyEvictionPriority(rawKey),
        expiresAtMs: v.expiresAtMs,
      });
    }

    const evictCount = Math.max(
      0,
      unexpiredCandidates.length + incomingKvKeys.size - MAX_KEYS_PER_SESSION,
    );
    const victimKeys: string[] = [];
    if (evictCount > 0) {
      unexpiredCandidates.sort(
        (a, b) => a.priority - b.priority || a.expiresAtMs - b.expiresAtMs,
      );
      const limit = Math.min(evictCount, unexpiredCandidates.length);
      for (let i = 0; i < limit; i++) {
        victimKeys.push(unexpiredCandidates[i]!.storageKey);
      }
    }

    const keysToDelete =
      expiredKeys.length === 0
        ? victimKeys
        : victimKeys.length === 0
          ? expiredKeys
          : [...expiredKeys, ...victimKeys];

    if (keysToDelete.length > 0) {
      await this.deleteBatched(keysToDelete);
      for (const k of keysToDelete) {
        this.knownKeys.delete(k);
      }
    }
  }

  private async ensureKeyCapacity(storageKey: string, nowMs: number): Promise<void> {
    await this.ensureKeyCapacityForKeys(new Set([storageKey]), nowMs);
  }

  async alarm(): Promise<void> {
    await this.runSerialized(async () => {
      this.knownKeys = null;
      this.lastAlarmSetMs = 0;
      await this.state.storage.deleteAll();
    });
  }

  async fetch(request: Request): Promise<Response> {
    let rawPayload: unknown;
    try {
      rawPayload = await request.json();
    } catch {
      return Response.json({ error: "Invalid DO RPC JSON payload." }, { status: 400 });
    }
    if (!rawPayload || typeof rawPayload !== "object" || Array.isArray(rawPayload)) {
      return Response.json({ error: "Invalid DO RPC payload." }, { status: 400 });
    }
    const payload = rawPayload as Partial<DoRpcRequest>;
    const nowMs = Date.now();

    if (payload.op === "get") {
      const keyCheck = buildValidatedStorageKey(payload.key);
      if (!keyCheck.ok) {
        return Response.json({ error: keyCheck.error }, { status: 400 });
      }
      const storageKey = keyCheck.storageKey;
      const isLock = keyCheck.isLock;
      const rec = await this.state.storage.get<StoredRecord>(storageKey);
      if (!rec) {
        return Response.json({ found: false, value: null });
      }
      if (rec.expiresAtMs <= nowMs) {
        await this.runSerialized(async () => {
          const current = await this.state.storage.get<StoredRecord>(storageKey);
          if (current && current.expiresAtMs <= nowMs) {
            await this.state.storage.delete(storageKey);
            if (!isLock) this.knownKeys?.delete(storageKey);
          }
        });
        return Response.json({ found: false, value: null });
      }
      await this.touchAlarm(nowMs);
      return Response.json({ found: true, value: rec.value });
    }

    if (payload.op === "set") {
      const keyCheck = buildValidatedStorageKey(payload.key);
      if (!keyCheck.ok) {
        return Response.json({ error: keyCheck.error }, { status: 400 });
      }
      if (typeof payload.ttlSeconds !== "number" || !Number.isFinite(payload.ttlSeconds)) {
        return Response.json({ error: "ttlSeconds must be a finite number." }, { status: 400 });
      }
      const valueCheck = validateStorageValue(payload.value);
      if (!valueCheck.ok) {
        return Response.json({ error: valueCheck.error }, { status: valueCheck.status });
      }
      const storageKey = keyCheck.storageKey;
      const isLock = keyCheck.isLock;
      const ttlSeconds = payload.ttlSeconds;
      const value = payload.value;

      await this.runSerialized(async () => {
        if (!isLock) {
          await this.ensureKeyCapacity(storageKey, nowMs);
        }
        await this.state.storage.put<StoredRecord>(storageKey, {
          value,
          expiresAtMs: nowMs + ttlSeconds * 1000,
        });
        if (!isLock) {
          this.knownKeys!.add(storageKey);
        }
        await this.touchAlarm(nowMs);
      });
      return Response.json({ ok: true });
    }

    if (payload.op === "setMany") {
      if (!Array.isArray(payload.entries)) {
        return Response.json({ error: "entries must be an array." }, { status: 400 });
      }
      if (payload.entries.length === 0) {
        return Response.json({ ok: true });
      }

      const lockMap = new Map<string, StoredRecord>();
      const kvMap = new Map<string, { rawKey: string; record: StoredRecord }>();

      for (const rawEntry of payload.entries) {
        if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
          return Response.json({ error: "Each setMany entry must be an object." }, { status: 400 });
        }
        const entry = rawEntry as { key?: unknown; value?: unknown; ttlSeconds?: unknown };
        const keyCheck = buildValidatedStorageKey(entry.key);
        if (!keyCheck.ok) {
          return Response.json({ error: keyCheck.error }, { status: 400 });
        }
        if (typeof entry.ttlSeconds !== "number" || !Number.isFinite(entry.ttlSeconds)) {
          return Response.json({ error: "ttlSeconds must be a finite number." }, { status: 400 });
        }
        const valueCheck = validateStorageValue(entry.value);
        if (!valueCheck.ok) {
          return Response.json({ error: valueCheck.error }, { status: valueCheck.status });
        }
        const record: StoredRecord = {
          value: entry.value,
          expiresAtMs: nowMs + entry.ttlSeconds * 1000,
        };
        if (keyCheck.isLock) {
          lockMap.delete(keyCheck.storageKey);
          lockMap.set(keyCheck.storageKey, record);
        } else {
          kvMap.delete(keyCheck.storageKey);
          kvMap.set(keyCheck.storageKey, { rawKey: entry.key as string, record });
        }
      }

      let kvEntries: Array<[string, StoredRecord]> = Array.from(kvMap.entries()).map(
        ([storageKey, { record }]) => [storageKey, record],
      );
      if (kvEntries.length > MAX_KEYS_PER_SESSION) {
        kvEntries = Array.from(kvMap.entries())
          .map(([storageKey, { rawKey, record }], idx) => ({
            storageKey,
            record,
            priority: getSessionKeyEvictionPriority(rawKey),
            idx,
          }))
          .sort((a, b) => b.priority - a.priority || b.idx - a.idx)
          .slice(0, MAX_KEYS_PER_SESSION)
          .sort((a, b) => a.idx - b.idx)
          .map(({ storageKey, record }) => [storageKey, record] as [string, StoredRecord]);
      }

      const kvKeySet = new Set(kvEntries.map(([k]) => k));
      const allRecords: Array<[string, StoredRecord]> = [...lockMap.entries(), ...kvEntries];

      await this.runSerialized(async () => {
        if (kvKeySet.size > 0) {
          await this.ensureKeyCapacityForKeys(kvKeySet, nowMs);
        }
        await this.putBatched(allRecords);
        for (const k of kvKeySet) {
          this.knownKeys!.add(k);
        }
        await this.touchAlarm(nowMs);
      });
      return Response.json({ ok: true });
    }

    if (payload.op === "setIfAbsent") {
      const keyCheck = buildValidatedStorageKey(payload.key);
      if (!keyCheck.ok) {
        return Response.json({ error: keyCheck.error }, { status: 400 });
      }
      if (typeof payload.ttlSeconds !== "number" || !Number.isFinite(payload.ttlSeconds)) {
        return Response.json({ error: "ttlSeconds must be a finite number." }, { status: 400 });
      }
      const valueCheck = validateStorageValue(payload.value);
      if (!valueCheck.ok) {
        return Response.json({ error: valueCheck.error }, { status: valueCheck.status });
      }
      const storageKey = keyCheck.storageKey;
      const isLock = keyCheck.isLock;
      const ttlSeconds = payload.ttlSeconds;
      const value = payload.value;

      const inserted = await this.runSerialized(async () => {
        const existing = await this.state.storage.get<StoredRecord>(storageKey);
        if (existing && existing.expiresAtMs > nowMs) {
          await this.touchAlarm(nowMs);
          return false;
        }
        if (!isLock) {
          await this.ensureKeyCapacity(storageKey, nowMs);
        }
        await this.state.storage.put<StoredRecord>(storageKey, {
          value,
          expiresAtMs: nowMs + ttlSeconds * 1000,
        });
        if (!isLock) {
          this.knownKeys!.add(storageKey);
        }
        await this.touchAlarm(nowMs);
        return true;
      });
      return Response.json({ inserted });
    }

    if (payload.op === "appendToList") {
      const keyCheck = buildValidatedStorageKey(payload.key);
      if (!keyCheck.ok) {
        return Response.json({ error: keyCheck.error }, { status: 400 });
      }
      if (typeof payload.ttlSeconds !== "number" || !Number.isFinite(payload.ttlSeconds)) {
        return Response.json({ error: "ttlSeconds must be a finite number." }, { status: 400 });
      }
      const itemCheck = validateStorageValue(payload.item);
      if (!itemCheck.ok) {
        return Response.json({ error: itemCheck.error }, { status: itemCheck.status });
      }
      const storageKey = keyCheck.storageKey;
      const ttlSeconds = payload.ttlSeconds;
      const item = payload.item;
      const maxItems = typeof payload.maxItems === "number" ? payload.maxItems : undefined;
      const maxBytes = typeof payload.maxBytes === "number" ? payload.maxBytes : undefined;

      const result = await this.runSerialized(
        async (): Promise<{ ok: true } | { ok: false; status: 400 | 413; error: string }> => {
          const existing = await this.state.storage.get<StoredRecord>(storageKey);
          const existingVal =
            existing && existing.expiresAtMs > nowMs ? existing.value : undefined;
          const bounded = appendItemToBoundedList(existingVal, item, { maxItems, maxBytes });
          if (!bounded.ok) {
            return { ok: false, status: bounded.status, error: bounded.error };
          }
          await this.ensureKeyCapacity(storageKey, nowMs);
          await this.state.storage.put<StoredRecord>(storageKey, {
            value: bounded.list,
            expiresAtMs: nowMs + ttlSeconds * 1000,
          });
          this.knownKeys!.add(storageKey);
          await this.touchAlarm(nowMs);
          return { ok: true };
        },
      );

      if (!result.ok) {
        return Response.json({ error: result.error }, { status: result.status });
      }
      return Response.json({ ok: true });
    }

    if (payload.op === "delete") {
      const keyCheck = buildValidatedStorageKey(payload.key);
      if (!keyCheck.ok) {
        return Response.json({ error: keyCheck.error }, { status: 400 });
      }
      const storageKey = keyCheck.storageKey;
      const isLock = keyCheck.isLock;
      await this.runSerialized(async () => {
        await this.state.storage.delete(storageKey);
        if (!isLock) this.knownKeys?.delete(storageKey);
      });
      return Response.json({ ok: true });
    }

    if (payload.op === "listKeys") {
      const rawPrefix = payload.prefix ?? "";
      if (typeof rawPrefix !== "string" || CONTROL_CHAR_RE.test(rawPrefix)) {
        return Response.json({ error: "Invalid key prefix." }, { status: 400 });
      }
      const fullPrefix = `kv:${rawPrefix}`;
      const entries = await this.state.storage.list<StoredRecord>({ prefix: fullPrefix });
      const keys: string[] = [];
      const expiredKeys: string[] = [];
      for (const [k, rec] of entries.entries()) {
        if (rec.expiresAtMs <= nowMs) {
          expiredKeys.push(k);
        } else {
          keys.push(k.slice(3));
        }
      }
      if (expiredKeys.length > 0) {
        await this.runSerialized(async () => {
          for (const k of expiredKeys) {
            const current = await this.state.storage.get<StoredRecord>(k);
            if (current && current.expiresAtMs <= nowMs) {
              await this.state.storage.delete(k);
              this.knownKeys?.delete(k);
            }
          }
        });
      }
      return Response.json({ keys });
    }

    if (payload.op === "getClock") {
      const stored = await this.state.storage.get<number>(CLOCK_OFFSET_DO_KEY);
      const offsetMs = typeof stored === "number" ? clampClockOffsetMs(stored) : 0;
      return Response.json({ offsetMs });
    }

    if (payload.op === "setClock") {
      if (typeof payload.offsetMs !== "number" || !Number.isFinite(payload.offsetMs)) {
        return Response.json({ error: "offsetMs must be a finite number." }, { status: 400 });
      }
      const offsetMs = clampClockOffsetMs(payload.offsetMs);
      await this.runSerialized(async () => {
        if (offsetMs === 0) {
          await this.state.storage.delete(CLOCK_OFFSET_DO_KEY);
        } else {
          await this.state.storage.put<number>(CLOCK_OFFSET_DO_KEY, offsetMs);
          await this.touchAlarm(nowMs);
        }
      });
      return Response.json({ offsetMs });
    }

    if (payload.op === "advanceClock") {
      if (
        typeof payload.deltaMs !== "number" ||
        !Number.isFinite(payload.deltaMs) ||
        payload.deltaMs < 0
      ) {
        return Response.json({ error: "deltaMs must be a non-negative finite number." }, { status: 400 });
      }
      const deltaMs = Math.trunc(payload.deltaMs);
      const offsetMs = await this.runSerialized(async () => {
        const stored = await this.state.storage.get<number>(CLOCK_OFFSET_DO_KEY);
        const current = typeof stored === "number" ? clampClockOffsetMs(stored) : 0;
        const nextOffsetMs = Math.min(MAX_CLOCK_OFFSET_MS, current + deltaMs);
        if (nextOffsetMs > 0) {
          await this.state.storage.put<number>(CLOCK_OFFSET_DO_KEY, nextOffsetMs);
          await this.touchAlarm(nowMs);
        }
        return nextOffsetMs;
      });
      return Response.json({ offsetMs });
    }

    return new Response("Unknown DO op", { status: 400 });
  }
}

const MAX_LOCAL_SESSION_BUCKETS = 5_000;
const localSessionBuckets = new Map<string, RateBucket>();

export class DurableObjectSessionStore implements SessionStore {
  constructor(
    private readonly namespace: DurableObjectNamespace,
    private readonly sessionRateLimiter?: RateLimitBinding,
  ) {}

  private stubFor(sessionId: string): DurableObjectStub {
    const id = this.namespace.idFromName(sessionId);
    return this.namespace.get(id);
  }

  private assertValidKey(key: string): void {
    const keyCheck = buildValidatedStorageKey(key);
    if (!keyCheck.ok) {
      throw new RangeError(keyCheck.error);
    }
  }

  async get<T>(sessionId: string, key: string): Promise<T | null> {
    this.assertValidKey(key);
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "get", key } satisfies DoRpcRequest),
    });
    if (!res.ok) {
      throw new Error(`BookingSessionDO get RPC failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { found: boolean; value: T | null };
    return data.found ? data.value : null;
  }

  async set<T>(sessionId: string, key: string, value: T, ttlSeconds: number): Promise<void> {
    this.assertValidKey(key);
    const valueCheck = validateStorageValue(value);
    if (!valueCheck.ok) {
      if (valueCheck.status === 413) {
        throw new StorageValueTooLargeError(valueCheck.error);
      }
      throw new RangeError(valueCheck.error);
    }
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "set", key, value, ttlSeconds } satisfies DoRpcRequest),
    });
    if (res.status === 413) {
      throw new StorageValueTooLargeError(
        `Storage value exceeds ${MAX_STORAGE_VALUE_BYTES}-byte UTF-8 limit.`,
      );
    }
    if (!res.ok) {
      throw new Error(`BookingSessionDO set RPC failed with HTTP ${res.status}`);
    }
  }

  async setMany(sessionId: string, entries: ReadonlyArray<SessionStoreEntry>): Promise<void> {
    if (entries.length === 0) return;
    const validated: Array<{ key: string; value: unknown; ttlSeconds: number }> = [];
    for (const entry of entries) {
      this.assertValidKey(entry.key);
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
      validated.push({
        key: entry.key,
        value: entry.value,
        ttlSeconds: entry.ttlSeconds,
      });
    }
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "setMany", entries: validated } satisfies DoRpcRequest),
    });
    if (res.status === 413) {
      throw new StorageValueTooLargeError(
        `Storage value exceeds ${MAX_STORAGE_VALUE_BYTES}-byte UTF-8 limit.`,
      );
    }
    if (!res.ok) {
      throw new Error(`BookingSessionDO setMany RPC failed with HTTP ${res.status}`);
    }
  }

  async setIfAbsent<T>(
    sessionId: string,
    key: string,
    value: T,
    ttlSeconds: number,
  ): Promise<boolean> {
    this.assertValidKey(key);
    const valueCheck = validateStorageValue(value);
    if (!valueCheck.ok) {
      if (valueCheck.status === 413) {
        throw new StorageValueTooLargeError(valueCheck.error);
      }
      throw new RangeError(valueCheck.error);
    }
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "setIfAbsent", key, value, ttlSeconds } satisfies DoRpcRequest),
    });
    if (res.status === 413) {
      throw new StorageValueTooLargeError(
        `Storage value exceeds ${MAX_STORAGE_VALUE_BYTES}-byte UTF-8 limit.`,
      );
    }
    if (!res.ok) {
      throw new Error(`BookingSessionDO setIfAbsent RPC failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { inserted: boolean };
    return Boolean(data.inserted);
  }

  async appendToList<T>(
    sessionId: string,
    key: string,
    item: T,
    ttlSeconds: number,
    options?: AppendToListOptions,
  ): Promise<void> {
    this.assertValidKey(key);
    const itemCheck = validateStorageValue(item);
    if (!itemCheck.ok) {
      if (itemCheck.status === 413) {
        throw new StorageValueTooLargeError(itemCheck.error);
      }
      throw new RangeError(itemCheck.error);
    }
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({
        op: "appendToList",
        key,
        item,
        ttlSeconds,
        ...(options?.maxItems !== undefined ? { maxItems: options.maxItems } : {}),
        ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}),
      } satisfies DoRpcRequest),
    });
    if (res.status === 413) {
      throw new StorageValueTooLargeError(
        `Storage value exceeds ${MAX_STORAGE_VALUE_BYTES}-byte UTF-8 limit.`,
      );
    }
    if (!res.ok) {
      throw new Error(`BookingSessionDO appendToList RPC failed with HTTP ${res.status}`);
    }
  }

  async delete(sessionId: string, key: string): Promise<void> {
    this.assertValidKey(key);
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "delete", key } satisfies DoRpcRequest),
    });
    if (!res.ok) {
      throw new Error(`BookingSessionDO delete RPC failed with HTTP ${res.status}`);
    }
  }

  async listKeys(sessionId: string, prefix: string = ""): Promise<string[]> {
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "listKeys", prefix } satisfies DoRpcRequest),
    });
    if (!res.ok) {
      throw new Error(`BookingSessionDO listKeys RPC failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { keys: string[] };
    return Array.isArray(data.keys) ? data.keys : [];
  }

  async getClockOffsetMs(sessionId: string): Promise<number> {
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "getClock" } satisfies DoRpcRequest),
    });
    if (!res.ok) {
      throw new Error(`BookingSessionDO getClock RPC failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { offsetMs: number };
    return typeof data.offsetMs === "number" ? clampClockOffsetMs(data.offsetMs) : 0;
  }

  async setClockOffsetMs(sessionId: string, offsetMs: number): Promise<number> {
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "setClock", offsetMs } satisfies DoRpcRequest),
    });
    if (!res.ok) {
      throw new Error(`BookingSessionDO setClock RPC failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { offsetMs: number };
    return typeof data.offsetMs === "number" ? clampClockOffsetMs(data.offsetMs) : 0;
  }

  async advanceClockMs(sessionId: string, deltaMs: number): Promise<number> {
    const res = await this.stubFor(sessionId).fetch("https://session.internal/rpc", {
      method: "POST",
      body: JSON.stringify({ op: "advanceClock", deltaMs } satisfies DoRpcRequest),
    });
    if (!res.ok) {
      throw new Error(`BookingSessionDO advanceClock RPC failed with HTTP ${res.status}`);
    }
    const data = (await res.json()) as { offsetMs: number };
    return typeof data.offsetMs === "number" ? clampClockOffsetMs(data.offsetMs) : 0;
  }

  async checkRateLimit(
    sessionId: string,
    limitPerMinute: number,
    nowMs: number = Date.now(),
  ): Promise<RateLimitState> {
    // Enforce session rate limits at the Cloudflare edge binding / isolate layer so
    // read-only or permissive-auth requests never instantiate SQLite Durable Objects.
    const nowSec = Math.floor(nowMs / 1000);
    const windowStartSec = Math.floor(nowSec / 60) * 60;
    const resetEpochSeconds = windowStartSec + 60;

    if (this.sessionRateLimiter) {
      const { success } = await this.sessionRateLimiter.limit({ key: `sess:${sessionId}` });
      if (!success) {
        return {
          limit: limitPerMinute,
          remaining: 0,
          resetEpochSeconds,
          exceeded: true,
        };
      }
    }

    if (!localSessionBuckets.has(sessionId) && localSessionBuckets.size >= MAX_LOCAL_SESSION_BUCKETS) {
      for (const [k, v] of localSessionBuckets.entries()) {
        if (v.windowStartSec !== windowStartSec) {
          localSessionBuckets.delete(k);
        }
      }
      while (localSessionBuckets.size >= MAX_LOCAL_SESSION_BUCKETS) {
        const oldestKey = localSessionBuckets.keys().next().value;
        if (oldestKey === undefined) break;
        localSessionBuckets.delete(oldestKey);
      }
    }
    const existing = localSessionBuckets.get(sessionId);
    const bucket: RateBucket =
      existing && existing.windowStartSec === windowStartSec
        ? { windowStartSec, count: existing.count + 1 }
        : { windowStartSec, count: 1 };
    localSessionBuckets.set(sessionId, bucket);

    return {
      limit: limitPerMinute,
      remaining: Math.max(0, limitPerMinute - bucket.count),
      resetEpochSeconds,
      exceeded: bucket.count > limitPerMinute,
    };
  }
}
