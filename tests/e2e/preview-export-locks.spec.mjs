import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

const entry = (id) => ({
  id,
  name: id + ".mp4",
  projectId: "previous-project",
  title: id,
  preset: { container: "mp4", height: 0, fps: 30, quality: "balanced" },
  started: Date.now(),
});
const legacy = (page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem("ownvero.exports")));
const files = (page) =>
  page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle("exports");
    const names = [];
    for await (const name of folder.keys()) names.push(name);
    return names.sort();
  });

test("preview file and journal survive another tab's cleanup until the owner exits", async ({
  page,
  context,
}) => {
  // Keep Studio unmounted in the preview tab. Use the preview's actual
  // OPFS path, lock name and localStorage format with a real MP4.
  await page.goto("/healthz");
  const movie = (await readFile("tests/native-fixture.mp4")).toString("base64");
  const live = entry("preview-live");
  await page.evaluate(
    async ({ rows, movie }) => {
      const root = await navigator.storage.getDirectory();
      const folder = await root.getDirectoryHandle("exports", { create: true });
      const bytes = Uint8Array.from(atob(movie), (x) => x.charCodeAt(0));
      for (const row of rows) {
        const handle = await folder.getFileHandle(row.id, { create: true });
        const out = await handle.createWritable();
        await out.write(bytes);
        await out.close();
        if (row === rows[0]) window.previewFile = await handle.getFile();
      }
      await new Promise((ready, reject) => {
        void navigator.locks
          .request("ownvero-export:" + rows[0].id, async () => {
            ready();
            await new Promise(() => {});
          })
          .catch(reject);
      });
      localStorage.setItem("ownvero.exports", JSON.stringify(rows));
    },
    { rows: [live, entry("preview-abandoned")], movie },
  );

  const other = await context.newPage();
  await other.goto("/");
  await expect.poll(() => files(other)).toEqual([live.id]);
  await expect(other.locator(".exportJob")).toHaveCount(1);
  await expect(other.locator(".exportJob")).toContainText(
    "preview-abandoned.mp4",
  );
  expect(await legacy(other)).toEqual([live]);
  const saved = await page.evaluate(async () => {
    const bytes = new Uint8Array(await window.previewFile.arrayBuffer());
    let text = "";
    for (const b of bytes) text += String.fromCharCode(b);
    return btoa(text);
  });
  expect(saved).toBe(movie);

  await page.close();
  await other.reload();
  await expect(other.locator(".exportJob")).toHaveCount(2);
  await expect.poll(() => files(other)).toEqual([]);
  expect(await legacy(other)).toBeNull();
});

test("preview completion during migration cannot resurrect work or erase a new journal entry", async ({
  page,
}) => {
  await page.goto("/healthz");
  const former = entry("finishing");
  const next = entry("fresh");
  await page.evaluate((row) => {
    localStorage.setItem("ownvero.exports", JSON.stringify([row]));
  }, former);
  await page.addInitScript((next) => {
    const request = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = (name, ...args) => {
      if (name === "ownvero-export:finishing") {
        localStorage.setItem("ownvero.exports", JSON.stringify([next]));
        window.completed = true;
      }
      return request(name, ...args);
    };
  }, next);
  await page.goto("/");
  await page.waitForFunction(() => window.completed);
  await expect(page.locator(".exportJob")).toHaveCount(0);
  expect(await legacy(page)).toEqual([next]);
  await page.reload();
  await expect(page.locator(".exportJob")).toHaveCount(1);
  await expect(page.locator(".exportJob")).toContainText("fresh.mp4");
});

test("finished Studio exports remain locked for preview readers until dismissal", async ({
  page,
}) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await button("Export").click();
  const first = page.waitForEvent("download");
  await button("Precise MP4").click();
  await first;
  const held = () =>
    page.evaluate(async () =>
      (await navigator.locks.query()).held.map((l) => l.name),
    );
  const [file] = await files(page);
  expect(file).toBeTruthy();
  const names = ["ownvero.file." + file, "ownvero-export:" + file];
  for (const name of names) expect(await held()).toContain(name);
  await button("Dismiss").click();
  for (const name of names) await expect.poll(held).not.toContain(name);
  await expect.poll(() => files(page)).toEqual([]);
});
