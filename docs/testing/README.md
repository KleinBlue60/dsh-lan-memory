# LAN Memory 测试工程体系总入口

> 本目录提供 **LAN Multi-Machine AI Memory & Cross-Model Evolution System** 的完整测试工程规范、可执行门禁、黄金数据集、需求追溯矩阵与缺陷管理台账。

---

## 一、一键测试命令速查

| 层级 | 命令 | 适用场景 | 自动产物 |
| :--- | :--- | :--- | :--- |
| **L0 快速自检** | `node scripts/test/run-suite.mjs --tier quick` | 日常开发改完单个组件后快检（全包 `tsc --noEmit` + 核心/Fixture 用例） | `test-reports/latest-report.{md,json}` |
| **L1 发版全量门禁** | `node scripts/test/run-suite.mjs --tier all` | 每次合并、发版或重构后强制门禁（Typecheck → Build → NAS/Worker 打包 → 全量 Vitest → 沙箱真实子进程冒烟） | `test-reports/latest-report.{md,json}` + `deploy/` |
| **L2 沙箱真实冒烟** | `node scripts/test/smoke-sandbox.mjs` | 单独验证编译后 `master-entry.js` + `worker-daemon/dist/cli.js` 全链路 | 终端输出（可选 `--json-out`） |
| **L2 在线只读巡检** | `powershell -ExecutionPolicy Bypass -File .\scripts\smoke-live.ps1 -MasterUrl http://<NAS_IP>:7788 -AdminToken "<TOKEN>"` | 升级真实 NAS 或重启本机 `memd` 后零副作用巡检（默认不写任何数据） | 终端输出（支持 `--tier live` 自动归档报告） |
| **L2 在线写入冒烟** | `node scripts/test/run-suite.mjs --tier live -- --master-url http://<TEST_NAS>:7788 --admin-token "<TOKEN>" --allow-write` | **仅限测试 NAS / 测试容器**，验证配对→入账→脱敏→提案与自动清理（会留存一条 `rejected` 提案记录于 `staging/pending_proposals/` 与已软删的合成 `raw/` 事件，绝不修改 `published/`） | `test-reports/latest-report.{md,json}` |

> **提示**：也可直接使用 `npm run test:quick` / `npm run test:all` / `npm run test:smoke:sandbox` / `npm run test:smoke:live`，或在受限沙箱环境直接运行 `node ./node_modules/vitest/vitest.mjs run`。

---

## 二、文档导航

| 文档 | 内容说明 | 适用读者 |
| :--- | :--- | :--- |
| [01-test-plan-and-strategy.md](./01-test-plan-and-strategy.md) | 测试计划与策略：测试范围、四级门禁、环境与数据隔离红线、准入/准出与回滚标准 | 全体研发 / 运维 |
| [02-test-cases.md](./02-test-cases.md) | 全量测试用例集（55 条 `TC-*`：46 条 `[Auto]` + 9 条 `[Manual]`）：覆盖铁核、适配器、同步、睡眠蒸馏、发布门控、控制台 UI、部署脚本与混沌真机验收 | 测试执行人 / 开发者 |
| [03-traceability-matrix.md](./03-traceability-matrix.md) | 双向需求追溯矩阵（RTM）：`C01–C16` 铁核约束、`E01–E17` 全生命周期事件（含 5 项规划扩展）及增量特性全映射 | 架构评审 / 发版把关 |
| [04-test-datasets.md](./04-test-datasets.md) | 黄金测试数据集规格：`tests/fixtures/` 5 个数据集字段说明、覆盖边界与脱敏安全守则 | 自动化维护者 |
| [05-execution-and-defects.md](./05-execution-and-defects.md) | 测试执行 SOP、报告解析、P0–P3 缺陷分级、生命周期流转与防复发回归机制 | 发版负责人 / 排障人员 |
| [defect-log.md](./defect-log.md) | 仓内缺陷台账（含示例行与登记规范） | 全体成员 |
| [templates/test-execution-report-template.md](./templates/test-execution-report-template.md) | 真机/UI 人工验收报告标准模板 | 真机验收人员 |
| [templates/bug-report-template.md](./templates/bug-report-template.md) | 缺陷提报单标准模板 | 缺陷提报人 |

---

## 三、推荐执行路径

- **改了 TypeScript 代码后**：跑 `L0` → 提交前跑 `L1` → 检查 `test-reports/latest-report.md` 结论为 **PASS**。
- **刚部署或升级了 Master Docker 容器**：先跑 `L1`，再执行 `L2 在线只读巡检`，然后按 [02-test-cases.md](./02-test-cases.md) 的 Web UI 清单核对前端交互。
- **新接入 Windows 台式机 / 笔记本**：解压 `deploy/worker-bundle.zip` 安装后，运行 `worker-ctl.ps1 status`（若本机有源码仓库亦可运行 `scripts/smoke-live.ps1`）并补测 `TC-CHAOS-01 ~ 05`（休眠唤醒、断网续传、`/learn` 实测）。
