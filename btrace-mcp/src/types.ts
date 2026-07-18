export type CheckStatus = "ok" | "warn" | "error";

export type CheckResult = {
  status: CheckStatus;
  message: string;
  details?: unknown;
};

export type DeviceInfo = {
  serial: string;
  state: string;
  description?: string;
};

export type AppCheckResult = {
  package: string;
  installed: boolean;
  rheaPortFiles: string[];
  canCapture: boolean;
  warnings: string[];
};

export type JarCheckResult = CheckResult & {
  path?: string;
  version?: string;
};

export type TraceArtifact = {
  tracePath: string;
  workspaceDir: string;
  samplingPath?: string;
  samplingMappingPath?: string;
  command: string[];
  startedAt: string;
  durationSeconds: number;
  stdoutTail: string;
  stderrTail: string;
};

export type SliceMetric = {
  name: string;
  durMs: number;
  tsMs?: number;
  threadName?: string;
  processName?: string;
};

export type ThreadCpuMetric = {
  threadName?: string;
  processName?: string;
  cpuMs: number;
};

export type TraceReport = {
  tracePath: string;
  topSlices: SliceMetric[];
  threadCpuTop: ThreadCpuMetric[];
  gcSlices: SliceMetric[];
  lockWaits: SliceMetric[];
  binderCalls: SliceMetric[];
  warnings: string[];
};

export type StartupMetrics = {
  startupWindow: {
    processStartTsMs?: number;
    firstFrameTsMs?: number;
    ttidMs?: number;
    source: "android_startup" | "frame_slice" | "fallback";
    confidence: "high" | "medium" | "low";
  };
  mainThread: {
    topSlices: SliceMetric[];
    busyMs?: number;
    blockedMs?: number;
  };
  runtime: {
    gcCount: number;
    lockWaits: SliceMetric[];
    binderCalls: SliceMetric[];
    threadCpuTop: ThreadCpuMetric[];
  };
  warnings: string[];
};

export type SourceLocation = {
  file: string;
  line: number;
  symbol: string;
  kind: "declaration" | "callsite" | "unknown";
  language: "kotlin" | "java";
  confidence: "high" | "medium" | "low";
  snippet?: string;
};

export type OptimizationEvidence = {
  tracePath: string;
  metrics: StartupMetrics;
  sourceLocations: SourceLocation[];
  baselineHints: string[];
  warnings: string[];
};
