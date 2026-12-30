import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import {
  hostContract,
  type CodexCompleteInput,
  type CodexCompleteOutput,
} from "./host-contract.js";

const MAX_STDERR_BYTES = 8 * 1024;
const MAX_STDOUT_BYTES = 256 * 1024;
const KILL_GRACE_MS = 2_000;
const EXIT_GRACE_MS = 10_000;
const MAX_LEAN_FAILURES = 2;
const LEAN_PAUSE_MS = 60 * 60_000;

/** Codex features a one-shot text answer never needs. Each adds tokens or time. */
const UNUSED_CODEX_FEATURES = [
  "apps",
  "browser_use",
  "browser_use_external",
  "code_mode_host",
  "computer_use",
  "goals",
  "hooks",
  "image_generation",
  "in_app_browser",
  "memories",
  "multi_agent",
  "plugins",
  "remote_plugin",
  "shell_snapshot",
  "shell_tool",
];

const LEAN_INSTRUCTIONS =
  "Answer immediately with only the requested output. Never call tools.\n";

function modelArgs(input: Omit<CodexCompleteInput, "prompt">): string[] {
  const args: string[] = [];
  if (input.model?.trim()) {
    args.push("--model", input.model.trim());
  }
  if (input.reasoningLevel?.trim()) {
    args.push(
      "-c",
      `model_reasoning_effort=${JSON.stringify(input.reasoningLevel.trim())}`,
    );
  }
  if (input.serviceTier?.trim()) {
    args.push(
      "-c",
      `service_tier=${JSON.stringify(input.serviceTier.trim())}`,
    );
  }
  return args;
}

const BASE_ARGS = [
  "exec",
  "--ephemeral",
  "--sandbox",
  "read-only",
  "--skip-git-repo-check",
  "--color",
  "never",
];

/**
 * Build broadly compatible `codex exec --ephemeral` arguments (Codex CLI >=0.136).
 * Uses `-c` config overrides for reasoning effort and service tier so older
 * Codex CLI versions that lack newer dedicated flags still work.
 */
export function buildCodexExecArgs(
  input: Omit<CodexCompleteInput, "prompt">,
  outputFilePath: string,
): string[] {
  return [
    ...BASE_ARGS,
    "--output-last-message",
    outputFilePath,
    ...modelArgs(input),
    "-",
  ];
}

