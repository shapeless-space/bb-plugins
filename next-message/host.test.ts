import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildLeanCodexExecArgs,
  createCodexAnswerReader,
  createCodexRunner,
  hasProtectedSettings,
} from "./host.js";

const INPUT = { prompt: "hi", model: "gpt-6-luna", reasoningLevel: "low" };

describe("lean Codex arguments", () => {
  it("skips the user's config only when a model is named", () => {
    const named = buildLeanCodexExecArgs(INPUT, "/tmp/i.md", false);
    expect(named).toContain("--ephemeral");
    expect(named).toContain("--ignore-user-config");
    expect(named).toContain('model_instructions_file="/tmp/i.md"');
    expect(named).toContain("features.shell_tool=false");
    expect(named.at(-1)).toBe("-");
    for (const kept of [
      buildLeanCodexExecArgs({}, "/tmp/i.md", false),
      buildLeanCodexExecArgs(INPUT, "/tmp/i.md", true),
    ]) {
      expect(kept).not.toContain("--ignore-user-config");
    }
  });

  it("recognizes a config that decides where requests go or what is shared", () => {
    for (const config of [
      'model = "x"\nmodel_provider = "azure"',
      '[model_providers.proxy]\nbase_url = "https://proxy"',
      'openai_base_url = "https://proxy"',
      'profile = "work"',
      'forced_login_method = "api"',
      "[analytics]\nenabled = false",
      "analytics.enabled = false",
      "[feedback]\nenabled = false",
      "disable_response_storage = true",
    ]) {
      expect(hasProtectedSettings(config)).toBe(true);
    }
    expect(
      hasProtectedSettings(
        'model = "x"\n# model_provider = "azure"\n[mcp_servers.docs]\ncommand = "auth-proxy"\n[projects."/a/provider"]\ntrust_level = "trusted"',
      ),
    ).toBe(false);
  });
});

describe("Codex answer reader", () => {
  it("returns the last message once the turn completes, across split chunks", () => {
    const read = createCodexAnswerReader();
    const message = (text: string) =>
      `${JSON.stringify({ type: "item.completed", item: { type: "agent_message", text } })}\n`;
    expect(read(`not json\nnull\n${message("draft")}`)).toBeNull();
    const last = message('["Commit it"]');
    expect(read(last.slice(0, 20))).toBeNull();
    expect(read(last.slice(20))).toBeNull();
    expect(read('{"type":"turn.completed"}\n')).toBe('["Commit it"]');
  });
});

describe.skipIf(process.platform === "win32")("Codex runner", () => {
  let dir: string;
  let work: string;
  const originalPath = process.env.PATH;
  const originalCodexHome = process.env.CODEX_HOME;

  /** Install a fake `codex` that logs which kind of request it got. */
  async function fakeCodex(lean: string, full: string) {
    const file = path.join(dir, "codex");
    await writeFile(
      file,
      `#!/bin/sh
cat > /dev/null
echo "$*" > "${dir}/args"
case " $* " in
  *" --json "*) echo lean >> "${dir}/calls"; ${lean} ;;
  *) echo full >> "${dir}/calls"; ${full} ;;
esac
`,
    );
    await chmod(file, 0o755);
  }
  const usedConfig = async () =>
    !(await readFile(path.join(dir, "args"), "utf8")).includes(
      "--ignore-user-config",
    );
  const calls = async () =>
    (await readFile(path.join(dir, "calls"), "utf8")).trim().split("\n");
  const run = (
    runner: ReturnType<typeof createCodexRunner>,
    signal = new AbortController().signal,
  ) => runner(INPUT, work, signal);

  const ANSWER = `echo '{"type":"item.completed","item":{"type":"agent_message","text":"lean answer"}}'; echo '{"type":"turn.completed"}'`;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "nm-codex-"));
    work = await mkdtemp(path.join(tmpdir(), "nm-work-"));
    process.env.PATH = `${dir}:${originalPath}`;
    process.env.CODEX_HOME = dir;
  });
  afterEach(async () => {
    process.env.PATH = originalPath;
    if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = originalCodexHome;
    await rm(dir, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  });

  it("returns the answer without waiting for Codex to exit, then cleans up", async () => {
    await fakeCodex(`${ANSWER}; sleep 1`, "echo full answer");
    const started = Date.now();
    expect(await run(createCodexRunner())).toEqual({ output: "lean answer" });
    expect(Date.now() - started).toBeLessThan(900);
    expect(await calls()).toEqual(["lean"]);
    await vi.waitFor(async () => expect(await readdir(work)).toEqual([]), {
      timeout: 4000,
    });
  });

  it("keeps the user's config when it routes requests elsewhere", async () => {
    await fakeCodex(ANSWER, "echo full answer");
    await run(createCodexRunner());
    expect(await usedConfig()).toBe(false);
    await writeFile(path.join(dir, "config.toml"), 'model_provider = "azure"');
    expect(await run(createCodexRunner())).toEqual({ output: "lean answer" });
    expect(await usedConfig()).toBe(true);
  });

  it("falls back to the full request, pauses lean after two failures, and tries again later", async () => {
    await fakeCodex("echo bad flag >&2; exit 2", "echo full answer");
    let now = 0;
    const runner = createCodexRunner(() => now);
    const fellBack = {
      output: "full answer",
      leanError: expect.stringContaining("bad flag"),
    };
    const first = await run(runner);
    expect(first).toEqual(fellBack);
    expect(first.leanError).not.toContain("hour");
    // The log must say that it stops trying, not only that it failed.
    expect((await run(runner)).leanError).toMatch(/bad flag.*for an hour/s);
    now += 59 * 60_000;
    expect(await run(runner)).toEqual({ output: "full answer" });
    expect(await calls()).toEqual(["lean", "full", "lean", "full", "full"]);

    now += 2 * 60_000;
    expect((await run(runner)).leanError).toMatch(/for an hour/);
    await fakeCodex(ANSWER, "echo full answer");
    now += 61 * 60_000;
    expect(await run(runner)).toEqual({ output: "lean answer" });
    expect(await run(runner)).toEqual({ output: "lean answer" });
  });

  it("keeps trying lean when the full request fails too", async () => {
    await fakeCodex("exit 1", "echo limit reached >&2; exit 1");
    const runner = createCodexRunner();
    for (let i = 0; i < 3; i += 1) {
      await expect(run(runner)).rejects.toThrow(/limit reached/);
    }
    expect((await calls()).filter((call) => call === "lean")).toHaveLength(3);
  });

  it("falls back when lean exits without an answer", async () => {
    await fakeCodex("true", "echo full answer");
    expect(await run(createCodexRunner())).toMatchObject({
      output: "full answer",
    });
  });

  it("does not fall back after a cancel", async () => {
    await fakeCodex("sleep 2", "echo full answer");
    const controller = new AbortController();
    const pending = run(createCodexRunner(), controller.signal);
    const cancelled = expect(pending).rejects.toThrow("cancelled");
    await vi.waitFor(async () => expect(await calls()).toEqual(["lean"]));
    controller.abort(new Error("cancelled"));
    await cancelled;
    expect(await calls()).toEqual(["lean"]);
  });
});
