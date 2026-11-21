import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // better-sqlite3 is a native module and must remain external.
  serverExternalPackages: ["better-sqlite3", "@prisma/adapter-better-sqlite3"],
  reactStrictMode: false,
};

export default nextConfig;
