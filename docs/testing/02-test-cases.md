# 02 — 全量测试用例集

> **执行说明**：全量共 **55 条**用例（**46 条 `[Auto]`** + **9 条 `[Manual]`**）。标注 `[Auto]` 的用例如无特别说明均已在 `tests/` 或 `scripts/test/` 中实现自动化；标注 `[Manual]` 的用例需在真机/浏览器环境按步骤执行，并按 [templates/test-execution-report-template.md](./templates/test-execution-report-template.md) 留存记录。

---

## 模块一：铁核安全、微内核与协议基线（`TC-KERNEL`）

| 用例编号 | 标题 | 关联约束/事件 | 方式 | 前置条件 & 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-KERNEL-01** | 不可绕过铁核保护 | C03 | `[Auto]` | 向 `CordisHost` 注册试图覆写 `redactor`、`auth`、`storage` 或直写 `published/` 的外围插件 | 宿主拦截抛出权限错误，铁核服务保持原实例不受影响 |
| **TC-KERNEL-02** | 插件故障熔断与 LIFO 回滚 | C04 / E15 | `[Auto]` | 注册一个会连续抛出未捕获异常的插件及一个健康兄弟插件，连续触发异常超阈值 | 坏插件被自动熔断卸载并 LIFO 回滚其副作用；宿主与兄弟插件 100% 存活 |
| **TC-KERNEL-03** | Cordis 响应式服务联动 | E13 | `[Auto]` | 切换 `masterLink` 在线/离线状态，观察下游依赖插件生命周期 | `masterLink` 下线时下游插件自动挂起；上线后自动重新挂载唤醒 |
| **TC-KERNEL-04** | 三层精准脱敏正反例与 `LOCAL_ONLY` | C12 / C03 | `[Auto]` | 使用 [redaction-samples.json](../../tests/fixtures/redaction-samples.json) 遍历 UUID、40 位 SHA、短 ID、`sk-`/`ghp_`/`AIza`/`memt_`/`adm_`/`PAIR-`/PEM/Bearer/Cookie/CLI 参数/键值对及路径规则 | 白名单 Token 原样保留；全部敏感密钥被 `[REDACTED:...]` 遮蔽且 `detectPotentialLeak` 为空；命中目录标为 `LOCAL_ONLY` |
| **TC-KERNEL-05** | SQLite WAL/FULL、原子写与 7 天热备 | C15 | `[Auto]` | 初始化 `HardenedSqlite`，查询 `PRAGMA journal_mode`、`PRAGMA synchronous`，执行 `atomicWriteFileSync` 与 `backupSqlite` | `journal_mode=wal`、`synchronous=2 (FULL)`；热备生成有效备份且滚动保留不超过 7 天 |
| **TC-KERNEL-06** | 跨机协议版本号向后兼容 | C16 | `[Auto]` | 使用 [protocol-compat.json](../../tests/fixtures/protocol-compat.json) 校验 `1.0`、`1.1`、`1.12`、`2.0`、`0.9`、空串 | `1.x` 全部兼容通过；`2.0`、`0.9`、非法格式被拒绝 |
| **TC-KERNEL-07** | 路径穿越与非法 ID 防护 | 安全基线 | `[Auto]` | 传入 `../etc/passwd`、`a\\b`、超 64 字符 ID 与 `raw/` / `staging/` 越权发布路径 | `isSafeIdSegment` 与 `isSafeRelativePublishPath` 返回 `false`；`sanitizeIdSegment` 产出合法安全段 |
| **TC-KERNEL-08** | Master CLI 拒绝弱默认 Admin Token 与有效令牌正常启停 | 安全基线 | `[Auto]` | 1. 分别以空字符串、`change-me-admin-token`、`dev-admin-token` 启动 `packages/master/dist/cli.js` 与 `master-entry.js`；<br>2. 以合法强令牌在干净隔离环境中启动 `packages/master/dist/cli.js`，校验 `/health` 与 `/api/admin/overview` 鉴权并正常停止 | 弱/空令牌打印 `MASTER_ADMIN_TOKEN` 致命提示并以退出码 `1` 中止；合法令牌正常响应 `/health` 200、无令牌返回 401、带令牌返回 200 |

---

## 模块二：客户端适配器、上下文分页与 MCP（`TC-ADAPTER`）

