# btrace-mcp 设计文档

> Android 启动性能分析 MCP Server：连接 App 录制 30s 启动性能数据，自动解析 trace，结合源码给出优化方案。
> 以 **npm 包 + `npx` 分发**，`rhea-trace-shell.jar` 首次运行时自动下载缓存。

---

## 1. 背景与目标

### 1.1 问题

Android 启动性能优化依赖"性能数据采集 + 源码分析"，但现有工具链存在断层：

- 录制靠手动跑 jar + 命令行
- 分析靠人工打开 `systemTrace.trace` 肉眼找瓶颈
- 优化方案靠经验，无法自动关联源码

### 1.2 目标

构建一个 **MCP Server**，让 AI 客户端（Claude / Cursor）能够：

1. 连接 Android App，**一键录制 30s 启动性能数据**
2. 自动解析 trace 成**结构化指标**
3. **结合源码**给出可落地的启动优化方案

### 1.3 场景定义

- **场景**：冷启动性能（cold start）
- **动作**：`am force-stop` + `am start` 冷启 → 录制 30s → 解析 → 出方案
- **目标 App**：任意集成了 `rhea-inhouse` 并调用 `RheaTrace3.init` 的 App（当前示例 `rhea.sample.android` 已满足）

---

## 2. 现状与已验证能力（数据底座）

| 能力 | 状态 | 证据 |
|------|------|------|
| 连接 App 录制 30s | ✅ 已跑通 | `java -jar rhea-trace-shell.jar -a rhea.sample.android -t 30 -r` 生成 `systemTrace.trace` |
| 解析 trace 为结构化数据 | ✅ 已跑通 | `perfetto.trace_processor` 脚本查出 slice / CPU / 锁 / GC / jank |
| 源码关联 | ✅ 可行 | 源码在 `app/src/main/java`，slice 名即方法名，可 grep 定位 |
| Node 解析 trace | ✅ 可行 | MVP 使用 `@lynx-js/trace-processor`（Perfetto Trace Processor WASM 版 npm 包，自带 wasm，无需 Python） |
| Node MCP 服务端 | ✅ 可行 | `@modelcontextprotocol/sdk` 官方 TS SDK，stdio 传输 |
| jar 下载源 | ✅ 已验证 | Maven Central `rhea-trace-processor-3.0.0.jar` 可下载 |

**核心结论**：MCP Server 只做"编排 + 解析 + 取代码"，**不重新发明采集**，复用已验证链路。

---

## 3. 整体架构

```mermaid
flowchart TD
    A["MCP Client<br/>(Claude / Cursor)"] -->|"tool call"| B["MCP Server<br/>(Node / TS, stdio)"]
    B -->|"首次运行: Maven Central 下载"| J["jar 缓存<br/>~/.btrace-mcp/"]
    B -->|"spawn: java -jar"| C["btrace 录制工具<br/>record 30s (-r 冷启动)"]
    C -->|"adb forward + http"| D["Android App<br/>(集成 rhea-inhouse)"]
    C -->|"输出"| E["rheatrace.workspace/<br/>systemTrace.trace + sampling-mapping.bin"]
    B -->|"@lynx-js/trace-processor SQL"| F["解析模块<br/>→ 结构化 JSON"]
    B -->|"ripgrep / read"| G["App 源码<br/>app/src/main/java"]
    F --> H["启动性能指标"]
    G --> I["热点方法 file:line"]
    H --> K["AI 综合推理<br/>优化方案"]
    I --> K
    K -->|"返回方案"| A

    style A fill:#1f77b4,stroke:#fff,color:#fff
    style B fill:#2ca02c,stroke:#fff,color:#fff
    style C fill:#ff7f0e,stroke:#fff,color:#fff
    style K fill:#d62728,stroke:#fff,color:#fff
```

**职责边界**：Server = 工具 / 取数；AI 客户端 = 推理 / 出方案（标准 MCP 分工）。

---

## 4. 技术选型

