import {
  MAX_REQUEST_BODY_BYTES,
  asNonEmptyString,
  asOptionalString,
  buildPreflightResponse,
  canonicalJsonStringify,
  computeTimeoutExtraDelayMs,
  cryptoRandomDigits,
  invalidScenarioResponse,
  jsonResponse,
  mintSignedDemoToken,
  parseMockControlHeaders,
  readFlexibleBody,
  resolveVirtualNowMs,
  safeDecodePathSegment,
  sha256Hex,
  sleepMs,
  timingSafeEqual,
  todayIsoUtc,
  validateOptionalStorageKeyPart,
  validateStorageKeyPart,
  verifySignedDemoToken,
  withSessionLock,
  type AuthMode,
  type MockControlHeaders,
  type RateLimitState,
  type SessionStore,
} from "@travelkit/mock-core";

export const AIRALO_DEMO_CLIENT_ID = "tk_airalo_client";
export const AIRALO_DEMO_CLIENT_SECRET = "tk_airalo_secret";

const TOKEN_TTL_SECONDS = 30 * 60;
const SIM_TTL_SECONDS = 30 * 60;

export interface AiraloAdapterOptions {
  sessionStore: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface AiraloCtx {
  request: Request;
  url: URL;
  path: string;
  control: MockControlHeaders;
  sessionId: string;
  rateLimit: RateLimitState;
  nowMs: number;
  store: SessionStore;
}

interface StoredAiraloSim {
  iccid: string;
  orderId: number;
  orderCode: string;
  packageId: string;
  countryCode: string;
  lpa: string;
  matchingId: string;
  totalMb: number;
  remainingMb: number;
  status: "NOT_ACTIVE" | "ACTIVE";
  expiredAt: string;
  createdAt: string;
}

const DEMO_PACKAGES = [
  {
    slug: "japan",
    country_code: "JP",
    title: "Japan",
    type: "local",
    operator: "Moshi Moshi (TK Synthetic)",
    packages: [
      { id: "moshi-moshi-7days-1gb", type: "sim", price: 4.5, net_price: 3.6, amount: 1024, day: 7, is_unlimited: false, data: "1 GB" },
      { id: "moshi-moshi-30days-10gb", type: "sim", price: 18.0, net_price: 14.4, amount: 10240, day: 30, is_unlimited: false, data: "10 GB" },
      { id: "moshi-moshi-topup-5gb", type: "topup", price: 11.0, net_price: 8.8, amount: 5120, day: 15, is_unlimited: false, data: "5 GB" },
    ],
  },
  {
    slug: "turkey",
    country_code: "TR",
    title: "Turkey",
    type: "local",
    operator: "Merhaba (TK Synthetic)",
    packages: [
      { id: "merhaba-7days-1gb", type: "sim", price: 4.5, net_price: 3.6, amount: 1024, day: 7, is_unlimited: false, data: "1 GB" },
      { id: "merhaba-30days-10gb", type: "sim", price: 16.0, net_price: 12.8, amount: 10240, day: 30, is_unlimited: false, data: "10 GB" },
      { id: "merhaba-topup-5gb", type: "topup", price: 9.5, net_price: 7.6, amount: 5120, day: 15, is_unlimited: false, data: "5 GB" },
    ],
  },
  {
    slug: "eurolink",
    country_code: "EU",
    title: "Europe (Regional)",
    type: "regional",
    operator: "Eurolink (TK Synthetic)",
    packages: [
      { id: "eurolink-30days-5gb", type: "sim", price: 20.0, net_price: 16.0, amount: 5120, day: 30, is_unlimited: false, data: "5 GB" },
      { id: "eurolink-topup-3gb", type: "topup", price: 13.0, net_price: 10.4, amount: 3072, day: 15, is_unlimited: false, data: "3 GB" },
    ],
  },
  {
    slug: "discover-global",
    country_code: "GLOBAL",
    title: "Global (130+ Countries)",
    type: "global",
    operator: "Discover (TK Synthetic)",
    packages: [
      { id: "discover-15days-3gb", type: "sim", price: 24.0, net_price: 19.2, amount: 3072, day: 15, is_unlimited: false, data: "3 GB" },
    ],
  },
] as const;

function alMeta(ctx: AiraloCtx, scenarioApplied?: string | null) {
  return {
    provider: "airalo",
    providerVersion: "v2",
    sessionId: ctx.sessionId,
    rateLimit: ctx.rateLimit,
    scenarioApplied: scenarioApplied ?? ctx.control.scenario,
  };
}

function alError(
  ctx: AiraloCtx,
  status: number,
  message: string,
  extra?: { headers?: Record<string, string>; scenarioApplied?: string | null },
): Response {
  return jsonResponse(
    { data: null, meta: { message } },
    { ...alMeta(ctx, extra?.scenarioApplied), status, headers: extra?.headers },
  );
}

function normalizePath(pathname: string): string {
  const stripped = pathname.replace(/^\/airalo(?=\/|$)/i, "");
  return stripped.replace(/\/+$/, "") || "/";
}

async function handleOAuthToken(
  request: Request,
  store: SessionStore,
  control: MockControlHeaders,
  rateLimitPerMinute: number,
  nowMs: number,
  sleep: (ms: number) => Promise<void>,
): Promise<Response> {
  const rateLimitSession = control.sessionId ?? "airalo:oauth";
  const rateLimit = await store.checkRateLimit(rateLimitSession, rateLimitPerMinute, nowMs);
  if (rateLimit.exceeded) {
    return jsonResponse(
      { data: null, meta: { message: "Rate limit exceeded." } },
      {
        status: 429,
        provider: "airalo",
        providerVersion: "v2",
        rateLimit,
        headers: { "Retry-After": "15", "X-TravelKit-RateLimit-Reason": "mock-quota" },
      },
    );
  }

  const bodyRes = await readFlexibleBody<Record<string, unknown>>(request, MAX_REQUEST_BODY_BYTES, {
    defaultToFormUrlEncoded: true,
  });
  if (!bodyRes.ok) {
    return jsonResponse(
      { data: null, meta: { message: bodyRes.error } },
      { status: bodyRes.status, provider: "airalo", providerVersion: "v2", rateLimit },
    );
  }

  const grantType = typeof bodyRes.data.grant_type === "string" ? bodyRes.data.grant_type.trim() : "";
  const clientId = typeof bodyRes.data.client_id === "string" ? bodyRes.data.client_id.trim() : "";
  const clientSecret = typeof bodyRes.data.client_secret === "string" ? bodyRes.data.client_secret.trim() : "";

  if (grantType !== "client_credentials") {
    return jsonResponse(
      { data: null, meta: { message: "Use grant_type=client_credentials." } },
      { status: 400, provider: "airalo", providerVersion: "v2", rateLimit },
    );
  }

  const expectedSecret =
    clientId === AIRALO_DEMO_CLIENT_ID
      ? AIRALO_DEMO_CLIENT_SECRET
      : /^tk_[a-zA-Z0-9_-]{2,64}$/.test(clientId)
        ? `${clientId}_secret`
        : null;

  if (!expectedSecret) {
    return jsonResponse(
      {
        data: null,
        meta: {
          message: `Refusing non-demo Airalo client_id. Use '${AIRALO_DEMO_CLIENT_ID}' / '${AIRALO_DEMO_CLIENT_SECRET}'.`,
        },
      },
      { status: 400, provider: "airalo", providerVersion: "v2", rateLimit },
    );
  }
  if (!timingSafeEqual(clientSecret, expectedSecret)) {
    return jsonResponse(
      { data: null, meta: { message: "Invalid client_secret." } },
      { status: 401, provider: "airalo", providerVersion: "v2", rateLimit },
    );
  }

  if (control.latencyMs > 0) await sleep(control.latencyMs);

  const accessToken = await mintSignedDemoToken("tk_al_at", {
    provider: "airalo",
    clientId,
    expMs: nowMs + TOKEN_TTL_SECONDS * 1000,
  });

  return jsonResponse(
    {
      data: {
        token_type: "Bearer",
        expires_in: TOKEN_TTL_SECONDS,
        access_token: accessToken,
      },
      meta: { message: "success" },
    },
    {
      provider: "airalo",
      providerVersion: "v2",
      sessionId: control.sessionId ?? `airalo:${clientId}`,
      rateLimit,
    },
  );
}

async function verifyBearerToken(
  headers: Headers,
  authMode: AuthMode,
  nowMs: number,
): Promise<{ ok: true; clientId: string } | { ok: false; status: 400 | 401; message: string; hint: string }> {
  if (authMode === "permissive") return { ok: true, clientId: AIRALO_DEMO_CLIENT_ID };
  const auth = headers.get("authorization")?.trim();
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) {
    return {
      ok: false,
      status: 401,
      message: "Missing OAuth2 Bearer token. Obtain one from POST /v2/token.",
      hint: "missing-bearer-token",
    };
  }
  const token = auth.replace(/^Bearer\s+/i, "");
  if (!token.startsWith("tk_al_at_")) {
    return {
      ok: false,
      status: 400,
      message: "Refusing non-demo Airalo Bearer token. Mint a demo token via POST /v2/token.",
      hint: "non-demo-token-blocked",
    };
  }
  const verified = await verifySignedDemoToken(token, "tk_al_at", "airalo", nowMs);
  if (!verified.ok) {
    return {
      ok: false,
      status: 401,
      message: "OAuth2 access token is invalid or expired.",
      hint: "token-expired",
    };
  }
  return { ok: true, clientId: verified.clientId };
}