| 用例编号 | 标题 | 关联约束/事件 | 方式 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-ADAPTER-01** | KV-Cache 友好三明治分页 | C11 | `[Auto]` | 构造低水位（不折叠）与超水位多轮 `messages`，对比每轮历史前缀与底部 `ephemeral` 预取区 | 低水位前缀字节级一致；超水位整块 Epoch 折叠并卸载上轮临时预取页 |
| **TC-ADAPTER-02** | Antigravity Hook 300ms 硬超时与 `cmd /c` + BOM 兼容 | C08 / Wave 1 | `[Auto]` | 在 `memd` 离线时通过 Windows `cmd /c` 执行 `hook-cli.js`，并写入带 UTF-8 BOM 的 `worker.json` | Hook 耗时 `<300ms` 静默返回 `{}` 不阻塞前台对话；BOM 被正确剥离解析 |
| **TC-ADAPTER-03** | Antigravity `transcript.jsonl` 精确解析 | C08 / Wave 1 | `[Auto]` | 使用 [antigravity-transcripts.jsonl](../../tests/fixtures/antigravity-transcripts.jsonl) 驱动 `parseAntigravityTranscriptLines` | `exitCode: 0` 输出含 `"error:"`/`"ENOENT"` 不误报；`exitCode: 1` 检出报错；中文纠正词触发 `userCorrected: true`；损坏行安全跳过；提取 `gemini-2.5-pro` |
| **TC-ADAPTER-04** | `PreInvocation` 会话注入去重与配额上限 | C09 | `[Auto]` | 连续 10 轮调用 Antigravity `PreInvocation` 注入相同及不同记忆 | 同一会话同一记忆不重复注入，累计不超过配额（≤3 次 / ≤1500 tokens） |
| **TC-ADAPTER-05** | 静动分离多模型 Skill 不打架 | C10 | `[Auto]` | 检查导出到磁盘的 `skills/<name>/SKILL.md`，并并发发起两个不同 `model_id` 的会话请求 | 磁盘 `SKILL.md` 仅含通用 `base.md`；不同模型会话分别获得各自专属 `models/{model}.md` 补丁 |
| **TC-ADAPTER-06** | `dsh` 原生接入、ID 统一与组件单独开关 | E04 / Wave 2 | `[Auto]` | 模拟 `dsh` 会话事件（含特殊字符 `sessionId`），测试 `enableCapture`/`enableTools`/`enableSystemPrompt` 独立开关 | `sessionId` 安全归一化、`stepId` 统一 `p_001`、6 个 `memory_*` 工具可用，关闭任一组件不影响其余组件 |
| **TC-ADAPTER-07** | `TransparentLlmProxy` 防重与零污染透传 | C02 / C07 / Wave 3 | `[Auto]` | 通过代理发送带 `X-Memd-Captured` 头、gzip 压缩、`content: null`、多模态数组及 SSE 流式请求 | 不重复建 Event；上游请求体不含 `headId`/`tailId`/`machineId`/`eventId`；SSE 正常流式返回并剥离 `content-encoding` |
| **TC-ADAPTER-08** | 真实 MCP stdio 协议 6 工具暴露与离线降级 | E07 / Wave 1 | `[Auto]` | 启动 `worker-daemon/dist/cli.js mcp`，stdin 发送 JSON-RPC `initialize` + `tools/list`，并验证 `memd` 在线转发与离线盘缓存回退 | 返回全部 6 个工具（`memory_list_anchors` 等）；`memd` 在线走 `/local/memory/*`，离线自动读磁盘只读缓存与分页 |
| **TC-ADAPTER-09** | `plugin-antigravity` 清单与 `/learn` 规则完整性 | E07 / Wave 3 | `[Auto]` | 解析 `antigravity-bundle` 下 `plugin.json`、`hooks.json`、`mcp_config.json`、`rules/AGENTS.md` | JSON 全部合法，Hooks 含 `SessionStart`/`PreInvocation`/`Stop`，规则含 `/learn` 与 `memory_propose_learning` |

---

## 模块三：多机配对、心跳探活、WAL 续传与因果缝合（`TC-SYNC`）

