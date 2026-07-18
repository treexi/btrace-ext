# btrace-mcp

MCP server for Android cold-start trace capture and first-pass performance evidence extraction.

## Prerequisites

- Node.js >= 18.17
- Java runtime on `PATH`
- `adb` on `PATH`
- An Android device or emulator with USB debugging authorized
- Target app integrates `rhea-inhouse` and calls `RheaTrace3.init`

## MCP Config

```json
{
  "mcpServers": {
    "btrace": {
      "command": "npx",
      "args": ["-y", "btrace-mcp"]
    }
  }
}
```

## Local Development

```bash
cd btrace-mcp
npm install
npm run build
node dist/index.js
```

For local development beside this repository, `ensureJar()` first reuses `../btrace-android/rhea-trace-processor-3.0.0.jar` and copies it into `~/.btrace-mcp/jars/3.0.0/`. Published installs download the jar from Maven Central unless `BTRACE_JAR_PATH` or `BTRACE_JAR_URL` is set.

## Smoke Test

```bash
npm run build
node --input-type=module -e "import { locateMethod } from './dist/locator.js'; console.log(await locateMethod({ methodName: 'initMainTask', sourceRoot: '../btrace-android/app/src/main/java' }))"
```

## Tools

- `diagnoseEnvironment`
- `listDevices`
- `checkApp`
- `recordStartupTrace`
- `analyzeTrace`
- `getStartupMetrics`
- `locateMethod`
- `buildOptimizationEvidence`

Trace files and source snippets are processed locally by this server. What an MCP client does with returned content depends on that client's configuration.
