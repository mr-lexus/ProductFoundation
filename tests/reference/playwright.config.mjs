import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";

const origin = "http://127.0.0.1:4175";

export default defineConfig({
  testDir: ".",
  testMatch: "lost-response.spec.mjs",
  use: {
    baseURL: origin,
    channel: process.env.PLAYWRIGHT_CHANNEL === "chrome" ? "chrome" : undefined,
    serviceWorkers: "block"
  },
  webServer: {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    command: "pnpm --filter @app/web preview --port 4175",
    url: origin,
    reuseExistingServer: false
  }
});
