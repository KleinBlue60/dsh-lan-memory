## 变更摘要

<!-- 简述本次 PR 解决了什么问题，或推进了哪条 dsh Cordis 探索主线 -->

-

## 关联类型

- [ ] `dsh` Cordis 插件与上下文治理探索（Track D0–D4）
- [ ] `memd` / `Master` / `SleepDistiller` / 铁核功能或修复
- [ ] 文档、基线或测试工程改进
- [ ] 打包、脚本或 CI 运维

## 如涉及上下文治理（省 Token / 工具提效 / 不漂移），请附对照结果

<!-- 如不适用可留空或删除 -->

- **Token / KV-Cache**：
- **工具调用效率**：
- **长程防漂移 / 缺页抖动**：

## 提交前自检清单

- [ ] 已本地通过 `node scripts/test/run-suite.mjs --tier all`（L1 全量门禁 PASS，零 skipped）
- [ ] 未破坏 C01–C16 铁核约束（尤其是 C02 上下文零污染、C03 铁核不可绕过、C12 脱敏底线）
- [ ] 确认本次 Diff 不含任何真实 API Key、Token、内网私有 IP 或私密对话记录
- [ ] 如变更影响了包边界、配置或 `dsh` 能力边界，已同步更新对应 `docs/` 文档