function computeLuhnCheckDigit(digits: string): string {
  let sum = 0;
  let doubleNext = true;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (doubleNext) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    doubleNext = !doubleNext;
  }
  return String((10 - (sum % 10)) % 10);
}

function generateCandidateIccid(): string {
  // 19-digit ITU-T E.118 ICCID: 8-digit synthetic IIN prefix + 10 CSPRNG digits + Luhn check digit.
  const base18 = `89010000${cryptoRandomDigits(10)}`;
  return `${base18}${computeLuhnCheckDigit(base18)}`;
}

interface StoredAiraloIdemOrder {
  orderId: number;
  orderCode: string;
  packageId: string;
  quantity: number;
  price?: number;
  netPrice?: number;
  description?: string;
  sims: Array<Record<string, unknown>>;
  payloadHash?: string;
}

function findPackageById(packageId: string) {
  for (const country of DEMO_PACKAGES) {
    for (const pkg of country.packages) {
      if (pkg.id === packageId) return { country, pkg };
    }
  }
  return null;
}

export function createAiraloHandler(options: AiraloAdapterOptions) {
  const rateLimitPerMinute = options.rateLimitPerMinute ?? 300;
  const nowFn = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? sleepMs;

  return async function handleAiraloRequest(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const realNowMs = nowFn();
    const url = new URL(request.url);
    const path = normalizePath(url.pathname);
    const control = parseMockControlHeaders(request.headers);

    if (control.invalidScenario) {
      return invalidScenarioResponse(control.invalidScenario, {
        provider: "airalo",
        providerVersion: "v2",
      });
    }

    if (path === "/v2/token") {
      if (request.method !== "POST") {
        return jsonResponse(
          { data: null, meta: { message: "Method Not Allowed. Allowed: POST, OPTIONS." } },
          { status: 405, provider: "airalo", providerVersion: "v2", headers: { Allow: "POST, OPTIONS" } },
        );
      }
      return handleOAuthToken(request, options.sessionStore, control, rateLimitPerMinute, realNowMs, sleep);
    }

    const auth = await verifyBearerToken(request.headers, control.authMode, realNowMs);
    if (!auth.ok) {
      return jsonResponse(
        { data: null, meta: { message: auth.message } },
        {
          status: auth.status,
          provider: "airalo",
          providerVersion: "v2",
          headers: { "X-TravelKit-Auth-Hint": auth.hint },
        },
      );
    }

    const sessionId = control.sessionId ?? `airalo:${auth.clientId}`;
    const rateLimit = await options.sessionStore.checkRateLimit(sessionId, rateLimitPerMinute, realNowMs);
    const { nowMs } = await resolveVirtualNowMs(
      options.sessionStore,
      sessionId,
      realNowMs,
      control.clockOffsetSeconds,
      control.sessionId ? null : "default",
    );
    const ctx: AiraloCtx = {
      request,
      url,
      path,
      control,
      sessionId,
      rateLimit,
      nowMs,
      store: options.sessionStore,
    };

    if (rateLimit.exceeded) {
      return alError(ctx, 429, "Rate limit exceeded.", {
        headers: { "Retry-After": "15", "X-TravelKit-RateLimit-Reason": "mock-quota" },
        scenarioApplied: "mock-quota",
      });
    }

    let appliedLatencyMs = 0;
    if (control.latencyMs > 0) {
      await sleep(control.latencyMs);
      appliedLatencyMs = control.latencyMs;
    }

    if (control.scenario === "rate-limit") {
      return alError(ctx, 429, "Simulated Airalo 429 rate limit.", {
        headers: { "Retry-After": "15" },
        scenarioApplied: "rate-limit",
      });
    }
    if (control.scenario === "upstream-500") {
      return alError(ctx, 500, "Simulated Airalo 500 error.", { scenarioApplied: "upstream-500" });
    }
    if (control.scenario === "timeout") {
      const extraDelay = computeTimeoutExtraDelayMs(control, appliedLatencyMs);
      if (extraDelay > 0) await sleep(extraDelay);
      return alError(ctx, 504, "Simulated Airalo 504 timeout.", { scenarioApplied: "timeout" });
    }

    const methodNotAllowed = (allow: string) =>
      alError(ctx, 405, `HTTP ${request.method} not allowed on ${path}. Allowed: ${allow}.`, {
        headers: { Allow: allow },
      });

    // 1. GET /v2/packages
    if (path === "/v2/packages") {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const filterCountry = (url.searchParams.get("filter[country]")?.trim() || "").toUpperCase();
      const filterType = (url.searchParams.get("filter[type]")?.trim() || "").toLowerCase();

      if (filterCountry === "RL") {
        return alError(ctx, 429, "Magic country RL rate limit.", {
          headers: { "Retry-After": "15" },
          scenarioApplied: "magic:rate-limit",
        });
      }
      if (filterCountry === "ZZ" || control.scenario === "empty-result") {
        return jsonResponse({ data: [], meta: { message: "success" } }, alMeta(ctx, control.scenario ?? "magic:empty-result"));
      }

      const matched = DEMO_PACKAGES.filter((c) => {
        if (filterCountry && c.country_code !== filterCountry) return false;
        if (filterType && c.type !== filterType) return false;
        return true;
      }).map((c) => ({
        slug: c.slug,
        country_code: c.country_code,
        title: c.title,
        operators: [
          {
            title: c.operator,
            type: c.type,
            packages: c.packages.filter((p) => p.type === "sim"),
          },
        ],
      }));

      return jsonResponse({ data: matched, meta: { message: "success" } }, alMeta(ctx));
    }

    // 2. POST /v2/orders
    if (path === "/v2/orders") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readFlexibleBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return alError(ctx, parsedBody.status, parsedBody.error);

      const idemCheck = validateOptionalStorageKeyPart(request.headers.get("idempotency-key"), "Idempotency-Key");
      if (!idemCheck.ok) return alError(ctx, 400, idemCheck.error);
      const idemKey = idemCheck.value;

      const packageId = asNonEmptyString(parsedBody.data.package_id);
      if (!packageId) return alError(ctx, 400, "package_id is required and must be a non-empty string.");

      const descCheck = asOptionalString(parsedBody.data.description);
      if (!descCheck.ok) return alError(ctx, 400, "description must be a string.");

      const rawQty = parsedBody.data.quantity;
      let quantity = 1;
      if (rawQty !== undefined) {
        if (typeof rawQty === "number") {
          quantity = rawQty;
        } else if (typeof rawQty === "string") {
          const trimmed = rawQty.trim();
          if (!/^\d+$/.test(trimmed)) {
            return alError(ctx, 422, "quantity must be an integer between 1 and 10.");
          }
          quantity = Number.parseInt(trimmed, 10);
        } else {
          return alError(ctx, 400, "quantity must be an integer between 1 and 10.");
        }
      }
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) {
        return alError(ctx, 422, "quantity must be an integer between 1 and 10.");
      }

      const payloadHash = await sha256Hex(
        canonicalJsonStringify({
          package_id: packageId,
          quantity,
          description: descCheck.value ?? null,
        }),
      );

      const createAiraloOrder = async (): Promise<Response> => {
        if (idemKey) {
          const existingOrder = await ctx.store.get<StoredAiraloIdemOrder>(
            sessionId,
            `al_idem_ord:${idemKey}`,
          );
          if (existingOrder) {
            if (existingOrder.payloadHash && existingOrder.payloadHash !== payloadHash) {
              return alError(
                ctx,
                409,
                `idempotency_conflict: Idempotency-Key '${idemKey}' was already used with a different order payload.`,
              );
            }
            return jsonResponse(
              {
                data: {
                  id: existingOrder.orderId,
                  code: existingOrder.orderCode,
                  package_id: existingOrder.packageId,
                  quantity: existingOrder.quantity,
                  currency: "USD",
                  ...(existingOrder.price !== undefined ? { price: existingOrder.price } : {}),
                  ...(existingOrder.netPrice !== undefined ? { net_price: existingOrder.netPrice } : {}),
                  ...(existingOrder.description !== undefined ? { description: existingOrder.description } : {}),
                  sims: existingOrder.sims,
                },
                meta: { message: "success" },
              },
              { ...alMeta(ctx), status: 201 },
            );
          }
        }

        if (packageId === "pkg_tk_soldout" || control.scenario === "sold-out") {
          return alError(ctx, 422, "Requested eSIM package is temporarily out of stock.", {
            scenarioApplied: control.scenario ?? "magic:sold-out",
          });
        }
        if (control.scenario === "payment-failed") {
          return alError(ctx, 402, "Simulated Airalo partner credit balance declined.", {
            scenarioApplied: "payment-failed",
          });
        }

        const found = findPackageById(packageId);
        if (!found) {
          return alError(
            ctx,
            422,
            `Invalid package_id '${packageId}'. Fetch available packages from GET /v2/packages.`,
          );
        }
        if (found.pkg.type !== "sim") {
          return alError(
            ctx,
            422,
            `Invalid package_id '${packageId}': topup packages cannot be ordered via POST /v2/orders; use POST /v2/orders/topups.`,
          );
        }
        const pkg = found.pkg;
        const countryCode = found.country.country_code;
        const orderId = Number(cryptoRandomDigits(7, true));
        const orderCode = `${todayIsoUtc(new Date(nowMs)).replaceAll("-", "")}-${cryptoRandomDigits(6)}`;
        const price = Number((pkg.price * quantity).toFixed(2));
        const netPrice = Number((pkg.net_price * quantity).toFixed(2));
        const description = descCheck.value ?? "Synthetic TravelKit eSIM order";
        const sims: Array<Record<string, unknown>> = [];
        let firstIccid = "";

        for (let i = 0; i < quantity; i++) {
          const matchingId = `TK-ESIM-${cryptoRandomDigits(6)}`;
          const lpa = `LPA:1$mock.smdp.travelkit.dev$${matchingId}`;
          const expiredAt = new Date(nowMs + pkg.day * 86400 * 1000).toISOString();
          let iccid = "";
          for (let attempt = 0; attempt < 16; attempt++) {
            const candidate = generateCandidateIccid();
            const stored: StoredAiraloSim = {
              iccid: candidate,
              orderId,
              orderCode,
              packageId,
              countryCode,
              lpa,
              matchingId,
              totalMb: pkg.amount,
              remainingMb: pkg.amount,
              status: "NOT_ACTIVE",
              expiredAt,
              createdAt: new Date(nowMs).toISOString(),
            };
            const inserted = await ctx.store.setIfAbsent(
              sessionId,
              `al_sim:${candidate}`,
              stored,
              SIM_TTL_SECONDS,
            );
            if (inserted) {
              iccid = candidate;
              break;
            }
          }
          if (!iccid) {
            return alError(ctx, 500, "Unable to allocate a unique ICCID for eSIM order.");
          }
          if (i === 0) firstIccid = iccid;
          sims.push({
            iccid,
            lpa,
            matching_id: matchingId,
            qrcode: lpa,
            qrcode_url: `https://mock.travelkit.dev/airalo/v2/sims/${iccid}/instructions`,
            apn_type: "automatic",
          });
        }

        if (idemKey && firstIccid) {
          await ctx.store.set<StoredAiraloIdemOrder>(
            sessionId,
            `al_idem_ord:${idemKey}`,
            { orderId, orderCode, packageId, quantity, price, netPrice, description, sims, payloadHash },
            SIM_TTL_SECONDS,
          );
        }

        return jsonResponse(
          {
            data: {
              id: orderId,
              code: orderCode,
              package_id: packageId,
              quantity,
              currency: "USD",
              price,
              net_price: netPrice,
              description,
              sims,
            },
            meta: { message: "success" },
          },
          { ...alMeta(ctx), status: 201 },
        );
      };

      if (idemKey) {
        return withSessionLock(ctx.store, sessionId, `al_idem_lk:${idemKey}`, createAiraloOrder, {
          onContention: () =>
            alError(ctx, 409, `Order creation for Idempotency-Key '${idemKey}' is currently in progress.`),
        });
      }
      return createAiraloOrder();
    }

    // 3. POST /v2/orders/topups
    if (path === "/v2/orders/topups") {
      if (request.method !== "POST") return methodNotAllowed("POST, OPTIONS");
      const parsedBody = await readFlexibleBody<Record<string, unknown>>(
        request,
        MAX_REQUEST_BODY_BYTES,
      );
      if (!parsedBody.ok) return alError(ctx, parsedBody.status, parsedBody.error);

      const packageId = asNonEmptyString(parsedBody.data.package_id);
      const iccid = asNonEmptyString(parsedBody.data.iccid);
      const descCheck = asOptionalString(parsedBody.data.description);
      if (!descCheck.ok) return alError(ctx, 400, "description must be a string.");
      if (!packageId || !iccid) return alError(ctx, 400, "package_id and iccid are required.");
      const idCheck = validateStorageKeyPart(iccid, "iccid");
      if (!idCheck.ok) return alError(ctx, 400, idCheck.error);

      const found = findPackageById(packageId);
      if (!found) {
        return alError(ctx, 422, `Invalid package_id '${packageId}'.`);
      }
      if (found.pkg.type !== "topup") {
        return alError(
          ctx,
          422,
          `Invalid package_id '${packageId}': expected a topup package for POST /v2/orders/topups.`,
        );
      }

      return withSessionLock(
        ctx.store,
        sessionId,
        `al_sim_lk:${iccid}`,
        async () => {
          const sim = await ctx.store.get<StoredAiraloSim>(sessionId, `al_sim:${iccid}`);
          if (!sim) return alError(ctx, 404, `eSIM ICCID '${iccid}' not found in active session.`);

          const addMb = found.pkg.amount;
          const price = found.pkg.price;
          sim.totalMb += addMb;
          sim.remainingMb += addMb;
          sim.status = "ACTIVE";
          await ctx.store.set(sessionId, `al_sim:${iccid}`, sim, SIM_TTL_SECONDS);

          return jsonResponse(
            {
              data: {
                id: Number(cryptoRandomDigits(7, true)),
                code: `TOPUP-${cryptoRandomDigits(6)}`,
                iccid,
                package_id: packageId,
                currency: "USD",
                price,
                added_data_mb: addMb,
                new_total_mb: sim.totalMb,
              },
              meta: { message: "success" },
            },
            { ...alMeta(ctx), status: 201 },
          );
        },
        {
          onContention: () =>
            alError(ctx, 409, `Concurrent topup in progress for eSIM ICCID '${iccid}'. Retry shortly.`),
        },
      );
    }

    // 4. GET /v2/sims/{iccid}/instructions
    const instrMatch = /^\/v2\/sims\/([^/]+)\/instructions$/.exec(path);
    if (instrMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const iccid = safeDecodePathSegment(instrMatch[1]!);
      if (iccid === null) return alError(ctx, 400, "Malformed URL-encoded ICCID.");
      const idCheck = validateStorageKeyPart(iccid, "iccid");
      if (!idCheck.ok) return alError(ctx, 400, idCheck.error);

      const sim = await ctx.store.get<StoredAiraloSim>(sessionId, `al_sim:${iccid}`);
      if (!sim) return alError(ctx, 404, `eSIM ICCID '${iccid}' not found.`);

      return jsonResponse(
        {
          data: {
            instructions: {
              language: "EN",
              ios: [
                {
                  model: "iOS 17+",
                  installation_via_qr_code: {
                    steps: {
                      1: "Go to Settings > Cellular > Add eSIM > Use QR Code.",
                      2: `Scan synthetic LPA payload (${sim.lpa}) — demo only.`,
                    },
                    qr_code_data: sim.lpa,
                  },
                  installation_manual: {
                    smdp_address: "mock.smdp.travelkit.dev",
                    activation_code: sim.matchingId,
                  },
                },
              ],
              android: [
                {
                  model: "Android 14+",
                  installation_via_qr_code: {
                    steps: {
                      1: "Open Settings > Network & Internet > SIMs > Download a SIM.",
                      2: `Scan synthetic LPA payload (${sim.lpa}) — demo only.`,
                    },
                    qr_code_data: sim.lpa,
                  },
                },
              ],
            },
          },
          meta: { message: "success" },
        },
        alMeta(ctx),
      );
    }

    // 5. GET /v2/sims/{iccid}/usage
    const usageMatch = /^\/v2\/sims\/([^/]+)\/usage$/.exec(path);
    if (usageMatch) {
      if (request.method !== "GET") return methodNotAllowed("GET, OPTIONS");
      const iccid = safeDecodePathSegment(usageMatch[1]!);
      if (iccid === null) return alError(ctx, 400, "Malformed URL-encoded ICCID.");
      const idCheck = validateStorageKeyPart(iccid, "iccid");
      if (!idCheck.ok) return alError(ctx, 400, idCheck.error);

      const sim = await ctx.store.get<StoredAiraloSim>(sessionId, `al_sim:${iccid}`);
      if (!sim) return alError(ctx, 404, `eSIM ICCID '${iccid}' not found.`);

      return jsonResponse(
        {
          data: {
            remaining: sim.remainingMb,
            total: sim.totalMb,
            expired_at: sim.expiredAt,
            is_unlimited: false,
            status: sim.status,
            remaining_voice: 0,
            remaining_text: 0,
            total_voice: 0,
            total_text: 0,
          },
          meta: { message: "success" },
        },
        alMeta(ctx),
      );
    }

    return alError(ctx, 404, `Unsupported Airalo Partner API v2 endpoint: ${request.method} ${path}.`);
  };
}
