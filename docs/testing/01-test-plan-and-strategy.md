# 01 — 测试计划与策略

> 对应系统规格：[01-architecture-spec.md](../01-architecture-spec.md)、[02-event-backlog.md](../02-event-backlog.md)、[03-component-architecture.md](../03-component-architecture.md)。

---

## 1. 测试目标与范围

本测试体系旨在确保 **LAN Memory** 分布式记忆系统在「局域网多机异步协同 + 白天零阻塞上下文分页 + 夜间睡眠蒸馏 + 四道防污染发布」全生命周期中满足 **16 条硬核约束（C01–C16）** 与 **MVP 核心事件（E01–E10 / E13 / E15）** 的正确性、安全性与鲁棒性。

### 1.1 覆盖对象（Scope In）
- **不可卸载铁核与协议层**：`packages/protocol`（版本兼容、安全 ID/路径校验）、`packages/core-kernel`（Cordis 宿主熔断、设备配对鉴权、三层脱敏与 `LOCAL_ONLY`、SQLite WAL/FULL/7 天热备、中文 System-1 分诊、Transcript 解析器）。
- **主机控制面**：`packages/master`（HTTP API、`NodeMonitor` 状态机与主动探活、`CausalEventStore` 缝合与生命周期、`PublishEngine` 四道门控与 1 秒回滚、`Dashboard` UI 与密钥库）、`packages/plugin-sleep-distiller`（三级漏斗、预算 SQLite 持久化、中断让路断点续传、`master-entry.js` 定时调度）。
- **端侧守护与适配器**：`packages/worker-daemon`（`LocalOutbox` WAL + DLQ、`ReadOnlySnapshotCache`、ContextPager、`MemoryMcpRetriever` 6 工具、LAN `/probe` 隔离、`TransparentLlmProxy`）、`packages/plugin-antigravity`（`cmd /c` Hook、300ms 硬超时、`PreInvocation` 去重配额、`AGENTS.md`）、`packages/plugin-dsh`（4 个独立可开关组件）。
- **构建、打包与运维脚本**：`scripts/build-nas-bundle.mjs`、`scripts/build-worker-bundle.mjs`、`scripts/patch-dsh-config.mjs` 及全部 `scripts/*.ps1`。

### 1.2 暂不纳入自动化的范围（Scope Out）
- 尚处于设计规划期的 5 个扩展事件（`E11` 实战回归、`E12` GitHub 白名单灾备、`E14` 运行时热切换、`E16` 动态 GPU 挂载、`E17` 元诊断提案）仅在 [03-traceability-matrix.md](./03-traceability-matrix.md) 中保留 `Planned` 状态与未来验收锚点，不阻塞当前发版。
- 真实外部云端 Teacher API（OpenAI/DeepSeek/Gemini 商业计费接口）在自动化套件中统一由本地可控 HTTP Mock 或规则降级模式替代，不产生真实费用。
- Web 控制台浏览器像素/DOM 渲染及真实物理断网/笔记本合盖休眠采用**结构化人工验收清单**（无 Playwright 等重型浏览器依赖）。

---

## 2. 测试拓扑与四级门禁策略

```mermaid
flowchart LR
    L0["L0 开发快检 (~5s)\ntsc --noEmit + 核心/Fixture Vitest"] --> L1["L1 本地发版门禁 (~20s)\nTypecheck -> Build -> Bundles -> 全量 Vitest -> 沙箱冒烟"]
    L1 --> L2["L2 在线/容器冒烟 (~5s)\nsmoke-live 默认只读探活\n(--allow-write 仅测试NAS)"]
    L2 --> L3["L3 真机昼夜混沌验收\nNAS Docker + PC1/PC2/Laptop + Web UI"]
```

| 门禁级别 | 触发时机 | 执行方式 | 覆盖重点 |
| :--- | :--- | :--- | :--- |
| **L0 开发快检** | 修改单个模块或重构后即时运行 | `node scripts/test/run-suite.mjs --tier quick` | 7 个 Workspace 包类型检查；铁核（C03/C04/C12/C15/C16）、上下文适配器、黄金数据集数据驱动测试 |
| **L1 全量发版门禁** | 每次代码合入、打包分发或部署 NAS 前 | `node scripts/test/run-suite.mjs --tier all` | 全包 `tsc` 编译；`nas-bundle` & `worker-bundle` 生成及脱离仓库 `node_modules` 的隔离实启校验；全部 9 套 Vitest 套件（含打包/PS 语法/真实 `dist/` CLI 与 MCP stdio）；`smoke-sandbox.mjs` 全链路真实子进程冒烟 |
| **L2 在线冒烟巡检** | NAS 容器重启升级后、Worker 新装后 | `scripts/smoke-live.ps1` / `smoke-live.mjs` | 默认只读校验 `/health`、401 防护、概览/配置/睡眠状态、密钥零明文泄露、SSE `hello`、本机 `memd` 与 `/probe` 隔离 |
| **L3 真机昼夜验收** | 新机器入网、大版本发布、月度稳定性巡检 | 人工按 `TC-DASHBOARD-08` & `TC-CHAOS-01~05` 执行 | Master Docker NVMe/HDD 挂载与重启保留、浏览器 UI 交互、笔记本合盖休眠 TCP 半开自愈、物理断网 + 强杀重启续传、`dsh`/Antigravity 真机 `/learn` |