| 用例编号 | 标题 | 关联约束/事件 | 方式 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-SYNC-01** | 单写多读、设备配对与吊销防越权 | C01 / E01 | `[Auto]` | 签发配对码兑换 Token，验证伪造 `machineId` 请求被拒；吊销设备后验证请求与探活拦截 | 从机仅能上报自身 `machineId` 事件；吊销后 API 返回 401/403，探活返回 409 |
| **TC-SYNC-02** | 节点状态机、LAN `/probe` 隔离与主动探活 | E02 / C06 | `[Auto]` | 让节点进入 `SUSPECT`，触发 Master 巡检探活；同时在 Worker 独立 `probePort` 访问 `/probe` 与 `/local/status` | Master 自动探活不阻塞其他节点；`/probe` 返回 200，`/local/*` 在 LAN 端口被拒绝（隔离在 127.0.0.1） |
| **TC-SYNC-03** | 弱网断网写 20 事件 + 强杀重启零丢零重 | C05 / E05 | `[Auto]` | 断网下向 Outbox 写入 20 条事件及 `/learn` 提案，强杀重启 `memd` 后恢复连接 | 主机最终精准入账 20 条，重复重放被 `idempotencyKey` 幂等去重，0 丢失 0 重复 |
| **TC-SYNC-04** | HTTP 400 毒丸隔离与 >50 积压排空 | Wave 2 | `[Auto]` | 队列首部插入 1 条非法 `EventRecord`（触发 400），其后积压 60+ 正常事件与 `/learn` 提案并刷新 | 毒丸被隔离进 `outbox_dead_letters`，不卡死队列；60+ 正常事件与提案全部成功排空入账 |
| **TC-SYNC-05** | 乱序到达 `PENDING_LINK` 自动因果缝合 | E06 / C06 | `[Auto]` | 先上报下游 `B`（`headId` 指向尚未到达的 `A.tailId`），再补传上游 `A` | `B` 先入库标为 `PENDING_LINK`；`A` 到达瞬间 `B` 自动缝合转为 `LINKED` |
| **TC-SYNC-06** | 从机本地只读快照防篡改自愈 | C01 / E10 | `[Auto]` | 手动篡改或删除从机 `readonly_cache` 下已同步的 `SKILL.md` / topic 文件并触发同步 | 校验 SHA-256 不匹配后自动用主机快照覆盖修复，并同步修复受保护的 `.managed-skills.json` 目录 |

---

## 模块四：夜间睡眠整理与跨模型蒸馏（`TC-SLEEP`）

| 用例编号 | 标题 | 关联约束/事件 | 方式 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-SLEEP-01** | >2KB 输出骨架裁剪 | C13 / E09 | `[Auto]` | 对 [antigravity-transcripts.jsonl](../../tests/fixtures/antigravity-transcripts.jsonl) 中的 >3KB 日志调用 `trimToSkeleton` | 输出 `<= 2048` 字符，保留首尾预览、核心 `ERROR`/`FATAL` 行及裁剪标记 |
| **TC-SLEEP-02** | 中文 System-1 分诊与 `LOCAL_ONLY` 隔离 | C12 / E09 | `[Auto]` | 向 `SleepDistiller` 投喂 `LOCAL_ONLY` 与 `STANDARD` 混合事件及中文报错流水 | `LOCAL_ONLY` 事件计入 `skippedLocalOnlyCount` 且绝不发往云端 Teacher；中文高价值链命中高分 |
| **TC-SLEEP-03** | 单晚预算硬封顶与 SQLite 跨重载持久化 | C13 / Wave 2 | `[Auto]` | 设低预算上限执行蒸馏直至超额，随后触发运行时配置热重载再执行 | 超额立即熔断顺延并标 `budget_capped`；热重载配置不重置当日已消耗预算计数 |
| **TC-SLEEP-04** | 睡中设备切 `ONLINE_BUSY` 优雅让路与断点续传 | E08 / Wave 3 | `[Auto]` | 夜间整理中途模拟某节点心跳切为 `ONLINE_BUSY` 并中止，稍后节点恢复 `ONLINE_IDLE` 续跑 | 整理在限期内保存断点标 `yielded_to_foreground` 让路；恢复后跳过已蒸馏事件从断点续跑 |
| **TC-SLEEP-05** | `/learn` 锚点跳过与 `TZ` 本地日期对齐 | Review Hardening | `[Auto]` | 触发含 `/learn` 合成锚点事件及跨 UTC 午夜东八区事件的睡眠蒸馏 | `/learn` 合成锚点事件不重复参与蒸馏；`event_day` 严格按 `TZ`（如 `Asia/Shanghai`）归档 |
| **TC-SLEEP-06** | `dist/master-entry.js` 真实睡眠闭环（规则降级模式） | E08 / E09 | `[Auto]` | 通过 `smoke-sandbox.mjs` 对运行中的 `master-entry.js` 调用 `POST /api/admin/sleep/run` | 不配 Teacher API Key 时自动走规则降级模式完成整理，耗时与记录写入历史 |

