import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { ensureJar } from "./downloader.js";
import { runProcess, tailLines } from "./process.js";
import type { TraceArtifact } from "./types.js";

function validatePackageName(packageName: string): void {
  if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName)) {
    throw new Error(`Invalid Android package name: ${packageName}`);
  }
}

async function fileIfExists(filePath: string): Promise<string | undefined> {
  try {
    const info = await stat(filePath);
    return info.size >= 0 ? filePath : undefined;
  } catch {
    return undefined;
  }
}

export async function recordStartupTrace(input: {
  package: string;
  serial?: string;
  durationSeconds?: number;
  restart?: boolean;
  outputDir?: string;
  timeoutSeconds?: number;
  keepWorkspaceOnFailure?: boolean;
}): Promise<TraceArtifact> {
  validatePackageName(input.package);

  const durationSeconds = input.durationSeconds ?? 30;
  if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 120) {
    throw new Error("durationSeconds must be an integer between 5 and 120");
  }

  const startedAt = new Date().toISOString();
  const outputDir = path.resolve(input.outputDir ?? path.join(process.cwd(), "rheatrace.output"));
  await mkdir(outputDir, { recursive: true });

  const outputFile = path.join(outputDir, `${input.package}-${Date.now()}.pb`);
  const workspaceDir = path.join(outputDir, "rheatrace.workspace");
  const jar = await ensureJar();
  const args = ["-jar", jar, "-a", input.package, "-t", String(durationSeconds), "-o", outputFile];
  if (input.restart ?? true) args.push("-r");

  const timeoutMs = (input.timeoutSeconds ?? durationSeconds + 60) * 1_000;
  const result = await runProcess("java", args, {
    timeoutMs,
    env: input.serial ? { ANDROID_SERIAL: input.serial } : undefined
  });

  const tracePath = path.join(workspaceDir, "systemTrace.trace");
  const samplingPath = await fileIfExists(path.join(workspaceDir, "sampling.bin"));
  const samplingMappingPath = await fileIfExists(path.join(workspaceDir, "sampling-mapping.bin"));

  if (result.timedOut) {
    throw new Error(`Trace recording timed out after ${timeoutMs / 1000}s.\n${tailLines(result.stderr || result.stdout)}`);
  }
  if (result.exitCode !== 0) {
    throw new Error(`Trace recording failed with exit code ${result.exitCode}.\n${tailLines(result.stderr || result.stdout)}`);
  }
  if (!(await fileIfExists(tracePath))) {
    throw new Error(`Trace recording finished but systemTrace.trace was not found at ${tracePath}.\n${tailLines(result.stderr || result.stdout)}`);
  }

  return {
    tracePath,
    workspaceDir,
    samplingPath,
    samplingMappingPath,
    command: result.command,
    startedAt,
    durationSeconds,
    stdoutTail: tailLines(result.stdout),
    stderrTail: tailLines(result.stderr)
  };
}
