import type { NextConfig } from "next";

// Standalone output is only used for self-hosted/sandbox builds (STANDALONE_BUILD=1).
// Vercel deployments use its native Next.js runtime and must not enable it.
const nextConfig: NextConfig = {
  ...(process.env.STANDALONE_BUILD === "1" ? { output: "standalone" as const } : {}),
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
