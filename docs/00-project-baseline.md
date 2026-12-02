# DSH LAN Memory — 项目现状基线报告（v0.1）

> **文档角色**：开源初始基线冻结文档（对应 `dsh-lan-memory` v0.1）  
> **适用读者**：首次了解仓库的 GitHub 开发者、准备接入 DeepSeek Harness (`dsh`) 的用户，以及即将开展 Phase 2（Cordis 上下文治理探索）的研发人员。

---

## 一、项目定位与演进方向

**DSH LAN Memory**（仓库名 `dsh-lan-memory`，内部 Monorepo 包域 `@lan-memory/*`）是一套面向 **DeepSeek Harness (`dsh`)** 的分布式多机 AI 记忆与跨模型进化插件系统，同时通过本机守护进程 `memd` 与局域网记忆中枢 `Master` 提供跨设备协同、夜间睡眠提炼与多端延伸（含 Antigravity 插件与通用 OpenAI 兼容透明代理）。

本仓库在开源后沿两条主线推进：
1. **稳定基线层（已落地）**：单写多读、铁核三层脱敏、弱网 SQLite WAL 断网续传、四道防污染门控、1 秒版本回滚、`dsh` 原生 Cordis 事件采集 + 6 个记忆/沉淀工具。
2. **核心探索层（Phase 2 主战场）**：深度探索 **Cordis 架构下记忆插件调用上下文的能力**，聚焦 **节省上下文 Token、工具利用提效、上下文不漂移** 三大目标（详见 [04-dsh-plugin-exploration.md](./04-dsh-plugin-exploration.md)）。

---

## 二、仓库实测体量与结构基线

以下指标均直接统计自当前源码树与最近一次 L1 全量自动化门禁：

| 指标项 | 实测基线 | 说明 |
| :--- | :--- | :--- |
| **Workspace 包数量** | **7 个包** | 基于 TypeScript + Node.js >= 22.12 LTS + pnpm workspace + Cordis v4 |
| **核心 TypeScript 源码** | **50 个文件（约 20,701 行）** | 统计范围 `packages/*/src/**/*.ts` |
| **测试代码与黄金数据集** | **11 个 TS 文件（约 7,976 行）+ 5 份 Fixture** | 9 套 Vitest 套件（52 条用例）+ 2 个测试辅助模块 + 5 份脱敏/协议/发件箱/提案/轨迹数据集 |
| **打包、部署与运维脚本** | **13 个脚本** | 含 NAS/Docker 部署、绿色包构建、Windows `memd` 服务管理、`dsh` & Antigravity 插件安装、L0/L1/L2 测试调度 |
| **L1 全量发布门禁** | **PASS（100% 全绿）** | 7 包 Typecheck + 7 包 Build + NAS/Worker 独立打包 + 52/52 Vitest + 9/9 沙箱真实子进程冒烟 |

### 2.1 7 个 Monorepo 包职责与入口

