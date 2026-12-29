import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract, type CodexCompleteInput } from "./host-contract.js";

const MAX_STDERR_BYTES = 8 * 1024;
const MAX_STDOUT_BYTES = 256 * 1024;
const KILL_GRACE_MS = 2_000;

/**
 * Build broadly compatible `codex exec --ephemeral` arguments (Codex CLI >=0.136).
 * Uses `-c` config overrides for reasoning effort and service tier so older
 * Codex CLI versions that lack newer dedicated flags still work.
 */
export function buildCodexExecArgs(
  input: Omit<CodexCompleteInput, "prompt">,
  outputFilePath: string,
): string[] {
  const args = [
    "exec",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "--color",
    "never",
    "--output-last-message",
    outputFilePath,
  ];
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
  args.push("-");
  return args;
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

async function runEphemeralCodex(
  input: CodexCompleteInput,
  tempDir: string,
  signal: AbortSignal,
): Promise<string> {
  if (signal.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("Codex suggestion cancelled");
  }

  // Use a relative filename in `tempDir` (our cwd) to avoid path-quoting edge cases.
  const outputFileName = `next-message-codex-${randomUUID()}.txt`;
  const outputFilePath = path.join(tempDir, outputFileName);
  const args = buildCodexExecArgs(input, outputFileName);

  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawnCodexProcess(args, tempDir);
      activeChildren.add(child);

      let capturedStdout = "";
      let capturedStderr = "";
      let settled = false;

      const finish = (err: Error | null, value?: string) => {
        if (settled) return;
        settled = true;
        activeChildren.delete(child);
        signal.removeEventListener("abort", onAbort);
        if (err) {
          reject(err);
        } else {
          resolve(value ?? "");
        }
      };

      const onAbort = () => {
        terminateChild(child);
        finish(
          signal.reason instanceof Error
            ? signal.reason
            : new Error("Codex suggestion cancelled"),
        );
      };
      signal.addEventListener("abort", onAbort, { once: true });

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        capturedStdout = appendCapped(capturedStdout, chunk, MAX_STDOUT_BYTES);
      });

      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (chunk: string) => {
        capturedStderr = appendCapped(capturedStderr, chunk, MAX_STDERR_BYTES);
      });

      child.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "ENOENT") {
          finish(
            new Error(
              "Codex CLI (`codex`) was not found on PATH for ephemeral suggestions",
            ),
          );
          return;
        }
        finish(err);
      });

      child.on("close", (code, exitSignal) => {
        if (code === 0) {
          finish(null, capturedStdout);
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
      child.stdin?.end(input.prompt);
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
        const output = await runEphemeralCodex(
          input,
          context.experimental_paths.tempDir,
          controller.signal,
        );
        return { output };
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