---

## 模块五：四道防污染门控、发布自动化与 `/learn`（`TC-PUBLISH`）

| 用例编号 | 标题 | 关联约束/事件 | 方式 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-PUBLISH-01** | 四道防污染门控拦截（Gate 1/2/3） | C14 / E10 | `[Auto]` | 使用 [publish-proposals.json](../../tests/fixtures/publish-proposals.json) 提交无证据、含明文密钥、及删除 >20% 基线文件的提案 | Gate 1 报 `Evidence Gate` 拒收；Gate 2 报 `Redaction Gate` 拒收；Gate 3 报 `Blast-Radius Guard` 熔断 |
| **TC-PUBLISH-02** | 不可变快照 `manifest.json` 与 1 秒全网回滚 | C14 / E10 | `[Auto]` | 发布 `rev_0001` → `rev_0002` 后调用 `/api/admin/rollback` 切回 `rev_0001` | 每个版本不可变且含全量 SHA-256；回滚后 `currentRevision` 立即变为 `rev_0001` 并通知从机同步 |
| **TC-PUBLISH-03** | 发布策略热切换与持久化 (`manual \| tiered \| full_auto`) | 发布自动化 | `[Auto]` | 校验默认 `tiered`，通过 `/api/admin/config` 切换为 `manual` / `full_auto` 并重启 Master | 默认值为 `tiered`；合法模式即时生效且重启后保留；非法模式返回 400 |
| **TC-PUBLISH-04** | `/learn` 在 `tiered` 下差异化自动发布 | `/learn` 闭环 | `[Auto]` | 分别通过 `memory_propose_learning` / `/local/memory/propose` 提交 `pitfall`、`skill_base`、`delete` 操作 | `pitfall`/`decision`/`verified` 自动通过四门控并发布为 `rev_XXXX`；`skill_*` 与 `delete` 留待人工审核 |
| **TC-PUBLISH-05** | `full_auto` 下门控失败退回 `pending`（Hold）与 `budget_capped` 部分发布 | 发布自动化 | `[Auto]` | 在 `full_auto` 模式下混入含密钥提案、批量越界删除及预存草稿，运行睡眠自动发布 | 不合格提案退回 `pending` 并带 `[Auto-Publish Hold]` 备注；无关预存草稿不被误扫发布 |
| **TC-PUBLISH-06** | `.managed-skills.json` 受管只读技能保护 | `/learn` 规则 | `[Auto]` | 写入受管技能清单后在 Antigravity 侧触发同步与回滚 | 受管目录内的只读技能受保护与覆盖同步，不丢失托管版本 |
| **TC-PUBLISH-07** | Day-2 4 文件防死锁与 `rev_10000` 数值序排序 | Wave 1 | `[Auto]` | 当存量仅 4 个文件时正常修改 1~2 个文件；并连续发布跨过 `rev_9999` → `rev_10000` | 小库正常更新不被 20% 死锁；`rev_10000` 按版本号数值正确排在 `rev_9999` 之后 |

---

## 模块六：Web 控制台、密钥库安全与实时观测（`TC-DASHBOARD`）