| 包名 | 路径 | 职责边界 | 当前定位 |
| :--- | :--- | :--- | :--- |
| `@lan-memory/plugin-dsh` | `packages/plugin-dsh/` | `dsh` v0.2+ 原生 Cordis 插件入口（`src/dsh-entry.ts`，零外部运行时依赖 4 组件）及原型契约（`src/index.ts`） | **核心主角与 Cordis 上下文实验主战场** |
| `@lan-memory/worker-daemon` | `packages/worker-daemon/` | 本机守护进程 `memd`：SQLite WAL 断网发件箱 + DLQ、双向心跳 + 独立 HMAC 鉴权 LAN `/probe`、SHA-256 只读快照自愈、`ContextPager`、6 工具 MCP Server、`TransparentLlmProxy`、`/learn` 提案管线 | 端侧记忆与虚拟内存分页底座 |
| `@lan-memory/master` | `packages/master/` | 唯一写仲裁主机：节点状态机与主动探活、三区物理隔离（`raw/`、`staging/`、`published/`）、非阻塞因果缝合、四道防污染门控 + 不可变 `rev_XXXX` + 1 秒回滚、`manual`/`tiered`/`full_auto` 自动发布、图形化 Web 控制台 | 局域网记忆中枢与审核观测台 |
| `@lan-memory/plugin-sleep-distiller` | `packages/plugin-sleep-distiller/` | 夜间睡眠提炼引擎：>2KB 输出骨架裁剪、System-1 初筛、单晚 Token/USD 硬预算闸门、跨模型 Skill 蒸馏（`base.md + models/{family}.md`）、DPO 语料归档及 Master 组合入口 | 夜间整理与跨模型蒸馏插件 |
| `@lan-memory/core-kernel` | `packages/core-kernel/` | 不可卸载铁核：`MemoryKernel`（Cordis 宿主 + C03 保护代理 + C04 熔断器）、三层精准脱敏 + `LOCAL_ONLY`、SQLite WAL/FULL、原子落盘、`HeuristicDeciderService` / `JevDeciderService`、LLM 客户端、Transcript 解析器 | 不可绕过安全与存储铁核 |
| `@lan-memory/protocol` | `packages/protocol/` | 跨机版本化 JSON 协议（`protocol_version`）、事件/步骤/分页/快照/提案 Schema 与安全路径/ID 校验 | 跨进程与跨机唯一类型契约 |
| `@lan-memory/plugin-antigravity` | `packages/plugin-antigravity/` | Antigravity 原生插件包（300ms 硬超时故障放行 Hooks、后台异步增量 tail `transcript.jsonl`、MCP Stdio 配置、`/learn` Rules、只读静态 Skill 目录） | 多端延伸参考适配器 |

---

## 三、能力成熟度矩阵（已实现 vs 探索中 vs 规划中）

### 3.1 核心铁律与约束覆盖（C01–C16）

全部 **16 条不可违背架构约束（C01–C16）** 均已在代码中落地并纳入自动化测试回归，详见 [testing/03-traceability-matrix.md](./testing/03-traceability-matrix.md)：

- **存储与安全红线**：单写多读与只读缓存自愈（C01）、铁核服务防插件篡改（C03）、插件连续异常自动熔断隔离（C04）、三层精准脱敏与 `LOCAL_ONLY` 出境阻断（C12）、四道防污染门控与 1 秒全网回滚（C14）、SQLite WAL/FULL 与原子落盘（C15）。
- **分布式与跨机契约**：断网零丢零重 WAL 发件箱（C05）、节点状态机与超时主动探活（C06）、`x-memd-captured` 多采集器防重（C07）、跨机版本化协议向后兼容（C16）。
- **上下文与多模型机制**：对话上下文零追踪 ID 污染（C02）、同步 Hook 毫秒级故障放行（C08）、预取去重与累计配额（C09）、静态 `base.md` 与动态模型补丁隔离（C10）、KV-Cache 友好三明治分页引擎（C11）、睡眠骨架裁剪与单晚预算封顶（C13）。

### 3.2 17 类生命周期事件基线（E01–E17）

| 状态 | 数量 | 事件清单 |
| :--- | :---: | :--- |
| **已实现并验证（MVP）** | **12 项** | `E01` 设备配对、`E02` 心跳与主动探活、`E03` 会话与跨机承接、`E04` 步骤采集与脱敏、`E05` WAL 断网续传、`E06` 主机入账与因果缝合、`E07` 4 级检索与分页引擎、`E08` 睡眠触发与让路、`E09` 三级漏斗提炼与蒸馏、`E10` 审核发布与回滚、`E13` Cordis Profile 装配、`E15` 插件异常熔断 |
| **规划扩展（Planned）** | **5 项** | `E11` 实战回归验证与自动回滚、`E12` 固化层白名单 Git 灾备、`E14` Skill 无重启可逆热切换增强、`E16` 局域网动态算力挂载、`E17` 元诊断与策略自进化提案 |

### 3.3 `plugin-dsh` 当前基线能力（已合入 Phase 2 Track D0–D4）

