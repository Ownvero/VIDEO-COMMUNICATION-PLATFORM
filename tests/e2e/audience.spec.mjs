import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { config, randomId } from "../../server/auth.mjs";
import { start } from "../../server/index.mjs";

const click = (page, name) =>
  page.getByRole("button", { name, exact: true }).click();
const headers = { "X-Ownvero": "1" };

async function importVideo(page) {
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeEnabled();
  await click(page, "Share");
}

test("publish a listed video, brand the viewer, count playback, embed across origins and revoke", async ({
  page,
  browser,
}) => {
  const frameHost = createServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end("<!doctype html><title>Another origin</title>");
  });
  frameHost.listen(0, "127.0.0.1");
  await once(frameHost, "listening");
  const guest = await browser.newPage({
    viewport: { width: 320, height: 700 },
  });
  let token;
  try {
    await page.goto("/");
    await importVideo(page);
    await expect(page.getByLabel("Who can watch")).toHaveValue("unlisted");
    await page.getByLabel("Who can watch").selectOption("public");
    await click(page, "Publish link");
    const url = await page.getByLabel("Share URL").inputValue();
    token = url.split("/").pop();
    await page.goto(url);
    await click(page, "Edit shared link");
    await page.getByLabel("Published title").fill("New features");
    await page.getByText("Brand and call to action").click();
    await page.getByLabel("Brand name").fill("Studio & Co");
    await page.getByLabel("Button label").fill("Book a demo");
    await page.getByLabel("Destination URL").fill("https://example.org/demo");
    await click(page, "Save changes");
    await expect(page.getByRole("dialog")).toBeHidden();
    await guest.goto(new URL("/public", url).href);
    await guest.getByLabel("Filter loaded videos").fill("Studio & Co");
    await guest.getByRole("link", { name: /New features/ }).click();
    await expect(guest.getByText("Studio & Co", { exact: true })).toBeVisible();
    const action = guest.getByRole("link", { name: "Book a demo" });
    await expect(action).toHaveAttribute("href", "https://example.org/demo");
    expect(
      await guest.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(320);
    const player = guest.locator("video");
    await player.evaluate(async (v) => {
      v.muted = true;
      await v.play();
      v.pause();
      await v.play();
    });
    await expect.poll(() => player.evaluate((v) => v.ended)).toBe(true);
    // Keep the external destination entirely off the network.
    await guest
      .context()
      .route("https://example.org/demo", (route) =>
        route.fulfill({ body: "Booked" }),
      );
    const popup = guest.waitForEvent("popup");
    await action.click();
    await (await popup).close();
    await expect
      .poll(async () => {
        const links = await (await page.request.get("/api/shares")).json();
        return links.find((link) => link.token === token).playback;
      })
      .toEqual({ plays: 1, finishes: 1, clicks: 1 });
    await page.goto("/");
    await click(page, "Shared links");
    const item = page
      .locator(".managedLink")
      .filter({ hasText: "New features" });
    await expect(
      item.getByRole("button", { name: "Copy embed code" }),
    ).toBeVisible();
    await guest.goto("http://127.0.0.1:" + frameHost.address().port);
    await guest.evaluate(
      (src) => {
        const iframe = document.createElement("iframe");
        iframe.src = src;
        document.body.append(iframe);
      },
      new URL("/embed/" + token, url).href,
    );
    const frame = guest.frameLocator("iframe");
    await expect(
      frame.getByRole("link", { name: /Studio & Co/ }),
    ).toBeVisible();
    await expect
      .poll(() => frame.locator("video").evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(1);
    await expect(frame.locator("button,form,script")).toHaveCount(0);
    page.once("dialog", (dialog) => dialog.accept());
    await item.getByRole("button", { name: "Revoke link" }).click();
    await expect(item).toHaveCount(0);
    await guest.reload();
    expect(
      (await guest.goto(new URL("/embed/" + token, url).href)).status(),
    ).toBe(404);
    token = null;
  } finally {
    if (token) await page.request.delete("/api/shares/" + token, { headers });
    frameHost.close();
    await guest.close();
  }
});

