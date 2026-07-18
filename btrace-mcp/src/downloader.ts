import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, copyFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { JarCheckResult } from "./types.js";

const DEFAULT_VERSION = "3.0.0";
const MAVEN_BASE = "https://repo1.maven.org/maven2/com/bytedance/btrace/rhea-trace-processor";

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function jarVersion(): string {
  return process.env.BTRACE_JAR_VERSION || DEFAULT_VERSION;
}

export function jarUrl(version = jarVersion()): string {
  return process.env.BTRACE_JAR_URL || `${MAVEN_BASE}/${version}/rhea-trace-processor-${version}.jar`;
}

export function cacheDir(): string {
  return process.env.BTRACE_CACHE_DIR || path.join(os.homedir(), ".btrace-mcp");
}

export function cachedJarPath(version = jarVersion()): string {
  return path.join(cacheDir(), "jars", version, `rhea-trace-processor-${version}.jar`);
}

function localDevJarPath(version = jarVersion()): string {
  return path.resolve(process.cwd(), "..", "btrace-android", `rhea-trace-processor-${version}.jar`);
}

async function sha1(filePath: string): Promise<string> {
  const data = await readFile(filePath);
  return createHash("sha1").update(data).digest("hex");
}

export async function ensureJar(): Promise<string> {
  if (process.env.BTRACE_JAR_PATH) {
    const configured = process.env.BTRACE_JAR_PATH;
    const info = await stat(configured);
    if (info.size > 0) return configured;
    throw new Error(`BTRACE_JAR_PATH points to an empty file: ${configured}`);
  }

  const version = jarVersion();
  const jar = cachedJarPath(version);
  if (await exists(jar)) {
    const info = await stat(jar);
    if (info.size > 0) return jar;
  }

  await mkdir(path.dirname(jar), { recursive: true });

  const local = localDevJarPath(version);
  if (await exists(local)) {
    await copyFile(local, jar);
    await writeFile(`${jar}.sha1`, `${await sha1(jar)}\n`, "utf8");
    return jar;
  }

  const tmp = `${jar}.downloading`;
  try {
    await unlink(tmp);
  } catch {
    // ignore stale temp cleanup failures
  }

  const response = await fetch(jarUrl(version));
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download rhea trace jar: HTTP ${response.status} ${response.statusText}`);
  }
  await pipeline(response.body, createWriteStream(tmp));
  const info = await stat(tmp);
  if (info.size <= 0) {
    await unlink(tmp);
    throw new Error("Downloaded rhea trace jar is empty");
  }
  await rename(tmp, jar);
  await writeFile(`${jar}.sha1`, `${await sha1(jar)}\n`, "utf8");
  return jar;
}

export async function checkJar(): Promise<JarCheckResult> {
  try {
    const path = await ensureJar();
    const info = await stat(path);
    return {
      status: "ok",
      message: "rhea trace jar is available",
      path,
      version: jarVersion(),
      details: { size: info.size }
    };
  } catch (error) {
    return {
      status: "error",
      message: error instanceof Error ? error.message : String(error),
      version: jarVersion()
    };
  }
}