在当前基线中，[packages/plugin-dsh/src/dsh-entry.ts](../packages/plugin-dsh/src/dsh-entry.ts) 已通过 `cordis.patch.yml` 在真实 DeepSeek Harness (`dsh 0.2.2-rc.5` / `@deepseek-ai/cordis 4.1.0`) 中完成 6 大零依赖可插拔组件的原生接入，并通过 `npm run probe:dsh`（10/10 实机检查）与 `npm run bench:dsh`（16/16 量化对照门禁）：
- **实时无感采集**（注入 `sessions`）：监听 `session/created`、`session/event`、`session/disposed`、`agent/error`，自动识别模型、工具耗时、报错与用户纠正信号，具备 HMR 防重游标与异常隔离。
- **6 个原生记忆与沉淀工具**（注入 `tools`）：`memory_list_anchors`（L1）、`memory_scan_summaries`（L2）、`memory_load_curated`（L3，自动匹配当前会话 `modelId` 补丁）、`memory_trace_raw`（L4）、`memory_read_page`（外部页召回）、`memory_propose_learning`（`/learn` 主动沉淀）。
- **检索与沉淀规则注入**（注入 `systemPrompt`）：静态注册 `lan-memory:retrieval-rules` 段落，支持按开关独立启停各组件。
- **Cordis 上下文治理闭环（Track D0–D3）**：`tools/post-execute` >4KB 自动卸载为 `mem://page/N` 与报错避坑预取、`agent/pre-step` C09 配额尾部预取、`systemPrompt.context({ required: true })` 压缩后自动重注目标/红线锚点、`compaction/summary` 跨压缩无损归档桥接，以及 `ctx.skills.registerProvider()` 按模型内存动态解析 Skill 补丁（C10）。
- **原生 `/learn` 斜杠命令（Track D4）**：注册于 `ctx.commands`，支持 `/learn status`、`/learn anchors` 零 Token 直查与 `/learn [<focus>]` 触发结构化沉淀。

> 详细实证边界表（B04–B09）、宿主机面 vs 预设隔离面发现与 A/B 量化数据见 [04-dsh-plugin-exploration.md](./04-dsh-plugin-exploration.md)。

---

## 四、测试与质量门禁基线

本项目内置四级统一验证体系（详见 [testing/README.md](./testing/README.md)）：

| 层级 | 命令 | 验证内容 | 适用时机 |
| :--- | :--- | :--- | :--- |
| **L0 快检** | `node scripts/test/run-suite.mjs --tier quick` | 全 7 包 `tsc --noEmit` + 核心约束/适配器/黄金 Fixture 套件 | 日常改动后快速自检 |
| **L1 发版门禁** | `node scripts/test/run-suite.mjs --tier all` | Typecheck → Build → NAS/Worker 打包 → 9 套 Vitest（52 用例，禁止跳过）→ 9 项沙箱真实子进程冒烟 | 提交 PR、合并与发版必过（已接入 GitHub Actions CI） |
| **L2 沙箱冒烟** | `node scripts/test/smoke-sandbox.mjs` | 真实子进程拉起编译后的 Master + Worker，覆盖配对、脱敏、`/learn` 分级发布、手动睡眠蒸馏、回滚与 UI 安全 | 独立排查实进程启动与打包问题 |
| **L2 在线巡检** | `node scripts/test/run-suite.mjs --tier live -- --master-url ...` | 默认零副作用只读巡检真实运行中的 `memd` 与 Master | 升级 Docker Master 或重启本机守护后验证 |

---

## 五、已知限制与跨平台现状

1. **后端前置依赖**：v0.1 基线中，`plugin-dsh` 通过本地 HTTP（默认 `http://127.0.0.1:7799`）与 `memd` 通信，再由 `memd` 与局域网/本机 Docker Master（默认 `:7788`）同步。断网或 `memd` 离线时插件保证**静默故障放行（Fail-Open）**，不阻塞 `dsh` 前台对话，但暂未提供无 `memd` 的纯内嵌单文件存储模式。
2. **脚本平台覆盖**：核心 TypeScript 服务端、Worker、打包工具与自动化测试均已跨平台支持 **Linux / macOS / Windows**（CI 同步在 Ubuntu 与 Windows 上验证）；一键部署与开机自启安装脚本（`scripts/*.ps1`）目前以 **Windows PowerShell** 为主，Linux/macOS 用户可直接通过 `docker compose` + `node packages/worker-daemon/dist/cli.js` + `node scripts/patch-dsh-config.mjs` 完成部署与接入。
3. **节点默认标识兼容**：为保证已配对历史环境与测试零回归，部分运行时环境变量回退默认值仍沿用内部兼容标识，部署时可通过 `MASTER_ID` / `-MachineId` 自由覆盖。
