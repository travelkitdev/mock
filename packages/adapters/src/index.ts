import {
  InMemorySessionStore,
  StorageValueTooLargeError,
  buildPreflightResponse,
  jsonResponse,
  redactLogText,
  type SessionStore,
} from "@travelkit/mock-core";
import {
  AIRALO_DEMO_CLIENT_ID,
  AIRALO_DEMO_CLIENT_SECRET,
  createAiraloHandler,
} from "./airalo/index.js";
import {
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  AIRWALLEX_DEMO_TEST_CVV,
  AIRWALLEX_DEMO_TEST_PANS,
  createAirwallexHandler,
} from "./airwallex/index.js";
import {
  AMADEUS_DEMO_CLIENT_ID,
  AMADEUS_DEMO_CLIENT_SECRET,
  createAmadeusSelfServiceHandler,
} from "./amadeus-self-service/index.js";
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
import {
  ALL_PROVIDER_IDS,
  API_PAGE_SLUGS,
  CONTROL_HEADERS,
  CONTROL_HEADER_DOCS,
  PROVIDER_DISCOVERY_SPECS,
  buildOpenApiDocument,
  buildProviderCatalogIndex,
  buildProviderEndpointsDoc,
  getProviderDiscoverySpec,
  isMockProviderId,
  type MockProviderId,
  type ProviderDiscoverySpec,
  type ProviderEndpointSpec,
} from "./discovery.js";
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
import { FAVICON_SVG, getFaviconIcoBytes } from "./favicon.generated.js";
import { getOgImagePngBytes } from "./og-image.generated.js";
import { OCTO_DEMO_TOKEN, createOctoHandler } from "./octo/index.js";
import {
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  createRailEuropeHandler,
} from "./rail-europe/index.js";
import {
  RATEHAWK_DEMO_API_KEY,
  RATEHAWK_DEMO_KEY_ID,
  createRateHawkHandler,
} from "./ratehawk/index.js";
import {
  WEBHOOK_EVENT_SPECS,
  WEBHOOK_PROVIDERS,
  clearSessionWebhookEvents,
  generateSignedWebhookEvent,
  getSessionWebhookEvents,
  getSupportedWebhookEventTypes,
  handleWebhookEndpoint,
  isSupportedWebhookEventType,
  isWebhookProvider,
  recordSessionWebhookEvent,
  verifyWebhookSignature,
  type RecordedWebhookEvent,
  type WebhookProvider,
  type WebhookProviderId,
} from "./webhooks/index.js";
import { flushSessionExpirations, handleControlEndpoint } from "./control.js";

export * as airalo from "./airalo/index.js";
export * as airwallex from "./airwallex/index.js";
export * as amadeusSelfService from "./amadeus-self-service/index.js";
export * as apaleo from "./apaleo/index.js";
export * as avisBudget from "./avis-budget/index.js";
export * as bookingCom from "./booking-com/index.js";
export * as duffel from "./duffel/index.js";
export * as expediaRapid from "./expedia-rapid/index.js";
export * as getyourguide from "./getyourguide/index.js";
export * as hotelbeds from "./hotelbeds/index.js";
export * as octo from "./octo/index.js";
export * as railEurope from "./rail-europe/index.js";
export * as ratehawk from "./ratehawk/index.js";
export * as webhooks from "./webhooks/index.js";

export {
  ABG_DEMO_CLIENT_ID,
  ABG_DEMO_CLIENT_SECRET,
  AIRALO_DEMO_CLIENT_ID,
  AIRALO_DEMO_CLIENT_SECRET,
  AIRWALLEX_DEMO_API_KEY,
  AIRWALLEX_DEMO_CLIENT_ID,
  AIRWALLEX_DEMO_TEST_CVV,
  AIRWALLEX_DEMO_TEST_PANS,
  ALL_PROVIDER_IDS,
  AMADEUS_DEMO_CLIENT_ID,
  AMADEUS_DEMO_CLIENT_SECRET,
  APALEO_DEMO_CLIENT_ID,
  APALEO_DEMO_CLIENT_SECRET,
  API_PAGE_SLUGS,
  BOOKING_DEMO_AFFILIATE_ID,
  BOOKING_DEMO_TOKEN,
  CONTROL_HEADERS,
  CONTROL_HEADER_DOCS,
  DUFFEL_DEMO_TOKEN,
  ERA_DEMO_CLIENT_ID,
  ERA_DEMO_CLIENT_SECRET,
  ERA_DEMO_POS,
  EXPEDIA_DEMO_API_KEY,
  EXPEDIA_DEMO_SHARED_SECRET,
  GYG_DEMO_TOKEN,
  HOTELBEDS_DEMO_API_KEY,
  HOTELBEDS_DEMO_SECRET,
  OCTO_DEMO_TOKEN,
  PROVIDER_DISCOVERY_SPECS,
  RATEHAWK_DEMO_API_KEY,
  RATEHAWK_DEMO_KEY_ID,
  WEBHOOK_EVENT_SPECS,
  WEBHOOK_PROVIDERS,
  buildOpenApiDocument,
  buildProviderCatalogIndex,
  buildProviderEndpointsDoc,
  clearSessionWebhookEvents,
  createAiraloHandler,
  createAirwallexHandler,
  createAmadeusSelfServiceHandler,
  createApaleoHandler,
  createAvisBudgetHandler,
  createBookingComHandler,
  createDuffelHandler,
  createEanAuthHeader,
  createExpediaRapidHandler,
  createGetYourGuideHandler,
  createHotelbedsHandler,
  createHotelbedsSignature,
  createOctoHandler,
  createRailEuropeHandler,
  createRateHawkHandler,
  flushSessionExpirations,
  generateSignedWebhookEvent,
  getProviderDiscoverySpec,
  getSessionWebhookEvents,
  getSupportedWebhookEventTypes,
  handleControlEndpoint,
  isMockProviderId,
  isSupportedWebhookEventType,
  isWebhookProvider,
  recordSessionWebhookEvent,
  verifyWebhookSignature,
};