| 组件 | 选型 | 理由 |
|------|------|------|
| 语言 / 框架 | TypeScript + `@modelcontextprotocol/sdk` | 可发版 npm 包，`npx` 即用 |
| 分发 | npm 包 + `npx -y btrace-mcp` | 用户零安装成本 |
| 采集 | `rhea-trace-shell.jar`（spawn 子进程） | 黑盒依赖，不重写采集逻辑 |
| jar 获取 | 首次运行自动从 Maven Central 下载并缓存 | 包体不含 26MB jar |
| 解析 | `@lynx-js/trace-processor`（WASM） | npm 包自带 wasm，无需 Python 环境；设计初稿中的 `@perfetto/trace_processor` 当前 npm registry 不存在 |
| 源码关联 | 本地文件系统 + ripgrep | Server 有文件读权限即可 |
| 方案生成 | MCP 客户端 AI 综合推理 | Server 给数据，AI 给脑子（MCP 初衷） |

### 选型决策记录（已确认）

- **语言**：Node/TS（为 npm 发版），而非 Python+fastmcp
- **方案生成**：AI 客户端推理（a），而非 server 内置规则引擎（b）
- **适用范围**：通用参数化（b），package / source_root 由调用方传入

---

## 5. rhea-trace-shell.jar 集成方式

### 5.1 jar 内部 6 步

1. ADB 初始化 + 参数解析
2. 启动 Perfetto 系统级 ftrace
3. 连接 App 内 HTTP 服务（读 `rhea-port` 文件 → `adb forward` → `?action=start`）
4. 定时等待 `duration` 秒
5. 停止 + 下载 `sampling.bin` / `sampling-mapping.bin`
6. `sysCapture.process()` 合并解码 → `systemTrace.trace`

### 5.2 集成策略

| 方式 | 做法 | 可行性 |
|------|------|--------|
| **A. spawn 子进程调用（采用）** | Server `spawn("java", ["-jar", jar, ...])` | ✅ 最稳，行为与手动一致 |
| B. 纯 Node 重写采集 | 重写 adb / perfetto / HTTP 协议 | ⚠️ 前 5 步可重写，第 6 步合并逻辑（`SamplingTraceDecoder`）移植成本高且脆弱，不做 |

**结论**：jar 作为被 spawn 的依赖，由 Server 自动管理下载与缓存。

### 5.3 jar 自动下载设计

**下载源（已验证）**：

```
https://repo1.maven.org/maven2/com/bytedance/btrace/rhea-trace-processor/3.0.0/rhea-trace-processor-3.0.0.jar
```

> 注：`oss.sonatype.org` 已返回 402（OSSRH 迁移），Maven Central 为正确源。

**缓存与覆盖**：

```
缓存目录:  $BTRACE_CACHE_DIR  或  ~/.btrace-mcp/
jar 路径:  <cache>/rhea-trace-processor-<version>.jar
```

- 启动时检查：文件存在且大小 > 0 → 跳过下载
- 不存在 → 下载到 `<jar>.downloading` 临时文件，完成后 rename（防半截文件）
- 可选增强：下载 `.jar.sha1` 做校验

**环境变量**：

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `BTRACE_JAR_URL` | Maven Central 地址 | 自定义下载地址（如内网镜像） |
| `BTRACE_JAR_VERSION` | `3.0.0` | jar 版本 |
| `BTRACE_CACHE_DIR` | `~/.btrace-mcp` | 缓存目录 |

**下载流程（伪码）**：

```ts
async function ensureJar(): Promise<string> {
  const cacheDir = process.env.BTRACE_CACHE_DIR
    ?? path.join(os.homedir(), '.btrace-mcp');
  const jar = path.join(cacheDir, `rhea-trace-processor-${VERSION}.jar`);
  if (await exists(jar) && (await stat(jar)).size > 0) return jar;
  await mkdir(cacheDir, { recursive: true });
  const url = process.env.BTRACE_JAR_URL ?? DEFAULT_URL;
  const tmp = jar + '.downloading';
  const res = await fetch(url);                 // Node 18+ 原生 fetch
  await pipeline(res.body!, createWriteStream(tmp));
  await rename(tmp, jar);
  return jar;
}
```

