import { spawn, ChildProcess } from "child_process";
import { ClaudeEvent, parseEvent } from "./parser.js";

const DEFAULT_TIMEOUT = 5 * 60 * 1000; // 5 minutes

export interface RunOptions {
  prompt: string;
  sessionId?: string;
  abortSignal?: AbortSignal;
  timeout?: number;
}

export async function* runClaude(
  options: RunOptions
): AsyncGenerator<ClaudeEvent> {
  const { prompt, sessionId, abortSignal, timeout } = options;
  const timeoutMs = timeout ?? (Number(process.env.CLAUDE_TIMEOUT) || DEFAULT_TIMEOUT);

  const args = [
    "-p", prompt,
    "--output-format", "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
  ];
  if (sessionId) {
    args.push("--resume", sessionId);
  }

  console.log(`[claude] spawning: claude ${args.join(" ")}`);

  const child: ChildProcess = spawn("claude", args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, CLAUDECODE: undefined },
  });

  // Collect stderr for error reporting
  let stderr = "";
  child.stderr!.on("data", (chunk) => {
    stderr += chunk.toString();
  });

  // Track the process for abort support
  const cleanup = () => {
    if (!child.killed) {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (!child.killed) child.kill("SIGKILL");
      }, 5000);
    }
  };

  if (abortSignal) {
    if (abortSignal.aborted) {
      cleanup();
      return;
    }
    abortSignal.addEventListener("abort", cleanup, { once: true });
  }

  const timer = setTimeout(cleanup, timeoutMs);

  try {
    let buffer = "";

    const stdout = child.stdout!;
    for await (const chunk of stdout) {
      buffer += chunk.toString();

      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx);
        buffer = buffer.slice(newlineIdx + 1);

        const event = parseEvent(line);
        if (event) {
          yield event;
        }
      }
    }

    // Process remaining buffer
    if (buffer.trim()) {
      const event = parseEvent(buffer);
      if (event) {
        yield event;
      }
    }

    // Wait for process to fully exit
    await new Promise<void>((resolve, reject) => {
      if (child.exitCode !== null) {
        if (child.exitCode !== 0) {
          console.error(`[claude] exited ${child.exitCode}, stderr: ${stderr}`);
          reject(new Error(`Claude process exited with code ${child.exitCode}: ${stderr.trim()}`));
        } else {
          resolve();
        }
        return;
      }
      child.on("close", (code) => {
        if (code !== 0 && code !== null) {
          console.error(`[claude] exited ${code}, stderr: ${stderr}`);
          reject(new Error(`Claude process exited with code ${code}: ${stderr.trim()}`));
        } else {
          resolve();
        }
      });
      child.on("error", reject);
    });
  } finally {
    clearTimeout(timer);
    if (abortSignal) {
      abortSignal.removeEventListener("abort", cleanup);
    }
    cleanup();
  }
}
