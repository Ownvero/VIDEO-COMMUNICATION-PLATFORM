import { test, expect } from "@playwright/test";
import { readFile, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

const button = (page, name) => page.getByRole("button", { name, exact: true });
const click = (page, name) => button(page, name).click();
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
// The configured web server keeps its data here. Staged bytes are only
// reachable on disk. No HTTP route serves them.
const staged = (id) =>
  join(test.info().config.webServer.env.DATA_DIR, "media", id + ".staging");
const size = async (path) => (await stat(path).catch(() => null))?.size ?? 0;

// Read the queue record and the local fragment journal from IndexedDB.
const live = (page) =>
  page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open("ownvero");
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const read = (store, query) =>
      new Promise((resolve, reject) => {
        const r = db.transaction(store).objectStore(store).getAll(query);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
    const record = (await read("uploads")).find((r) => r?.live);
    let journal = null;
    if (record) {
      const chunks = await read(
        "chunks",
        IDBKeyRange.bound([record.source, 0], [record.source, 1e15]),
      );
      const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
      const digest = new Uint8Array(
        await crypto.subtle.digest("SHA-256", bytes),
      );
      journal = {
        fragments: chunks.length,
        size: bytes.length,
        sha: Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join(
          "",
        ),
        tail: btoa(
          String.fromCharCode(
            ...bytes.subarray(Math.max(0, bytes.length - 4096)),
          ),
        ),
      };
    }
    db.close();
    return { record, journal };
  });

async function startStagedCamera(page) {
  await page.goto("/");
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click(page, "Recording settings");
  const option = page.getByLabel("Upload to this server while recording");
  await expect(option).not.toBeChecked();
  await option.click();
  await expect(option).toBeChecked();
  await click(page, "Done");
  await expect(page.getByText("Private staging upload")).toBeVisible();
  await click(page, "Start recording");
  await expect(page.getByLabel("Recording in progress")).toBeVisible();
  await expect
    .poll(async () => (await live(page)).record?.offset ?? 0, {
      timeout: 15000,
    })
    .toBeGreaterThan(0);
  return (await live(page)).record.id;
}

test("Staging during a recording survives a network loss and publishes only on request", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(90000);
  const problems = [];
  page.on("pageerror", (e) => problems.push(e.message));
  const links = await (await request.get("/api/shares")).json();
  const id = await startStagedCamera(page);
  await expect(page.getByText(/^Private staging · \d+ MB sent$/)).toBeVisible();
  expect(await size(staged(id))).toBeGreaterThan(0);

  // Drop the network while the camera keeps recording.
  await context.setOffline(true);
  await expect(
    page.getByText("Offline · fragments queued on this device"),
  ).toBeVisible();
  const before = await size(staged(id));
  let offline;
  await expect
    .poll(
      async () => {
        offline = await live(page);
        return offline.journal.fragments - offline.record.sent;
      },
      { timeout: 20000 },
    )
    .toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(500);
  expect(await size(staged(id))).toBe(before);
  expect(offline.journal.size).toBeGreaterThan(before);

  await context.setOffline(false);
  await expect
    .poll(() => size(staged(id)), { timeout: 15000 })
    .toBeGreaterThan(offline.journal.size - 1);
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /^Stop/ }).click();
  const prompt = button(page, "Open in Studio");
  await expect(button(page, "Play").or(prompt)).toBeVisible({ timeout: 20000 });
  if (await prompt.isVisible()) await prompt.click();
  await expect(button(page, "Play")).toBeEnabled({ timeout: 20000 });
  await expect
    .poll(async () => (await live(page)).record.sealed, { timeout: 20000 })
    .toBe(true);

  // The server holds exactly the local journal, but serves none of it.
  const { journal, record } = await live(page);
  const server = await readFile(staged(id));
  expect(server.length).toBe(journal.size);
  expect(sha(server)).toBe(journal.sha);
  expect(record.offset).toBe(journal.size);
  const status = await request.get("/api/staging/" + id, {
    headers: { "Staging-Owner": "local/local" },
  });
  expect(await status.json()).toEqual({
    id,
    offset: journal.size,
    sealed: true,
  });
  for (const path of [
    "/api/shares/" + id,
    "/api/shares/" + id + "/media",
    "/api/uploads/" + id,
  ])
    expect((await request.get(path)).status(), path).toBe(404);
  expect(await (await request.get("/api/shares")).json()).toEqual(links);
  const viewer = await context.newPage();
  await viewer.goto("/s/" + id);
  await expect(
    viewer.getByText(
      "This link has expired, was revoked or is unavailable to your account.",
    ),
  ).toBeVisible();
  await viewer.close();

  // Explicit publication reuses the staged bytes with the final header.
  const sent = [];
  page.on("request", (r) =>
    sent.push(r.method() + " " + new URL(r.url()).pathname),
  );
  await click(page, "Share");
  await click(page, "Publish link");
  const url = await page.getByLabel("Share URL").inputValue();
  const token = url.split("/").pop();
  expect(sent).toContain("POST /api/staging/" + id + "/publish");
  expect(sent.filter((r) => r.startsWith("PATCH "))).toEqual([]);
  const media = Buffer.from(
    await (await request.get("/api/shares/" + token + "/media")).body(),
  );
  // The published file is the final container. Its header may gain a
  // duration. Everything after that is the staged journal.
  const tail = Buffer.from(journal.tail, "base64");
  expect(media.subarray(media.length - tail.length).equals(tail)).toBe(true);
  expect(Math.abs(media.length - journal.size)).toBeLessThan(64);
  expect(media.readUInt32BE(0)).toBe(0x1a45dfa3);
  await expect
    .poll(async () =>
      (
        await request.get("/api/staging/" + id, {
          headers: { "Staging-Owner": "local/local" },
        })
      ).status(),
    )
    .toBe(404);
  expect(await size(staged(id))).toBe(0);
  // Leave the shared test server as found for later suites.
  const revoked = await request.delete("/api/shares/" + token, {
    headers: { "X-Ownvero": "1" },
  });
  expect(revoked.status()).toBe(200);
  expect((await request.get("/api/shares/" + token + "/media")).status()).toBe(
    404,
  );
  expect(problems).toEqual([]);
  test.info().annotations.push({
    type: "evidence",
    description: JSON.stringify({
      queuedWhileOffline: offline.journal.fragments - offline.record.sent,
      fragments: journal.fragments,
      stagedBytes: journal.size,
      publishedBytes: media.length,
    }),
  });
});

