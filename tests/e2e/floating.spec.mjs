import { test, expect } from "@playwright/test";

test("detached controls share the recorder and close safely without losing a take", async ({
  page,
  context,
}) => {
  // Exercise the popup path in an engine with or without Document PiP.
  await page.addInitScript(() =>
    Object.defineProperty(window, "documentPictureInPicture", {
      value: undefined,
    }),
  );
  await page.goto("/");
  await page.getByLabel("Recording mode").selectOption("Audio");
  const button = (p, name) => p.getByRole("button", { name, exact: true });
  await button(page, "Start recording").click();
  const float = async () => {
    const child = context.waitForEvent("page");
    await button(page, "Float controls").click();
    return child;
  };
  const first = await float();
  await button(first, "Mark chapter").click();
  await expect(button(page, "Mark chapter")).toHaveText("1");
  await button(first, "Pause").click();
  await expect(page.getByRole("heading", { name: "Paused" })).toBeVisible();
  await button(first, "Mute microphone").click();
  await expect(button(page, "Unmute microphone")).toBeVisible();
  await button(first, "Resume").click();
  await button(first, "Close controls").click();
  await expect.poll(() => first.isClosed()).toBe(true);
  await expect(
    page.getByRole("heading", { name: "Recording", exact: true }),
  ).toBeVisible();
  const second = await float();
  await button(second, "Unmute microphone").click();
  await page.waitForTimeout(1500);
  await button(second, "Stop").click();
  await expect(button(page, "Play")).toBeEnabled();
  await expect.poll(() => second.isClosed()).toBe(true);
});

if (process.env.TEST_DOCUMENT_PIP === "1") {
  test("Document Picture-in-Picture operates the live take and releases the child on stop", async ({
    page,
  }) => {
    await page.goto("/");
    const button = (name) => page.getByRole("button", { name, exact: true });
    expect(await page.evaluate(() => !!window.documentPictureInPicture)).toBe(
      true,
    );
    await page.getByLabel("Recording mode").selectOption("Audio");
    await button("Start recording").click();
    await button("Float controls").click();
    await expect(button("Close floating controls")).toBeVisible();
    const controls = await page.evaluateHandle(() =>
      window.documentPictureInPicture.window.document.querySelector("main"),
    );
    const act = (label) =>
      controls.evaluate((main, label) => {
        const button = Array.from(main.querySelectorAll("button")).find(
          (b) =>
            (b.getAttribute("aria-label") || b.textContent.trim()) === label,
        );
        if (!button || button.disabled) throw Error("Missing " + label);
        button.click();
      }, label);
    await act("Mark chapter");
    await expect(button("Mark chapter")).toHaveText("1");
    await act("Pause");
    await expect(page.getByRole("heading", { name: "Paused" })).toBeVisible();
    await act("Resume");
    await expect(
      page.getByRole("heading", { name: "Recording", exact: true }),
    ).toBeVisible();
    await page.waitForTimeout(1500);
    await act("Stop");
    await expect(button("Play")).toBeEnabled();
    await expect
      .poll(() => page.evaluate(() => !!window.documentPictureInPicture.window))
      .toBe(false);
  });
}
