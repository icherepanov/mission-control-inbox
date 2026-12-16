import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { NextConfig } from "next";

/* Every workspace package ships raw TypeScript (main: "./src/index.ts"), so
 * Next has to transpile all of them. The list comes from the dependency list,
 * so adding a package can never leave it out. */
const require = createRequire(import.meta.url);
const { dependencies } = require("./package.json") as { dependencies: Record<string, string> };
const workspacePackages = Object.keys(dependencies)
  .filter((name) => name.startsWith("@mission-control/"))
  .sort();

const nextConfig: NextConfig = {
  /* Next walks up looking for a lockfile, and one in a parent folder makes it
   * take that folder as the workspace root and trace files from unrelated
   * repos. This repo IS the root. */
  outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
  transpilePackages: workspacePackages,
  serverExternalPackages: ["postgres", "@googleapis/gmail", "@googleapis/calendar", "@linear/sdk", "@slack/web-api"],
  poweredByHeader: false,
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), geolocation=(), payment=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default nextConfig;
