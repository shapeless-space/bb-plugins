import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright-core";

test("a recycled chat row keeps playing and reclaims the same native controls", async (t) => {
  const browser = await chromium.launch({
    channel: "chrome",
    args: ["--mute-audio"],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const code = stripTypeScriptTypes(await readFile("playback.ts", "utf8"));
  const clip = await readFile("demo.mp3");
  let version = "first";
  await page.route("http://audio.test/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<meta name="viewport" content="width=device-width"><main></main>',
      });
    if (url.pathname === "/playback.js")
      return route.fulfill({ contentType: "text/javascript", body: code });
    if (url.searchParams.has("info"))
      return route.fulfill({ json: { version } });
    if (url.searchParams.get("version") !== version)
      return route.fulfill({ status: 412 });
    return route.fulfill({ contentType: "audio/mpeg", body: clip });
  });
  await page.goto("http://audio.test/");
  await page.evaluate(async () => {
    const { createPlayback } = await import("/playback.js");
    window.playback = createPlayback();
    window.mount = () => {
      const slot = document.createElement("div");
      document.querySelector("main").append(slot);
      const cleanup = window.playback.mount(
        slot,
        "thr_test",
        "msg",
        "demo.mp3",
      );
      window.recycle = () => {
        cleanup();
        slot.remove();
      };
    };
    window.mount();
  });
  await page.waitForSelector("audio[src]");
  await page.locator("audio").tap({ position: { x: 22, y: 25 } });
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.1,
    null,
    { timeout: 4000 },
  );
  await page.evaluate(() => {
    window.original = document.querySelector("audio");
    window.time = window.original.currentTime;
    window.recycle();
  });
  await page.getByText("Close player").waitFor({ timeout: 1500 });
  await page.waitForFunction(
    () => window.original.currentTime > window.time + 0.25,
    null,
    { timeout: 2000 },
  );
  await page.evaluate(() => window.mount());
  assert.ok(
    await page.evaluate(
      () =>
        window.original === document.querySelector("main audio") &&
        !window.original.paused,
    ),
  );
  await page.evaluate(() => {
    window.recycle();
    window.playback.dispose();
  });
  assert.equal(await page.locator("audio").count(), 0);

  await page.evaluate(() => window.mount());
  await page.waitForSelector("audio[src]");
  version = "replacement";
  await page.locator("audio").tap({ position: { x: 22, y: 25 } });
  await page.getByText("Reload audio").tap({ timeout: 2500 });
  await page.waitForSelector('audio[src*="replacement"]', { timeout: 2500 });
  await page.locator("audio").tap({ position: { x: 22, y: 25 } });
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.1,
    null,
    { timeout: 4000 },
  );
});
