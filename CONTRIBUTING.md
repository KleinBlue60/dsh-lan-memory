# 参与贡献指南（Contributing to DSH LAN Memory）

欢迎参与 **DSH LAN Memory** 的共建！无论你是想修复 Bug、完善跨平台脚本，还是参与 **DeepSeek Harness (`dsh`) Cordis 上下文治理探索**（省 Token / 工具提效 / 上下文不漂移），都请先阅读本指南。

---

## 一、开发环境准备

- **Node.js**：`>= 22.12.0`（LTS）
- **包管理器**：`pnpm`（Monorepo workspace）

```bash
git clone https://github.com/KleinBlue60/dsh-lan-memory.git
cd dsh-lan-memory
pnpm install
pnpm build
```

---

## 二、提交前必过测试门禁

本项目通过统一调度脚本管理 L0 / L1 / L2 测试门禁（详见 [docs/testing/README.md](./docs/testing/README.md)）：

```bash
# 1. 日常改动后快速自检（L0：全 7 包类型检查 + 核心/Fixture 用例）
node scripts/test/run-suite.mjs --tier quick

# 2. 提交 PR 前必过全量门禁（L1：Typecheck -> Build -> NAS/Worker 打包 -> 全量 Vitest -> 沙箱真实子进程冒烟）
node scripts/test/run-suite.mjs --tier all
```

> **硬性要求**：
> - L1 门禁不允许存在 `skipped` / `todo` 测试；
> - 凡修复 P0 / P1 级缺陷或新增核心行为，必须同步补充自动化单测或黄金 Fixture（见 `tests/`）；
> - **严禁**提交任何真实 API Key、Token、内网私有 IP 或真实隐私对话记录（测试样例必须使用明显的伪造前缀，参见 [docs/testing/04-test-datasets.md](./docs/testing/04-test-datasets.md)）。

---

## 三、架构红线与插件开发规范

1. **绝不绕过铁核约束（C01–C16）**：任何外围插件不得关闭或替换底线脱敏、鉴权与四道防污染发布门控；不得向模型可见消息体中注入内部追踪 ID（C02）。
2. **绝不阻塞前台 Agent**：所有端侧采集、预取与外部页通信必须具备短超时与静默故障放行（Fail-Open）。
3. **优先做可插拔单组件改动**：参考 [docs/03-component-architecture.md](./docs/03-component-architecture.md)，新增 `dsh` 能力尽量放在 `packages/plugin-dsh/src/components/` 作为零外部依赖的可开关子组件。

---

## 四、参与 `dsh` Cordis 上下文能力探索（Phase 2）

如果你正在不同版本的 DeepSeek Harness (`dsh`) 上探索 Track D0–D4（详见 [docs/04-dsh-plugin-exploration.md](./docs/04-dsh-plugin-exploration.md)）：

- **实测到新的宿主能力或阻塞边界**：欢迎使用仓库内的 **「`dsh` Cordis 能力边界实证」** Issue 模板登记（注明 `dsh` 版本、Cordis 服务/事件签名与实测结论）。
- **提交上下文治理优化 PR**（省 Token / 工具提效 / 防漂移）：请在 PR 说明中附带对照组（裸对话）与实验组的量化指标对比，以及对应契约回归测试。

---

## 五、PR 提交流程

1. Fork 本仓库并基于 `main` 创建语义化分支（如 `feat/dsh-tool-offload`、`fix/outbox-retry`、`docs/dsh-boundary-b05`）。
2. 完成修改与对应测试，确认 `node scripts/test/run-suite.mjs --tier all` 结果为 **PASS**。
3. 提交清晰简洁的 Commit（推荐 Conventional Commits：`feat:` / `fix:` / `docs:` / `test:` / `chore:`）并发起 Pull Request。