**网络要求**：首次录制需联网下载 jar（约 26MB）；之后完全离线可用。

---

## 6. 项目结构

```
btrace-mcp/
├── package.json          # bin: btrace-mcp, type: module, engines.node >=18
├── tsconfig.json
├── README.md             # 使用说明 + 前置依赖
├── src/
│   ├── index.ts          # MCP 入口，注册 7 个 tool
│   ├── downloader.ts     # ensureJar() 自动下载 + 缓存
│   ├── recorder.ts       # spawn java -jar 录制
│   ├── analyzer.ts       # @lynx-js/trace-processor 解析 → JSON
│   ├── locator.ts        # ripgrep 在源码中定位方法
│   └── types.ts          # 共享类型
└── dist/                 # tsc 编译产物（npm publish 只发布 dist）
```

---

## 7. package.json 要点

```json
{
  "name": "btrace-mcp",
  "version": "0.1.0",
  "bin": { "btrace-mcp": "dist/index.js" },
  "type": "module",
  "engines": { "node": ">=18" },
  "files": ["dist"],
  "scripts": {
    "build": "tsc",
    "prepublishOnly": "npm run build"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0",
    "@lynx-js/trace-processor": "^0.0.1",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "typescript": "^5.x",
    "@types/node": "^20.x"
  }
}
```

> `bin` 指向编译后的 `dist/index.js`（需带 `#!/usr/bin/env node` shebang）。

---

## 8. MCP 工具定义（7 个）

```ts
// 1. 列出已连接设备
listDevices(): string[]
// adb devices -l

// 2. 校验 App 是否可采集
checkApp(package: string): { installed: boolean; port?: number }
// adb shell pm list packages + 读 rhea-port 文件

// 3. 录制启动性能（核心）
recordStartupTrace(
  package: string,
  duration?: number,    // 默认 30
  restart?: boolean,    // 默认 false（附加到运行中进程）；传 true 才加 -r 冷启动（force-stop 后重启）
  outputDir?: string    // 默认 ./rheatrace.workspace
): string               // 返回 systemTrace.trace 路径

// 4. 通用解析
analyzeTrace(tracePath: string): TraceReport
// slice / CPU / 锁 / GC / jank

// 5. 启动专项指标
getStartupMetrics(tracePath: string): StartupMetrics
// TTID/TTFD、主线程阻塞、生命周期分阶段耗时

// 6. 热点方法定位
locateMethod(methodName: string, sourceRoot: string): { file: string; line: number }[]

// 7. 基线优化建议（结构化数据，AI 再增强）
suggestOptimizations(tracePath: string, sourceRoot: string): Suggestion[]
```

`recordStartupTrace` 内部流程：

```
ensureJar()  →  spawn('java', ['-jar', jar, '-a', pkg, '-t', duration, '-r', '-o', outDir])
             →  等待结束 + 校验产出  →  返回 systemTrace.trace 路径
```

---

## 9. 启动性能分析维度（`getStartupMetrics`）

1. **TTID / TTFD**：进程 fork → 首帧 `Choreographer#doFrame` 耗时
2. **主线程阻塞**：`attachBaseContext` / `onCreate` 期间主线程 busy 时长
3. **生命周期分阶段**：Application 构造 → attachBaseContext → onCreate → Activity.onCreate → 首帧
4. **启动期 GC 次数 / 锁等待 / 线程竞争**
5. **异步任务分布**：`executor.execute` 任务在启动窗口内的 CPU 占比

> 示例：示例 App 的 `initMainTask()` 在主线程跑 `fibonacci(35)`，会被直接暴露为启动瓶颈。

---

## 10. 解析模块（Node 版）

