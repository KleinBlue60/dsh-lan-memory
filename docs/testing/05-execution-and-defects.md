# 05 — 测试执行 SOP 与缺陷管理规范

---

## 一、标准测试执行 SOP

### SOP-1：日常开发自检（每次改代码后）
1. 运行 L0 快速门禁：
   ```bash
   node scripts/test/run-suite.mjs --tier quick
   ```
2. 确认终端显示 `VERDICT: PASS`，按需查看 [test-reports/latest-report.md](../../test-reports/latest-report.md)。

### SOP-2：打包与发版前全量门禁（每次合入 / 部署 NAS / 打包绿色包前）
1. 运行 L1 全量门禁：
   ```bash
   node scripts/test/run-suite.mjs --tier all
   ```
2. 该命令依次串行执行：
   - 7 个 Workspace 包 `tsc --noEmit` 类型检查
   - 7 个 Workspace 包拓扑 `tsc` 编译输出 `dist/`
   - `build-nas-bundle.mjs` 与 `build-worker-bundle.mjs` 生成 `deploy/` 产物
   - 全量 9 套 Vitest 自动化测试（含已有 6 套回归 + 黄金数据集 + 打包产物脱离仓库 `node_modules` 隔离实启/PowerShell 校验，并自动复用本轮已构建的 `deploy/` 产物 + 真实 CLI/MCP 子进程生命周期）
   - `smoke-sandbox.mjs` 独立临时目录真实进程 9 步冒烟（`SMK-01 ~ SMK-09`）
3. 检查 [test-reports/latest-report.md](../../test-reports/latest-report.md) 确认为 **PASS**，且所有套数 0 失败。

### SOP-3：NAS 容器升级 / 新设备接入后在线冒烟
1. **默认零副作用只读巡检**（推荐对生产 NAS 随时执行）：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\smoke-live.ps1 `
     -MasterUrl http://<NAS_IP>:7788 `
     -AdminToken "<MASTER_ADMIN_TOKEN>"
   ```
   - 若不传 `-MasterUrl` 或 `-MemdUrl`，脚本会自动从本机 `~/.lan-memory/worker.json` 读取 `masterUrl` 与 `port`（缺省回退 `http://127.0.0.1:7799`）。
   - 若只想检查本机 `memd`，可加 `-SkipMaster`；只检查 NAS 可加 `-SkipMemd`；若跳过全部目标导致实际检查数为 `0`，脚本会报错退出（非零退出码）。
2. **仅测试环境写入冒烟**（严禁对生产长期记忆库执行；`finally` 会自动拒绝提案、软删会话并吊销/删除临时设备，但会在 `staging/pending_proposals/` 留存一条 `rejected` 提案审计记录及已软删的合成 `raw/` 事件，绝不触碰 `published/`）：
   ```powershell
   node scripts/test/run-suite.mjs --tier live -- --master-url http://<TEST_NAS>:7788 --admin-token "<TOKEN>" --allow-write
   ```
3. 执行 [02-test-cases.md](./02-test-cases.md) 中的 `TC-DASHBOARD-08` 浏览器 Web UI 核对清单。

### SOP-4：大版本真机昼夜与混沌验收
1. 按 [02-test-cases.md](./02-test-cases.md) 逐项执行 `TC-DEPLOY-04 ~ 06` 与 `TC-CHAOS-01 ~ 05`。
2. 复制 [templates/test-execution-report-template.md](./templates/test-execution-report-template.md) 填写并留存本次验收记录（可存放于 `test-reports/` 下供归档）。

---

## 二、自动报告落盘说明

`scripts/test/run-suite.mjs` 每次运行（除 `--tier live -- --help` 帮助透传及 CLI 参数校验失败退出码 `2` 外）无论成功或失败，均会在 `test-reports/`（已加入 `.gitignore`）写入：
- `test-reports/latest-report.md`：可读性汇总，含最终判定 **`PASS` / `BLOCKED`**、各阶段耗时、Vitest 分文件通过/失败/跳过数（L1 `--tier all` 强制校验 0 跳过）、**失败用例名称与错误摘录（`### 失败用例明细`，含断言失败、模块导入失败与 `beforeAll` Hook 崩溃明细）**、冒烟步骤状态与下一步建议。
- `test-reports/latest-report.json`：结构化机器可读报告（含 `vitestSummary.failures` 明细）。
- `test-reports/history/report-<YYYYMMDD-HHmmss-SSS>.{md,json}`：历史归档，自动按时间滚动保留最近 **20 次**运行记录（可通过环境变量 `TEST_REPORT_HISTORY_LIMIT` 调整上限，防止目录无限膨胀）。

---

## 三、缺陷分级标准与发布拦截红线

| 级别 | 名称 | 定义与典型示例 | 发版拦截策略 | SLA |
| :--- | :--- | :--- | :--- | :--- |
| **P0** | **致命 / 安全红线** | 密钥/Token 明文泄露；`LOCAL_ONLY` 数据出境；跨机越权写入 `published/`；四道门控失效（幻觉或 >20% 删改被放行）；数据丢失/SQLite 损坏；`memd` Hook 阻塞拖垮前台对话 | **立即阻塞发版**；线上发现须立即回滚快照或停服修复 | 当日立即修复 |
| **P1** | **严重 / 核心功能失效** | 断网重启丢事件/重复记账；`/learn` 无法提交或自动发布失效；睡眠整理死循环或让路失效；打包产物缺少运行时依赖无法启动；Vitest/冒烟任意失败 | **阻塞发版**；需修复并重跑 L1 全绿 | 24 小时内修复 |
| **P2** | **一般 / 体验或局部异常** | 控制台某筛选条件异常但接口正常；非核心日志格式偏差；特定边界提示文案不够清晰 | 可带记录发版或排入下一轮迭代 | 本迭代内修复 |
| **P3** | **建议 / 优化项** | UI 样式微调、文案润色、文档排版或非关键性能微优化 | 不阻塞发版 | 排期处理 |

---

## 四、缺陷生命周期流转

```mermaid
stateDiagram-v2
    [*] --> Open: 提报缺陷并登记 defect-log.md
    Open --> Triaged: 确认复现步骤并定级 (P0-P3)
    Triaged --> InProgress: 分配修复并编写复现测试/Fixture
    InProgress --> Fixed: 修复代码并本地 L0/L1 验证通过
    Fixed --> Verified: 回归确认且新 Fixture/用例全绿
    Verified --> Closed: 更新 defect-log.md 状态关闭
    Fixed --> Reopened: 回归未通过或引入新问题
    Reopened --> InProgress: 重新排查
    Triaged --> WontFix: 确认为预期行为或已废弃需求
    WontFix --> Closed
```

### 防复发硬规矩
1. 所有 **P0 / P1** 缺陷必须登记进 [defect-log.md](./defect-log.md)。
2. 修复 P0 / P1 缺陷时，**必须同步新增至少 1 个测试数据集样本（`tests/fixtures/`）或自动化回归用例**，确保同类问题永不回潮。
