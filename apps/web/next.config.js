/** @type {import('next').NextConfig} */

/* Where the Next server proxies `/api/*` to. In dev the API shares
 * localhost:3001; in production (web + API on separate hosts, e.g. two
 * Render services) set API_PROXY_TARGET to the API's base URL — e.g.
 * its Render internal URL or public https://…onrender.com. Keeping the
 * proxy means the browser only ever talks to the web origin, so there's
 * no cross-origin/CORS step for normal API calls. */
const API_PROXY_TARGET = process.env.API_PROXY_TARGET || 'http://localhost:3001';

/* ── Content-Security-Policy, ENFORCED ───────────────────────────────────
 * Lists every place the app may load from or send to; the browser blocks
 * anything else and reports it to /api/health/csp-report (logged by the API
 * as "CSP blocked ...", and listed for admins in Settings -> Integrations).
 * The payoff: an injected script can't send a stolen login anywhere but
 * this site (connect-src / form-action).
 *
 * Images and video may come from any https host: coaches paste logo and
 * comparison-video links from anywhere, and those can't carry data out the
 * way a fetch can. blob: frames are the in-app PDF preview.
 *
 * Escape hatch: CSP_REPORT_ONLY=1 at build time goes back to report-only
 * (nothing blocked) without a code change.
 *
 * 'unsafe-inline' scripts stay for now -- Next.js and the theme bootstrap
 * use inline scripts; removing it needs per-request nonces (a later step).
 * 'unsafe-eval' only in dev (React dev tooling). 'wasm-unsafe-eval' lets
 * WebAssembly run (NOT JavaScript eval): the TrackMan video page reads the
 * athlete's name off each video with tesseract.js, which is WebAssembly. */
const isDev = process.env.NODE_ENV !== 'production';
const CSP_REPORT_PATH = '/api/health/csp-report';
const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://api.fontshare.com",
  "font-src 'self' data: https://fonts.gstatic.com https://cdn.fontshare.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  /* Bunny: TUS uploads + video status; Sentry goes via the /monitoring tunnel
     (same origin) but direct ingest is listed in case the tunnel is off. */
  `connect-src 'self' https://video.bunnycdn.com https://*.b-cdn.net https://*.ingest.sentry.io https://*.ingest.us.sentry.io${isDev ? ' ws: http://localhost:*' : ''}`,
  "worker-src 'self' blob:",
  "frame-src 'self' blob: https://iframe.mediadelivery.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `report-uri ${CSP_REPORT_PATH}`,
  'report-to csp',
];
const CSP_HEADER = process.env.CSP_REPORT_ONLY === '1' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
const csp = (extra) => ({
  key: CSP_HEADER,
  value: [...cspDirectives, ...extra].join('; '),
});

const nextConfig = {
  /* Image optimization off. The app never uses next/image, but the optimizer
     endpoint (/_next/image) is live by default -- and it is where Next
     <15.5.24's critical unauthenticated RCE lived. Images are served as-is,
     which is what already happens everywhere in this app. */
  images: { unoptimized: true },
  /* Don't advertise the framework/version in every response. */
  poweredByHeader: false,
  /* Lint runs on its own (`pnpm lint`) before pushes, not inside the build,
     so a lint finding can never block a Render deploy. */
  eslint: { ignoreDuringBuilds: true },
  /* Browser security headers. The API already sends these (helmet); the
     web app sent none, so any site could load it in a hidden frame and
     trick a signed-in coach into clicking (clickjacking).

     /inquiry is left frameable on purpose -- it's the public form meant
     for the Defined Baseball website, which may embed it. Everything else
     refuses to be framed (X-Frame-Options + frame-ancestors in the one
     Content-Security-Policy; see cspDirectives above). */
  async headers() {
    const base = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      /* Browsers only honour this over HTTPS (Render serves HTTPS). */
      { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      /* Camera + microphone stay allowed for this site -- live sessions
         record video. Nothing in the app uses location. */
      { key: 'Permissions-Policy', value: 'camera=(self), microphone=(self), geolocation=()' },
      /* Where report-to sends CSP reports (newer browsers; older ones use report-uri). */
      { key: 'Reporting-Endpoints', value: `csp="${CSP_REPORT_PATH}"` },
    ];
    const noFraming = [{ key: 'X-Frame-Options', value: 'DENY' }];
    /* frame-ancestors always enforced, even in report-only mode. */
    const framing = CSP_HEADER === 'Content-Security-Policy'
      ? []
      : [{ key: 'Content-Security-Policy', value: "frame-ancestors 'none'" }];
    return [
      { source: '/inquiry', headers: [...base, csp([])] },
      { source: '/((?!inquiry$).*)', headers: [...base, ...noFraming, ...framing, csp(["frame-ancestors 'none'"])] },
    ];
  },
  async rewrites() {
    return [
      {
        source: '/api/:path*',
        destination: `${API_PROXY_TARGET}/api/:path*`,
      },
    ];
  },
};

/* Sentry wrapper — only applies its build-time integrations when a DSN
 * is present. Without one, the app builds and runs identically to the
 * pre-Sentry config. We disable source-map upload locally; production
 * builds set SENTRY_AUTH_TOKEN + SENTRY_ORG + SENTRY_PROJECT and turn
 * silent off so the upload runs. */
const { withSentryConfig } = require('@sentry/nextjs');

module.exports = process.env.NEXT_PUBLIC_SENTRY_DSN
  ? withSentryConfig(nextConfig, {
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      silent: !process.env.CI,
      // Tunnel route avoids ad-blockers swallowing client error events.
      tunnelRoute: '/monitoring',
      hideSourceMaps: true,
      disableLogger: true,
    })
  : nextConfig;
