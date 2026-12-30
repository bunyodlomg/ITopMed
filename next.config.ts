import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  // same-origin: other sites get no address of ours, while our own upload forms still name their
  // origin ("no-referrer" makes browsers send "Origin: null", which isSameOriginRequest refuses).
  { key: "Referrer-Policy", value: "same-origin" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()" },
  // HSTS is added per request in src/proxy.ts (not here: these headers are fixed at build
  // time, and a single-computer installation must not pin HTTPS on localhost).
];

// The packaged Windows app (scripts/package/build-win.ts) needs a self-contained
// server; it builds into its own folder so a running local installation is untouched.
const packaging = process.env.ITM_STANDALONE === "1";

// Next.js names every form action after this value; without it each build draws a random one, and after
// every update the forms on screens left open (and entries kept offline) were refused by the server.
// It is not a secret: no action is defined inside a component, so nothing is encrypted with it
// (tests/connection-resilience.test.ts keeps it so). Never change it.
process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY = "X6qvzX2alwk0iEJE3cL3HKCcQhzK79ccyl6fNOZhcNA=";

const config: NextConfig = {
  // The dev badge would sit on the sidebar's fold button (bottom-left).
  devIndicators: { position: "bottom-right" },
  ...(packaging ? { output: "standalone" as const, distDir: ".next-pkg" } : {}),
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: ["@node-rs/argon2", "embedded-postgres"],
  experimental: {
    serverActions: { bodySizeLimit: "1mb" },
    // Tree-shake icon imports for smaller client bundles.
    optimizePackageImports: ["lucide-react"],
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      // Authenticated pages may contain personal data: never store them in shared or browser caches.
      { source: "/((?!_next/static|icons|brand/|fonts/|icon\\.png|apple-icon\\.png|favicon|manifest.webmanifest|sw.js|offline.html).*)", headers: [{ key: "Cache-Control", value: "no-store" }] },
      // Pictures of the program itself: asked for again only once a week (a new one gets a new ?v=).
      { source: "/(icons|brand|fonts)/:file*", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=2592000" }] },
    ];
  },
};

export default withNextIntl(config);