export type {
  MockProviderId,
  ProviderDiscoverySpec,
  ProviderEndpointSpec,
  RecordedWebhookEvent,
  WebhookProvider,
  WebhookProviderId,
};

// Official 271-byte TravelKit SVG logo mark (docs/brand/logo-icon.svg)
const TRAVELKIT_LOGO_SVG_RAW =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64" fill="none"><rect width="64" height="64" rx="14" fill="#0f766e" /><path d="M15 20h34v6H35v22h-6V26H15v-6z" fill="#ffffff" /><circle cx="46" cy="43" r="5" fill="#5eead4" /></svg>';
const TRAVELKIT_LOGO_DATA_URI = `data:image/svg+xml,${encodeURIComponent(TRAVELKIT_LOGO_SVG_RAW)}`;
const TRAVELKIT_INLINE_LOGO_MARK =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="28" height="28" fill="none" aria-hidden="true" class="brand-mark"><rect width="64" height="64" rx="14" fill="#0f766e" /><path d="M15 20h34v6H35v22h-6V26H15v-6z" fill="#ffffff" /><circle cx="46" cy="43" r="5" fill="#5eead4" /></svg>';

const OG_IMAGE_URL = "https://mock.travelkit.dev/og.png";
const OG_IMAGE_ALT =
  "TravelKit Mock Platform — 13 contract-shaped stateful travel API sandboxes on mock.travelkit.dev";

const COPY_CLIENT_JS = `(function () {
  "use strict";

  var timers = new WeakMap();

  function fallbackCopy(text) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.left = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    var active = document.activeElement;
    try {
      ta.focus();
      ta.select();
      ta.setSelectionRange(0, text.length);
      return Boolean(document.execCommand && document.execCommand("copy"));
    } catch (_err) {
      return false;
    } finally {
      document.body.removeChild(ta);
      if (active && typeof active.focus === "function") {
        active.focus();
      }
    }
  }

  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return fallbackCopy(text);
        }
      );
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function readCopySource(btn) {
    if (btn.hasAttribute("data-copy")) {
      return btn.getAttribute("data-copy") || "";
    }
    if (btn.hasAttribute("data-copy-code")) {
      var wrap = btn.closest(".code-wrap");
      var code = wrap ? wrap.querySelector("pre code") : null;
      return code ? code.textContent || "" : "";
    }
    return "";
  }

  function announce(message) {
    var live = document.getElementById("copy-status");
    if (!live) return;
    live.textContent = "";
    window.setTimeout(function () {
      live.textContent = message;
    }, 10);
  }

  function markCopied(btn) {
    if (!btn.dataset.copyOriginal) {
      btn.dataset.copyOriginal = btn.textContent || "Copy";
    }
    var prev = timers.get(btn);
    if (prev) window.clearTimeout(prev);
    btn.textContent = "Copied \\u2713";
    btn.classList.add("is-copied");
    var label = btn.getAttribute("aria-label") || "Value";
    announce(label + " copied to clipboard.");
    var id = window.setTimeout(function () {
      btn.textContent = btn.dataset.copyOriginal || "Copy";
      btn.classList.remove("is-copied");
      timers.delete(btn);
    }, 1800);
    timers.set(btn, id);
  }

  function bindButtons() {
    var buttons = document.querySelectorAll("[data-copy], [data-copy-code]");
    for (var i = 0; i < buttons.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var text = readCopySource(btn);
          if (!text) return;
          copyText(text).then(function (ok) {
            if (ok) markCopied(btn);
          });
        });
      })(buttons[i]);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindButtons, { once: true });
  } else {
    bindButtons();
  }
})();
`;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface ParsedMediaRange {
  readonly type: string;
  readonly q: number;
  readonly order: number;
}

