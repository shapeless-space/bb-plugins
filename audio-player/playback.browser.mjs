import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { chromium } from "playwright-core";

test("a recycled chat row keeps playing and reclaims the same audio element", async (t) => {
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
  const controls = stripTypeScriptTypes(await readFile("controls.ts", "utf8"));
  const css = await readFile("player.css", "utf8");
  const clip = await readFile("demo.mp3");
  let version = "first";
  await page.route("http://audio.test/**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<meta name="viewport" content="width=device-width"><main></main>',
      });
    if (url.pathname === "/controls")
      return route.fulfill({ contentType: "text/javascript", body: controls });
    if (url.pathname === "/playback.js")
      return route.fulfill({ contentType: "text/javascript", body: code });
    if (url.searchParams.has("info"))
      return route.fulfill({ json: { version } });
    if (url.searchParams.get("version") !== version)
      return route.fulfill({ status: 412 });
    const start = Number(
      route
        .request()
        .headers()
        .range?.match(/^bytes=(\d+)-/)?.[1] ?? 0,
    );
    return route.fulfill({
      status: 206,
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${clip.length - 1}/${clip.length}`,
      },
      contentType: "audio/mpeg",
      body: clip.subarray(start),
    });
  });
  await page.goto("http://audio.test/");
  await page.addStyleTag({ content: css });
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
        "2026-12-30 23-36-17 - Beneath the Thaw - AMT.mp3",
      );
      window.recycle = () => {
        cleanup();
        slot.remove();
      };
    };
    window.mount();
  });
  await page.waitForSelector("audio[src]", { state: "attached" });
  await page.getByRole("button", { name: "Play", exact: true }).tap();
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.1,
    null,
    { timeout: 4000 },
  );
  assert.equal(
    await page.locator(".ba-name").innerText(),
    "Beneath the Thaw - AMT",
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Pause").tap();
  await button("Mute").tap();
  assert.equal(await page.locator("audio").evaluate((a) => a.muted), true);
  await button("Unmute").tap();
  const seek = page.getByRole("slider");
  await seek.press("Home");
  await seek.press("ArrowRight");
  assert.ok(
    await page
      .locator("audio")
      .evaluate((a) => Math.abs(a.currentTime - 0.1) < 0.01),
  );
  await button("Show native controls").tap();
  assert.ok(await page.locator("audio").isVisible());
  assert.ok(await page.locator("input").isHidden());
  assert.match(await page.locator(".ba-name").innerText(), /23-36-17.*mp3/);
  await button("Hide native controls").tap();
  await button("Play").tap();
  await page.evaluate(() => {
    window.original = document.querySelector("audio");
    window.time = window.original.currentTime;
    window.recycle();
  });
  await page
    .getByRole("button", { name: "Close player" })
    .waitFor({ timeout: 1500 });
  await page.waitForFunction(
    () => window.original.currentTime > window.time + 0.25,
    null,
    { timeout: 2000 },
  );
  // A desktop browser pane covers the right side below its toolbar.
  await page.setViewportSize({ width: 1100, height: 720 });
  await page.evaluate(() => {
    const header = document.createElement("header");
    header.style.width = "360px";
    const pane = document.createElement("aside");
    pane.style.cssText = "position:fixed;inset:88px 0 0 380px;z-index:9999";
    document.body.prepend(header, pane);
    const hidden = document.createElement("header");
    hidden.hidden = true;
    hidden.style.width = "360px";
    document.body.append(hidden);
    const unregisterHidden = window.playback.registerDock(hidden, "thr_test");
    const unregisterVisible = window.playback.registerDock(header, "thr_other");
    window.unregister = () => {
      unregisterHidden();
      hidden.remove();
      unregisterVisible();
    };
  });
  await page
    .locator("header:visible .ba-play")
    .click({ trial: true, timeout: 1500 });
  await page
    .getByRole("button", { name: "Close player" })
    .click({ trial: true, timeout: 1500 });
  assert.ok(
    await page.evaluate(() => {
      const header = document.querySelector("header");
      return (
        header.scrollWidth <= header.clientWidth &&
        header.contains(window.original) &&
        !window.original.paused
      );
    }),
  );
  await page
    .locator("header:visible")
    .evaluate((header) => (header.style.width = "200px"));
  assert.ok(
    await page.evaluate(() => {
      const clock = document.querySelector(".ba-meta span:last-child");
      const more = document.querySelector(".ba-more");
      return (
        clock.getBoundingClientRect().right <= more.getBoundingClientRect().left
      );
    }),
  );
  await page.evaluate(
    () => (document.querySelector("header[hidden]").hidden = false),
  );
  await page.locator("header:last-of-type .ba-play").waitFor({ timeout: 1500 });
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
    window.unregister();
    document.querySelector("header").remove();
    document.querySelector("aside").remove();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("button", { name: "Close player" })
    .tap({ timeout: 1500 });
  await page.evaluate(() => {
    window.playback.dispose();
  });
  assert.equal(await page.locator("audio").count(), 0);

  await page.evaluate(() => window.mount());
  await page.waitForSelector("audio[src]", { state: "attached" });
  version = "replacement";
  await page.getByRole("button", { name: "Play", exact: true }).tap();
  await page.getByText("Reload audio").tap({ timeout: 2500 });
  await page.waitForSelector('audio[src*="replacement"]', {
    state: "attached",
    timeout: 2500,
  });
  await page.getByRole("button", { name: "Play", exact: true }).tap();
  await page.waitForFunction(
    () => document.querySelector("audio").currentTime > 0.1,
    null,
    { timeout: 4000 },
  );
});
