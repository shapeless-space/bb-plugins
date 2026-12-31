import { it, expect } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import plugin from "./server";
import { initials, defaults, ink } from "./model";
it.each([
  ["bb-plugins", "BP"],
  ["HomeKit", "HK"],
  ["Open API Studio", "OA"],
  ["école", "ÉC"],
  ["Проект Дом", "ПД"],
  ["東京", "東京"],
  ["Q", "Q"],
  ["---", "?"],
])("initials for %s", (name, result) => expect(initials(name)).toBe(result));
it("uses legible foregrounds", () => {
  expect(ink("#ffff00")).toBe("#000");
  expect(ink("#000099")).toBe("#fff");
});
it("saves project-specific choices, rejects malformed input and resets independently", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "project-badges" });
  try {
    await plugin(bb);
    const call = harness.behavior.callRpc;
    const style = { ...defaults("a"), threads: "#123456", icon: "Rocket" };
    await call("save", { id: "a", style });
    await call("save", { id: "b", style: defaults("b") });
    for (const patch of [
      { color: "red" },
      { threads: "foo" },
      { icon: "constructor" },
    ])
      await expect(
        call("save", { id: "a", style: { ...style, ...patch } }),
      ).rejects.toThrow();
    await call("save", { id: "b", style: null });
    await bb.storage.kv.set("project:broken", { icon: "oops" });
    expect(await call("list", null)).toEqual([{ id: "a", style }]);
  } finally {
    await harness.lifecycle.dispose();
  }
});