function parseAcceptHeader(acceptHeader: string): ParsedMediaRange[] {
  const ranges: ParsedMediaRange[] = [];
  const entries = acceptHeader.split(",");
  for (let i = 0; i < entries.length; i++) {
    const raw = entries[i]!.trim();
    if (!raw) continue;
    const segments = raw.split(";");
    const type = segments[0]!.trim().toLowerCase();
    if (!type || !type.includes("/")) continue;

    let q = 1.0;
    let validQ = true;
    for (let j = 1; j < segments.length; j++) {
      const param = segments[j]!.trim();
      const eq = param.indexOf("=");
      if (eq <= 0) continue;
      const key = param.slice(0, eq).trim().toLowerCase();
      if (key === "q") {
        const val = param.slice(eq + 1).trim();
        if (!/^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/.test(val)) {
          validQ = false;
        } else {
          q = Number.parseFloat(val);
        }
        break;
      }
    }
    if (!validQ) continue;
    ranges.push({ type, q, order: i });
  }
  return ranges;
}

const SOCIAL_PREVIEW_BOT_RE =
  /\b(?:linkedinbot|slackbot|slack-imgproxy|twitterbot|facebookexternalhit|facebot|discordbot|whatsapp|telegrambot|embedly|iframely|pinterestbot|skypeuripreview|vkshare|redditbot|bluesky|mastodon|applebot|teamsbot|mattermost|opengraph|meta-externalagent)\b/i;

function isSocialPreviewBot(request: Request): boolean {
  const ua = request.headers.get("User-Agent") ?? "";
  return SOCIAL_PREVIEW_BOT_RE.test(ua);
}

// RFC 9110 content negotiation helper for GET /.
// Returns true when the client explicitly prefers text/html over application/json, OR when a
// known social/link-preview unfurler bot (LinkedInBot, Slackbot, Twitterbot, Discordbot, etc.)
// omits Accept or sends a wildcard */* without explicitly requesting application/json.
// Programmatic API clients sending */*, application/json, or omitting Accept receive JSON.
export function prefersHtml(request: Request): boolean {
  const accept = request.headers.get("Accept")?.trim() ?? "";
  if (!accept) return isSocialPreviewBot(request);
  const ranges = parseAcceptHeader(accept);
  if (ranges.length === 0) return isSocialPreviewBot(request);

  let htmlBest: { q: number; order: number } | null = null;
  let jsonBest: { q: number; specificity: number; order: number } | null = null;

  for (const r of ranges) {
    if (r.type === "text/html") {
      if (!htmlBest || r.q > htmlBest.q) {
        htmlBest = { q: r.q, order: r.order };
      }
    }

    let specificity = 0;
    if (r.type === "application/json") specificity = 3;
    else if (r.type === "application/*") specificity = 2;
    else if (r.type === "*/*") specificity = 1;

    if (specificity > 0) {
      if (
        !jsonBest ||
        specificity > jsonBest.specificity ||
        (specificity === jsonBest.specificity && r.q > jsonBest.q)
      ) {
        jsonBest = { q: r.q, specificity, order: r.order };
      }
    }
  }

  if (htmlBest && htmlBest.q <= 0) return false;
  if (!htmlBest) {
    // Social preview unfurlers often send Accept: */* (no explicit application/json).
    const explicitJson = jsonBest && jsonBest.specificity === 3 && jsonBest.q > 0;
    return !explicitJson && isSocialPreviewBot(request);
  }
  if (!jsonBest || htmlBest.q > jsonBest.q) return true;
  if (htmlBest.q < jsonBest.q) return false;

  // Equal q: explicit text/html beats wildcard */* or application/*; two explicit types use order.
  if (jsonBest.specificity < 3) return true;
  return htmlBest.order < jsonBest.order;
}

function renderMockRobotsTxt(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  return [
    "User-agent: *",
    "Allow: /$",
    "Allow: /llms.txt",
    "Allow: /index.json",
    "Allow: /openapi.json",
    "Allow: /health",
    "Allow: /og.png",
    "Allow: /favicon.ico",
    "Allow: /favicon.svg",
    "Allow: /copy.js",
    "Disallow: /",
    "",
    "User-agent: Googlebot",
    "Allow: /$",
    "Allow: /og.png",
    "Allow: /favicon.ico",
    "Allow: /favicon.svg",
    "Allow: /copy.js",
    "Disallow: /",
    "",
    "User-agent: Bingbot",
    "Allow: /$",
    "Allow: /og.png",
    "Allow: /favicon.ico",
    "Allow: /favicon.svg",
    "Allow: /copy.js",
    "Disallow: /",
    "",
    "# Machine-readable discovery",
    `# ${cleanOrigin}/llms.txt`,
    `# ${cleanOrigin}/index.json`,
    `# ${cleanOrigin}/openapi.json`,
    "",
  ].join("\n");
}