```ts
import { WasmEngine } from '@lynx-js/trace-processor';

export async function analyzeTrace(tracePath: string) {
  const engine = new WasmEngine("btrace");
  await engine.parse(await fs.readFile(tracePath));
  engine.notifyEof();
  const rows = await engine.query(`
    SELECT s.name, s.dur/1e6 AS dur_ms, t.name AS thread
    FROM slice s
    JOIN thread_track tt ON s.track_id = tt.id
    JOIN thread t ON tt.utid = t.utid
    WHERE s.dur > 0
    ORDER BY s.dur DESC
    LIMIT 20`);
  // rows.iter({}) 遍历 → 组装 JSON
  engine[Symbol.dispose]();
  return report;
}
```

> SQL 与已验证的 Python 版完全一致（Perfetto schema 通用），仅换成 `tp.query` + `rows.iter()` 取数。

---

## 11. 代码关联与方案生成流程

```
getStartupMetrics()  ──► 热点方法名 "initMainTask" / "fibonacci"
        │
        ▼
locateMethod("initMainTask", sourceRoot)  ──► rg → App.kt:46-48
        │
        ▼
读取文件上下文  ──► attachBaseContext 同步调用 fibonacci(35)
        │
        ▼
AI 客户端综合  ──►  优化方案：
   1. 主线程移除 / 延迟 initMainTask
   2. 重计算移子线程 / IdleHandler
   3. 合并异步任务，减少线程切换
```

---

## 12. 用户接入方式

Claude Desktop / Cursor 的 `mcp.json`：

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

首次运行链路：装包 → 首次录制时自动下载 jar 到 `~/.btrace-mcp/` → 之后离线可用。

### 终端用户前置依赖

| 依赖 | 用途 | 说明 |
|------|------|------|
| Node ≥ 18 | 运行 MCP | `npx` 自带 |
| Java (JRE) | 跑 jar 录制 | **必须**，README 强调 |
| adb（PATH 中） | 连接设备 | 必须 |
| 真机 / 模拟器 | 采集目标 | 需集成 rhea-inhouse 并调用 `RheaTrace3.init` |
| ripgrep（可选） | 源码定位 | Mac/Linux 通常自带，缺则降级为内置搜索 |

---

## 13. 与 Android Studio Profiler 的关系（背景）

- Profiler 的系统跟踪 / Java 采样底层 = **Perfetto + ART 周期采栈**，与 btrace 同源
- 差异：btrace 额外做 **ART 运行时 Hook**（线程 / 锁 / monitor），且 **release 包可用**（无需 debuggable），输出标准 Perfetto 文件
- 本 MCP = 把"Profiler 能采的那部分数据"自动化采集落盘 + 交 AI 分析，绕开 Studio 实时 UI 与 debuggable 限制

---

## 14. 实现里程碑

| 阶段 | 任务 | 产出 |
|------|------|------|
| M1 | `npm init` + tsconfig + `index.ts` MCP 骨架（stdio） | 可启动的 MCP Server |
| M2 | `downloader.ts`：Maven Central 自动下载 + 缓存校验 | jar 自动就绪 |
| M3 | `recorder.ts`：spawn 调 jar 录制 30s | 一键录制 |
| M4 | `analyzer.ts`：`@lynx-js/trace-processor` 解析返回 JSON | 结构化解析 |
| M5 | `getStartupMetrics`：`android_startup` 表 + slice 兜底计算 TTID / 主线程阻塞 | 启动专项指标 |
| M6 | `locator.ts`：ripgrep 搜方法名 | 代码定位 |
| M7 | `npm publish` + `mcp.json` 接入 Claude Desktop 端到端验证 | 可交付 npm 包 |

---

## 15. 限制与风险

- **被采集 App 必须集成 `rhea-inhouse` + `RheaTrace3.init`**（示例 App 已满足；第三方 App 需先接入 SDK）
- 需要 **adb + 真机/模拟器** 在线
- 混淆 release 包需 `sampling-mapping.bin` 反混淆才能见真名（debug 包无此问题）
- 首次运行需联网下载 jar；企业内网用户可用 `BTRACE_JAR_URL` 指向内网镜像
- `sysCapture.process()` 合并逻辑在 jar 内，Server 不重写

---

## 16. 验证计划

