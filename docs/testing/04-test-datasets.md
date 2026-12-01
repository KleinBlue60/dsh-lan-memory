# 04 — 测试数据集规格说明

所有结构化黄金数据集统一存放在 [tests/fixtures/](../../tests/fixtures/)，由 [tests/fixtures-data-driven.test.ts](../../tests/fixtures-data-driven.test.ts) 在每次 L0/L1 测试中自动加载执行。

---

## 一、数据集清单

| 文件路径 | 格式 | 主要数据结构与用途 |
| :--- | :--- | :--- |
| [redaction-samples.json](../../tests/fixtures/redaction-samples.json) | JSON | • `whitelistTokens`：UUID v4、40 位 Git SHA、`hk_*` / `s_*` / `e_*` / `p_*` 短 ID（校验不误杀）<br>• `mustRedactStrings`：13 类敏感串样本（`sk-proj-`、`ghp_`、`AIza`、`memt_`、`adm_`、`PAIR-`、PEM 私钥、Bearer、Cookie、PowerShell `-AdminToken`、POSIX `--api-key/--password`、键值对与混合串）<br>• `localOnlyCases`：Windows/POSIX 路径与规则匹配 `LOCAL_ONLY` / `STANDARD` |
| [antigravity-transcripts.jsonl](../../tests/fixtures/antigravity-transcripts.jsonl) | JSONL | • `USER_INPUT`（提问与中文纠正词）<br>• `PLANNER_RESPONSE`（带 `model: "gemini-2.5-pro"` 与工具调用）<br>• `GENERIC`（显式 `exitCode: 0` 但输出带 `"error:"`/`"ENOENT"` 干扰词，验证不误报）<br>• `GENERIC`（`exitCode: 1` 真实故障）<br>• 1 行故意截断的损坏 JSON（验证容错跳过）<br>• 1 条 >3KB 含 `ERROR:`/`FATAL:` 行的构建输出（验证 C13 `trimToSkeleton` ≤2048 字符） |
| [protocol-compat.json](../../tests/fixtures/protocol-compat.json) | JSON | • `versions`：`1.0`/`1.1`/`1.12` 兼容 vs `2.0`/`0.9`/非法格式拦截<br>• `idSegments`：合法设备/会话 ID vs `../`、斜杠、`.` 开头、超 64 字符等越权段<br>• `publishPaths`：`timeline/`、`topics/`、`skills/` 合法路径 vs `raw/`、`staging/`、`..`、NUL 字节越权路径<br>• `eventValidation`：`EventRecord` 合法体与 4 类畸形变体 |
| [publish-proposals.json](../../tests/fixtures/publish-proposals.json) | JSON | • `baselinePublishedFiles`（5 个基础快照文件）<br>• `validLowRiskPitfall` & `validSkillBase`（校验 `manual/tiered/full_auto` 分流）<br>• `gate1MissingEvidence`（指向不存在 raw 事件的幻觉提案）<br>• `gate2SecretLeak`（正文残留伪造密钥）<br>• `gate3BlastRadiusDeletes`（删除 2/5=40% 存量文件触发 20% 熔断） |
| [outbox-events.json](../../tests/fixtures/outbox-events.json) | JSON | • `idempotentEvent`（幂等去重基准）<br>• `poisonPillEvent`（`machineId: "../bad_machine_id"` 触发毒丸隔离）<br>• `chineseDeciderSamples`（中文高价值排错文本 vs 日常闲聊对比打分） |

---

## 二、数据集维护与安全守则

1. **零真实凭据原则**：新增任何脱敏样本时，密钥必须使用 `fake`、`test`、`0123456789` 等明显合成构造，**严禁**将生产环境或个人账号的真实 API Key、Token、Cookie 复制进仓库。
2. **缺陷沉淀闭环**：每当线下或真机发现一条 P0/P1 缺陷（例如新型日志误报、新型密钥格式漏脱敏、特殊路径报错），修复代码的同时**必须**向对应的 `tests/fixtures/*` 文件追加一条复现样本。
3. **跨平台换行符注意**：`.jsonl` 文件按行拆分时需兼容 `\r?\n`，勿依赖文件末尾空行。