test("Discarding a staged take deletes it from the server", async ({
  page,
  request,
}) => {
  test.setTimeout(60000);
  const id = await startStagedCamera(page);
  await page.waitForTimeout(1500);
  await page.getByRole("button", { name: /^Stop/ }).click();
  const prompt = button(page, "Open in Studio");
  await expect(button(page, "Play").or(prompt)).toBeVisible({ timeout: 20000 });
  if (await prompt.isVisible()) await prompt.click();
  await expect(button(page, "Play")).toBeEnabled({ timeout: 20000 });
  await expect
    .poll(async () => (await live(page)).record.sealed, { timeout: 20000 })
    .toBe(true);
  expect(await size(staged(id))).toBeGreaterThan(0);
  await click(page, "Back to library");
  await page.getByLabel("Move to bin").first().click({ force: true });
  await click(page, "Bin");
  page.once("dialog", (d) => d.accept());
  await page.getByLabel("Delete permanently").first().click({ force: true });
  await expect
    .poll(async () =>
      (
        await request.get("/api/staging/" + id, {
          headers: { "Staging-Owner": "local/local" },
        })
      ).status(),
    )
    .toBe(404);
  expect(await size(staged(id))).toBe(0);
  expect((await live(page)).record).toBeUndefined();
});

test("A lost PATCH acknowledgement and an offline stop resume from the journal after reload", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(85000);
  let lost = 0;
  await page.route("**/api/staging/*", async (route) => {
    if (route.request().method() === "PATCH" && !lost) {
      const result = await route.fetch();
      expect(result.ok()).toBe(true);
      lost++;
      return route.abort("failed");
    }
    await route.continue();
  });
  const id = await startStagedCamera(page);
  expect(lost).toBe(1);
  await context.setOffline(true);
  await expect
    .poll(
      async () => {
        const { record, journal } = await live(page);
        return journal.fragments - record.sent;
      },
      { timeout: 15000 },
    )
    .toBeGreaterThan(1);
  await page.keyboard.press("Alt+s");
  await expect(
    button(page, "Play").or(button(page, "Open in Studio")),
  ).toBeVisible({ timeout: 20000 });
  const before = await live(page);
  expect(before.record.sealed).toBe(false);
  await page.close();
  await context.setOffline(false);
  const other = await context.newPage();
  await other.goto("/");
  await expect
    .poll(async () => (await live(other)).record?.sealed, { timeout: 25000 })
    .toBe(true);
  expect((await live(other)).record.id).toBe(id);
  expect(sha(await readFile(staged(id)))).toBe(before.journal.sha);
  await click(other, "Recording settings");
  await expect(
    other.getByLabel("Upload to this server while recording"),
  ).not.toBeChecked();
  const removed = await request.delete("/api/staging/" + id, {
    headers: { "X-Ownvero": "1", "Staging-Owner": "local/local" },
  });
  expect(removed.ok()).toBe(true);
});

