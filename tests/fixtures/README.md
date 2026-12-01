# Golden Test Datasets (`tests/fixtures/`)

本目录存放用于数据驱动自动化测试（[tests/fixtures-data-driven.test.ts](../fixtures-data-driven.test.ts)）和冒烟验证的黄金测试数据集。

> **安全红线**：本目录所有密钥、Token、私钥、Cookie 样本均为**合成伪造字符串**（如 `sk-proj-fake...`、`adm_fedcba...`、`PAIR-1A2B3C4D`），严禁写入任何真实生产凭据或真实工作目录隐私记录。

| 文件 | 覆盖约束 / 模块 | 主要内容 |
| :--- | :--- | :--- |
| [redaction-samples.json](./redaction-samples.json) | **C12 / C03** 三层精准脱敏与 `LOCAL_ONLY` | UUID / 40位 Git SHA / 系统短 ID 白名单豁免；API Key、Bearer、Cookie、PEM、CLI 参数、环境变量正反脱敏样例；`LOCAL_ONLY` 路径匹配 |
| [antigravity-transcripts.jsonl](./antigravity-transcripts.jsonl) | **C08 / C13** Transcript 解析与骨架裁剪 | `USER_INPUT`、`PLANNER_RESPONSE`、`GENERIC (exitCode: 0)` 含干扰词、`GENERIC (exitCode: 1)`、中文纠正词、截断损坏 JSON 行、>3KB 含报错构建日志 |
| [protocol-compat.json](./protocol-compat.json) | **C16 / 安全校验** 协议与路径安全 | `1.x` vs `2.0/0.9` 版本兼容矩阵、ID 段路径穿越拦截、发布相对路径白名单、`EventRecord` 必填与终结态校验 |
| [publish-proposals.json](./publish-proposals.json) | **C14 / 分级自动化** 四道门控样本 | `tiered` 低风险提案、技能提案、Gate 1 无证据幻觉提案、Gate 2 明文密钥泄露提案、Gate 3 >20% 删改熔断样本 |
| [outbox-events.json](./outbox-events.json) | **C05 / C07 / 中文分诊** | 幂等重放事件、毒丸非法 `machineId` 事件、中文 System-1 `HeuristicDeciderService` 高/低价值对比样本 |