const PROTECTED_SETTING =
  /^\s*\[*\s*["']?[\w.-]*(?:provider|profile|base_url|auth|login|workspace_id|proxy|network|otel|analytics|feedback|telemetry|storage)/im;

/**
 * Whether a Codex config decides where requests go, how they sign in, or what
 * is shared or stored. Ignoring such a config would still succeed, but go
 * against the user's choice.
 */
export function hasProtectedSettings(configToml: string): boolean {
  return PROTECTED_SETTING.test(configToml);
}

async function mustKeepUserConfig(): Promise<boolean> {
  const codexHome = process.env.CODEX_HOME || path.join(homedir(), ".codex");
  try {
    return hasProtectedSettings(
      await readFile(path.join(codexHome, "config.toml"), "utf8"),
    );
  } catch (err) {
    // No config is fine to ignore. One that cannot be read is not.
    return (err as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

/**
 * The same request without Codex's own instructions and tools and, where that
 * is safe, the user's config: about 70% fewer input tokens. Prints events as
 * JSON lines.
 */
export function buildLeanCodexExecArgs(
  input: Omit<CodexCompleteInput, "prompt">,
  instructionsPath: string,
  keepUserConfig: boolean,
): string[] {
  return [
    ...BASE_ARGS,
    "--json",
    // Without an explicit model, the config is what names one.
    ...(input.model?.trim() && !keepUserConfig
      ? ["--ignore-user-config", "--ignore-rules"]
      : []),
    "-c",
    `model_instructions_file=${JSON.stringify(instructionsPath)}`,
    "-c",
    'web_search="disabled"',
    ...UNUSED_CODEX_FEATURES.flatMap((name) => ["-c", `features.${name}=false`]),
    ...modelArgs(input),
    "-",
  ];
}

function appendCapped(
  current: string,
  chunk: string,
  maxBytes: number,
): string {
  const combined = current + chunk;
  const buf = Buffer.from(combined, "utf8");
  if (buf.byteLength <= maxBytes) {
    return combined;
  }
  return buf.subarray(buf.byteLength - maxBytes).toString("utf8");
}

function terminateChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }, KILL_GRACE_MS);
  timer.unref();
}

/**
 * Quote an argument for cmd.exe when spawning `.cmd` shims on Windows.
 * Escapes `"` and cmd metacharacters inside double quotes.
 */
function quoteForWindowsShell(arg: string): string {
  if (/^[a-zA-Z0-9_./:=+-]+$/.test(arg)) {
    return arg;
  }
  return `"${arg.replace(/"/g, '\\"').replace(/%/g, "%%")}"`;
}

function spawnCodexProcess(args: string[], cwd: string): ChildProcess {
  if (process.platform === "win32") {
    const commandLine = ["codex", ...args.map(quoteForWindowsShell)].join(" ");
    return spawn(commandLine, [], {
      cwd,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
  }
  return spawn("codex", args, {
    cwd,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

const activeChildren = new Set<ChildProcess>();

function toError(reason: unknown): Error {
  return reason instanceof Error
    ? reason
    : new Error("Codex suggestion cancelled");
}

class CodexNotFoundError extends Error {}

/** Read the final answer from `codex exec --json` output as it streams in. */
export function createCodexAnswerReader(): (chunk: string) => string | null {
  let buffered = "";
  let answer: string | null = null;
  return (chunk) => {
    buffered += chunk;
    const lines = buffered.split("\n");
    buffered = lines.pop() ?? "";
    for (const line of lines) {
      let event: {
        type?: string;
        item?: { type?: string; text?: string };
      } | null;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (
        event?.type === "item.completed" &&
        event.item?.type === "agent_message" &&
        typeof event.item.text === "string"
      ) {
        answer = event.item.text;
      }
      if (event?.type === "turn.completed" && answer?.trim()) {
        return answer.trim();
      }
    }
    return null;
  };
}

/**
 * Run Codex once. With `readAnswer`, resolve as soon as it finds the answer and
 * let Codex, which takes over a second to shut down, exit on its own.
 */
function runCodex(args: {
  argv: string[];
  prompt: string;
  cwd: string;
  signal: AbortSignal;
  readAnswer?: (chunk: string) => string | null;
  onExit?: () => void;
}): Promise<string> {
  const { signal, readAnswer } = args;
  return new Promise<string>((resolve, reject) => {
    const child = spawnCodexProcess(args.argv, args.cwd);
    activeChildren.add(child);

    let capturedStdout = "";
    let capturedStderr = "";
    let settled = false;

    const finish = (err: Error | null, value = "") => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve(value);
    };
    const onExit = () => {
      if (activeChildren.delete(child)) args.onExit?.();
    };
    const onAbort = () => {
      terminateChild(child);
      finish(toError(signal.reason));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      capturedStdout = appendCapped(capturedStdout, chunk, MAX_STDOUT_BYTES);
      const answer = settled ? null : readAnswer?.(chunk);
      if (!answer) return;
      finish(null, answer);
      setTimeout(() => terminateChild(child), EXIT_GRACE_MS).unref();
    });

    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      capturedStderr = appendCapped(capturedStderr, chunk, MAX_STDERR_BYTES);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      onExit();
      finish(
        err.code === "ENOENT"
          ? new CodexNotFoundError(
              "Codex CLI (`codex`) was not found on PATH for ephemeral suggestions",
            )
          : err,
      );
    });

    child.on("close", (code, exitSignal) => {
      onExit();
      if (code === 0) {
        if (readAnswer) finish(new Error("Codex finished without an answer"));
        else finish(null, capturedStdout);
        return;
      }
      const detail = capturedStderr.trim() || capturedStdout.trim();
      const suffix = detail
        ? `: ${detail.split(/\r?\n/).slice(-3).join(" | ")}`
        : "";
      finish(
        new Error(
          exitSignal
            ? `Codex exited from signal ${exitSignal}${suffix}`
            : `Codex exited with code ${code ?? "unknown"}${suffix}`,
        ),
      );
    });

    child.stdin?.on("error", () => {
      // Ignore EPIPE if child exits before reading stdin.
    });
    child.stdin?.end(args.prompt);
  });
}

async function runLeanCodex(
  input: CodexCompleteInput,
  tempDir: string,
  signal: AbortSignal,
): Promise<string> {
  const instructionsPath = path.join(
    tempDir,
    `next-message-instructions-${randomUUID()}.md`,
  );
  const removeInstructions = () => {
    void rm(instructionsPath, { force: true }).catch(() => {});
  };
  let keepUserConfig: boolean;
  try {
    keepUserConfig = await mustKeepUserConfig();
    await writeFile(instructionsPath, LEAN_INSTRUCTIONS);
    signal.throwIfAborted();
  } catch (err) {
    removeInstructions();
    throw err;
  }
  return runCodex({
    argv: buildLeanCodexExecArgs(input, instructionsPath, keepUserConfig),
    prompt: input.prompt,
    cwd: tempDir,
    signal,
    readAnswer: createCodexAnswerReader(),
    onExit: removeInstructions,
  });
}

async function runFullCodex(
  input: CodexCompleteInput,
  tempDir: string,
  signal: AbortSignal,
): Promise<string> {
  // Use a relative filename in `tempDir` (our cwd) to avoid path-quoting edge cases.
  const outputFileName = `next-message-codex-${randomUUID()}.txt`;
  const outputFilePath = path.join(tempDir, outputFileName);
  try {
    const stdout = await runCodex({
      argv: buildCodexExecArgs(input, outputFileName),
      prompt: input.prompt,
      cwd: tempDir,
      signal,
    });
    try {
      const fileOutput = await readFile(outputFilePath, "utf8");
      if (fileOutput.trim().length > 0) {
        return fileOutput.trim();
      }
    } catch {
      // Fall back to stdout if the output file was not written.
    }
    return stdout.trim();
  } finally {
    await rm(outputFilePath, { force: true }).catch(() => {});
  }
}

/**
 * Answers a prompt with the lean request, or with a full one when that fails:
 * some setups need their config to connect, and older CLIs lack its flags.
 * After repeated failures that only the full request survives, it stops trying
 * the lean one for a while, so each answer does not wait for both.
 */
export function createCodexRunner(now: () => number = Date.now) {
  let leanFailures = 0;
  let leanPausedUntil = 0;
  return async (
    input: CodexCompleteInput,
    tempDir: string,
    signal: AbortSignal,
  ): Promise<CodexCompleteOutput> => {
    if (signal.aborted) throw toError(signal.reason);
    let leanError: string | null = null;
    if (now() >= leanPausedUntil) {
      try {
        const output = await runLeanCodex(input, tempDir, signal);
        leanFailures = 0;
        return { output };
      } catch (err) {
        if (signal.aborted || err instanceof CodexNotFoundError) throw err;
        leanError = toError(err).message;
      }
    }
    const output = await runFullCodex(input, tempDir, signal);
    if (leanError === null) return { output };
    leanFailures += 1;
    if (leanFailures >= MAX_LEAN_FAILURES) {
      leanPausedUntil = now() + LEAN_PAUSE_MS;
      leanError += " (using the full setup for an hour before trying again)";
    }
    return { output, leanError };
  };
}

const runEphemeralCodex = createCodexRunner();

export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    completeCodex: async (input, context) => {
      const controller = new AbortController();
      const abortFrom = (source: AbortSignal) => {
        if (!controller.signal.aborted) {
          controller.abort(source.reason);
        }
      };
      const onRequestAbort = () => abortFrom(context.signal);
      const onLifecycleAbort = () => abortFrom(context.lifecycle.signal);

      if (context.signal.aborted) {
        abortFrom(context.signal);
      } else if (context.lifecycle.signal.aborted) {
        abortFrom(context.lifecycle.signal);
      } else {
        context.signal.addEventListener("abort", onRequestAbort, {
          once: true,
        });
        context.lifecycle.signal.addEventListener("abort", onLifecycleAbort, {
          once: true,
        });
      }

      try {
        return await runEphemeralCodex(
          input,
          context.experimental_paths.tempDir,
          controller.signal,
        );
      } finally {
        context.signal.removeEventListener("abort", onRequestAbort);
        context.lifecycle.signal.removeEventListener("abort", onLifecycleAbort);
      }
    },
  },
  dispose: async () => {
    for (const child of activeChildren) {
      terminateChild(child);
    }
    activeChildren.clear();
  },
});
