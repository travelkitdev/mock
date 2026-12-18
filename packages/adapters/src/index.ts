import {
  InMemorySessionStore,
  StorageValueTooLargeError,
  buildPreflightResponse,
  jsonResponse,
  redactLogText,
  type SessionStore,
} from "@travelkit/mock-core";
import {
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  AIRWALLEX_DEMO_TEST_CVV,
  AIRWALLEX_DEMO_TEST_PANS,
  createAirwallexHandler,
} from "./airwallex/index.js";
import {
  APALEO_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_SECRET,
  createApaleoHandler,
} from "./apaleo/index.js";
import {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  createAvisBudgetHandler,
} from "./avis-budget/index.js";
import {
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  createBookingComHandler,
} from "./booking-com/index.js";
import { DUFFEL_DEMO_TOKEN, createDuffelHandler } from "./duffel/index.js";
import {
  DEMO_API_KEY as EXPEDIA_DEMO_API_KEY,
  DEMO_SHARED_SECRET as EXPEDIA_DEMO_SHARED_SECRET,
  createEanAuthHeader,
  createExpediaRapidHandler,
} from "./expedia-rapid/index.js";
import { GYG_DEMO_TOKEN, createGetYourGuideHandler } from "./getyourguide/index.js";
import {
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  createHotelbedsHandler,
  createHotelbedsSignature,
} from "./hotelbeds/index.js";
import {
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  createRailEuropeHandler,
} from "./rail-europe/index.js";
import {
  WEBHOOK_EVENT_SPECS,
  WEBHOOK_PROVIDERS,
  generateSignedWebhookEvent,
  getSupportedWebhookEventTypes,
  handleWebhookEndpoint,
  isSupportedWebhookEventType,
  isWebhookProvider,
  verifyWebhookSignature,
  type WebhookProvider,
  type WebhookProviderId,
} from "./webhooks/index.js";

export * as airwallex from "./airwallex/index.js";
export * as apaleo from "./apaleo/index.js";
export * as avisBudget from "./avis-budget/index.js";
export * as bookingCom from "./booking-com/index.js";
export * as duffel from "./duffel/index.js";
export * as expediaRapid from "./expedia-rapid/index.js";
export * as getyourguide from "./getyourguide/index.js";
export * as hotelbeds from "./hotelbeds/index.js";
export * as railEurope from "./rail-europe/index.js";
export * as webhooks from "./webhooks/index.js";

export {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  AIRWALLEX_DEMO_TEST_CVV,
  AIRWALLEX_DEMO_TEST_PANS,
  APALEO_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_SECRET,
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  DUFFEL_DEMO_TOKEN,
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  GYG_DEMO_TOKEN,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  WEBHOOK_EVENT_SPECS,
  WEBHOOK_PROVIDERS,
  createAirwallexHandler,
  createApaleoHandler,
  createAvisBudgetHandler,
  createBookingComHandler,
  createDuffelHandler,
  createEanAuthHeader,
  createExpediaRapidHandler,
  createGetYourGuideHandler,
  createHotelbedsHandler,
  createHotelbedsSignature,
  createRailEuropeHandler,
  generateSignedWebhookEvent,
  getSupportedWebhookEventTypes,
  isSupportedWebhookEventType,
  isWebhookProvider,
  verifyWebhookSignature,
};

export type { WebhookProvider, WebhookProviderId };

export type MockProviderId =
  | "expedia-rapid"
  | "duffel"
  | "hotelbeds"
  | "booking-com"
  | "getyourguide"
  | "apaleo"
  | "airwallex"
  | "rail-europe"
  | "avis-budget";

export const ALL_PROVIDER_IDS: readonly MockProviderId[] = [
  "expedia-rapid",
  "duffel",
  "hotelbeds",
  "booking-com",
  "getyourguide",
  "apaleo",
  "airwallex",
  "rail-europe",
  "avis-budget",
];

