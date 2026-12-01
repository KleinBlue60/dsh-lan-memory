# 03 — 需求双向追溯矩阵（RTM）

> 本矩阵将架构规格书中的 **16 条硬核约束（C01–C16）**、**17 类全生命周期事件（E01–E17）** 及 **Wave 1–3 核心增强特性** 精确映射至全量 **55 条测试用例（`TC-*`）** 与代码验证位置，并提供逐条（1 对 1）的 `TC-*` 双向索引，杜绝粗粒度区间映射。

---

## 一、16 条不可违背约束追溯矩阵（C01–C16）

| 约束 | 约束名称 | 对应测试用例（精确枚举） | 自动化测试 / 冒烟脚本覆盖 | 当前覆盖状态 |
| :--- | :--- | :--- | :--- | :--- |
| **C01** | 单写多读与防篡改 | `TC-SYNC-01`, `TC-SYNC-06`, `TC-CHAOS-03` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/dashboard-and-keys.test.ts` | `Covered` |
| **C02** | 上下文零污染（无追踪 ID） | `TC-ADAPTER-07` | `tests/context-and-adapters.test.ts` | `Covered` |
| **C03** | 铁核不可绕过 | `TC-KERNEL-01`, `TC-KERNEL-04` | `tests/kernel-and-constraints.test.ts`, `tests/fixtures-data-driven.test.ts` | `Covered` |
| **C04** | 插件故障熔断 | `TC-KERNEL-02` | `tests/kernel-and-constraints.test.ts` | `Covered` |
| **C05** | 弱网零丢零重 | `TC-SYNC-03`, `TC-SYNC-04`, `TC-CHAOS-02` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts`, `tests/fixtures-data-driven.test.ts` | `Covered` |
| **C06** | 主动探活不盲等 | `TC-SYNC-02`, `TC-SYNC-05`, `TC-CHAOS-01` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs` | `Covered` |
| **C07** | 多采集器防重 | `TC-ADAPTER-07` | `tests/context-and-adapters.test.ts` | `Covered` |
| **C08** | Antigravity 零卡顿 | `TC-ADAPTER-02`, `TC-ADAPTER-03` | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts`, `tests/fixtures-data-driven.test.ts` | `Covered` |
| **C09** | Antigravity 预取防膨胀 | `TC-ADAPTER-04` | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts` | `Covered` |
| **C10** | 多模型 Skill 不打架 | `TC-ADAPTER-05` | `tests/context-and-adapters.test.ts` | `Covered` |
| **C11** | KV-Cache 友好分页 | `TC-ADAPTER-01` | `tests/context-and-adapters.test.ts` | `Covered` |
| **C12** | 三层精准脱敏与隐私域 | `TC-KERNEL-04`, `TC-SLEEP-02` | `tests/kernel-and-constraints.test.ts`, `tests/fixtures-data-driven.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs`, `scripts/test/smoke-live.mjs` | `Covered` |
| **C13** | 睡眠防溢出与预算封顶 | `TC-SLEEP-01`, `TC-SLEEP-03` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/fixtures-data-driven.test.ts`, `tests/wave123-regressions.test.ts` | `Covered` |
| **C14** | 主机防污染门控与回滚 | `TC-PUBLISH-01`, `TC-PUBLISH-02`, `TC-PUBLISH-05` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/publish-automation.test.ts`, `tests/fixtures-data-driven.test.ts`, `scripts/test/smoke-sandbox.mjs` | `Covered` |
| **C15** | 数据落盘强一致 | `TC-KERNEL-05` | `tests/kernel-and-constraints.test.ts` | `Covered` |
| **C16** | 跨机协议向后兼容 | `TC-KERNEL-06`, `TC-KERNEL-07` | `tests/kernel-and-constraints.test.ts`, `tests/fixtures-data-driven.test.ts` | `Covered` |

---

## 二、17 类全生命周期事件追溯矩阵（E01–E17）

| 事件 | 事件名称 | 工程状态 | 对应测试用例（精确枚举） | 自动化验证位置 |
| :--- | :--- | :--- | :--- | :--- |
| **E01** | 设备入网、发现与身份配对 | `Implemented [MVP]` | `TC-SYNC-01`, `TC-DEPLOY-04`, `TC-DEPLOY-05` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/cli-process-lifecycle.test.ts`, `scripts/test/smoke-sandbox.mjs` |
| **E02** | 心跳状态机、防假死与主动探活 | `Implemented [MVP]` | `TC-SYNC-02`, `TC-CHAOS-01` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs` |
| **E03** | 会话启动、终结与跨机承接 | `Implemented [MVP]` | `TC-ADAPTER-03`, `TC-ADAPTER-06`, `TC-SYNC-05` | `tests/context-and-adapters.test.ts`, `tests/multi-machine-day-night-e2e.test.ts` |
| **E04** | 步骤级无感采集、防重与脱敏 | `Implemented [MVP]` | `TC-ADAPTER-02`, `TC-ADAPTER-06`, `TC-ADAPTER-07` | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts` |
| **E05** | 本地 SQLite WAL 发件箱与断网续传 | `Implemented [MVP]` | `TC-SYNC-03`, `TC-SYNC-04`, `TC-CHAOS-02` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts` |
| **E06** | 主机入账、隔离归档与非阻塞因果缝合 | `Implemented [MVP]` | `TC-SYNC-05`, `TC-KERNEL-05` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/fixtures-data-driven.test.ts` |
| **E07** | 4 级逐级检索、上下文分页与混合预取 | `Implemented [MVP]` | `TC-ADAPTER-01`, `TC-ADAPTER-04`, `TC-ADAPTER-08`, `TC-ADAPTER-09`, `TC-DASHBOARD-05` | `tests/context-and-adapters.test.ts`, `tests/cli-process-lifecycle.test.ts`, `tests/packaging-and-scripts.test.ts`, `tests/wave123-regressions.test.ts` |
| **E08** | 无人时段睡眠触发、有界 Flush 与中断让路 | `Implemented [MVP]` | `TC-SLEEP-04`, `TC-SLEEP-06`, `TC-CHAOS-05` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs` |
| **E09** | 三级漏斗提炼与跨模型技能蒸馏 | `Implemented [MVP]` | `TC-SLEEP-01`, `TC-SLEEP-02`, `TC-SLEEP-03`, `TC-SLEEP-05` | `tests/multi-machine-day-night-e2e.test.ts`, `tests/fixtures-data-driven.test.ts`, `tests/wave123-regressions.test.ts` |
| **E10** | 人机审核、四道防污染门控与不可变发布 | `Implemented [MVP]` | `TC-PUBLISH-01`, `TC-PUBLISH-02`, `TC-PUBLISH-03`, `TC-PUBLISH-04`, `TC-PUBLISH-05`, `TC-PUBLISH-06`, `TC-PUBLISH-07`, `TC-SYNC-06` | `tests/publish-automation.test.ts`, `tests/fixtures-data-driven.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs` |
| **E11** | 实战效果回归验证、记忆强化衰减与自动回滚 | `Planned [扩展]` | *预留* `TC-EXT-11`（验证命中后步数/报错率对比、负优化自动回滚上一 `rev`） | 未来新增 `tests/e11-e17-extensions.test.ts` |
| **E12** | 固化层白名单异地灾备与离线只读 | `Planned [扩展]` | *预留* `TC-EXT-12`（验证仅推送 `topics/` & `skills/` 至私有 Git，绝不触碰 `raw/`/`staging/`） | 未来新增 `backup-git` 插件套件 |
| **E13** | Cordis Profile 装配与服务上下线联动 | `Implemented [MVP]` | `TC-KERNEL-03`, `TC-ADAPTER-06` | `tests/kernel-and-constraints.test.ts`, `tests/context-and-adapters.test.ts` |
| **E14** | Skill 与策略可逆热切换 | `Planned [扩展]` | *预留* `TC-EXT-14`（验证不重启 `memd` 条件下 LIFO 卸载旧 Skill 并挂载新版本） | 未来新增热切换集成用例 |
| **E15** | 插件故障隔离与自动熔断 | `Implemented [MVP]` | `TC-KERNEL-02` | `tests/kernel-and-constraints.test.ts` |
| **E16** | 局域网动态算力发现与挂载 | `Planned [扩展]` | *预留* `TC-EXT-16`（验证空闲 GPU 节点宣告 `gpu-8gb-idle` 挂载 `ctx.remoteGpu` 及抢占让路） | 未来新增 GPU 插件用例 |
| **E17** | 元诊断与安全自进化提案 | `Planned [扩展]` | *预留* `TC-EXT-17`（验证连续回滚 ≥2 次暂停自动蒸馏并生成诊断提案） | 未来新增元诊断插件用例 |

---

## 三、增量核心特性追溯表（Wave 1–3 / 控制台 / 运维）

| 特性域 | 对应测试用例（精确枚举） | 自动化测试 / 脚本 |
| :--- | :--- | :--- |
| **`/learn` 主动记忆沉淀闭环**（Antigravity + `dsh` + 离线队列） | `TC-PUBLISH-04`, `TC-PUBLISH-06`, `TC-SLEEP-05`, `TC-CHAOS-04` | `tests/wave123-regressions.test.ts`, `tests/publish-automation.test.ts`, `tests/cli-process-lifecycle.test.ts`, `scripts/test/smoke-sandbox.mjs` |
| **发布自动化策略**（`manual` / `tiered` / `full_auto`） | `TC-PUBLISH-03`, `TC-PUBLISH-04`, `TC-PUBLISH-05`, `TC-PUBLISH-07` | `tests/publish-automation.test.ts`, `tests/fixtures-data-driven.test.ts`, `tests/wave123-regressions.test.ts` |
| **控制台观测、SSE、密钥保险库与时间轴生命周期** | `TC-DASHBOARD-01`, `TC-DASHBOARD-02`, `TC-DASHBOARD-03`, `TC-DASHBOARD-04`, `TC-DASHBOARD-05`, `TC-DASHBOARD-06`, `TC-DASHBOARD-07`, `TC-DASHBOARD-08` | `tests/dashboard-and-keys.test.ts`, `tests/packaging-and-scripts.test.ts`, `scripts/test/smoke-live.mjs`, `scripts/test/smoke-sandbox.mjs` |
| **CLI 实进程启停、MCP Stdio 与绿色打包部署** | `TC-KERNEL-08`, `TC-ADAPTER-08`, `TC-ADAPTER-09`, `TC-DEPLOY-01`, `TC-DEPLOY-02`, `TC-DEPLOY-03`, `TC-DEPLOY-04`, `TC-DEPLOY-05`, `TC-DEPLOY-06` | `tests/cli-process-lifecycle.test.ts`, `tests/packaging-and-scripts.test.ts`, `scripts/test/run-suite.mjs` |

---

## 四、全量 55 条测试用例逐条双向追溯表（Per-TC Mapping）

| 用例编号 | 方式 | 关联约束 / 事件 / 能力 | 精确验证文件 / 执行载体 |
| :--- | :--- | :--- | :--- |
| `TC-KERNEL-01` | `[Auto]` | C03 | `tests/kernel-and-constraints.test.ts` |
| `TC-KERNEL-02` | `[Auto]` | C04 / E15 | `tests/kernel-and-constraints.test.ts` |
| `TC-KERNEL-03` | `[Auto]` | E13 | `tests/kernel-and-constraints.test.ts` |
| `TC-KERNEL-04` | `[Auto]` | C12 / C03 | `tests/kernel-and-constraints.test.ts`, `tests/fixtures-data-driven.test.ts` (`redaction-samples.json`) |
| `TC-KERNEL-05` | `[Auto]` | C15 / E06 | `tests/kernel-and-constraints.test.ts` |
| `TC-KERNEL-06` | `[Auto]` | C16 | `tests/kernel-and-constraints.test.ts`, `tests/fixtures-data-driven.test.ts` (`protocol-compat.json`) |
| `TC-KERNEL-07` | `[Auto]` | C16 / 安全基线 | `tests/fixtures-data-driven.test.ts` (`protocol-compat.json`) |
| `TC-KERNEL-08` | `[Auto]` | 安全基线 / CLI | `tests/cli-process-lifecycle.test.ts`, `tests/wave123-regressions.test.ts` |
| `TC-ADAPTER-01` | `[Auto]` | C11 / E07 | `tests/context-and-adapters.test.ts` |
| `TC-ADAPTER-02` | `[Auto]` | C08 / E04 / Wave 1 | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts`, `tests/packaging-and-scripts.test.ts` |
| `TC-ADAPTER-03` | `[Auto]` | C08 / E03 / Wave 1 | `tests/wave123-regressions.test.ts`, `tests/fixtures-data-driven.test.ts` (`antigravity-transcripts.jsonl`) |
| `TC-ADAPTER-04` | `[Auto]` | C09 / E07 | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts` |
| `TC-ADAPTER-05` | `[Auto]` | C10 | `tests/context-and-adapters.test.ts` |
| `TC-ADAPTER-06` | `[Auto]` | E03 / E04 / E13 / Wave 2 | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts` |
| `TC-ADAPTER-07` | `[Auto]` | C02 / C07 / E04 / Wave 3 | `tests/context-and-adapters.test.ts`, `tests/wave123-regressions.test.ts` |
| `TC-ADAPTER-08` | `[Auto]` | E07 / Wave 1 | `tests/cli-process-lifecycle.test.ts`, `tests/wave123-regressions.test.ts`, `tests/packaging-and-scripts.test.ts` |
| `TC-ADAPTER-09` | `[Auto]` | E07 / Wave 3 | `tests/packaging-and-scripts.test.ts` |
| `TC-SYNC-01` | `[Auto]` | C01 / E01 | `tests/multi-machine-day-night-e2e.test.ts`, `tests/dashboard-and-keys.test.ts`, `tests/cli-process-lifecycle.test.ts` |
| `TC-SYNC-02` | `[Auto]` | E02 / C06 | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs` (`SMK-02`) |
| `TC-SYNC-03` | `[Auto]` | C05 / E05 | `tests/multi-machine-day-night-e2e.test.ts`, `tests/fixtures-data-driven.test.ts` (`outbox-events.json`) |
| `TC-SYNC-04` | `[Auto]` | C05 / E05 / Wave 2 | `tests/wave123-regressions.test.ts`, `tests/fixtures-data-driven.test.ts` (`outbox-events.json`) |
| `TC-SYNC-05` | `[Auto]` | E03 / E06 / C06 | `tests/multi-machine-day-night-e2e.test.ts` |
| `TC-SYNC-06` | `[Auto]` | C01 / E10 | `tests/multi-machine-day-night-e2e.test.ts`, `tests/wave123-regressions.test.ts` |
| `TC-SLEEP-01` | `[Auto]` | C13 / E09 | `tests/fixtures-data-driven.test.ts` (`antigravity-transcripts.jsonl`), `tests/multi-machine-day-night-e2e.test.ts` |
| `TC-SLEEP-02` | `[Auto]` | C12 / E09 | `tests/wave123-regressions.test.ts`, `tests/fixtures-data-driven.test.ts` (`outbox-events.json`) |
| `TC-SLEEP-03` | `[Auto]` | C13 / E09 / Wave 2 | `tests/wave123-regressions.test.ts`, `tests/publish-automation.test.ts` |
| `TC-SLEEP-04` | `[Auto]` | E08 / Wave 3 | `tests/wave123-regressions.test.ts`, `tests/publish-automation.test.ts` |
| `TC-SLEEP-05` | `[Auto]` | E09 / `/learn` 闭环 | `tests/wave123-regressions.test.ts` |
| `TC-SLEEP-06` | `[Auto]` | E08 / E09 | `scripts/test/smoke-sandbox.mjs` (`SMK-05`) |
| `TC-PUBLISH-01` | `[Auto]` | C14 / E10 | `tests/fixtures-data-driven.test.ts` (`publish-proposals.json`), `tests/publish-automation.test.ts`, `tests/multi-machine-day-night-e2e.test.ts` |
| `TC-PUBLISH-02` | `[Auto]` | C14 / E10 | `tests/multi-machine-day-night-e2e.test.ts`, `tests/publish-automation.test.ts`, `scripts/test/smoke-sandbox.mjs` (`SMK-06`, `SMK-08`) |
| `TC-PUBLISH-03` | `[Auto]` | E10 / 发布自动化 | `tests/publish-automation.test.ts` |
| `TC-PUBLISH-04` | `[Auto]` | E10 / `/learn` 闭环 | `tests/publish-automation.test.ts`, `tests/cli-process-lifecycle.test.ts`, `scripts/test/smoke-sandbox.mjs` (`SMK-04`) |
| `TC-PUBLISH-05` | `[Auto]` | C14 / E10 / 发布自动化 | `tests/publish-automation.test.ts` |
| `TC-PUBLISH-06` | `[Auto]` | E10 / `/learn` 规则 | `tests/wave123-regressions.test.ts` |
| `TC-PUBLISH-07` | `[Auto]` | E10 / Wave 1 | `tests/wave123-regressions.test.ts` |
| `TC-DASHBOARD-01` | `[Auto]` | 密钥管理 | `tests/dashboard-and-keys.test.ts` |
| `TC-DASHBOARD-02` | `[Auto]` | 密钥安全 | `tests/dashboard-and-keys.test.ts` |
| `TC-DASHBOARD-03` | `[Auto]` | 实时观测 | `tests/dashboard-and-keys.test.ts`, `scripts/test/smoke-live.mjs` (`LIVE-MASTER-04`) |
| `TC-DASHBOARD-04` | `[Auto]` | 时间轴管理 | `tests/dashboard-and-keys.test.ts` |
| `TC-DASHBOARD-05` | `[Auto]` | E07 / 检索调试 | `tests/dashboard-and-keys.test.ts`, `scripts/test/smoke-sandbox.mjs` (`SMK-07`), `scripts/test/smoke-live.mjs` (`LIVE-MASTER-03`) |
| `TC-DASHBOARD-06` | `[Auto]` | 安全基线 | `tests/dashboard-and-keys.test.ts`, `tests/wave123-regressions.test.ts`, `scripts/test/smoke-sandbox.mjs` (`SMK-09`) |
| `TC-DASHBOARD-07` | `[Auto]` | 运维巡检 | `scripts/test/smoke-live.mjs`, `scripts/smoke-live.ps1`, `tests/packaging-and-scripts.test.ts` |
| `TC-DASHBOARD-08` | `[Manual]` | UI E2E | `docs/testing/02-test-cases.md` (`TC-DASHBOARD-08`) + `docs/testing/templates/test-execution-report-template.md` |
| `TC-DEPLOY-01` | `[Auto]` | 打包部署 | `tests/packaging-and-scripts.test.ts`, `scripts/build-nas-bundle.mjs`, `scripts/build-worker-bundle.mjs`, `scripts/test/run-suite.mjs` |
| `TC-DEPLOY-02` | `[Auto]` | `dsh` 接入脚本 | `tests/packaging-and-scripts.test.ts`, `scripts/patch-dsh-config.mjs` |
| `TC-DEPLOY-03` | `[Auto]` | PowerShell 脚本完整性 | `tests/packaging-and-scripts.test.ts` (`scripts/*.ps1`) |
| `TC-DEPLOY-04` | `[Manual]` | E01 / NAS Docker 部署 | `docs/testing/02-test-cases.md` (`TC-DEPLOY-04`) + `scripts/deploy-nas.ps1` |
| `TC-DEPLOY-05` | `[Manual]` | E01 / Windows 绿色包 | `docs/testing/02-test-cases.md` (`TC-DEPLOY-05`) + `scripts/install-worker.ps1`, `scripts/worker-ctl.ps1` |
| `TC-DEPLOY-06` | `[Manual]` | 客户端插件安装 | `docs/testing/02-test-cases.md` (`TC-DEPLOY-06`) + `scripts/install-antigravity-plugin.ps1`, `scripts/install-dsh-plugin.ps1` |
| `TC-CHAOS-01` | `[Manual]` | E02 / C06 | `docs/testing/02-test-cases.md` (`TC-CHAOS-01`) + `docs/testing/templates/test-execution-report-template.md` |
| `TC-CHAOS-02` | `[Manual]` | C05 / E05 | `docs/testing/02-test-cases.md` (`TC-CHAOS-02`) + `docs/testing/templates/test-execution-report-template.md` |
| `TC-CHAOS-03` | `[Manual]` | C01 / E10 | `docs/testing/02-test-cases.md` (`TC-CHAOS-03`) + `docs/testing/templates/test-execution-report-template.md` |
| `TC-CHAOS-04` | `[Manual]` | E04 / E07 / E10 / `/learn` | `docs/testing/02-test-cases.md` (`TC-CHAOS-04`) + `docs/testing/templates/test-execution-report-template.md` |
| `TC-CHAOS-05` | `[Manual]` | E08 / E09 | `docs/testing/02-test-cases.md` (`TC-CHAOS-05`) + `docs/testing/templates/test-execution-report-template.md` |