---

## 3. 环境与数据安全隔离规范（硬性红线）

1. **禁止自动化脚本污染本机真实 `~/.lan-memory/` 或泄漏宿主机环境变量**：
   - Vitest 套件统一通过 `tests/helpers/vitest-env-setup.ts`（`vitest.config.ts` `setupFiles`）及 `run-suite.mjs` 的干净环境过滤在启动前剥离宿主机 `TEACHER_*`、`MASTER_*`、`MEMD_*`、`PUBLISH_AUTO_MODE`、`SLEEP_*`、`DAILY_MAX_TEACHER_*` 与代理变量（确保直跑 `vitest run` 与 `run-suite.mjs` 均不受宿主机配置污染）；
   - `cli-process-lifecycle.test.ts`、`packaging-and-scripts.test.ts` 与 `smoke-sandbox.mjs` 启动子进程时**必须**基于操作系统最小白名单构造干净环境变量（禁止直接透传 `...process.env`），同时覆写 `HOME`、`USERPROFILE`、`MASTER_DATA_DIR`、`MEMD_DATA_DIR` 到独立临时目录，并动态申请 `127.0.0.1:0` 随机空闲端口。
2. **禁止默认对生产 NAS 执行写入**：
   - `smoke-live.mjs` / `smoke-live.ps1` 默认处于**零副作用只读模式**，且若因参数跳过导致实际执行检查数为 `0` 时强制以非零退出码报错（杜绝假绿）。
   - 仅当传入显式开关 `--allow-write`（`-AllowWrite`）且提供 `--admin-token` 时，才执行合成设备配对、事件上报与提案校验，并在 `finally` 中自动将测试提案标记为 `rejected`、软删测试会话、吊销并删除临时设备；**注意**：按审计留痕机制，`staging/pending_proposals/` 中仍会留存一条 `status: "rejected"` 的合成提案记录文件，且 `raw/` 中保留已软删的合成事件文件（睡眠整理与检索均自动跳过）。即便在 `--allow-write` 模式下也**绝不发布到 `published/`**，不递增快照版本号，但仍**严禁对生产长期记忆库执行，仅限测试 NAS / 测试容器**。
3. **测试数据集脱敏红线**：
   - `tests/fixtures/` 中所有密钥必须带明显伪造前缀或标记（如 `sk-proj-fake...`、`adm_fedcba...`），严禁提交任何真实 API Key、Admin Token 或真实用户敏感代码片段。
4. **Windows 工具链稳定性策略**：
   - `run-suite.mjs` 直接调度 `node ./node_modules/typescript/bin/tsc` 与 `node ./node_modules/vitest/vitest.mjs`（规避部分受限环境中 `pnpm` 存储库锁定导致非业务阻塞），同时保持 `package.json` 原有 `pnpm` 脚本兼容。

---

## 4. 准入、准出与阻塞标准

### 4.1 准入条件（Entry Criteria）
- 本地或测试机已安装 **Node.js `>= 22.12.0`**（含内置 `node:sqlite`）。
- 依赖已通过 `pnpm install` 就绪。
- 若运行 L2 在线巡检或 L3 真机验收，目标 NAS 已通过 `deploy-nas.ps1` 部署且端口 `7788` 可达。

### 4.2 发版准出条件（Exit Criteria）
- `node scripts/test/run-suite.mjs --tier all` 退出码为 `0`，`test-reports/latest-report.md` 判定为 **PASS**：
  - 全 7 包 TypeScript 编译无错误；
  - `deploy/nas-bundle` 与 `deploy/worker-bundle` 生成完整，且拷贝至仓库外独立临时目录实启入口进程无缺失传递依赖；
  - 全部 Vitest 套件（原有 6 套 + 新增 3 套）**0 失败、0 跳过**；
  - `smoke-sandbox.mjs`（`SMK-01 ~ SMK-09`）100% 通过。
- `C01–C16` 约束项全部通过验证。
- 未解决缺陷中：**P0 = 0**，**P1 = 0**（见 [05-execution-and-defects.md](./05-execution-and-defects.md)）。

### 4.3 线上异常回滚决策准则
当新部署的版本或新发布的记忆快照在真机运行中出现以下任一情况时，立即执行回滚：
1. **记忆/技能快照污染**（误删核心规则、模型行为明显劣化）：在 NAS 控制台或调 `POST /api/admin/rollback` 1 秒切回上一稳定 `rev_XXXX` 版本。
2. **NAS 容器版本缺陷**（升级后启动失败、入账异常或密钥泄露）：回退上一份已归档的 `nas-bundle`，重新运行 `deploy-nas.ps1`（不传 `-AdminToken` 以自动保留原有 `.env` 中的 `MASTER_ADMIN_TOKEN`）并重启容器。