1. 确认设备在线：`listDevices`
2. 首次录制：`recordStartupTrace("rhea.sample.android", 30, restart=true)` → 观察自动下载 jar → 生成 `systemTrace.trace`
3. 二次录制：确认走缓存，不再下载
4. 解析：`getStartupMetrics` 应能看到 `initMainTask` 主线程耗时
5. 定位：`locateMethod("initMainTask")` → `App.kt:46`
6. AI 出方案：确认建议"主线程重计算移子线程"合理

---

## 17. 设计评审补充：当前缺陷与优化方向

### 17.1 当前设计的主要缺陷

| 问题 | 影响 | 建议 |
|------|------|------|
| `recordStartupTrace` 的 `outputDir` 语义与 jar 的 `-o` 不一致 | jar 的 `-o` 接收输出文件路径，并基于其父目录创建 `rheatrace.workspace`；直接传目录会导致路径不符合预期 | MCP 对外保留 `outputDir`，内部转换为 `<outputDir>/trace.pb` 或 `<outputDir>/<package>-<timestamp>.pb` |
| `restart` 默认值与冷启动目标不一致 | 文档目标是冷启动，但工具定义里 `restart` 默认 `false`，容易采到热启动或附加进程数据 | `recordStartupTrace` 默认 `restart=true`；如果用户显式要 attach，再传 `restart=false` |
| 缺少多设备参数 | 多台设备或模拟器在线时，`adb` 命令可能操作错误设备 | 所有 adb 相关 tool 增加可选 `serial` 参数，并透传 `adb -s <serial>` 或 jar 支持的等价参数 |
| `checkApp` 只描述安装和端口，未校验采集前置状态 | App 已安装不代表已集成或已初始化 RheaTrace | 增加 `diagnoseEnvironment`，检查 Node/Java/adb、设备、包安装、外部存储权限、`rhea-port`、jar 可用性 |
| trace 解析查询偏粗 | 只取 top slice 容易漏掉启动窗口、主线程、生命周期关键阶段 | 先确定启动窗口，再按窗口查询主线程 slice、线程 CPU、GC、锁等待、binder/io 等分类 |
| 启动指标定义不够严谨 | TTID/TTFD 依赖不同 Android 版本和 trace 内容，可能查不到 `android_startup` 或首帧事件 | 设计多级兜底：`android_startup` 表 → activity/display/frame 相关 slice → 进程起点 + 首个 main thread frame/doFrame |
| 源码定位只靠方法名 grep | Kotlin/Java 重名方法、匿名类、lambda、混淆名会误定位 | 返回多个候选，带文件路径、行号、上下文片段、置信度；支持 `sampling-mapping.bin` / Proguard mapping 后处理 |
| `suggestOptimizations` 边界模糊 | Server 如果直接生成建议，会和 AI 客户端推理职责重叠 | Server 返回结构化 evidence + baseline hints；最终文案由 MCP Client 生成 |
| 下载 jar 缺少完整性校验 | 首次下载失败或被污染时，后续行为不可控 | 下载 `.sha1` 或内置 SHA-256 白名单；失败时删除临时文件并给出可恢复错误 |
| 长时间录制缺少进度与取消 | MCP 调用可能看起来卡住，用户也无法取消 | recorder 支持 timeout、stderr/stdout 日志截断返回、AbortSignal 取消、失败保留 workspace |
| 缺少数据隐私说明 | trace 和源码片段可能包含业务信息 | README 明确所有文件本地处理；工具返回源码上下文时限制行数，默认不上传 trace |

---

## 18. 修订后的工具设计

建议把 7 个 tool 调整为 8 个，先诊断再录制，减少用户第一次接入时的黑盒失败。

