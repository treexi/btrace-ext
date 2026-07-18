import { runProcess } from "./process.js";
import type { AppCheckResult, DeviceInfo } from "./types.js";

export function adbArgs(serial?: string): string[] {
  return serial ? ["-s", serial] : [];
}

export async function listDevices(): Promise<DeviceInfo[]> {
  const result = await runProcess("adb", ["devices", "-l"], { timeoutMs: 10_000 });
  if (result.exitCode !== 0) {
    throw new Error(result.stderr || result.stdout || "adb devices failed");
  }
  return result.stdout
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial = "", state = "", ...rest] = line.split(/\s+/);
      return { serial, state, description: rest.join(" ") || undefined };
    });
}

export async function checkApp(packageName: string, serial?: string): Promise<AppCheckResult> {
  const warnings: string[] = [];
  const packages = await runProcess("adb", [...adbArgs(serial), "shell", "pm", "list", "packages", packageName], {
    timeoutMs: 10_000
  });
  const installed = packages.exitCode === 0 && packages.stdout.split(/\r?\n/).some((line) => line.trim() === `package:${packageName}`);

  let rheaPortFiles: string[] = [];
  if (installed) {
    const portDir = `/storage/emulated/0/Android/data/${packageName}/files/rhea-port`;
    const ports = await runProcess("adb", [...adbArgs(serial), "shell", "ls", portDir], { timeoutMs: 10_000 });
    if (ports.exitCode === 0) {
      rheaPortFiles = ports.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => /^\d+$/.test(line));
    } else {
      warnings.push("rhea-port not found. Start the app once and ensure it calls RheaTrace3.init.");
    }
  }

  if (!installed) warnings.push("Target package is not installed on the selected device.");

  return {
    package: packageName,
    installed,
    rheaPortFiles,
    canCapture: installed && rheaPortFiles.length > 0,
    warnings
  };
}
