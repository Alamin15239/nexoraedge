import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Cloudflare/OpenNext builds use their own output; standalone is for the
  // sandbox's local `npm start` only.
  ...(process.env.NEXT_CF === "1" ? {} : { output: "standalone" }),
  // better-sqlite3 is a native module used only in local dev (see src/lib/db.ts);
  // it must never be bundled into the Workers build.
  serverExternalPackages: ["better-sqlite3", "@prisma/adapter-better-sqlite3"],
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
