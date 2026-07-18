import { readFile } from "node:fs/promises";
import { WasmEngine } from "@lynx-js/trace-processor";
import type { SliceMetric, StartupMetrics, ThreadCpuMetric, TraceReport } from "./types.js";

type SqlRow = Record<string, string | number | bigint | Uint8Array | null>;

function jsonValue(value: SqlRow[string]): string | number | null {
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  return value;
}

async function withEngine<T>(tracePath: string, fn: (query: (sql: string) => Promise<SqlRow[]>) => Promise<T>): Promise<T> {
  const engine = new WasmEngine(`btrace-${Date.now()}`);
  try {
    const traceData = await readFile(tracePath);
    await engine.parse(traceData);
    engine.notifyEof();
    const query = async (sql: string): Promise<SqlRow[]> => {
      const result = await engine.query(sql);
      const error = result.error();
      if (error) throw new Error(error);
      const columns = result.columns();
      const rows: SqlRow[] = [];
      for (const it = result.iter({}); it.valid(); it.next()) {
        const row: SqlRow = {};
        for (const column of columns) row[column] = jsonValue(it.get(column));
        rows.push(row);
      }
      return rows;
    };
    return await fn(query);
  } finally {
    (engine as unknown as { [Symbol.dispose]?: () => void })[Symbol.dispose]?.();
  }
}

function toSlice(row: SqlRow): SliceMetric {
  return {
    name: String(row.name ?? ""),
    durMs: Number(row.durMs ?? 0),
    tsMs: row.tsMs == null ? undefined : Number(row.tsMs),
    threadName: row.threadName == null ? undefined : String(row.threadName),
    processName: row.processName == null ? undefined : String(row.processName)
  };
}

function toThreadCpu(row: SqlRow): ThreadCpuMetric {
  return {
    threadName: row.threadName == null ? undefined : String(row.threadName),
    processName: row.processName == null ? undefined : String(row.processName),
    cpuMs: Number(row.cpuMs ?? 0)
  };
}

async function safeQuery(query: (sql: string) => Promise<SqlRow[]>, sql: string, warnings: string[]): Promise<SqlRow[]> {
  try {
    return await query(sql);
  } catch (error) {
    warnings.push(error instanceof Error ? error.message : String(error));
    return [];
  }
}

function processFilter(packageName?: string): string {
  return packageName ? `AND (p.name = '${packageName.replaceAll("'", "''")}' OR p.name LIKE '%${packageName.replaceAll("'", "''")}%')` : "";
}

export async function analyzeTrace(input: { tracePath: string; package?: string; maxRows?: number }): Promise<TraceReport> {
  const maxRows = Math.min(Math.max(input.maxRows ?? 20, 1), 100);
  const warnings: string[] = [];

  return withEngine(input.tracePath, async (query) => {
    const topSlices = (await safeQuery(query, `
      SELECT s.name AS name, s.dur / 1e6 AS durMs, s.ts / 1e6 AS tsMs,
             t.name AS threadName, p.name AS processName
      FROM slice s
      JOIN thread_track tt ON s.track_id = tt.id
      JOIN thread t ON tt.utid = t.utid
      LEFT JOIN process p ON t.upid = p.upid
      WHERE s.dur > 0 ${processFilter(input.package)}
      ORDER BY s.dur DESC
      LIMIT ${maxRows}
    `, warnings)).map(toSlice);

    const threadCpuTop = (await safeQuery(query, `
      SELECT t.name AS threadName, p.name AS processName, SUM(sched.dur) / 1e6 AS cpuMs
      FROM sched
      JOIN thread t ON sched.utid = t.utid
      LEFT JOIN process p ON t.upid = p.upid
      WHERE sched.dur > 0 ${processFilter(input.package)}
      GROUP BY t.name, p.name
      ORDER BY cpuMs DESC
      LIMIT ${maxRows}
    `, warnings)).map(toThreadCpu);

    const gcSlices = (await safeQuery(query, `
      SELECT s.name AS name, s.dur / 1e6 AS durMs, s.ts / 1e6 AS tsMs,
             t.name AS threadName, p.name AS processName
      FROM slice s
      JOIN thread_track tt ON s.track_id = tt.id
      JOIN thread t ON tt.utid = t.utid
      LEFT JOIN process p ON t.upid = p.upid
      WHERE s.dur > 0 AND lower(s.name) LIKE '%gc%' ${processFilter(input.package)}
      ORDER BY s.ts ASC
      LIMIT ${maxRows}
    `, warnings)).map(toSlice);

    const lockWaits = (await safeQuery(query, `
      SELECT s.name AS name, s.dur / 1e6 AS durMs, s.ts / 1e6 AS tsMs,
             t.name AS threadName, p.name AS processName
      FROM slice s
      JOIN thread_track tt ON s.track_id = tt.id
      JOIN thread t ON tt.utid = t.utid
      LEFT JOIN process p ON t.upid = p.upid
      WHERE s.dur > 0 AND (lower(s.name) LIKE '%lock%' OR lower(s.name) LIKE '%monitor%' OR lower(s.name) LIKE '%wait%') ${processFilter(input.package)}
      ORDER BY s.dur DESC
      LIMIT ${maxRows}
    `, warnings)).map(toSlice);

    const binderCalls = (await safeQuery(query, `
      SELECT s.name AS name, s.dur / 1e6 AS durMs, s.ts / 1e6 AS tsMs,
             t.name AS threadName, p.name AS processName
      FROM slice s
      JOIN thread_track tt ON s.track_id = tt.id
      JOIN thread t ON tt.utid = t.utid
      LEFT JOIN process p ON t.upid = p.upid
      WHERE s.dur > 0 AND lower(s.name) LIKE '%binder%' ${processFilter(input.package)}
      ORDER BY s.dur DESC
      LIMIT ${maxRows}
    `, warnings)).map(toSlice);

    return { tracePath: input.tracePath, topSlices, threadCpuTop, gcSlices, lockWaits, binderCalls, warnings };
  });
}

export async function getStartupMetrics(input: { tracePath: string; package?: string }): Promise<StartupMetrics> {
  const report = await analyzeTrace({ tracePath: input.tracePath, package: input.package, maxRows: 30 });
  const mainThreadSlices = report.topSlices.filter((slice) => {
    const thread = (slice.threadName ?? "").toLowerCase();
    const processName = (slice.processName ?? "").toLowerCase();
    return thread === "main" || (input.package && processName.includes(input.package.toLowerCase()));
  });

  return {
    startupWindow: {
      source: "fallback",
      confidence: "low"
    },
    mainThread: {
      topSlices: mainThreadSlices.length ? mainThreadSlices : report.topSlices.slice(0, 10),
      busyMs: mainThreadSlices.reduce((sum, slice) => sum + slice.durMs, 0)
    },
    runtime: {
      gcCount: report.gcSlices.length,
      lockWaits: report.lockWaits,
      binderCalls: report.binderCalls,
      threadCpuTop: report.threadCpuTop
    },
    warnings: [
      ...report.warnings,
      "MVP startup window uses fallback metrics. Add android_startup/frame-slice TTID parsing in the next iteration."
    ]
  };
}