function renderMockLlmsTxt(origin: string): string {
  const cleanOrigin = origin.replace(/\/+$/, "");
  const idx = buildProviderCatalogIndex(cleanOrigin);
  const lines = [
    "# TravelKit Mock Platform (mock.travelkit.dev)",
    "",
    `> Independent, contract-shaped stateful travel API sandboxes for ${idx.providers.length} travel providers at ${cleanOrigin}, maintained by TravelKit (https://travelkit.dev/mock). Build and CI-test with strict auth signing, deterministic failure scenarios and HMAC-SHA256 webhooks before certifying against live provider environments.`,
    "",
    "> **Disclaimer:** Unofficial synthetic developer simulations — not affiliated with, sponsored by, or endorsed by Expedia Group, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, Avis Budget Group, Amadeus IT Group, OCTO, Emerging Travel Group (RateHawk), or Airalo. Never send real provider credentials.",
    "",
    "## Contract-Shaped Provider Sandboxes",
    "",
    ...idx.providers.map(
      (p) =>
        `- [${p.name} (${p.providerVersion})](${p.baseUrl}): ${p.vertical} sandbox — [Endpoints](${p.endpointsUrl}) · [API reference](${p.docsUrl})`,
    ),
    "",
    "## Discovery, Webhooks, Docs & CLI",
    "",
    `- [OpenAPI 3.1.0 Specification](${idx.openapiUrl}): Complete machine-readable schema for all ${idx.providers.length} providers and control headers`,
    `- [JSON Discovery Index](${cleanOrigin}/index.json): Enriched provider catalog, rate limits, sessions, and demo auth hints`,
    `- [Interactive Mock Hub & Docs](https://travelkit.dev/mock): Browser playgrounds, magic fixtures and control headers`,
    `- [Webhook Events Catalog](${idx.webhooks.events}): Signed webhook event templates`,
    `- [Local Offline CLI (@travelkit/mock-cli)](https://github.com/travelkitdev/mock): Run all ${idx.providers.length} sandboxes locally with \`npx @travelkit/mock-cli --port 4010\``,
  ];
  return `${lines.join("\n")}\n`;
}

