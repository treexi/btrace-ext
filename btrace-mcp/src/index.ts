#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import * as z from "zod/v4";
import { checkApp, listDevices } from "./adb.js";
import { analyzeTrace, getStartupMetrics } from "./analyzer.js";
import { diagnoseEnvironment } from "./diagnostics.js";
import { buildOptimizationEvidence } from "./evidence.js";
import { locateMethod } from "./locator.js";
import { recordStartupTrace } from "./recorder.js";

function textJson(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

const server = new McpServer({
  name: "btrace-mcp",
  version: "0.1.0"
});

server.registerTool(
  "diagnoseEnvironment",
  {
    title: "Diagnose Android Trace Environment",
    description: "Check Node, Java, adb, devices, target app readiness, and rhea trace jar availability.",
    inputSchema: {
      serial: z.string().optional(),
      package: z.string().optional()
    }
  },
  async (input) => textJson(await diagnoseEnvironment(input))
);

server.registerTool(
  "listDevices",
  {
    title: "List Android Devices",
    description: "Run adb devices -l and return connected Android devices.",
    inputSchema: {}
  },
  async () => textJson(await listDevices())
);

server.registerTool(
  "checkApp",
  {
    title: "Check Target App",
    description: "Verify a package is installed and exposes RheaTrace rhea-port files.",
    inputSchema: {
      package: z.string(),
      serial: z.string().optional()
    }
  },
  async (input) => textJson(await checkApp(input.package, input.serial))
);

server.registerTool(
  "recordStartupTrace",
  {
    title: "Record Android Startup Trace",
    description: "Record a cold-start trace via the RheaTrace jar and return generated artifacts.",
    inputSchema: {
      package: z.string(),
      serial: z.string().optional(),
      durationSeconds: z.number().int().min(5).max(120).optional(),
      restart: z.boolean().optional(),
      outputDir: z.string().optional(),
      timeoutSeconds: z.number().int().min(10).max(300).optional(),
      keepWorkspaceOnFailure: z.boolean().optional()
    }
  },
  async (input) => textJson(await recordStartupTrace(input))
);

server.registerTool(
  "analyzeTrace",
  {
    title: "Analyze Perfetto Trace",
    description: "Return MVP structured metrics: top slices, thread CPU, GC, lock wait, and binder slices.",
    inputSchema: {
      tracePath: z.string(),
      package: z.string().optional(),
      maxRows: z.number().int().min(1).max(100).optional()
    }
  },
  async (input) => textJson(await analyzeTrace(input))
);

server.registerTool(
  "getStartupMetrics",
  {
    title: "Get Startup Metrics",
    description: "Return startup-focused metrics and warnings. MVP uses fallback startup-window confidence.",
    inputSchema: {
      tracePath: z.string(),
      package: z.string().optional()
    }
  },
  async (input) => textJson(await getStartupMetrics(input))
);

server.registerTool(
  "locateMethod",
  {
    title: "Locate Method In Source",
    description: "Find Kotlin/Java declaration or callsite candidates for a method name.",
    inputSchema: {
      methodName: z.string(),
      sourceRoot: z.string(),
      language: z.enum(["kotlin", "java", "mixed"]).optional(),
      maxCandidates: z.number().int().min(1).max(50).optional()
    }
  },
  async (input) => textJson(await locateMethod(input))
);

server.registerTool(
  "buildOptimizationEvidence",
  {
    title: "Build Optimization Evidence",
    description: "Combine startup metrics with optional source locations and baseline optimization hints.",
    inputSchema: {
      tracePath: z.string(),
      sourceRoot: z.string().optional(),
      package: z.string().optional()
    }
  },
  async (input) => textJson(await buildOptimizationEvidence(input))
);

const transport = new StdioServerTransport();
await server.connect(transport);
