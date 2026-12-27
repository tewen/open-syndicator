// SPDX-License-Identifier: AGPL-3.0-only
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

// Read at build time: rewrites are compiled into the build output, so a production image bakes in
// the API address it was built with (the Dockerfile's API_ORIGIN build argument). On Vercel (which
// sets VERCEL) with no API_ORIGIN there is no rewrite, and src/app/api/[...path]/route.ts runs the
// API inside the web app. Where the rewrite exists it wins over that dynamic route.
const apiOrigin = (process.env.API_ORIGIN || (process.env.VERCEL ? "" : "http://localhost:4000")).replace(
  /\/+$/,
  "",
);
// The Docker image sets NEXT_OUTPUT=standalone; `next start` (dev, e2e) keeps the default output.
const standalone = process.env.NEXT_OUTPUT === "standalone";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Only for the embedded API: these read their own files (UI assets, color profile) relative to
  // their package, which bundling breaks.
  serverExternalPackages: ["@fastify/swagger-ui", "pdfkit"],
  ...(standalone
    ? {
        output: "standalone" as const,
        // Trace from the monorepo root so pnpm's hoisted node_modules are copied into the output.
        outputFileTracingRoot: fileURLToPath(new URL("../..", import.meta.url)),
      }
    : {}),
  experimental: {
    // Uploads to the dev disk store go through the /api proxy; K-1 ZIPs can exceed the 10MB default.
    proxyClientMaxBodySize: "60mb",
  },
  async rewrites() {
    // Same-origin proxy so the API's session cookies stay first-party.
    if (!apiOrigin) return [];
    return [{ source: "/api/:path*", destination: `${apiOrigin}/:path*` }];
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      {
        // The service worker must always be revalidated so updates roll out promptly.
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
        ],
      },
    ];
  },
};

export default nextConfig;
