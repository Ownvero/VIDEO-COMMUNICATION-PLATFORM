import { test, expect } from "@playwright/test";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, randomId } from "../../server/auth.mjs";
import { start } from "../../server/index.mjs";

test("signing out then navigating immediately revokes the old session on the server", async ({
  page,
  context,
}) => {
  const dir = await mkdtemp(join(tmpdir(), "ownvero-sign-out-"));
  const path = join(dir, "members.json");
  const key = randomId();
  await writeFile(
    path,
    JSON.stringify([
      { workspace: "team", actor: "reader", role: "reviewer", key },
    ]),
  );
  const server = await start(
    config({ PORT: "0", DATA_DIR: dir, WORKSPACES_FILE: path }),
  );
  const origin = "http://127.0.0.1:" + server.address().port;
  try {
    await page.goto(origin);
    await page.getByRole("button", { name: "Shared links" }).click();
    await page.getByLabel("Publishing key").fill(key);
    await page.getByRole("button", { name: "Sign in to workspace" }).click();
    await expect(page.getByText("Reviewer access")).toBeVisible();
    const cookies = (await context.cookies(origin))
      .map(({ name, value }) => name + "=" + value)
      .join("; ");
    // Replay exactly the pre-logout session against the disposable local
    // server. Merely expiring the browser's cookie cannot pass this check.
    const active = async () => {
      const response = await fetch(origin + "/api/session", {
        headers: { Cookie: cookies },
      });
      expect(response.status).toBe(200);
      return (await response.json()).authorized;
    };
    expect(await active()).toBe(true);
    const leave = page.getByRole("button", { name: "Sign out of workspace" });
    // Trigger an actual navigation in the same event as the click without
    // giving the fetch a head start or awaiting any server response.
    await leave.evaluate((button) =>
      button.addEventListener("click", () => location.assign("/public")),
    );
    await leave.click();
    await page.waitForURL(origin + "/public");
    await expect.poll(active).toBe(false);
  } finally {
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
    await rm(dir, { recursive: true, force: true });
  }
});
