import { checkApp, listDevices } from "./adb.js";
import { checkJar } from "./downloader.js";
import { runProcess } from "./process.js";
import type { AppCheckResult, CheckResult, DeviceInfo, JarCheckResult } from "./types.js";

async function checkCommand(command: string, args: string[], label: string): Promise<CheckResult> {
  try {
    const result = await runProcess(command, args, { timeoutMs: 10_000 });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (result.exitCode === 0) {
      return { status: "ok", message: `${label} is available`, details: output.split(/\r?\n/)[0] };
    }
    return { status: "error", message: `${label} failed`, details: output };
  } catch (error) {
    return { status: "error", message: `${label} is not available`, details: error instanceof Error ? error.message : String(error) };
  }
}

export async function diagnoseEnvironment(input: { serial?: string; package?: string } = {}): Promise<{
  node: CheckResult;
  java: CheckResult;
  adb: CheckResult;
  devices: DeviceInfo[];
  app?: AppCheckResult;
  jar: JarCheckResult;
}> {
  const [java, adb, jar] = await Promise.all([
    checkCommand("java", ["-version"], "Java"),
    checkCommand("adb", ["version"], "adb"),
    checkJar()
  ]);

  let devices: DeviceInfo[] = [];
  if (adb.status === "ok") {
    try {
      devices = await listDevices();
    } catch {
      devices = [];
    }
  }

  let app: AppCheckResult | undefined;
  if (input.package && adb.status === "ok" && devices.some((device) => device.state === "device")) {
    try {
      app = await checkApp(input.package, input.serial);
    } catch (error) {
      app = {
        package: input.package,
        installed: false,
        rheaPortFiles: [],
        canCapture: false,
        warnings: [error instanceof Error ? error.message : String(error)]
      };
    }
  }

  return {
    node: { status: "ok", message: "Node.js is available", details: process.version },
    java,
    adb,
    devices,
    app,
    jar
  };
}