function renderMockLandingHtml(origin: string): string {
  const canonicalOrigin = "https://mock.travelkit.dev";
  const cleanOrigin = origin.replace(/\/+$/, "");
  const idx = buildProviderCatalogIndex(cleanOrigin);
  const pageTitle = `TravelKit Mock Platform — ${idx.providers.length} Contract-Shaped Stateful Travel API Sandboxes`;
  const pageDesc =
    "Unofficial, independent stateful travel API sandboxes (not affiliated with listed providers) for Expedia Rapid, Duffel, Hotelbeds, Booking.com, GetYourGuide, Apaleo, Airwallex, Rail Europe, Avis Budget, Amadeus Self-Service, OCTO, RateHawk and Airalo eSIM — strict auth, failure scenarios and signed webhooks.";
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
      return `<article class="card">
        <div class="card-head">
          <h3>${escapeHtml(p.name)}</h3>
          <span class="badge">${escapeHtml(p.vertical)} · ${escapeHtml(p.providerVersion)}</span>
        </div>
        <p class="url-line">Mount: <code class="mount-chip" title="${escapeHtml(p.baseUrl)}">/${escapeHtml(p.id)}</code> <button type="button" class="copy-btn copy-btn-sm" data-copy="${escapeHtml(p.baseUrl)}" aria-label="Copy ${escapeHtml(p.name)} base URL">Copy</button> · <span class="auth-label">${escapeHtml(p.authScheme)}</span></p>
        <p class="card-links"><a href="${escapeHtml(p.docsUrl)}">API reference</a><span aria-hidden="true"> · </span><a href="${escapeHtml(p.playgroundUrl)}">Run sample →</a><span aria-hidden="true"> · </span><a href="/${escapeHtml(p.id)}/_endpoints">Endpoints</a></p>
      </article>`;
    })
    .join("\n");

  const quickStartCurl = [
    `curl -sS -X POST "${cleanOrigin}/duffel/air/offer_requests" \\`,
    `  -H "Authorization: Bearer ${DUFFEL_DEMO_TOKEN}" \\`,
    `  -H "Duffel-Version: v2" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{"data":{"slices":[{"origin":"IST","destination":"LHR","departure_date":"2027-06-15"}],"passengers":[{"type":"adult"}]}}'`,
  ].join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${pageTitle}</title>
  <meta name="description" content="${pageDesc}" />
  <link rel="icon" href="/favicon.ico" sizes="any" />
  <link rel="icon" type="image/svg+xml" href="${TRAVELKIT_LOGO_DATA_URI}" />
  <link rel="canonical" href="${canonicalOrigin}" />
  <link rel="alternate" type="text/plain" href="${canonicalOrigin}/llms.txt" title="llms.txt" />
  <link rel="alternate" type="application/json" href="${canonicalOrigin}/openapi.json" title="OpenAPI 3.1.0" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="TravelKit" />
  <meta property="og:title" content="${pageTitle}" />
  <meta property="og:description" content="${pageDesc}" />
  <meta property="og:url" content="${canonicalOrigin}" />
  <meta property="og:image" content="${OG_IMAGE_URL}" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:type" content="image/png" />
  <meta property="og:image:alt" content="${OG_IMAGE_ALT}" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${pageTitle}" />
  <meta name="twitter:description" content="${pageDesc}" />
  <meta name="twitter:image" content="${OG_IMAGE_URL}" />
  <meta name="twitter:image:alt" content="${OG_IMAGE_ALT}" />
  <script type="application/ld+json">${jsonLd}</script>
  <script src="/copy.js" defer></script>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #ffffff;
      --fg: #0f172a;
      --muted: #475569;
      --card: #f8fafc;
      --border: #e2e8f0;
      --accent: #0f766e;
      --code: #f1f5f9;
      --nav-bg: #ffffff;
      --btn-bg: #ffffff;
      --btn-hover: #f1f5f9;
      --copied-bg: #f0fdfa;
      --copied-border: #0f766e;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b1220;
        --fg: #f8fafc;
        --muted: #cbd5e1;
        --card: #0f172a;
        --border: #1e293b;
        --accent: #5eead4;
        --code: #080e1a;
        --nav-bg: #0f172a;
        --btn-bg: #0f172a;
        --btn-hover: #1e293b;
        --copied-bg: #042f2e;
        --copied-border: #5eead4;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Geist, Inter, ui-sans-serif, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--fg); line-height: 1.55; }
    .topbar { background: var(--nav-bg); border-bottom: 1px solid var(--border); }
    .topbar-inner { max-width: 980px; margin: 0 auto; padding: .75rem 1.25rem; display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap; }
    .brand { display: inline-flex; align-items: center; gap: .6rem; text-decoration: none; color: var(--fg); font-weight: 600; font-size: .95rem; letter-spacing: -.01em; }
    .brand-mark { display: block; flex-shrink: 0; }
    .brand-dev { font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; color: var(--accent); font-weight: 500; }
    .brand-sep { color: var(--muted); font-weight: 400; }
    .brand-sub { font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; font-size: .84rem; color: var(--muted); font-weight: 500; }
    .topnav { display: flex; flex-wrap: wrap; align-items: center; gap: .95rem; font-size: .86rem; }
    .topnav a { color: var(--muted); text-decoration: none; }
    .topnav a:hover, .topnav a:focus-visible { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    main { max-width: 980px; margin: 0 auto; padding: 2.25rem 1.25rem 4rem; }
    .eyebrow { font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; font-size: .78rem; text-transform: uppercase; letter-spacing: .06em; color: var(--accent); margin: 0 0 .5rem; }
    h1 { font-size: clamp(1.75rem, 3vw, 2.35rem); margin: 0 0 .75rem; line-height: 1.2; }
    h2 { font-size: 1.2rem; margin: 2rem 0 .65rem; }
    .lead { color: var(--muted); max-width: 68ch; margin: 0 0 1.1rem; }
    .links { display: flex; flex-wrap: wrap; gap: .85rem; font-size: .9rem; }
    .links a, .card-links a, .origin-bar a, footer a { color: var(--accent); text-decoration: underline; text-underline-offset: 3px; }
    .origin-bar { font-size: .86rem; color: var(--muted); margin: 0 0 1rem; overflow-wrap: break-word; }
    .origin-chip, .mount-chip { background: var(--code); border: 1px solid var(--border); border-radius: 5px; padding: .12rem .4rem; font-size: .82rem; color: var(--fg); white-space: nowrap; }
    .grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(285px, 1fr)); margin: 1rem 0 2.25rem; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 10px; padding: 1.1rem; display: flex; flex-direction: column; gap: .55rem; }
    .card-head { display: flex; justify-content: space-between; align-items: baseline; gap: .5rem; flex-wrap: wrap; }
    .card h3 { margin: 0; font-size: 1rem; }
    .badge { font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; font-size: .72rem; color: var(--muted); }
    .url-line { font-size: .8rem; color: var(--muted); overflow-wrap: break-word; word-break: normal; margin: 0; line-height: 1.65; }
    .auth-label { color: var(--muted); }
    .card-links { margin: .25rem 0 0; font-size: .84rem; display: flex; flex-wrap: wrap; align-items: center; gap: .35rem; }
    pre { background: var(--code); border: 1px solid var(--border); border-radius: 8px; padding: 1rem; overflow-x: auto; font-size: .82rem; font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; line-height: 1.5; }
    code { font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; }
    .copy-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; font-family: 'Geist Mono', ui-monospace, SFMono-Regular, monospace; font-size: .74rem; font-weight: 500; line-height: 1.2; padding: .22rem .52rem; border-radius: 5px; border: 1px solid var(--border); background: var(--btn-bg); color: var(--fg); cursor: pointer; vertical-align: middle; transition: background-color .15s ease, border-color .15s ease, color .15s ease; }
    .copy-btn:hover { background: var(--btn-hover); border-color: var(--accent); color: var(--accent); }
    .copy-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .copy-btn.is-copied { background: var(--copied-bg); border-color: var(--copied-border); color: var(--accent); }
    .copy-btn-sm { font-size: .7rem; padding: .14rem .42rem; }
    .code-wrap { position: relative; }
    .code-wrap pre { margin: 0; padding-right: 5rem; }
    .copy-btn-code { position: absolute; top: .6rem; right: .6rem; }
    .sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
    footer { margin-top: 3rem; padding-top: 1.25rem; border-top: 1px solid var(--border); font-size: .82rem; color: var(--muted); display: flex; justify-content: space-between; flex-wrap: wrap; gap: .5rem; }
  </style>
