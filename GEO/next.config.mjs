import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const isDev = process.env.NODE_ENV === "development";

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Production is a static export served from S3 + CloudFront (see infra/).
  output: isDev ? undefined : "export",
  // `*.dev.ts` files (the local /api/analyze route) only exist in `next dev`.
  pageExtensions: isDev ? ["tsx", "ts", "dev.ts"] : ["tsx", "ts"],
  images: { unoptimized: true },
  serverExternalPackages: ["cheerio"],
  outputFileTracingRoot: dirname(fileURLToPath(import.meta.url)),
};

export default nextConfig;