| 用例编号 | 标题 | 关联能力 | 方式 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-DASHBOARD-01** | Teacher 多档案管理、连通性测试与 SSRF 防护 | 密钥管理 | `[Auto]` | 新增/激活/删除 Teacher 档案，构造内网 SSRF 测试 URL，执行无密钥本地 Ollama 与异常 401 脱敏测试 | GET 接口零明文密钥；SSRF 地址被拦截；日志与错误回显自动遮蔽密钥 |
| **TC-DASHBOARD-02** | Worker 设备 Token 与 Admin Token 安全轮换/恢复 | 密钥安全 | `[Auto]` | 吊销配对码、轮换设备 Token、轮换 Admin Token 后重启或调用 `reset-env` | 轮换后旧 Token 立即失效、新 Token 持久化；`reset-env` 可恢复环境变量令牌 |
| **TC-DASHBOARD-03** | Header 鉴权 SSE 实时流（URL 零令牌泄露） | 实时观测 | `[Auto]` | 不带 URL 参数、仅带 `Authorization: Bearer` 连接 `/api/admin/stream` 并触发事件 | 立即收到 `event: hello` 及后续增量事件流 |
| **TC-DASHBOARD-04** | 时间轴游标分页、`memoryLinks` 与会话生命周期收敛 | 时间轴管理 | `[Auto]` | 按 `beforeSeq` 翻页、批量审批提案、手动/发布联动将分支设为 `archived`/`deleted` 并恢复 `open` | 游标分页无重无漏；被删/归档会话在蒸馏与检索中跳过；恢复后重新可见 |
| **TC-DASHBOARD-05** | L1–L4 检索调试器与版本 Diff 对比 | 检索调试 | `[Auto]` | 调用 `/api/admin/memory/debug-retrieve` 与 `/api/admin/published/diff` | 返回各层级命中明细；版本 Diff 准确列出新增/修改/删除行数 |
| **TC-DASHBOARD-06** | 控制台 XSS 防护与动态脚本安全 | 安全基线 | `[Auto]` | 向事件/提案注入 `<script>` 及特殊引号字符，校验输出页面 HTML/API | HTML 转义生效，无脚本注入可执行漏洞 |
| **TC-DASHBOARD-07** | 在线控制台只读健康冒烟与自动端口发现 | 运维巡检 | `[Auto]` | 运行 `scripts/smoke-live.ps1` / `scripts/test/smoke-live.mjs` 连接目标 NAS 与本机 `memd`（测试不传 `--memd-url` 时从 `~/.lan-memory/worker.json` 自动读端口，以及零检查项失败保护） | `/health`、401 鉴权、节点/配置/睡眠状态、密钥脱敏、SSE、`debug-retrieve` 全项 PASS；`worker.json` 端口自动识别生效；零检查项强制退出码 `1` |
| **TC-DASHBOARD-08** | NAS Web 控制台浏览器全流程人工验收 | UI E2E | `[Manual]` | 浏览器打开 `http://<NAS_IP>:7788/`：<br>1. 粘贴 Admin Token 登录，检查总览统计、节点卡片、趋势图；<br>2. 点击「生成设备配对码」并验证倒计时/吊销；<br>3. 切换到「时间轴」，筛选设备/报错/关键词，点击事件查看 `raw/` 详情与因果链；<br>4. 切换到「待审提案」，测试编辑内容、Approve、点击「发布新版本」，再测试「版本历史 / Diff」与「1 秒回滚」；<br>5. 切换到「系统与密钥」，测试修改 `PUBLISH_AUTO_MODE`、新增/测试 Teacher API 档案；<br>6. 按 `F12` 确认 Console 无 JS 报错、Network 无明文 Secret 回传。 | 所有 Tab 正常渲染，中文排版无遮挡；按钮操作反馈及时、SSE 自动刷新状态；F12 Console 0 报错 |

---

## 模块七：打包构建与部署运维脚本（`TC-DEPLOY`）

| 用例编号 | 标题 | 关联脚本 | 方式 | 测试步骤 | 预期结果 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-DEPLOY-01** | `nas-bundle` 与 `worker-bundle` 绿色打包完整性与脱离仓库实启 | `build-nas-bundle.mjs` / `build-worker-bundle.mjs` | `[Auto]` | 执行编译并生成（或复用本轮已构建的）两个打包产物，校验文件树与零坏符号链接，并将两套 bundle 拷贝至仓库外独立临时目录，实启 `master-entry.js`、`worker-daemon/dist/cli.js`（daemon + `mcp`）、`hook-cli.js` 及导入 `dsh-entry.js` | 所有必需产物与脚本存在且无坏符号链接；在脱离源码仓库 `node_modules` 的独立目录中全部入口可正常启动/响应（无缺失传递运行时依赖） |
| **TC-DEPLOY-02** | `dsh` 配置注入幂等性与干净卸载 | `patch-dsh-config.mjs` | `[Auto]` | 对空文件、含其他插件文件、无标记残留块文件先后执行注入与 `--uninstall` | 仅存在 1 份 `lan-memory-dsh`；保留兄弟插件；卸载后生成 `.bak` 且干净移除 |
| **TC-DEPLOY-03** | 全量 PowerShell 脚本静态语法校验 | `scripts/*.ps1` | `[Auto]` | 调用 PowerShell AST Parser 解析全部 `.ps1` 文件（含 `smoke-live.ps1`） | 全部脚本语法解析错误数 `= 0` |
| **TC-DEPLOY-04** | Master Docker 部署与重部署保留 Token | `deploy-nas.ps1` / `docker-compose.nas.yml` | `[Manual]` | 1. 首次运行 `deploy-nas.ps1` 部署至目标主机/NAS；<br>2. 检查容器内挂载：`/data/nvme` 位于 SSD/NVMe volume、`/data/{raw,staging,published}` 位于大容量本地 volume；<br>3. 不传 `-AdminToken` 再次执行 `deploy-nas.ps1`；<br>4. 检查 `docker inspect` 健康状态与历史设备/版本数据。 | 重部署自动保留原有 `MASTER_ADMIN_TOKEN`，已有 SQLite 与 `published/` 零丢失，容器状态为 `(healthy)` |
| **TC-DEPLOY-05** | Windows 绿色包部署与 `worker-ctl.ps1` 自启监督 | `install-worker.ps1` / `worker-ctl.ps1` | `[Manual]` | 1. 解压 `worker-bundle.zip` 到非源码路径运行 `install-worker.ps1`；<br>2. 运行 `worker-ctl.ps1 status` / `logs` / `restart`；<br>3. 在任务管理器中手动结束 `node.exe`（`memd`）等待 5~10s；<br>4. 注销或重启 Windows 确认开机静默自启。 | 监督器自动拉起崩溃的 `memd`；开机后无黑框弹窗自动上线 |
| **TC-DEPLOY-06** | Antigravity 与 `dsh` 插件真机安装与卸载 | `install-antigravity-plugin.ps1` / `install-dsh-plugin.ps1` | `[Manual]` | 分别运行安装脚本，检查 Antigravity 插件目录与 `~/.dsh/profiles/<profile>/cordis.patch.yml`；再测试 `install-dsh-plugin.ps1 -Uninstall` | Antigravity 正确注册 Hooks/MCP/Rules；`dsh` 正确注入且 `-Uninstall` 可干净还原 |