```ts
// 1. 环境诊断：一次性检查本机和设备前置条件
diagnoseEnvironment(input?: {
  serial?: string;
  package?: string;
}): {
  node: CheckResult;
  java: CheckResult;
  adb: CheckResult;
  devices: DeviceInfo[];
  app?: AppCheckResult;
  jar: JarCheckResult;
}

// 2. 列出已连接设备
listDevices(): DeviceInfo[]

// 3. 校验 App 是否可采集
checkApp(input: {
  package: string;
  serial?: string;
}): AppCheckResult

// 4. 录制启动性能
recordStartupTrace(input: {
  package: string;
  serial?: string;
  durationSeconds?: number;      // 默认 30，建议限制 5..120
  restart?: boolean;             // 默认 true，冷启动
  outputDir?: string;            // 默认 ./rheatrace.workspace
  timeoutSeconds?: number;       // 默认 duration + 60
  keepWorkspaceOnFailure?: boolean;
}): TraceArtifact

// 5. 通用解析
analyzeTrace(input: {
  tracePath: string;
  package?: string;
  startupWindowOnly?: boolean;
  maxRows?: number;
}): TraceReport

// 6. 启动专项指标
getStartupMetrics(input: {
  tracePath: string;
  package?: string;
}): StartupMetrics

// 7. 热点方法定位
locateMethod(input: {
  methodName: string;
  sourceRoot: string;
  language?: "kotlin" | "java" | "mixed";
  maxCandidates?: number;
}): SourceLocation[]

// 8. 生成证据包，不直接替 AI 写最终结论
buildOptimizationEvidence(input: {
  tracePath: string;
  sourceRoot?: string;
  package?: string;
}): OptimizationEvidence
```

推荐返回结构：

```ts
type TraceArtifact = {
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

type StartupMetrics = {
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
```

---

## 19. 解析策略优化

### 19.1 分层解析

解析不建议只做一条 top slice SQL，而是分三层：

1. **基础层**：trace 元信息、进程、线程、主线程识别、trace 时间范围。
2. **启动层**：进程启动点、Activity/Application 生命周期、首帧、启动窗口。
3. **瓶颈层**：启动窗口内的主线程耗时、线程 CPU、GC、锁等待、binder/io、异步任务。

这样即使某一类表不存在，也能返回部分结果和明确 warning，而不是整个工具失败。

### 19.2 SQL 兜底原则

- 优先使用 Perfetto 标准表和 Android startup 相关表。
- 查不到 `android_startup` 时，回退到 `slice` / `thread_track` / `process` / `thread`。
- 查不到完整 TTID 时，仍返回 top main-thread slice 和 CPU 热点。
- 每个指标带 `source` 和 `confidence`，避免 AI 把猜测当事实。

### 19.3 热点归因

热点方法不能只按耗时排序，还要标注归因类型：

| 类型 | 判定依据 | 优化方向 |
|------|----------|----------|
| 主线程同步重计算 | main thread 上长 slice / 递归 / CPU busy | 延迟、缓存、子线程、按需初始化 |
| 等待异步完成 | `CountDownLatch.await` / wait / park | 去等待、拆分依赖、超时保护 |
| 锁竞争 | monitor / lock wait slice | 缩小锁粒度、避免启动期共享锁 |
| GC 压力 | 启动窗口 GC 次数或暂停明显 | 减少启动期分配、对象池、懒加载 |
| Binder / IO | binder transaction / fs 相关 slice | 缓存、批量、异步、预取 |

---

## 20. 录制与错误处理优化

### 20.1 参数校验

- `durationSeconds` 限制在 `5..120`，避免误录过短或过长。
- `package` 必须符合 Android package name 基本格式。
- `outputDir` 必须可写；创建失败要提前报错。
- 多设备在线且未传 `serial` 时，返回明确错误并提示可选设备。

### 20.2 子进程管理

- 使用 `spawn`，不要用 `exec`，避免输出过大撑爆 buffer。
- 捕获 stdout/stderr，但只在返回中保留尾部，比如最后 200 行。
- 设置 `timeoutSeconds = durationSeconds + 60`。
- MCP 取消调用时向子进程发送 `SIGTERM`，必要时再 `SIGKILL`。
- 失败时保留 workspace，并返回 `workspaceDir` 方便排查。

### 20.3 jar 管理

缓存目录建议增加版本分层：