export function buildProviderCatalogIndex(baseOrigin = "https://mock.travelkit.dev") {
  const cleanOrigin = baseOrigin.replace(/\/+$/, "");
  return {
    service: "TravelKit Mock Platform",
    domain: "mock.travelkit.dev",
    docs: "https://travelkit.dev/mock",
    webhooks: {
      events: `${cleanOrigin}/_webhooks/events`,
      preview: `${cleanOrigin}/_webhooks/preview`,
    },
    notice:
      "All responses are synthetic mock data for travel API integration and CI/CD testing. Never send real provider credentials.",
    disclaimer:
      "Independent, unofficial contract-shaped developer sandboxes built by TravelKit (Bobin Technology) — not affiliated with, sponsored by, or endorsed by Expedia Group, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, or Avis Budget Group.",
    providers: [
      {
        id: "expedia-rapid",
        name: "Expedia Group Rapid API",
        vertical: "lodging",
        tier: "contract-shaped",
        providerVersion: "v3",
        baseUrl: `${cleanOrigin}/expedia-rapid`,
      },
      {
        id: "duffel",
        name: "Duffel Air API",
        vertical: "flights",
        tier: "contract-shaped",
        providerVersion: "v2",
        baseUrl: `${cleanOrigin}/duffel`,
      },
      {
        id: "hotelbeds",
        name: "Hotelbeds Hotel API",
        vertical: "bedbank",
        tier: "contract-shaped",
        providerVersion: "1.0",
        baseUrl: `${cleanOrigin}/hotelbeds`,
      },
      {
        id: "booking-com",
        name: "Booking.com Demand API",
        vertical: "lodging-demand",
        tier: "contract-shaped",
        providerVersion: "v3.1",
        baseUrl: `${cleanOrigin}/booking-com`,
      },
      {
        id: "getyourguide",
        name: "GetYourGuide Partner API",
        vertical: "activities",
        tier: "contract-shaped",
        providerVersion: "v1",
        baseUrl: `${cleanOrigin}/getyourguide`,
      },
      {
        id: "apaleo",
        name: "Apaleo PMS API",
        vertical: "pms",
        tier: "contract-shaped",
        providerVersion: "v1",
        baseUrl: `${cleanOrigin}/apaleo`,
      },
      {
        id: "airwallex",
        name: "Airwallex Issuing API",
        vertical: "payments-vcc",
        tier: "contract-shaped",
        providerVersion: "v1",
        baseUrl: `${cleanOrigin}/airwallex`,
      },
      {
        id: "rail-europe",
        name: "Rail Europe ERA API",
        vertical: "rail",
        tier: "contract-shaped",
        providerVersion: "era-v1",
        baseUrl: `${cleanOrigin}/rail-europe`,
      },
      {
        id: "avis-budget",
        name: "Avis Budget Group Cars API",
        vertical: "car-rental",
        tier: "contract-shaped",
        providerVersion: "v2",
        baseUrl: `${cleanOrigin}/avis-budget`,
      },
    ],
  };
}

const API_PAGE_SLUGS: Record<MockProviderId, string> = {
  "expedia-rapid": "expedia-group-rapid-api",
  duffel: "duffel-api",
  hotelbeds: "hotelbeds-api-suite",
  "booking-com": "booking-com-demand-api",
  getyourguide: "getyourguide-partner-api",
  apaleo: "apaleo-pms-api",
  airwallex: "airwallex-api",
  "rail-europe": "rail-europe-era-api",
  "avis-budget": "avis-budget-api",
};

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function prefersHtml(request: Request): boolean {
  const accept = (request.headers.get("Accept") ?? "").toLowerCase();
  if (!accept.includes("text/html")) return false;
  const htmlIdx = accept.indexOf("text/html");
  const jsonIdx = accept.indexOf("application/json");
  return jsonIdx === -1 || htmlIdx < jsonIdx;
}

function renderMockRobotsTxt(origin: string): string {
  return `User-agent: *\nAllow: /\n\n# Machine-readable discovery\n# ${origin}/llms.txt\n# ${origin}/index.json\n`;
}