---

## 模块八：多机物理场景与混沌真机验收（`TC-CHAOS`）

| 用例编号 | 标题 | 关联约束/事件 | 方式 | 真机验收步骤 | 通过标准 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-CHAOS-01** | 笔记本合盖休眠恢复（防 TCP 半开假死） | E02 / C06 | `[Manual]` | 笔记本配对上线后合盖休眠 ≥5 分钟，期间观察 NAS 控制台节点状态；随后开盖唤醒，执行一次会话或等待心跳周期 | 休眠超时后 NAS 主动探活无响应及时切为 `OFFLINE`（不卡死其他 PC）；开盖后 15s 内自动重连恢复 `ONLINE_IDLE` 并补传缓冲 |
| **TC-CHAOS-02** | 物理断网 + 强杀 `memd` 断网续传 | C05 / E05 | `[Manual]` | 1. 断开一台 PC 网络（拔网线/禁用网卡）；<br>2. 在本地对话或调 `/local/capture` 写入 10+ 条事件与 1 条 `/learn`；<br>3. 执行 `worker-ctl.ps1 stop` 或强杀进程再 `start`；<br>4. 恢复网络等待 10s。 | `worker-ctl.ps1 status` 显示 `outboxDepth` 归零；NAS 时间轴精准出现全部离线事件且无重复 |
| **TC-CHAOS-03** | 手动篡改从机只读缓存自愈 | C01 / E10 | `[Manual]` | 在任意从机打开 `%USERPROFILE%\.lan-memory\data\<machineId>\readonly_cache\` 下的某个 `.md` 文件人为改乱内容，触发 NAS 任意新版本发布或重启 `memd` | 从机自动校验 SHA-256 失败并拉取主机快照覆盖恢复原始内容 |
| **TC-CHAOS-04** | 双客户端（Antigravity + `dsh`）真实 `/learn` 跨机召回 | E04 / E07 / E10 | `[Manual]` | 1. 在 PC1 的 Antigravity 输入 `/learn 沉淀一条项目决策`；<br>2. 在 NAS 控制台确认低风险条目在 `tiered` 策略下自动发布；<br>3. 打开 PC2 的 `dsh` 或 Antigravity，询问相关问题触发 `memory_list_anchors` → `memory_scan_summaries` → `memory_load_curated`。 | PC2 成功逐级检索并命中 PC1 刚才沉淀的记忆内容 |
| **TC-CHAOS-05** | 夜间 02:00 定时睡眠整理次日巡检 | E08 / E09 | `[Manual]` | 保持 NAS 与 1~2 台空闲 PC 过夜运行（或临时调整 `SLEEP_CRON_HOUR` 验证自动触发），次日查看 NAS 控制台「睡眠历史」与 `timeline/` | 自动生成昨日时间轴与待审提案（无无限循环、无重复蒸馏、Teacher 预算在阈值内） |
