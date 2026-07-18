import { getStartupMetrics } from "./analyzer.js";
import { locateMethod } from "./locator.js";
import type { OptimizationEvidence, SliceMetric, SourceLocation } from "./types.js";

function candidateMethodNames(slices: SliceMetric[]): string[] {
  const names = new Set<string>();
  for (const slice of slices) {
    const raw = slice.name.split(/[ .#/]/).filter(Boolean).at(-1) ?? slice.name;
    const match = /([A-Za-z_$][A-Za-z0-9_$]*)/.exec(raw);
    if (match && !["art", "dalvik", "main", "binder"].includes(match[1].toLowerCase())) {
      names.add(match[1]);
    }
  }
  return [...names].slice(0, 8);
}

function hintsFromEvidence(locations: SourceLocation[], warnings: string[]): string[] {
  const hints: string[] = [];
  if (locations.some((loc) => loc.symbol.toLowerCase().includes("init"))) {
    hints.push("Review synchronous startup initialization on the main thread; defer or lazily initialize non-critical work.");
  }
  if (locations.some((loc) => loc.symbol.toLowerCase().includes("fibonacci"))) {
    hints.push("Move expensive CPU computation out of attachBaseContext/onCreate or cache its result.");
  }
  if (warnings.length) {
    hints.push("Treat low-confidence startup-window values as directional until TTID/TTFD parsing is implemented.");
  }
  if (!hints.length) {
    hints.push("Start with the longest main-thread slices and verify whether they block first frame rendering.");
  }
  return hints;
}

export async function buildOptimizationEvidence(input: {
  tracePath: string;
  sourceRoot?: string;
  package?: string;
}): Promise<OptimizationEvidence> {
  const metrics = await getStartupMetrics({ tracePath: input.tracePath, package: input.package });
  const sourceLocations: SourceLocation[] = [];

  if (input.sourceRoot) {
    for (const methodName of candidateMethodNames(metrics.mainThread.topSlices)) {
      sourceLocations.push(
        ...(await locateMethod({
          methodName,
          sourceRoot: input.sourceRoot,
          maxCandidates: 3
        }))
      );
    }
  }

  return {
    tracePath: input.tracePath,
    metrics,
    sourceLocations,
    baselineHints: hintsFromEvidence(sourceLocations, metrics.warnings),
    warnings: metrics.warnings
  };
}