</head>
<body>
  <div class="topbar">
    <div class="topbar-inner">
      <a class="brand" href="https://travelkit.dev">
        ${TRAVELKIT_INLINE_LOGO_MARK}
        <span>TravelKit<span class="brand-dev">.dev</span> <span class="brand-sep">/</span> <span class="brand-sub">mock</span></span>
      </a>
      <nav class="topnav" aria-label="TravelKit navigation">
        <a href="https://travelkit.dev">Home</a>
        <a href="https://travelkit.dev/mcp">MCP</a>
        <a href="https://travelkit.dev/apis">APIs</a>
        <a href="https://travelkit.dev/mock">Mock Hub</a>
        <a href="https://travelkit.dev/status">Status</a>
        <a href="https://github.com/travelkitdev/mock">GitHub</a>
      </nav>
    </div>
  </div>
  <main>
    <header>
      <p class="eyebrow">TravelKit.dev · Contract-Shaped Stateful Sandboxes · Zero Partner Keys</p>
      <h1>TravelKit Mock Platform</h1>
      <p class="lead">Thirteen independent, contract-shaped travel API sandboxes with cryptographic auth validation, HATEOAS token chains, deterministic failure fixtures and signed webhooks. Build and CI-test locally or against <code>mock.travelkit.dev</code> before certifying with live providers.</p>
      <p class="lead" style="font-size:.82rem"><strong>Independent developer sandboxes:</strong> Built independently by TravelKit (Bobin Technology) from publicly accessible documentation and general travel API specifications; not affiliated with, sponsored by, or endorsed by any listed travel provider.</p>
      <div class="links">
        <a href="https://travelkit.dev/mock">Interactive Playgrounds &amp; Docs</a>
        <a href="https://travelkit.dev/apis">Browse Travel APIs</a>
        <a href="/openapi.json">OpenAPI 3.1.0</a>
        <a href="/index.json">JSON Discovery Index</a>
        <a href="/llms.txt">llms.txt</a>
        <a href="https://github.com/travelkitdev/mock">GitHub (MIT)</a>
      </div>
    </header>
    <section aria-label="Active Sandboxes">
      <h2>Active Provider Sandboxes (${idx.providers.length})</h2>
      <p class="origin-bar">Base origin: <code class="origin-chip">${escapeHtml(cleanOrigin)}</code> <button type="button" class="copy-btn" data-copy="${escapeHtml(cleanOrigin)}" aria-label="Copy base origin URL">Copy</button> — append any provider mount path below or inspect <code>/{provider}/_endpoints</code> without auth.</p>
      <div class="grid">${cards}</div>
    </section>
    <section aria-label="Quick Start">
      <h2>Quick Start — Synthetic Flight Search (cURL)</h2>
      <div class="code-wrap">
        <button type="button" class="copy-btn copy-btn-code" data-copy-code aria-label="Copy cURL quick start command">Copy</button>
        <pre><code>${escapeHtml(quickStartCurl)}</code></pre>
      </div>
    </section>
    <section aria-label="Offline CLI">
      <h2>Run All ${idx.providers.length} Sandboxes Offline (Node.js &ge; 22.12.0)</h2>
      <div class="code-wrap">
        <button type="button" class="copy-btn copy-btn-code" data-copy-code aria-label="Copy offline CLI command">Copy</button>
        <pre><code>npx @travelkit/mock-cli --port 4010</code></pre>
      </div>
    </section>
    <div id="copy-status" class="sr-only" role="status" aria-live="polite" aria-atomic="true"></div>
    <footer>
      <span>Synthetic mock data only — never send real provider credentials. Powered by <a href="https://bobin.tech">bobin.tech</a>.</span>
      <span><a href="/health">/health</a> · <a href="/openapi.json">/openapi.json</a> · <a href="/_webhooks/events">/_webhooks/events</a> · <a href="https://travelkit.dev">travelkit.dev</a></span>
    </footer>
  </main>
