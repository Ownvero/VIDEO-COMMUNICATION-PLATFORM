import { test, expect } from "@playwright/test";

test("Draft action items from local captions with timestamps and redaction", async ({
  page,
}) => {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await page.goto("/");
  await page
    .locator("input[type=file]")
    .first()
    .setInputFiles("tests/native-fixture.mp4");
  await expect(button("Play")).toBeEnabled();
  await button("Captions").click();
  await page.locator('input[accept=".srt,.vtt"]').setInputFiles({
    name: "meeting.vtt",
    mimeType: "text/vtt",
    buffer: Buffer.from(
      "WEBVTT\n\n00:00.000 --> 00:01.000\nThe demo gained traction.\n\n00:01.000 --> 00:02.000\nPlease contact sam@example.org on Friday.\n",
    ),
  });
  await expect(page.getByLabel("Caption text")).toHaveCount(2);
  await button("Notes").click();
  await page.getByLabel("Draft from transcript").selectOption("Action items");
  await button("Append draft").click();
  const notes = page.getByLabel("Private notes");
  await expect(notes).toHaveValue(
    "# Possible action items\n\n[00:01] Please contact [redacted] on Friday.",
  );
  await button("Captions").click();
  await expect(page.getByLabel("Caption text").last()).toHaveValue(
    "Please contact sam@example.org on Friday.",
  );
});
