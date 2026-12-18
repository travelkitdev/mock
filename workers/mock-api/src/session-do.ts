import {
  MAX_STORAGE_KEY_BYTES,
  MAX_STORAGE_VALUE_BYTES,
  StorageValueTooLargeError,
  validateStorageValue,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export { MAX_STORAGE_VALUE_BYTES };

const SESSION_INACTIVITY_TTL_MS = 30 * 60 * 1000;
const ALARM_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
const MAX_KEYS_PER_SESSION = 200;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const textEncoder = new TextEncoder();

function buildValidatedStorageKey(
  rawKey: unknown,
): { ok: true; storageKey: string } | { ok: false; error: string } {
  if (typeof rawKey !== "string" || rawKey.length === 0) {
    return { ok: false, error: "Storage key must be a non-empty string." };
  }
  if (CONTROL_CHAR_RE.test(rawKey)) {
    return { ok: false, error: "Storage key must not contain control characters." };
  }
  const storageKey = `kv:${rawKey}`;
  if (textEncoder.encode(storageKey).byteLength > MAX_STORAGE_KEY_BYTES) {
    return {
      ok: false,
      error: `Storage key exceeds ${MAX_STORAGE_KEY_BYTES}-byte UTF-8 limit.`,
    };
  }
  return { ok: true, storageKey };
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
  | { op: "delete"; key: string };

/**
 * Cloudflare Durable Object providing isolated, TTL-bounded session state
 * (price-check tokens, booking tokens, itineraries, idempotency refs)
 * for stateful travel API flows on mock.travelkit.dev.
 */
export class BookingSessionDO implements DurableObject {
  private readonly state: DurableObjectState;
  private knownKeys: Set<string> | null = null;
  private lastAlarmSetMs = 0;

  constructor(state: DurableObjectState) {
    this.state = state;
  }

  private async touchAlarm(nowMs: number): Promise<void> {
    if (nowMs - this.lastAlarmSetMs < ALARM_REFRESH_INTERVAL_MS) return;
    this.lastAlarmSetMs = nowMs;
    await this.state.storage.setAlarm(nowMs + SESSION_INACTIVITY_TTL_MS);
  }

  async alarm(): Promise<void> {
    this.knownKeys = null;
    this.lastAlarmSetMs = 0;
    await this.state.storage.deleteAll();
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
      const rec = await this.state.storage.get<StoredRecord>(storageKey);
      if (!rec) {
        return Response.json({ found: false, value: null });
      }
      if (rec.expiresAtMs <= nowMs) {
        await this.state.storage.delete(storageKey);
        this.knownKeys?.delete(storageKey);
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
      if (this.knownKeys === null) {
        const existing = await this.state.storage.list<StoredRecord>({ prefix: "kv:" });
        this.knownKeys = new Set(existing.keys());
      }
      if (!this.knownKeys.has(storageKey) && this.knownKeys.size >= MAX_KEYS_PER_SESSION) {
        const existingKeys = await this.state.storage.list<StoredRecord>({ prefix: "kv:" });
        this.knownKeys = new Set(existingKeys.keys());
        let oldestKey: string | null = null;
        let oldestExp = Number.POSITIVE_INFINITY;
        let deletedCount = 0;
        for (const [k, v] of existingKeys.entries()) {
          if (v.expiresAtMs <= nowMs) {
            await this.state.storage.delete(k);
            this.knownKeys.delete(k);
            deletedCount += 1;
          } else if (v.expiresAtMs < oldestExp) {
            oldestExp = v.expiresAtMs;
            oldestKey = k;
          }
        }
        if (existingKeys.size - deletedCount >= MAX_KEYS_PER_SESSION && oldestKey) {
          await this.state.storage.delete(oldestKey);
          this.knownKeys.delete(oldestKey);
        }
      }

      await this.state.storage.put<StoredRecord>(storageKey, {
        value: payload.value,
        expiresAtMs: nowMs + payload.ttlSeconds * 1000,
      });
      this.knownKeys.add(storageKey);
      await this.touchAlarm(nowMs);
      return Response.json({ ok: true });
    }

    if (payload.op === "delete") {
      const keyCheck = buildValidatedStorageKey(payload.key);
      if (!keyCheck.ok) {
        return Response.json({ error: keyCheck.error }, { status: 400 });
      }
      await this.state.storage.delete(keyCheck.storageKey);
      this.knownKeys?.delete(keyCheck.storageKey);
      return Response.json({ ok: true });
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
