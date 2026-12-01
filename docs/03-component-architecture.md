# DSH LAN Memory 架构规模与可插拔组件化指南

## 一、项目规模评估（v0.1 实测基线）

当前项目共有 **50 个核心 TypeScript 源码文件（约 20,700 行代码）**，加上 **11 个测试文件（9 套 Vitest 套件共 52 条自动化用例 + 5 份黄金数据集，约 8,000 行）** 与 **13 个部署/打包/测试运维脚本**，整体约 **28,700+ 行代码**（详见 [00-project-baseline.md](./00-project-baseline.md)）。

按工程体量属于**紧凑型分布式微内核系统**：逻辑清晰、边界明确，已通过「硬核契约 + 可插拔组件 + 策略槽位」锁定架构边界——后续针对 `dsh` Cordis 上下文治理探索（见 [04-dsh-plugin-exploration.md](./04-dsh-plugin-exploration.md)）修改或替换任意一环，只需改动单个组件文件或注入配置，无需牵连核心链路。

---

## 二、可插拔组件拓扑

```mermaid
flowchart LR
  subgraph Contracts["不可变硬核契约 (Hard Core)"]
    P["protocol (消息契约 / 版本号 / 安全 ID 校验)"]
    K["core-kernel (Cordis 宿主 / 熔断 / 脱敏 / SQLite WAL / 中英 System-1 预取裁决 / Antigravity Transcript 解析器)"]
  end

  subgraph Adapters["独立端侧适配器插件 (可热插拔 / 可单独替换)"]
    DSH["plugin-dsh (主角 · components/ 4 组件: memd-client / session-capture / 6 个 memory-tools / prompt-rules + Phase 2 上下文治理槽位)"]
    AG["plugin-antigravity (多端延伸 · cmd/c 安全 Hooks + /learn AGENTS.md + 统一 MCP 转发)"]
    PRX["TransparentLlmProxy (x-memd-captured 去重 / SSE 流透传 / content-encoding 剥离 / KV-Cache 分页)"]
  end

  subgraph Worker["本机守护进程 WorkerDaemon (components + extraRoutes 注入槽位)"]
    WD["outbox (含 DLQ + cursor + proposal 队列) | snapshotCache (mtime 热载 + .managed-skills 保护) | contextPager (落盘持久化) | mcpRetriever (6 工具) | transcriptWatcher | LAN /probe"]
  end

  subgraph Master["局域网记忆中枢 MasterServer (components + extraRoutes 注入槽位 + 夜间蒸馏)"]
    MS["nodeMonitor (自动探活 + 设备回填) | causalStore (事务原子写) | publishEngine (防污染四道门控 + manifest/feature 索引) | dashboardRenderer"]
    SD["plugin-sleep-distiller (可插拔 TriageStrategy / DistillationStrategy / ProposalMerger + distilled_events 去重 + SQLite 每日预算)"]
  end

  Adapters --> Worker --> Master
  Contracts -.约束保护.- Adapters
  Contracts -.约束保护.- Worker
  Contracts -.约束保护.- Master
```

---

## 三、修改 / 更换一处组件速查表

| 你想调整或替换的能力 | 只需修改或替换的单一组件位置 | 依赖关系（是否影响其他模块） |
| :--- | :--- | :--- |
| 扩展 **`dsh` Cordis 上下文调用组件**（卸载/预取/锚点/Skill） | 在 `packages/plugin-dsh/src/components/` 新增零依赖可插拔子组件，并在 [dsh-entry.ts](../packages/plugin-dsh/src/dsh-entry.ts) 按配置开关挂载 | 零外部依赖，不影响 `memd` 与其他客户端 |
| 替换 **System-1 预取模型**（如换成本地小模型 / Jev） | 实现 `DeciderService` 接口（[packages/core-kernel/src/decider-rules.ts](../packages/core-kernel/src/decider-rules.ts)），传入 `WorkerDaemonConfig.decider` | 不改 `ContextPager`、`Daemon` 与适配器 |
| 替换 **夜间分诊 / Teacher 蒸馏 / 同主题提案合并策略** | 分别实现 `TriageStrategy`、`DistillationStrategy`、`ProposalMerger`（[packages/plugin-sleep-distiller/src/distiller.ts](../packages/plugin-sleep-distiller/src/distiller.ts)），传入 `SleepDistillerOptions`；或通过 Master Web 页面热配 Teacher API | 不改 `MasterServer` 与发布门控 |
| 更换 **Master Web 控制台界面（UI）** | 修改 [packages/master/src/dashboard-ui.ts](../packages/master/src/dashboard-ui.ts)，或向 `MasterServerConfig.components.dashboardRenderer` 注入新渲染函数 | 不改路由、鉴权、数据库与发布逻辑 |
| 扩展 **Master 或 Worker HTTP 路由** | 调用 `master.registerRoute(...)` / `daemon.registerRoute(...)` 或通过 `components.extraRoutes` 注入 `PluggableHttpRoute` / `PluggableWorkerRoute` | 不改核心 `server.ts` / `daemon.ts` 路由分发 |
| 修改 **`dsh` 采集事件映射 / 工具定义 / 系统提示词** | 分别独立修改：[session-capture.ts](../packages/plugin-dsh/src/components/session-capture.ts)、[memory-tools.ts](../packages/plugin-dsh/src/components/memory-tools.ts)、[prompt-rules.ts](../packages/plugin-dsh/src/components/prompt-rules.ts)；也可在 `cordis.patch.yml` 用 `enableCapture` / `enableTools` / `enableSystemPrompt` 单独开关 | 零外部依赖，不影响 `memd` 与 Antigravity |
| 调整 **Antigravity Transcript 解析规则** | 单一真相源位于 [packages/core-kernel/src/transcript-parser.ts](../packages/core-kernel/src/transcript-parser.ts) | `TranscriptWatcher` 与 `AntigravityTranscriptTailer` 自动同步受益 |
| 调整 **`/learn` 主动记忆提交链路** | 端侧工具统一经 `memory_propose_learning` -> `POST /local/memory/propose`（[daemon.ts](../packages/worker-daemon/src/daemon.ts)）-> `POST /api/proposals/propose`（[server.ts](../packages/master/src/server.ts)） | `dsh` 与 Antigravity MCP 共用同一条 C01/C12/C14 合规管线 |
| 调整 **分页高水位线 / 摘要折叠 / 脱敏规则** | 分页策略改 [context-pager.ts](../packages/worker-daemon/src/context-pager.ts)（或注入 `components.contextPager`）；脱敏规则改 [redactor.ts](../packages/core-kernel/src/redactor.ts) 额外规则 | 遵循 C03 硬核保护，插件不可绕过底线脱敏 |
