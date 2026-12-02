# DSH LAN Memory

> **面向 DeepSeek Harness (`dsh`) 的分布式多机 AI 记忆、Cordis 上下文治理与跨模型进化插件系统**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22.12%20LTS-339933.svg)](https://nodejs.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6.svg)](https://www.typescriptlang.org/)
[![Cordis](https://img.shields.io/badge/Microkernel-Cordis%20v4-7C3AED.svg)](https://github.com/shigma/cordis)
[![CI](https://github.com/KleinBlue60/dsh-lan-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/KleinBlue60/dsh-lan-memory/actions/workflows/ci.yml)

**DSH LAN Memory**（仓库名 `dsh-lan-memory`）基于 **TypeScript + Node.js 22 LTS + Cordis 微内核架构**构建。它以 **DeepSeek Harness (`dsh`) 原生 Cordis 插件（`@lan-memory/plugin-dsh`）** 为核心入口，配合本机记忆守护进程 `memd` 与局域网唯一写中枢 `Master`（Docker / Linux / NAS），提供：

- **局域网多机共享长期记忆**：台式机、副机、易休眠笔记本统一沉淀与只读同步，断网零丢零重、1 秒全网版本回滚；
- **白天渐进检索 + `/learn` 主动沉淀 + 夜间跨模型蒸馏**：避坑记录、架构决策与按模型定制的 Skill 补丁（`base.md + models/{family}.md`）闭环演进；
- **Cordis 上下文治理探索主战场（Phase 2）**：围绕 **节省上下文 Token、工具利用提效、上下文不漂移** 三大目标，持续实测并沉淀 `dsh` Cordis 插件调用上下文的能力边界与 A/B 量化基准。

---

## 一、核心痛点与设计原则

1. **单写多读 + 不可卸载铁核**：所有端侧机器严禁直接篡改长期记忆；设备鉴权、三层精准脱敏、SQLite WAL 落盘、四道防污染门控与不可变快照版本固化在铁核中，外围插件崩溃自动熔断隔离，绝不拖垮前台 `dsh` 对话。
2. **上下文零污染（C02）+ 渐进披露（L1→L4）**：跨机追踪 ID 绝不注入模型对话；记忆检索默认遵循 `L1 锚点 → L2 摘要 → L3 精炼条目 → L4 原始轨迹` 逐级下钻，严控 Token 消耗。
3. **不阻塞前台、弱网零丢零重**：采集先落本机 SQLite WAL 发件箱异步上报，笔记本休眠唤醒自动续传；插件通信全部内置毫秒级超时与静默故障放行（Fail-Open）。
4. **隐私与成本双闸门**：内置三层精准脱敏（白名单豁免 UUID / 40 位 Git SHA 防误杀）、`LOCAL_ONLY` 项目隐私域（严禁出外网调用云端 Teacher）及夜间单晚 Token / USD 硬预算封顶。

---

## 二、系统架构总览

```mermaid
flowchart LR
    subgraph DSH["主角：DeepSeek Harness (dsh) 原生 Cordis 插件"]
        SC["session-capture\n(v0.1：实时事件流无感采集)"]
        MT["memory-tools\n(v0.1：6 个 L1-L4 / Page / learn 工具)"]
        PR["prompt-rules\n(v0.1：检索与 /learn 规则段)"]
        CTX["Phase 2：Cordis 上下文治理总线 (D0-D4)\n省 Token · 工具提效 · 上下文不漂移"]
    end

    subgraph WORKER["本机记忆守护进程 memd (127.0.0.1:7799 + 独立 LAN /probe)"]
        WAL["SQLite WAL 发件箱 + 死信队列"]
        CACHE["SHA-256 只读快照缓存 + 自愈"]
        PAGER["ContextPager (mem://page/N) + Decider"]
        PROXY["TransparentLlmProxy (兜底层 / 通用代理)"]
    end

    subgraph MASTER["局域网记忆中枢 Master (Docker / Linux / NAS :7788)"]
        RAW["raw/ 不可变归档 + 非阻塞因果缝合"]
        SLEEP["SleepDistiller 夜间三级漏斗与跨模型蒸馏"]
        GATE["四道防污染门控 + 不可变 rev_XXXX 快照 + 1 秒回滚"]
        UI["图形化 Web 审核与观测台"]
    end

    EXT["多端延伸：Antigravity 插件 / 其他桌面与笔记本"]

    DSH <-->|"本地 HTTP / 故障静默放行"| WORKER
    EXT <--> WORKER
    WORKER <-->|"版本化 JSON 协议 / 双向心跳 / 只读同步"| MASTER
    RAW --> SLEEP --> GATE --> UI
```

---

## 三、能力成熟度矩阵（v0.1 基线 vs Phase 2 探索）

> 完整体量盘点与约束覆盖见 [docs/00-project-baseline.md](./docs/00-project-baseline.md)，完整测试追溯见 [docs/testing/03-traceability-matrix.md](./docs/testing/03-traceability-matrix.md)。

| 模块 / 探索主线 | 当前状态 | 说明 |
| :--- | :---: | :--- |
| **`dsh` 原生事件流采集 + HMR 防重** | **已落地（v0.1）** | 零外部依赖注入 `sessions`，自动识别模型、工具耗时、报错与用户纠正信号 |
| **`dsh` 6 个原生记忆与 `/learn` 工具** | **已落地（v0.1）** | `memory_list_anchors` / `memory_scan_summaries` / `memory_load_curated` / `memory_trace_raw` / `memory_read_page` / `memory_propose_learning` |
| **本机守护 `memd` + 局域网中枢 `Master` + Web 控制台** | **已落地（v0.1）** | 16 条铁核约束（C01–C16）与 12 项 MVP 事件全绿覆盖（52/52 Vitest + 9/9 沙箱真实子进程冒烟） |
| **夜间睡眠蒸馏 & `/learn` 分级自动发布** | **已落地（v0.1）** | 支持 `manual` / `tiered` / `full_auto` 热切换，低风险记忆经四道门控立即发布 `rev_XXXX`，技能提案待审 |
| **Antigravity 原生插件 & 透明 LLM 代理** | **已落地（v0.1）** | 300ms 硬超时 Hook + 后台异步 tail `transcript.jsonl` + OpenAI 兼容透明代理（支持 SSE 与分页） |
| **Track D0：Cordis 上下文读/写/生命周期调用面测绘** | **已实证（`dsh 0.2.2-rc.5`）** | `npm run probe:dsh` 完成 B04–B09 全项边界实测与 10/10 真实插件端到端验证，详见 [docs/04-dsh-plugin-exploration.md](./docs/04-dsh-plugin-exploration.md) |
| **Track D1–D2：>4KB 自动卸载 + 避坑预取 + 锚点防漂移** | **已落地并量化验证** | 原生接入 `tools/post-execute`、`agent/pre-step`、`systemPrompt.context({ required: true })` 与 `compaction/summary` 归档桥接；A/B 基准累计输入 Token **-42.53%**、>4KB 压缩 **87.98%**、红线/决策保留 **100%** |
| **Track D3–D4：按模型动态 SkillProvider + 原生 `/learn` 命令** | **已落地并验证** | 原生接入 `ctx.skills.registerProvider()`（C10 内存拼接模型补丁）与 `ctx.commands.register('learn')`（`status`/`anchors` 零 Token 直查） |

---

## 四、快速开始（Quick Start）

### 环境要求
- **Node.js >= 22.12 LTS**（使用内置 `node:sqlite`，免原生编译）
- **pnpm**（源码开发与构建）
- **Docker / Docker Compose**（推荐用于 7×24 运行 Master，也可本机直接 `node` 运行体验）
- **DeepSeek Harness (`dsh` v0.2+)**

### 第 1 步：启动记忆中枢 Master（含 Web 控制台）

#### 方式 A：本地克隆源码快速启动（全平台，适合体验与开发）
```bash
git clone https://github.com/KleinBlue60/dsh-lan-memory.git
cd dsh-lan-memory
pnpm install
pnpm build

# 启动 Master（含夜间蒸馏插件与 Web 控制台，默认监听 7788）
MASTER_ADMIN_TOKEN="replace-with-strong-token" node packages/plugin-sleep-distiller/dist/master-entry.js
```

#### 方式 B：部署到局域网 Linux 服务器 / NAS（Docker Compose）
1. 构建独立 NAS/Docker 产物包：
   ```bash
   node scripts/build-nas-bundle.mjs
   ```
2. 使用 [docker-compose.nas.yml](./docker-compose.nas.yml) 启动（**硬约束**：SQLite 所在 `NVME_DATA_DIR` 必须挂载本机 SSD/NVMe，严禁放 SMB/NFS 共享盘）：
   ```bash
   docker compose -f docker-compose.nas.yml up -d --build
   ```
3. Windows 用户也可直接用一键 SSH 部署脚本（支持 `~/.ssh/config` 免密别名或指定主机/端口）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\deploy-nas.ps1 `
     -SshAlias nas `
     -NvmeDataDir /volume2/docker/lan-memory/nvme `
     -HddDataDir /volume1/docker/lan-memory/data `
     -NodeImage node:22-slim
   ```

启动后浏览器访问 `http://<MASTER_HOST>:7788/`（或 `/review`）即可使用图形化控制台（总览观测、时间轴因果链、提案审核与四道门控发布、只读浏览与 1 秒回滚、密钥保险库与策略热切换）。

### 第 2 步：启动本机守护进程 `memd` 并配对

1. 在 Master Web 控制台点击 **「生成设备配对码」** 获取一次性 `PAIR-XXXXXXXX`。
2. **Windows 一键安装（含开机静默自启 + 崩溃守护 + 独立 LAN `/probe`）**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-worker.ps1 `
     -MasterUrl http://<MASTER_HOST>:7788 `
     -MachineId worker-pc-1 `
     -PairCode PAIR-XXXXXXXX
   ```
3. **Linux / macOS 直接运行**：
   ```bash
   # 先执行配对，再启动后台守护
   MEMD_MASTER_URL="http://<MASTER_HOST>:7788" \
   MEMD_MACHINE_ID="worker-unix-1" \
   node packages/worker-daemon/dist/cli.js pair PAIR-XXXXXXXX

   MEMD_MASTER_URL="http://<MASTER_HOST>:7788" \
   MEMD_MACHINE_ID="worker-unix-1" \
   node packages/worker-daemon/dist/cli.js
   ```

### 第 3 步：一键接入 DeepSeek Harness (`dsh`)

- **Windows（自动发现 `~/.dsh/profiles/*` 并写入 `cordis.patch.yml`，支持 `-Uninstall` 一键卸载）**：
  ```powershell
  powershell -ExecutionPolicy Bypass -File .\scripts\install-dsh-plugin.ps1
  ```
- **Linux / macOS（跨平台配置补丁脚本）**：
  ```bash
  node scripts/patch-dsh-config.mjs \
    --patch-file ~/.dsh/profiles/desktop/cordis.patch.yml \
    --entry-path "$(pwd)/packages/plugin-dsh/dist/dsh-entry.js" \
    --memd-url http://127.0.0.1:7799
  ```

重启或热重载 `dsh` 后，即可在对话中自动完成轨迹采集，并看到 6 个原生 `memory_*` 工具；直接输入 `/learn` 即可复盘本轮经验并经由 `memd` 脱敏沉淀到 Master（低风险项默认立即自动发布 `rev_XXXX` 并同步全网，技能提案留在 `/review` 待人工审核）。

---

## 五、多端延伸与绿色分发包

### 1. 接入 Antigravity（可选多端延伸）
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-antigravity-plugin.ps1
.\scripts\worker-ctl.ps1 restart
```
自动注册毫秒级故障放行 Hooks、统一转发至活 `memd` 的 MCP Server、含 `/learn` 规范的 Rules 及 `.managed-skills.json` 保护的只读技能目录。

### 2. 免 `pnpm install` 绿色分发包（给局域网其他 Windows 电脑）
```powershell
node scripts/build-worker-bundle.mjs
Add-Type -AssemblyName System.IO.Compression.FileSystem
if (Test-Path deploy\worker-bundle.zip) { Remove-Item deploy\worker-bundle.zip -Force }
[System.IO.Compression.ZipFile]::CreateFromDirectory((Resolve-Path deploy\worker-bundle).Path, (Join-Path (Resolve-Path deploy).Path 'worker-bundle.zip'))
```
将 `deploy/worker-bundle.zip` 拷贝到其他仅装有 Node.js >= 22 的电脑，解压后按包内 `README-WORKER.txt` 配对并接入 `dsh` / Antigravity 即可。

---

## 六、测试门禁与本地开发

完整测试规范、55 条用例集、双向需求追溯矩阵（RTM）与缺陷台账见 [docs/testing/README.md](./docs/testing/README.md)。

```bash
# L0 开发快检（全 7 包类型检查 + 核心/黄金数据集用例）
node scripts/test/run-suite.mjs --tier quick

# L1 发版全量门禁（Typecheck -> Build -> NAS/Worker 打包 -> 全量 Vitest -> 9/9 沙箱真实子进程冒烟）
# 自动产出报告至 test-reports/latest-report.md
node scripts/test/run-suite.mjs --tier all

# 可复现 A/B 量化对照实验（省 Token / 工具利用提效 / 上下文不漂移，16/16 门禁）
npm run bench:dsh

# 真实 DeepSeek Harness (dsh) 宿主机面 Cordis 探针 + 真实插件 10/10 端到端校验（需本机安装 dsh）
npm run probe:dsh

# L2 沙箱真实子进程冒烟
node scripts/test/smoke-sandbox.mjs

# L2 在线只读巡检（零副作用检查运行中的 memd 与 Master）
node scripts/test/run-suite.mjs --tier live -- --master-url http://<MASTER_HOST>:7788 --admin-token "<MASTER_ADMIN_TOKEN>"
```

---

## 七、文档导航

| 文档 | 内容说明 |
| :--- | :--- |
| [docs/00-project-baseline.md](./docs/00-project-baseline.md) | **项目现状基线报告（v0.1）**：7 包职责、实测规模、约束与事件完成度、跨平台边界 |
| [docs/04-dsh-plugin-exploration.md](./docs/04-dsh-plugin-exploration.md) | **`dsh` Cordis 插件能力探索与上下文治理指南（核心路线图）**：Track D0–D4、省 Token / 工具提效 / 防漂移矩阵与 A/B 量化评测方案 |
| [docs/01-architecture-spec.md](./docs/01-architecture-spec.md) | 分布式多机记忆架构与全量约束规格书（v2.0） |
| [docs/02-event-backlog.md](./docs/02-event-backlog.md) | 17 类核心事件（E01–E17）依赖 DAG 与 C01–C16 验收矩阵 |
| [docs/03-component-architecture.md](./docs/03-component-architecture.md) | 可插拔组件化拓扑与单点替换速查表 |
| [docs/testing/README.md](./docs/testing/README.md) | 完整测试工程体系（测试策略、55 条用例、RTM、黄金数据集与缺陷台账） |
| [SECURITY.md](./SECURITY.md) | 三层脱敏模型、`LOCAL_ONLY` 隐私域、端口隔离与漏洞安全反馈 |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | 开发者上手、`dsh` 能力边界实证提报与贡献门禁规范 |

---

## 八、开源协议

本项目基于 [MIT License](./LICENSE) 开源。欢迎提交 Issue 分享你在不同 `dsh` 版本上实测到的 Cordis 插件能力边界，或通过 PR 一起推进「省 Token · 工具提效 · 上下文不漂移」的上下文治理实验。