</body>
</html>`;
}

function headAware(response: Response, isHead: boolean): Response {
  if (!isHead) return response;
  return new Response(null, { status: response.status, headers: response.headers });
}

function rootMethodNotAllowed(method: string, pathname: string, allow = "GET, HEAD, OPTIONS"): Response {
  return jsonResponse(
    {
      type: "method_not_allowed",
      message: `HTTP method ${method} is not allowed for '${pathname}'. Allowed: ${allow}.`,
    },
    { status: 405, headers: { Allow: allow } },
  );
}

export interface ReleaseAttestation {
  readonly version: string;
  readonly buildSha: string;
  readonly buildTimestamp: string | null;
  readonly providerCount: number;
  readonly providersManifestDigest: string;
}

export function createUnifiedMockHandler(options?: {
  sessionStore?: SessionStore;
  rateLimitPerMinute?: number;
  now?: () => number;
  baseOrigin?: string;
  sleep?: (ms: number) => Promise<void>;
  releaseAttestation?: ReleaseAttestation;
}) {
  const sessionStore = options?.sessionStore ?? new InMemorySessionStore();
  const common = {
    sessionStore,
    rateLimitPerMinute: options?.rateLimitPerMinute,
    now: options?.now,
    sleep: options?.sleep,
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
  const amadeusSelfService = createAmadeusSelfServiceHandler(common);
  const octo = createOctoHandler(common);
  const ratehawk = createRateHawkHandler(common);
  const airalo = createAiraloHandler(common);

  async function dispatchUnified(request: Request): Promise<Response> {
    if (request.method === "OPTIONS") return buildPreflightResponse();

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    const origin = options?.baseOrigin ?? url.origin;
    const isReadMethod = request.method === "GET" || request.method === "HEAD";
    const isHead = request.method === "HEAD";

    if (pathname === "/og.png") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      const bytes = getOgImagePngBytes();
      const body = isHead ? null : new Uint8Array(bytes);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "image/png",
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/favicon.ico") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      const bytes = getFaviconIcoBytes();
      const body = isHead ? null : new Uint8Array(bytes);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": "image/x-icon",
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/favicon.svg") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      return new Response(isHead ? null : FAVICON_SVG, {
        status: 200,
        headers: {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Cache-Control": "public, max-age=86400",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/copy.js") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      return new Response(isHead ? null : COPY_CLIENT_JS, {
        status: 200,
        headers: {
          "Content-Type": "text/javascript; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/robots.txt") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      return new Response(isHead ? null : renderMockRobotsTxt(origin), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/llms.txt") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      return new Response(isHead ? null : renderMockLlmsTxt(origin), {
        status: 200,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
          "Access-Control-Allow-Origin": "*",
        },
      });
    }

    if (pathname === "/index.json") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      return headAware(jsonResponse(buildProviderCatalogIndex(origin)), isHead);
    }

    if (pathname === "/openapi.json") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      return headAware(jsonResponse(buildOpenApiDocument(origin)), isHead);
    }

    if (pathname === "/") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      if (prefersHtml(request)) {
        return new Response(isHead ? null : renderMockLandingHtml(origin), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy":
              "default-src 'none'; script-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "strict-origin-when-cross-origin",
            "X-Content-Type-Options": "nosniff",
            Link: '<https://mock.travelkit.dev/llms.txt>; rel="alternate"; type="text/plain"',
            Vary: "Accept, User-Agent",
            "Access-Control-Allow-Origin": "*",
          },
        });
      }
      return headAware(
        jsonResponse(buildProviderCatalogIndex(origin), {
          headers: { Vary: "Accept, User-Agent" },
        }),
        isHead,
      );
    }

    if (pathname === "/health") {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      const release = options?.releaseAttestation;
      return headAware(
        jsonResponse({
          status: "ok",
          service: "travelkit-mock-api",
          ...(release
            ? {
                version: release.version,
                buildSha: release.buildSha,
                buildTimestamp: release.buildTimestamp,
                providerCount: release.providerCount,
                providersManifestDigest: release.providersManifestDigest,
              }
            : {
                providerCount: ALL_PROVIDER_IDS.length,
              }),
          providers: ALL_PROVIDER_IDS,
          webhooks: true,
          timestamp: new Date(options?.now?.() ?? Date.now()).toISOString(),
        }),
        isHead,
      );
    }

    // Unauthenticated static per-provider endpoint discovery: GET /{provider}/_endpoints
    const endpointsMatch = /^\/([a-z0-9-]+)\/_endpoints$/.exec(pathname);
    if (endpointsMatch && isMockProviderId(endpointsMatch[1]!)) {
      if (!isReadMethod) return rootMethodNotAllowed(request.method, pathname);
      const providerId = endpointsMatch[1]!;
      return headAware(
        jsonResponse(buildProviderEndpointsDoc(providerId, origin), {
          provider: providerId,
          providerVersion: getProviderDiscoverySpec(providerId).providerVersion,
        }),
        isHead,
      );
    }

    if (pathname.startsWith("/_control/")) {
      return handleControlEndpoint(request, options?.now?.() ?? Date.now(), {
        sessionStore,
        rateLimitPerMinute: options?.rateLimitPerMinute ?? 300,
      });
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
      pathname.startsWith("/3.3/") ||
      pathname.startsWith("/demand/v3.1/") ||
      pathname.startsWith("/demand/v3.3/")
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

    if (
      pathname === "/amadeus-self-service" ||
      pathname.startsWith("/amadeus-self-service/") ||
      pathname === "/v1/security/oauth2/token" ||
      pathname === "/v2/shopping/flight-offers" ||
      pathname === "/v1/shopping/flight-offers/pricing" ||
      pathname === "/v1/booking/flight-orders" ||
      pathname.startsWith("/v1/booking/flight-orders/")
    ) {
      return amadeusSelfService(request);
    }

    if (
      pathname === "/octo" ||
      pathname.startsWith("/octo/") ||
      pathname === "/capabilities" ||
      pathname === "/products"
    ) {
      return octo(request);
    }

    if (
      pathname === "/ratehawk" ||
      pathname.startsWith("/ratehawk/") ||
      pathname.startsWith("/api/b2b/v3/")
    ) {
      return ratehawk(request);
    }

    if (
      pathname === "/airalo" ||
      pathname.startsWith("/airalo/") ||
      pathname === "/v2/token" ||
      pathname === "/v2/packages" ||
      pathname === "/v2/orders" ||
      pathname === "/v2/orders/topups" ||
      pathname.startsWith("/v2/sims/")
    ) {
      return airalo(request);
    }

    return jsonResponse(
      {
        type: "not_found",
        message: `No mock provider mounted at '${pathname}'. See GET / or GET /openapi.json for active providers.`,
        providers: ALL_PROVIDER_IDS.map((p) => `/${p}`),
      },
      { status: 404 },
    );
  }

  return async function handleUnifiedMockRequest(request: Request): Promise<Response> {
    try {
      const response = await dispatchUnified(request);
      if (request.method === "OPTIONS") return response;
      const ct = (response.headers.get("Content-Type") ?? "").toLowerCase();
      let pathname = "/";
      try {
        pathname = new URL(request.url).pathname.replace(/\/+$/, "") || "/";
      } catch {
        pathname = "/";
      }
      // Keep the HTML landing page on `/` indexable; mark all API, JSON, 4xx and discovery endpoints noindex.
      if (!(pathname === "/" && ct.includes("text/html")) && !response.headers.has("X-Robots-Tag")) {
        const headers = new Headers(response.headers);
        headers.set("X-Robots-Tag", "noindex, follow");
        return new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
      return response;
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
  options?: {
    sessionStore?: SessionStore;
    rateLimitPerMinute?: number;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  },
): (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> {
  const sessionStore = options?.sessionStore ?? new InMemorySessionStore();
  const baseOpts = {
    sessionStore,
    rateLimitPerMinute: options?.rateLimitPerMinute,
    now: options?.now,
    sleep: options?.sleep,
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
    "amadeus-self-service": createAmadeusSelfServiceHandler(baseOpts),
    octo: createOctoHandler(baseOpts),
    ratehawk: createRateHawkHandler(baseOpts),
    airalo: createAiraloHandler(baseOpts),
  };

  const handler = map[provider];
  return async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    if (pathname === "/_endpoints" || pathname === `/${provider}/_endpoints`) {
      if (req.method === "OPTIONS") return buildPreflightResponse();
      if (req.method !== "GET" && req.method !== "HEAD") {
        return rootMethodNotAllowed(req.method, pathname);
      }
      return headAware(
        jsonResponse(buildProviderEndpointsDoc(provider, url.origin), {
          provider,
          providerVersion: getProviderDiscoverySpec(provider).providerVersion,
        }),
        req.method === "HEAD",
      );
    }
    return handler(req);
  };
}