```
~/.btrace-mcp/
└── jars/
    └── 3.0.0/
        ├── rhea-trace-processor-3.0.0.jar
        └── rhea-trace-processor-3.0.0.jar.sha1
```

下载时：

1. 下载到 `.downloading`。
2. 校验 HTTP status、content-length、sha1/sha256。
3. 原子 rename。
4. 并发下载时用 lock 文件避免多个 MCP 进程同时写同一个 jar。

---

## 21. 源码关联优化

`locateMethod` 建议不要只做 `rg methodName`。更稳的策略：

1. 先按精确函数声明匹配：
   - Kotlin：`fun methodName(`
   - Java：`methodName(`
2. 再匹配调用点。
3. 返回候选时区分 `declaration` / `callsite` / `unknown`。
4. 每个候选返回前后 20 行以内上下文，避免泄露过多源码。
5. 对重名方法返回多个候选，由 AI 结合 trace 线程、类名、调用链判断。

示例：

```ts
type SourceLocation = {
  file: string;
  line: number;
  symbol: string;
  kind: "declaration" | "callsite" | "unknown";
  language: "kotlin" | "java";
  confidence: "high" | "medium" | "low";
  snippet?: string;
};
```

---

## 22. 分发与接入优化

### 22.1 npm 包内容

`files` 不建议只写 `dist`，还应发布 README 和 license：

```json
{
  "files": ["dist", "README.md", "LICENSE"],
  "engines": { "node": ">=18.17" }
}
```

如果使用 Node 原生 `fetch`，建议把 Node 下限写清楚，避免旧 Node 18 行为差异。

### 22.2 README 必须强调

- App 必须集成 `rhea-inhouse` 并调用 `RheaTrace3.init`。
- 需要 Java、adb、设备授权。
- 多设备时传 `serial`。
- 首次运行会下载约 26MB jar，可用 `BTRACE_JAR_URL` 指向内网镜像。
- trace 和源码默认本地处理，MCP Client 是否上传取决于客户端配置。

---

## 23. 调整后的里程碑建议

| 阶段 | 任务 | 验收标准 |
|------|------|----------|
| M1 | MCP Server 骨架 + `diagnoseEnvironment` / `listDevices` | Claude/Cursor 能启动 server 并列设备 |
| M2 | jar 下载缓存 + 校验 + 并发保护 | 首次下载成功，二次命中缓存，损坏文件可自动恢复 |
| M3 | `recordStartupTrace` + 多设备 + timeout | 示例 App 生成 `systemTrace.trace`，失败有可读错误 |
| M4 | 基础 trace 解析 | 返回 top slices、线程、进程、warnings |
| M5 | 启动专项指标 + 兜底策略 | 能输出 TTID 或低置信兜底结果，并标注 source/confidence |
| M6 | 源码定位 + evidence 组装 | `initMainTask` / `fibonacci` 能定位到示例源码 |
| M7 | README + MCP 配置样例 + 端到端 demo | 用户按 README 可完成一次冷启动分析 |
| M8 | npm publish 前检查 | `npm pack` 内容正确，Node 版本、bin、shebang、license 均正确 |

---

## 24. 补充设计流程图

### 24.1 用户端到端使用流程

```mermaid
flowchart TD
    A["用户在 Claude / Cursor 提问<br/>分析 Android 冷启动"] --> B["MCP Client 调用<br/>diagnoseEnvironment"]
    B --> C{环境是否满足?}
    C -->|否| D["返回诊断结果<br/>Java / adb / 设备 / App / jar 问题"]
    D --> E["用户修复环境后重试"]
    E --> B
    C -->|是| F["调用 recordStartupTrace<br/>录制冷启动 trace"]
    F --> G{录制是否成功?}
    G -->|否| H["返回错误日志尾部<br/>保留 workspace 供排查"]
    H --> F
    G -->|是| I["调用 getStartupMetrics<br/>提取启动指标"]
    I --> J["调用 buildOptimizationEvidence<br/>组合 trace 指标和源码定位"]
    J --> K["AI 客户端综合推理<br/>输出优化方案"]
```

