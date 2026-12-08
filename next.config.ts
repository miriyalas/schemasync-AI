import type { NextConfig } from "next";

// Audit History agent (Python FastAPI in api/index.py).
//   Vercel:     /api/audit/* -> the Python function (api/index.py), same domain
//   next dev:   /api/audit/* -> http://127.0.0.1:8000 (run `npm run dev:api` next to `npm run dev`)
//   elsewhere:  set AUDIT_API_URL at build time, e.g. http://127.0.0.1:8000
const auditApi =
  process.env.AUDIT_API_URL?.replace(/\/$/, "") ?? (process.env.NODE_ENV === "development" ? "http://127.0.0.1:8000" : "");

const nextConfig: NextConfig = {
  // Database drivers are Node-only; keep them out of the bundler.
  serverExternalPackages: ["mssql", "tedious", "oracledb"],
  // Docker / self-hosting builds a standalone server (set STANDALONE=1).
  output: process.env.STANDALONE === "1" ? "standalone" : undefined,
  async rewrites() {
    return [{ source: "/api/audit/:path*", destination: auditApi ? `${auditApi}/api/audit/:path*` : "/api/" }];
  },
};

export default nextConfig;
