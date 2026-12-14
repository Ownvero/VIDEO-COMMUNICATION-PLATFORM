import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
// Playwright workers evaluate this file again. The parent reserves an
// ephemeral port and creates a private service directory once per suite.
process.env.OWNVERO_E2E_DATA ??= mkdtempSync(join(tmpdir(), "ownvero-e2e-"));
process.env.OWNVERO_E2E_PORT ??= String(
  await new Promise((resolve, reject) => {
    const probe = createServer().once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  }),
);
const port = Number(process.env.OWNVERO_E2E_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw Error("OWNVERO_E2E_PORT must be an integer from 1 to 65535.");
const browserName = process.env.OWNVERO_BROWSER || "chromium";
if (!["chromium", "firefox", "webkit"].includes(browserName))
  throw Error("Choose chromium, firefox or webkit for OWNVERO_BROWSER.");
const url = "http://127.0.0.1:" + port;
export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.mjs",
  workers: 1,
  timeout: 45000,
  expect: { timeout: 8000 },
  use: {
    browserName,
    baseURL: url,
    actionTimeout: 14000,
    viewport: { width: 1380, height: 880 },
    acceptDownloads: true,
    launchOptions: {
      // Optional local browser override for machines with a preinstalled build.
      executablePath:
        process.env["OWNVERO_" + browserName.toUpperCase()] || undefined,
      // Chromium on Linux encodes download names with the locale charset;
      // without one, every non-ASCII title is saved as "download".
      env: { ...process.env, LANG: process.env.LANG || "C.UTF-8" },
      args:
        browserName === "chromium"
          ? [
              "--use-fake-device-for-media-stream",
              "--use-fake-ui-for-media-stream",
            ]
          : [],
    },
  },
  webServer: {
    command: "node server/index.mjs",
    url: url + "/healthz",
    env: {
      PORT: String(port),
      DATA_DIR: process.env.OWNVERO_E2E_DATA,
    },
  },
  reporter: "list",
});