test("a workspace video requires a team session before playback and remains absent from the public library", async ({
  page,
  browser,
}) => {
  const data = await mkdtemp(join(tmpdir(), "ownvero-team-e2e-"));
  const path = join(data, "workspaces");
  const keys = [randomId(), randomId()];
  await writeFile(
    path,
    JSON.stringify(
      keys.map((key, i) => ({
        key,
        workspace: "design",
        actor: "member" + i,
        role: i ? "reviewer" : "publisher",
      })),
    ),
  );
  const server = await start(
    config({ PORT: "0", DATA_DIR: data, WORKSPACES_FILE: path }),
  );
  const origin = "http://127.0.0.1:" + server.address().port;
  const guest = await browser.newPage();
  try {
    await page.goto(origin);
    await importVideo(page);
    await page.getByLabel("Publishing key").fill(keys[0]);
    await click(page, "Sign in to workspace");
    await page.getByLabel("Who can watch").selectOption("team");
    await click(page, "Publish link");
    const url = await page.getByLabel("Share URL").inputValue();
    await guest.goto(origin + "/public");
    await expect(
      guest.getByText("No videos have been published here yet."),
    ).toBeVisible();
    await guest.goto(url);
    await expect(guest.locator("video")).toHaveCount(0);
    await guest.getByLabel("Workspace key").fill(keys[1]);
    await click(guest, "Sign in to workspace");
    await expect
      .poll(() => guest.locator("video").evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(1);
    await expect(
      guest.getByRole("button", { name: "Edit shared link" }),
    ).toHaveCount(0);
    await guest.goto(origin + "/team");
    await expect(guest.locator(".directoryVideo")).toHaveAttribute("href", url);
    await guest.goto(origin + "/");
    await click(guest, "Shared links");
    await expect(
      guest.getByRole("link", { name: "Workspace library" }),
    ).toHaveAttribute("href", "/team");
    await expect(
      guest.getByText("Reviewer access", { exact: true }),
    ).toBeVisible();
    // A click is not proof the server has revoked the session. Check the
    // acknowledgement and visible sign-in form before requesting the link.
    const revoked = guest.waitForResponse(
      (response) =>
        response.url() === origin + "/api/session" &&
        response.request().method() === "DELETE",
    );
    await click(guest, "Sign out of workspace");
    const response = await revoked;
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ authorized: false });
    await expect(guest.getByLabel("Publishing key")).toBeVisible();
    await guest.goto(url);
    await expect(guest.locator("video")).toHaveCount(0);
    await expect(guest.getByLabel("Workspace key")).toBeVisible();
  } finally {
    await guest.close();
    const closed = once(server, "close");
    server.close();
    await closed;
    await server.closedDatabase;
    await rm(data, { recursive: true, force: true });
  }
});

// Linux WebKit's GStreamer cannot demux the bundled WebM from a local
// file. Grow the real MP4 fixture across the same upload boundary with
// a legal free box after ftyp. Both stco tables move by exactly its size.
async function multipartMP4(size) {
  const file = await readFile("tests/native-fixture.mp4");
  const first = file.readUInt32BE(0);
  expect(file.toString("ascii", 4, 8)).toBe("ftyp");
  const padding = Buffer.alloc(size, 0x35);
  padding.writeUInt32BE(size);
  padding.write("free", 4);
  let tables = 0;
  for (
    let at = file.indexOf("stco");
    at > 0;
    at = file.indexOf("stco", at + 4)
  ) {
    tables++;
    for (let i = 0; i < file.readUInt32BE(at + 8); i++) {
      const pos = at + 12 + i * 4;
      file.writeUInt32BE(file.readUInt32BE(pos) + size, pos);
    }
  }
  expect(tables).toBe(2);
  return Buffer.concat([
    file.subarray(0, first),
    padding,
    file.subarray(first),
  ]);
}

// WebKit can bypass Playwright routing for Blob request bodies. Pause
// the second PATCH before fetch and the completion response after fetch.
// The browser still sends every accepted byte to the real server.
async function pauseWebKitUpload(page, boundary) {
  await page.evaluate((boundary) => {
    const send = window.fetch;
    window.fetch = (url, init) => {
      if (
        init?.method === "PATCH" &&
        Number(new Headers(init.headers).get("Upload-Offset")) === boundary
      ) {
        window.secondPart = true;
        return new Promise((_, reject) =>
          init.signal.addEventListener("abort", () =>
            reject(init.signal.reason),
          ),
        );
      }
      return send(url, init);
    };
  }, boundary);
}
async function pauseWebKitCompletion(page) {
  await page.evaluate(() => {
    const send = window.fetch;
    window.fetch = async (url, init) => {
      const res = await send(url, init);
      if (
        init?.method === "POST" &&
        String(url).endsWith("/complete") &&
        !window.published
      ) {
        window.published = await res.json();
        return new Promise((_, reject) =>
          init.signal.addEventListener("abort", () =>
            reject(init.signal.reason),
          ),
        );
      }
      return res;
    };
  });
}