test("Default recording leaves the server untouched and separate tracks disable private uploads", async ({
  page,
}) => {
  const requests = [];
  page.on("request", (r) => {
    if (new URL(r.url()).pathname.startsWith("/api/staging"))
      requests.push(r.url());
  });
  await page.goto("/");
  await page.getByLabel("Recording mode").selectOption("Camera");
  await click(page, "Microphone");
  await click(page, "Recording settings");
  const option = page.getByLabel("Upload to this server while recording");
  await option.click();
  await expect(option).toBeChecked();
  await page.getByLabel("Record separate tracks").check();
  await expect(option).toBeDisabled();
  await expect(option).not.toBeChecked();
  await page.getByLabel("Record separate tracks").uncheck();
  await click(page, "Done");
  await click(page, "Start recording");
  await expect(page.getByLabel("Recording in progress")).toBeVisible();
  await page.waitForTimeout(2400);
  await page.keyboard.press("Alt+s");
  await expect(
    button(page, "Play").or(button(page, "Open in Studio")),
  ).toBeVisible({ timeout: 20000 });
  expect((await live(page)).record).toBeUndefined();
  expect(requests).toEqual([]);
});

test("An account change blocks both staged publication and ordinary upload fallback", async ({
  page,
  request,
}) => {
  test.setTimeout(70000);
  const id = await startStagedCamera(page);
  await page.waitForTimeout(1300);
  await page.keyboard.press("Alt+s");
  const prompt = button(page, "Open in Studio");
  await expect(button(page, "Play").or(prompt)).toBeVisible({ timeout: 20000 });
  if (await prompt.isVisible()) await prompt.click();
  await expect
    .poll(async () => (await live(page)).record?.sealed, { timeout: 15000 })
    .toBe(true);
  const before = await (await request.get("/api/shares")).json();
  const posts = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
  });
  await click(page, "Share");
  for (const sealed of [true, false]) {
    await page.evaluate(async (sealed) => {
      // Represent the same durable queue opened by a different publisher.
      const db = await new Promise((resolve) => {
        const r = indexedDB.open("ownvero");
        r.onsuccess = () => resolve(r.result);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction("uploads", "readwrite");
        const r = tx.objectStore("uploads").openCursor();
        r.onsuccess = () => {
          const c = r.result;
          if (c?.value.live)
            c.update({ ...c.value, owner: "other/actor", sealed });
          else c?.continue();
        };
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      db.close();
    }, sealed);
    const response = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        r.url().endsWith(sealed ? "/publish" : "/api/uploads"),
    );
    await click(page, "Publish link");
    expect((await response).status()).toBe(403);
    await expect(page.getByText(/account changed/i)).toBeVisible();
    expect(posts.filter((p) => p === "/api/uploads").length).toBe(
      sealed ? 0 : 1,
    );
  }
  expect(await (await request.get("/api/shares")).json()).toEqual(before);
  expect(
    (
      await request.delete("/api/staging/" + id, {
        headers: { "X-Ownvero": "1", "Staging-Owner": "local/local" },
      })
    ).ok(),
  ).toBe(true);
});
