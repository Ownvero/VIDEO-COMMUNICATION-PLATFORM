import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const port = 4398;
const url = "http://127.0.0.1:" + port;
export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.mjs",
  workers: 1,
  timeout: 45000,
  use: {
    baseURL: url,
    viewport: { width: 1380, height: 880 },
    acceptDownloads: true,
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    },
  },
  webServer: {
    command: "node server/index.mjs",
    url: url + "/healthz",
    env: {
      PORT: String(port),
      DATA_DIR: mkdtempSync(join(tmpdir(), "ownvero-e2e-")),
    },
  },
  reporter: "list",
});
