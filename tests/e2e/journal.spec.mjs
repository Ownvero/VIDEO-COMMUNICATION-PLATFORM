import { test, expect } from "@playwright/test";
import { execFileSync } from "node:child_process";
const button = (p, name) => p.getByRole("button", { name, exact: true });

async function interrupted(page, context) {
  await page.goto("/");
  await page.getByLabel("Recording mode").selectOption("Camera");
  await button(page, "Start recording").click();
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise((resolve) => {
              const r = indexedDB.open("ownvero");
              r.onsuccess = () => {
                const req = r.result
                  .transaction("pending")
                  .objectStore("pending")
                  .getAll();
                req.onsuccess = () =>
                  resolve(req.result[0]?.source.chunks ?? 0);
                r.result.close();
              };
            }),
        ),
      { timeout: 18000 },
    )
    .toBeGreaterThanOrEqual(3);
  await page.close();
  const fresh = await context.newPage();
  await fresh.goto("/");
  await expect(button(fresh, "Recover")).toBeVisible();
  return fresh;
}

test("corrupt fragment stops recovery, preserves the journal and exports only the verified beginning", async ({
  page,
  context,
}) => {
  const fresh = await interrupted(page, context);
  await fresh.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("ownvero");
        r.onsuccess = () => {
          const tx = r.result.transaction(["pending", "chunks"], "readwrite");
          const req = tx.objectStore("pending").getAll();
          req.onsuccess = () => {
            const [{ source, integrity }] = req.result;
            if (integrity !== "sha256") return tx.abort();
            const chunks = tx.objectStore("chunks");
            const key = [source.id, 2];
            const third = chunks.get(key);
            third.onsuccess = () =>
              chunks.put(new Blob([new Uint8Array(third.result.size)]), key);
          };
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error);
          r.result.close();
        };
      }),
  );
  await button(fresh, "Recover").click();
  await expect(
    fresh.getByText(/Fragment 3 is missing or damaged/),
  ).toBeVisible();
  await fresh.reload();
  const downloading = fresh.waitForEvent("download");
  await button(fresh, "Save intact beginning").click();
  const path = await (await downloading).path();
  const frames = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-count_frames",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "csv=p=0",
      path,
    ],
    { encoding: "utf8" },
  );
  expect(Number(frames.trim())).toBeGreaterThan(1);
  await expect(button(fresh, "Recover")).toBeVisible();
  await expect(fresh.locator("article .open")).toHaveCount(0);
});

test("interrupted legacy WebM with a split final packet opens without modifying stored fragments", async ({
  page,
  context,
}) => {
  const fresh = await interrupted(page, context);
  // Simulate an older browser journal ending four bytes into an incomplete
  // SimpleBlock. The scanner must never pad it or extend the original bytes.
  const length = await fresh.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("ownvero");
        r.onsuccess = () => {
          const tx = r.result.transaction(["pending", "chunks"], "readwrite");
          const pending = tx.objectStore("pending");
          const req = pending.getAll();
          let length;
          req.onsuccess = () => {
            const [row] = req.result;
            delete row.integrity;
            const { source } = row;
            const tail = new Blob([Uint8Array.of(0xa3, 0x89, 0x81, 0)]);
            tx.objectStore("chunks").add(tail, [source.id, source.chunks++]);
            length = source.bytes += tail.size;
            pending.put(row, source.id);
          };
          tx.oncomplete = () => resolve(length);
          tx.onabort = () => reject(tx.error);
          r.result.close();
        };
      }),
  );
  await fresh.reload();
  await button(fresh, "Recover").click();
  await expect(button(fresh, "Play")).toBeEnabled();
  const sizes = await fresh.evaluate(
    () =>
      new Promise((resolve) => {
        const r = indexedDB.open("ownvero");
        r.onsuccess = () => {
          const tx = r.result.transaction(["projects", "chunks"]);
          const p = tx.objectStore("projects").getAll();
          const c = tx.objectStore("chunks").getAll();
          tx.oncomplete = () => {
            const [s] = p.result[0].sources;
            resolve({
              actual: c.result.reduce((sum, b) => sum + b.size, 0),
              stored: s.storedBytes,
              playable: s.bytes,
            });
          };
          r.result.close();
        };
      }),
  );
  expect(sizes.stored).toBe(length);
  expect(sizes.actual).toBe(length);
  expect(sizes.playable).toBeLessThanOrEqual(length - 4);
  await fresh.reload();
  await fresh.locator("article .open").click();
  await button(fresh, "Play").click();
  await expect(button(fresh, "Pause")).toBeVisible();
});
