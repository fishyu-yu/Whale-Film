import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  output: "standalone",
  // Prisma's generated client and the pg driver must stay external on the server.
  serverExternalPackages: ["pg", "@prisma/adapter-pg"],
  experimental: {
    // Almost every CineFlow route reads the session or the database per request
    // and streams behind loading.tsx. Only validate segments that opt in.
    instantInsights: { validationLevel: "manual-warning" },
    // Two root layouts ((site) and (console)) need a standalone global 404.
    globalNotFound: true,
  },
  async redirects() {
    // Routes of the first CineFlow UI now live in the 映集 library.
    return [
      { source: "/movies", destination: "/library?channel=movie", permanent: false },
      { source: "/series", destination: "/library?channel=tv", permanent: false },
      { source: "/anime", destination: "/library?channel=anime", permanent: false },
      { source: "/search", destination: "/library", permanent: false },
    ];
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
