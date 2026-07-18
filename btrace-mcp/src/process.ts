import { spawn } from "node:child_process";

export type ProcessResult = {
  command: string[];
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type RunOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
};

export function tailLines(value: string, maxLines = 200): string {
  const lines = value.split(/\r?\n/);
  return lines.slice(Math.max(0, lines.length - maxLines)).join("\n").trim();
}

export async function runProcess(command: string, args: string[], options: RunOptions = {}): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: ["ignore", "pipe", "pipe"]
    });

    const chunksOut: Buffer[] = [];
    const chunksErr: Buffer[] = [];
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;

    child.stdout.on("data", (chunk: Buffer) => chunksOut.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunksErr.push(chunk));
    child.on("error", reject);

    if (options.timeoutMs && options.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!child.killed) child.kill("SIGKILL");
        }, 2_000).unref();
      }, options.timeoutMs);
      timer.unref();
    }

    child.on("close", (exitCode, signal) => {
      if (timer) clearTimeout(timer);
      resolve({
        command: [command, ...args],
        exitCode,
        signal,
        stdout: Buffer.concat(chunksOut).toString("utf8"),
        stderr: Buffer.concat(chunksErr).toString("utf8"),
        timedOut
      });
    });
  });
}