function renderMockLlmsTxt(origin: string): string {
  const idx = buildProviderCatalogIndex(origin);
  const lines = [
    "# TravelKit Mock Platform (mock.travelkit.dev)",
    "",
    `> Independent, contract-shaped stateful travel API sandboxes for ${idx.providers.length} travel providers at ${origin}, maintained by TravelKit (https://travelkit.dev/mock). Build and CI-test with strict auth signing, deterministic failure scenarios and HMAC-SHA256 webhooks before certifying against live provider environments.`,
    "",
    "> **Disclaimer:** Unofficial synthetic developer simulations — not affiliated with, sponsored by, or endorsed by Expedia Group, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, or Avis Budget Group. Never send real provider credentials.",
    "",
    "## Contract-Shaped Provider Sandboxes",
    "",
    ...idx.providers.map(
      (p) =>
        `- [${p.name} (${p.providerVersion})](${p.baseUrl}): ${p.vertical} sandbox — API reference at https://travelkit.dev/apis/${API_PAGE_SLUGS[p.id as MockProviderId]}`,
    ),
    "",
    "## Webhooks, Docs & CLI",
    "",
    `- [Interactive Mock Hub & Docs](https://travelkit.dev/mock): Browser playgrounds, magic fixtures and control headers`,
    `- [JSON Discovery Index](${origin}/index.json): Machine-readable provider list and base URLs`,
    `- [Webhook Events Catalog](${idx.webhooks.events}): Signed webhook event templates`,
    `- [Local Offline CLI (@travelkit/mock-cli)](https://github.com/travelkitdev/mock): Run all ${idx.providers.length} sandboxes locally with \`npx @travelkit/mock-cli --port 4010\``,
  ];
  return `${lines.join("\n")}\n`;
}

