import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { runProcess } from "./process.js";
import type { SourceLocation } from "./types.js";

const SOURCE_EXTENSIONS = new Set([".kt", ".java"]);

function languageFor(file: string): "kotlin" | "java" {
  return file.endsWith(".kt") ? "kotlin" : "java";
}

function classify(line: string, methodName: string): Pick<SourceLocation, "kind" | "confidence"> {
  const escaped = methodName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (new RegExp(`\\bfun\\s+${escaped}\\s*\\(`).test(line)) return { kind: "declaration", confidence: "high" };
  if (new RegExp(`\\b${escaped}\\s*\\(`).test(line)) return { kind: "callsite", confidence: "medium" };
  return { kind: "unknown", confidence: "low" };
}

async function snippet(file: string, line: number): Promise<string> {
  const content = await readFile(file, "utf8");
  const lines = content.split(/\r?\n/);
  const start = Math.max(0, line - 6);
  const end = Math.min(lines.length, line + 5);
  return lines
    .slice(start, end)
    .map((value, index) => `${start + index + 1}: ${value}`)
    .join("\n");
}

async function rgLocate(methodName: string, sourceRoot: string, maxCandidates: number): Promise<SourceLocation[]> {
  const pattern = `\\b(fun\\s+)?${methodName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(`;
  const result = await runProcess("rg", ["--line-number", "--column", "--glob", "*.{kt,java}", pattern, sourceRoot], {
    timeoutMs: 15_000
  });
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr || "rg failed");

  const locations: SourceLocation[] = [];
  for (const line of result.stdout.split(/\r?\n/).filter(Boolean)) {
    const match = /^(.+?):(\d+):(\d+):(.*)$/.exec(line);
    if (!match) continue;
    const [, file, lineNo, , text] = match;
    const classified = classify(text, methodName);
    locations.push({
      file,
      line: Number(lineNo),
      symbol: methodName,
      language: languageFor(file),
      ...classified,
      snippet: await snippet(file, Number(lineNo))
    });
    if (locations.length >= maxCandidates) break;
  }
  return locations;
}

async function walkFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    if (entry.name === "build" || entry.name === ".gradle" || entry.name === ".git") continue;
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...(await walkFiles(fullPath)));
    else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) files.push(fullPath);
  }
  return files;
}

async function fallbackLocate(methodName: string, sourceRoot: string, maxCandidates: number): Promise<SourceLocation[]> {
  const rootInfo = await stat(sourceRoot);
  if (!rootInfo.isDirectory()) throw new Error(`sourceRoot is not a directory: ${sourceRoot}`);

  const locations: SourceLocation[] = [];
  for (const file of await walkFiles(sourceRoot)) {
    const content = await readFile(file, "utf8");
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      if (!new RegExp(`\\b${methodName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(`).test(lines[i])) continue;
      locations.push({
        file,
        line: i + 1,
        symbol: methodName,
        language: languageFor(file),
        ...classify(lines[i], methodName),
        snippet: await snippet(file, i + 1)
      });
      if (locations.length >= maxCandidates) return locations;
    }
  }
  return locations;
}

export async function locateMethod(input: {
  methodName: string;
  sourceRoot: string;
  language?: "kotlin" | "java" | "mixed";
  maxCandidates?: number;
}): Promise<SourceLocation[]> {
  const maxCandidates = Math.min(Math.max(input.maxCandidates ?? 10, 1), 50);
  try {
    return await rgLocate(input.methodName, path.resolve(input.sourceRoot), maxCandidates);
  } catch {
    return fallbackLocate(input.methodName, path.resolve(input.sourceRoot), maxCandidates);
  }
}
