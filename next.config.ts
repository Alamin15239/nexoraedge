import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Standalone output: the EC2 server runs .next/standalone/server.js
  // (the deploy pipeline ships this folder; the build script copies
  // .next/static and public into it).
  output: "standalone",
  // better-sqlite3 is a native module — the platform's production database
  // driver; it must never be bundled.
  serverExternalPackages: ["better-sqlite3", "@prisma/adapter-better-sqlite3"],
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