### 24.2 `recordStartupTrace` 内部流程

```mermaid
flowchart TD
    A["recordStartupTrace(input)"] --> B["校验参数<br/>package / duration / outputDir / serial"]
    B --> C["diagnoseEnvironment 快速检查<br/>Java / adb / device / app"]
    C --> D{jar 是否已缓存且校验通过?}
    D -->|否| E["下载 jar 到 .downloading<br/>校验 sha / size 后 rename"]
    D -->|是| F["准备录制 workspace"]
    E --> F
    F --> G["组装 java -jar 参数<br/>-a package -t duration -r -o outputFile"]
    G --> H["spawn 子进程<br/>流式收集 stdout / stderr"]
    H --> I{超时或取消?}
    I -->|是| J["终止子进程<br/>返回 timeout/cancelled 错误"]
    I -->|否| K{退出码是否为 0?}
    K -->|否| L["返回失败原因<br/>stdoutTail / stderrTail / workspaceDir"]
    K -->|是| M{systemTrace.trace 是否存在?}
    M -->|否| N["返回产物缺失错误<br/>提示检查 rhea-port / 权限 / 设备"]
    M -->|是| O["返回 TraceArtifact<br/>tracePath / workspaceDir / mappingPath"]
```

### 24.3 trace 解析与启动指标生成流程

```mermaid
flowchart TD
    A["getStartupMetrics(tracePath)"] --> B["加载 Perfetto TraceProcessor WASM"]
    B --> C["读取基础信息<br/>process / thread / track / trace bounds"]
    C --> D["识别目标进程和主线程"]
    D --> E{是否存在 android_startup 等标准指标?}
    E -->|是| F["使用标准 startup 表<br/>计算 TTID / TTFD / startup window"]
    E -->|否| G["兜底查询 slice / frame / doFrame<br/>估算启动窗口"]
    F --> H["查询启动窗口内瓶颈"]
    G --> H
    H --> I["主线程 top slices"]
    H --> J["线程 CPU top"]
    H --> K["GC / lock wait / binder / IO"]
    I --> L["合并 StartupMetrics"]
    J --> L
    K --> L
    L --> M["附加 source / confidence / warnings"]
    M --> N["关闭 TraceProcessor 并返回"]
```

### 24.4 源码定位与证据包流程

```mermaid
flowchart TD
    A["buildOptimizationEvidence(tracePath, sourceRoot)"] --> B["调用 getStartupMetrics"]
    B --> C["提取热点 slice 名称<br/>方法名 / 类名 / 线程名"]
    C --> D{是否提供 sourceRoot?}
    D -->|否| E["只返回性能证据<br/>不做源码关联"]
    D -->|是| F["对每个热点调用 locateMethod"]
    F --> G["优先匹配声明<br/>Kotlin fun / Java method"]
    G --> H["再匹配调用点和上下文"]
    H --> I["为候选打分<br/>declaration / callsite / confidence"]
    I --> J["读取有限源码片段<br/>默认前后 20 行以内"]
    E --> K["生成 OptimizationEvidence"]
    J --> K
    K --> L["返回给 AI Client<br/>由客户端生成最终建议"]
```

### 24.5 异常诊断决策流程

```mermaid
flowchart TD
    A["录制或诊断失败"] --> B{adb devices 是否为空?}
    B -->|是| C["提示连接设备 / 授权 USB 调试"]
    B -->|否| D{多设备且未传 serial?}
    D -->|是| E["返回设备列表<br/>要求传入 serial"]
    D -->|否| F{App 是否安装?}
    F -->|否| G["提示安装目标 App<br/>确认 package 名"]
    F -->|是| H{是否发现 rhea-port?}
    H -->|否| I["提示 App 需集成 rhea-inhouse<br/>并调用 RheaTrace3.init"]
    H -->|是| J{jar 是否可用?}
    J -->|否| K["检查网络 / BTRACE_JAR_URL / 缓存权限"]
    J -->|是| L["返回 jar stdout/stderr 尾部<br/>定位 Perfetto 或权限问题"]
```