function renderMockLandingHtml(origin: string): string {
  const canonicalOrigin = "https://mock.travelkit.dev";
  const idx = buildProviderCatalogIndex(origin);
  const pageTitle = "TravelKit Mock Platform — 9 Contract-Shaped Stateful Travel API Sandboxes";
  const pageDesc =
    "Unofficial, independent stateful travel API sandboxes (not affiliated with listed providers) for Expedia Rapid, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe and Avis Budget — strict auth, failure scenarios and signed webhooks.";
  const jsonLd = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebAPI",
    name: "TravelKit Mock Platform",
    description: pageDesc,
    url: canonicalOrigin,
    documentation: "https://travelkit.dev/mock",
    termsOfService: "https://travelkit.dev/terms",
    provider: {
      "@type": "Organization",
      name: "TravelKit",
      url: "https://travelkit.dev",
      sameAs: ["https://github.com/travelkitdev"],
    },
  }).replace(/</g, "\\u003c");

  const cards = idx.providers
    .map((p) => {
      const apiSlug = API_PAGE_SLUGS[p.id as MockProviderId];
      return `<article class="card">
        <div class="card-head">
          <h2>${escapeHtml(p.name)}</h2>
          <span class="badge">${escapeHtml(p.vertical)} · ${escapeHtml(p.providerVersion)}</span>
        </div>
        <p class="url-line">Base URL: <code>${escapeHtml(p.baseUrl)}</code></p>
        <p class="card-links"><a href="https://travelkit.dev/apis/${escapeHtml(apiSlug)}">API reference &amp; playground →</a></p>
      </article>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${pageTitle}</title>
  <meta name="description" content="${pageDesc}" />
  <link rel="canonical" href="${canonicalOrigin}" />
  <link rel="alternate" type="text/plain" href="${canonicalOrigin}/llms.txt" title="llms.txt" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="TravelKit" />
  <meta property="og:title" content="${pageTitle}" />
  <meta property="og:description" content="${pageDesc}" />
  <meta property="og:url" content="${canonicalOrigin}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${pageTitle}" />
  <meta name="twitter:description" content="${pageDesc}" />
  <script type="application/ld+json">${jsonLd}</script>
  <style>
    :root { color-scheme: light dark; --bg:#fff; --fg:#0f172a; --muted:#475569; --card:#f8fafc; --border:#e2e8f0; --accent:#0f766e; --code:#f1f5f9; }
    @media (prefers-color-scheme: dark) {
      :root { --bg:#0b1120; --fg:#f1f5f9; --muted:#94a3b8; --card:#111827; --border:#1f2937; --accent:#2dd4bf; --code:#0f172a; }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.55; }
    main { max-width: 980px; margin: 0 auto; padding: 2.5rem 1.25rem 4rem; }
    .eyebrow { font-family: ui-monospace, SFMono-Regular, monospace; font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--accent); margin: 0 0 .5rem; }
    h1 { font-size: clamp(1.75rem, 3vw, 2.35rem); margin: 0 0 .75rem; line-height: 1.2; }
    .lead { color: var(--muted); max-width: 68ch; margin: 0 0 1.25rem; }
    .links { display: flex; flex-wrap: wrap; gap: .75rem; font-size: .9rem; }
    .links a, .card-links a, footer a { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); margin: 1.5rem 0 2.5rem; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 1.1rem; display: flex; flex-direction: column; gap: .5rem; }
    .card-head { display: flex; justify-content: space-between; align-items: baseline; gap: .5rem; flex-wrap: wrap; }
    .card h2 { margin: 0; font-size: 1rem; }
    .badge { font-family: ui-monospace, SFMono-Regular, monospace; font-size: .72rem; color: var(--muted); }
    .url-line { font-size: .8rem; color: var(--muted); word-break: break-all; margin: 0; }
    .card-links { margin: .25rem 0 0; font-size: .85rem; }
    pre { background: var(--code); border: 1px solid var(--border); border-radius: 8px; padding: 1rem; overflow-x: auto; font-size: .82rem; font-family: ui-monospace, SFMono-Regular, monospace; }
    code { font-family: ui-monospace, SFMono-Regular, monospace; }
    footer { margin-top: 3rem; padding-top: 1.25rem; border-top: 1px solid var(--border); font-size: .82rem; color: var(--muted); display: flex; justify-content: space-between; flex-wrap: wrap; gap: .5rem; }
  </style>
</head>
<body>
  <main>
    <header>
      <p class="eyebrow">TravelKit.dev · Contract-Shaped Stateful Sandboxes · Zero Partner Keys</p>
      <h1>TravelKit Mock Platform</h1>
      <p class="lead">Nine independent, contract-shaped travel API sandboxes with cryptographic auth validation, HATEOAS token chains, deterministic failure fixtures and signed webhooks. Build and CI-test locally or against <code>mock.travelkit.dev</code> before certifying with live providers.</p>
      <p class="lead" style="font-size:.82rem"><strong>Independent developer sandboxes:</strong> Built independently by TravelKit (Bobin Technology) from publicly accessible documentation and general travel API specifications; not affiliated with, sponsored by, or endorsed by any listed travel provider.</p>
      <div class="links">
        <a href="https://travelkit.dev/mock">Interactive Playgrounds &amp; Docs</a>
        <a href="https://travelkit.dev/apis">Browse Travel APIs</a>
        <a href="https://github.com/travelkitdev/mock">GitHub (MIT)</a>
        <a href="/index.json">JSON Discovery Index</a>
        <a href="/llms.txt">llms.txt</a>
      </div>
    </header>
    <section aria-label="Active Sandboxes">
      <h2>Active Provider Sandboxes (${idx.providers.length})</h2>
      <div class="grid">${cards}</div>
    </section>
    <section>
      <h2>Run All ${idx.providers.length} Sandboxes Offline</h2>
      <pre><code>npx @travelkit/mock-cli --port 4010</code></pre>
    </section>
    <footer>
      <span>Synthetic mock data only — never send real provider credentials. Powered by <a href="https://bobin.tech">bobin.tech</a>.</span>
      <span><a href="/health">/health</a> · <a href="/_webhooks/events">/_webhooks/events</a> · <a href="https://travelkit.dev">travelkit.dev</a></span>
    </footer>
  </main>
</body>
</html>`;
}

function headAware(response: Response, isHead: boolean): Response {
  if (!isHead) return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

export function createUnifiedMockHandler(options?: {
  sessionStore?: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  baseOrigin?: string;
}) {
  const sessionStore = options?.sessionStore ?? new InMemorySessionStore();
  const common = {
    sessionStore,
    rateLimitPerMinute: options?.rateLimitPerMinute,
    now: options?.now,
  };

  const expedia = createExpediaRapidHandler({ ...common, baseOrigin: options?.baseOrigin });
  const duffel = createDuffelHandler(common);
  const hotelbeds = createHotelbedsHandler(common);
  const bookingCom = createBookingComHandler(common);
  const gyg = createGetYourGuideHandler(common);
  const apaleo = createApaleoHandler(common);
  const airwallex = createAirwallexHandler(common);
  const railEurope = createRailEuropeHandler(common);
  const avisBudget = createAvisBudgetHandler(common);

  async function dispatchUnified(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    const origin = options?.baseOrigin ?? url.origin;
    const isReadMethod = request.method === "GET" || request.method === "HEAD";
    const isHead = request.method === "HEAD";

    if (isReadMethod && pathname === "/robots.txt") {
      return new Response(isHead ? null : renderMockRobotsTxt(origin), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (isReadMethod && pathname === "/llms.txt") {
      return new Response(isHead ? null : renderMockLlmsTxt(origin), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (isReadMethod && pathname === "/index.json") {
      return headAware(jsonResponse(buildProviderCatalogIndex(origin)), isHead);
    }

    if (isReadMethod && pathname === "/") {
      if (prefersHtml(request)) {
        return new Response(isHead ? null : renderMockLandingHtml(origin), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "X-Content-Type-Options": "nosniff",
            Link: '<https://mock.travelkit.dev/llms.txt>; rel="alternate"; type="text/plain"',
            Vary: "Accept",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      return headAware(
        jsonResponse(buildProviderCatalogIndex(origin), { headers: { Vary: "Accept" } }),
        isHead,
      );
    }

    if (isReadMethod && pathname === "/health") {
      return headAware(
        jsonResponse({
          status: "ok",
          service: "travelkit-mock-api",
          providers: ALL_PROVIDER_IDS,
          webhooks: true,
          timestamp: new Date(options?.now?.() ?? Date.now()).toISOString(),
        }),
        isHead,
      );
    }

    if (pathname.startsWith("/_webhooks/")) {
      return handleWebhookEndpoint(request, options?.now?.() ?? Date.now(), {
        sessionStore,
        rateLimitPerMinute: options?.rateLimitPerMinute ?? 300,
      });
    }

    if (
      pathname === "/expedia-rapid" ||
      pathname.startsWith("/expedia-rapid/") ||
      pathname === "/v3/regions" ||
      pathname.startsWith("/v3/regions/") ||
      pathname.startsWith("/v3/properties/") ||
      pathname === "/v3/itineraries" ||
      pathname.startsWith("/v3/itineraries/")
    ) {
      return expedia(request);
    }

    if (pathname === "/duffel" || pathname.startsWith("/duffel/") || pathname.startsWith("/air/")) {
      return duffel(request);
    }

    if (
      pathname === "/hotelbeds" ||
      pathname.startsWith("/hotelbeds/") ||
      pathname.startsWith("/hotel-api/")
    ) {
      return hotelbeds(request);
    }

    if (
      pathname === "/booking-com" ||
      pathname.startsWith("/booking-com/") ||
      pathname.startsWith("/3.1/") ||
      pathname.startsWith("/demand/v3.1/")
    ) {
      return bookingCom(request);
    }

    if (
      pathname === "/getyourguide" ||
      pathname.startsWith("/getyourguide/") ||
      pathname.startsWith("/1/tours") ||
      pathname.startsWith("/1/carts") ||
      pathname.startsWith("/1/bookings")
    ) {
      return gyg(request);
    }

    if (
      pathname === "/apaleo" ||
      pathname.startsWith("/apaleo/") ||
      pathname === "/connect/token" ||
      pathname.startsWith("/booking/v1/") ||
      pathname.startsWith("/finance/v1/")
    ) {
      return apaleo(request);
    }

    if (
      pathname === "/airwallex" ||
      pathname.startsWith("/airwallex/") ||
      pathname.startsWith("/api/v1/authentication/") ||
      pathname.startsWith("/api/v1/issuing/") ||
      pathname.startsWith("/api/v1/simulation/")
    ) {
      return airwallex(request);
    }

    if (
      pathname === "/rail-europe" ||
      pathname.startsWith("/rail-europe/") ||
      pathname === "/oauth20/token" ||
      pathname === "/oauth2/token" ||
      pathname.startsWith("/offers/point-to-point/") ||
      pathname === "/bookings" ||
      pathname.startsWith("/bookings/")
    ) {
      return railEurope(request);
    }

    if (
      pathname === "/avis-budget" ||
      pathname.startsWith("/avis-budget/") ||
      pathname === "/oauth/token/v2" ||
      pathname.startsWith("/cars/")
    ) {
      return avisBudget(request);
    }

    return jsonResponse(
      {
        type: "not_found",
        message: `No mock provider mounted at '${pathname}'. See GET / for active providers.`,
        providers: ALL_PROVIDER_IDS.map((p) => `/${p}`),
      },
      { status: 404 },
    );
  }

  return async function handleUnifiedMockRequest(request: Request): Promise<Response> {
    try {
      return await dispatchUnified(request);
    } catch (err) {
      if (err instanceof StorageValueTooLargeError) {
        return jsonResponse(
          {
            type: "payload_too_large",
            message: err.message,
          },
          { status: 413 },
        );
      }
      let pathname = "/";
      try {
        pathname = new URL(request.url).pathname;
      } catch {
        pathname = "<invalid-url>";
      }
      const errorName = err instanceof Error ? err.name : typeof err;
      const rawMessage = err instanceof Error ? err.message : String(err);
      console.error(
        JSON.stringify({
          event: "mock_unhandled_error",
          source: "adapter",
          method: request.method,
          pathname: redactLogText(pathname, 200),
          errorName,
          errorMessage: redactLogText(rawMessage, 250),
        }),
      );
      return jsonResponse(
        {
          type: "internal_error",
          message: "Unexpected error while handling mock request.",
        },
        { status: 500 },
      );
    }
  };
}

export function createMockFetch(
  provider: MockProviderId,
  options?: { sessionStore?: SessionStore; rateLimitPerMinute?: number; now?: () => number },
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const sessionStore = options?.sessionStore ?? new InMemorySessionStore();
  const baseOpts = {
    sessionStore,
    rateLimitPerMinute: options?.rateLimitPerMinute,
    now: options?.now,
  };

  const map: Record<MockProviderId, (req: Request) => Promise<Response>> = {
    "expedia-rapid": createExpediaRapidHandler(baseOpts),
    duffel: createDuffelHandler(baseOpts),
    hotelbeds: createHotelbedsHandler(baseOpts),
    "booking-com": createBookingComHandler(baseOpts),
    getyourguide: createGetYourGuideHandler(baseOpts),
    apaleo: createApaleoHandler(baseOpts),
    airwallex: createAirwallexHandler(baseOpts),
    "rail-europe": createRailEuropeHandler(baseOpts),
    "avis-budget": createAvisBudgetHandler(baseOpts),
  };

  const handler = map[provider];
  return (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    return handler(req);
  };
}