test("resume a multi-part upload, protect a completed link on conflict and release staged data", async ({
  page,
  browserName,
}) => {
  const boundary = 4 * 1024 * 1024;
  const webkit = browserName === "webkit";
  const path = "public/walkthrough.webm";
  const movie = webkit ? await multipartMP4(boundary) : await readFile(path);
  expect(movie.length).toBeGreaterThan(boundary);
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles(
      webkit
        ? { name: "multipart.mp4", mimeType: "video/mp4", buffer: movie }
        : path,
    );
  await click(page, "Share");
  const paused = Promise.withResolvers(),
    release = Promise.withResolvers();
  const published = Promise.withResolvers(),
    close = Promise.withResolvers();
  let token;
  try {
    if (webkit) await pauseWebKitUpload(page, boundary);
    else
      await page.route("**/api/uploads/*", async (route) => {
        const req = route.request();
        if (
          req.method() === "PATCH" &&
          Number(req.headers()["upload-offset"]) === boundary
        ) {
          paused.resolve();
          await release.promise;
          await route.abort().catch(() => {});
        } else await route.continue();
      });
    await click(page, "Publish link");
    if (webkit) await page.waitForFunction(() => window.secondPart);
    else await paused.promise;
    await click(page, "Stop and close");
    release.resolve();
    if (!webkit) await page.unroute("**/api/uploads/*");
    // Drop the response after the real server has committed publication.
    if (!webkit)
      await page.route(
        "**/api/uploads/*/complete",
        async (route) => {
          const completed = await route.fetch();
          published.resolve(await completed.json());
          await close.promise;
          await route.abort().catch(() => {});
        },
        { times: 1 },
      );
    await page.reload();
    if (webkit) await pauseWebKitCompletion(page);
    await page.locator("article .open").click();
    await click(page, "Share");
    await click(page, "Resume upload");
    if (webkit) {
      await page.waitForFunction(() => window.published);
      ({ token } = await page.evaluate(() => window.published));
    } else ({ token } = await published.promise);
    expect(token).toMatch(/^[\w-]{32}$/);
    await click(page, "Close and check later");
    close.resolve();
    await click(page, "Share");
    page.once("dialog", (dialog) => dialog.accept());
    await click(page, "Discard upload");
    await expect(
      page.getByText(/server is busy or this video has already published/),
    ).toBeVisible();
    await click(page, "Resume upload");
    await expect(page.getByLabel("Share URL")).toHaveValue(
      new RegExp("/s/" + token + "$"),
    );
    const media = await page.request.get("/api/shares/" + token + "/media");
    expect(media.status()).toBe(200);
    expect((await media.body()).equals(movie)).toBe(true);
    const count = await page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = indexedDB.open("ownvero");
        req.onsuccess = () => resolve(req.result);
      });
      return new Promise((resolve) => {
        const req = db.transaction("uploads").objectStore("uploads").count();
        req.onsuccess = () => resolve(req.result);
      });
    });
    expect(count).toBe(0);
  } finally {
    release.resolve();
    close.resolve();
    if (token) await page.request.delete("/api/shares/" + token, { headers });
  }
});

test("publish an edited cut with playable output when MediaRecorder is unavailable", async ({
  page,
}) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, "MediaRecorder", {
      value: undefined,
      configurable: true,
    }),
  );
  let token;
  try {
    await page.goto("/");
    await page
      .locator("input[type=file]")
      .first()
      .setInputFiles("tests/native-fixture.mp4");
    await page.getByLabel("Text overlay").fill("Rendered draft");
    await click(page, "Share");
    await click(page, "Publish link");
    const url = await page.getByLabel("Share URL").inputValue();
    token = url.split("/").pop();
    const media = await page.request.get("/api/shares/" + token + "/media");
    expect(media.status()).toBe(200);
    expect(media.headers()["content-type"]).toBe("video/mp4");
    expect(
      (await media.body()).equals(await readFile("tests/native-fixture.mp4")),
    ).toBe(false);
    await page.goto(url);
    await expect
      .poll(() => page.locator("video").evaluate((v) => v.readyState))
      .toBeGreaterThanOrEqual(2);
  } finally {
    if (token) await page.request.delete("/api/shares/" + token, { headers });
  }
});
