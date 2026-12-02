# `dsh` Cordis 插件能力探索与上下文治理指南

> **文档角色**：Phase 2 核心研发与实验蓝图  
> **核心命题**：深度探索 **Cordis 架构下记忆插件调用上下文的能力**，围绕 **① 节省上下文 Token、② 工具利用提效、③ 上下文不漂移** 三大目标，打通 DeepSeek Harness (`dsh`) 原生运行时的完整记忆与上下文闭环，并建立可复现的 A/B 量化评测基线。

---

## 一、核心原则：原生优先 + 边界实证 + 分层兜底

在真实 `dsh` 宿主上推进插件能力探索时，严格遵循三项工程原则：

1. **原生优先（Native First）**：优先通过 `dsh` 原生 Cordis `Context`（服务注入 `inject`、事件总线 `on`/`bail`/`serial`、可逆作用域 `effect`/`fork`）实现零侵入能力，不魔改 `dsh` 源码。
2. **边界实证（Empirical Boundary Mapping）**：每一项能力都先跑最小探针验证真实 `dsh` 宿主是否开放对应接口；若宿主当前版本尚未开放（例如仅提供只读观察事件、暂不支持拦截改写），必须如实记录为《`dsh` 插件能力边界报告》，沉淀为可提交上游的接口提案。
3. **分层兜底（Layered Fallback）**：遇到宿主暂未开放的能力边界时，评估是否通过本仓已具备的 `TransparentLlmProxy`（配合 `x-memd-captured` 防重，满足 C07/C11）或工具层降级机制补齐端到端体验，同时保证插件异常永不拖垮前台对话。

---

## 二、架构现状与已打通的 Cordis 闭环

当前 `packages/plugin-dsh/src/dsh-entry.ts`（零外部运行时依赖）已扩展为 **6 个可独立开关的 Cordis 子组件**，并在真实 DeepSeek Harness **`0.2.2-rc.5`（`@deepseek-ai/cordis` `4.1.0`）** 上完成了全链路端到端验证：

| 能力模块 | 真实入口 `src/dsh-entry.ts`（已对接 `dsh 0.2.2-rc.5`） | 对应组件与配置开关 | `memd` / `core-kernel` 后端就绪度 |
| :--- | :--- | :--- | :--- |
| 会话全量轨迹采集 | **已落地**：`ctx.inject(['sessions'])` 监听 `session/event` 等只读流，支持 HMR 游标防重与错误隔离 | `components/session-capture.ts`（`enableCapture`） | **100% 就绪**（`/local/capture` + SQLite WAL） |
| 6 个渐进检索与 `/learn` 工具 | **已落地**：`ctx.inject(['tools'])` 静态注册 L1–L4、`memory_read_page`、`memory_propose_learning` | `components/memory-tools.ts`（`enableTools`） | **100% 就绪**（`/local/memory/*`） |
| 静态系统提示词规范 | **已落地**：`ctx.inject(['systemPrompt'])` 注入 `lan-memory:retrieval-rules` | `components/prompt-rules.ts`（`enableSystemPrompt`） | **100% 就绪** |
| **D0：Cordis 上下文读/写/生命周期测绘** | **已实测完成**：通过 `scripts/dsh/probe-cordis-surface.mjs --verify-plugin` 实证 B04–B09 与宿主机面/预设隔离面布局 | `scripts/dsh/probe-cordis-surface.mjs` | `MemoryKernel` 已支持可逆作用域与熔断 |
| **D1：`>4KB` 工具输出自动卸载分页** | **已落地（原生）**：`ctx.on('tools/post-execute')` waterfall 改写 `>4KB` 文本为 `mem://page/N` 骨架存根（跳过 `read`/`memory_*`/嵌套 PTC/非纯文本） | `components/context-governance.ts`（`enableToolOffload`） | **100% 就绪**（`POST /local/offload` + `ContextPager`） |
| **D2a：报错感知避坑预取 & KV 友好尾部预取** | **已落地（原生 + C09 限额）**：工具报错时经 `additionalContexts` 注入匹配 `pitfall`/`verified`；每轮经 `agent/pre-step` 尾部挂载且严格去重限额（≤3 条 / ≤2400 chars） | `components/context-governance.ts`（`enableErrorPrefetch` / `enablePreStepPrefetch`） | **100% 就绪**（`POST /local/prefetch` + 优化版 `HeuristicDeciderService`） |
| **D2b：压缩不漂移锚点 Pinning + 跨压缩无损归档桥接** | **已落地（原生）**：`systemPrompt.context({ required: true })` 压缩后自动重注目标/红线/锁定决策；监听 `compaction/summary` 将被遮蔽轮次无损归档为 `mem://page/N` 并挂回锚点 | `components/context-governance.ts`（`enableAnchorPinning` / `enableCompactionBridge`） | **100% 就绪**（`ContextPager` + `sanitizeModelVisibleText` C02 守卫） |
| **D3：按当前 `modelId` 自动注入 Skill 补丁** | **已落地（原生）**：`ctx.skills.registerProvider()` 列表注册 NAS 技能，`get()` 实时读取 `options.scope.model.current()` 在内存拼接 `base.md + models/{family}.md`（C10） | `components/context-governance.ts`（`enableSkillProvider`） | **100% 就绪**（`GET /local/skill/:name?modelId=`） |
| **D4：原生 `/learn` 斜杠命令** | **已落地（原生）**：`ctx.commands.register({ name: 'learn' })`，`/learn status` 与 `/learn anchors` 零 Token 直查 `memd`，`/learn [<focus>]` 经 `steer`/`followup` 触发结构化沉淀 | `components/learn-command.ts`（`enableLearnCommand`） | **100% 就绪**（`/local/status` + `/local/memory/*`） |

---

## 三、总领主线与 4 条子主线（Track D0 + D1–D4）

### 总领主线：Track D0 — Cordis 架构下记忆插件调用上下文的能力测绘

围绕 Cordis 微内核机制，系统探查 `dsh` 宿主对插件开放的 **三大上下文调用面**：

```mermaid
flowchart TD
    D0["Track D0: Cordis 上下文调用总线测绘"]
    R["1. 读面 (Context Read Surface)\n消息水位 / modelId / cwd / 工具错误链 / 压缩事件"]
    W["2. 写与装配面 (Context Write & Assembly)\nsystemPrompt 动态段 / 工具输出改写 / 请求前 ephemeral 挂载 / 工具 Schema 按需启停"]
    L["3. 可逆生命周期面 (Scoped Disposables)\n轮次级自动卸载 / 切模型热切换 / 插件熔断零残留"]

    D0 --> R
    D0 --> W
    D0 --> L

    G1["目标 1：节省上下文 Token\n(D1 卸载分页 + D2 KV 友好折叠 + 精简配额注入)"]
    G2["目标 2：工具利用提效\n(上下文感知避坑 + 失败循环打断 + D3 模型 Skill + D4 /learn)"]
    G3["目标 3：上下文不漂移\n(核心约束锚点 Pinning + 跨压缩记忆桥接 + 缺页抖动治理)"]

    R --> G1
    R --> G2
    R --> G3
    W --> G1
    W --> G2
    W --> G3
    L --> G1
    L --> G3
```

### 三大核心目标 × 探索主线实施矩阵

#### 目标 1：节省上下文 Token（Token & KV-Cache Efficiency）
- **核心痛点**：命令/检索大输出刷屏撑爆窗口；历史消息全量保留或每轮滑动裁剪反复打穿 KV-Cache 前缀；记忆工具定义与历史摘要无节制常驻上下文。
- **关键手段**：
  - **Track D1（`>4KB` 工具输出自动卸载）**：验证 `dsh` 是否支持工具结果拦截中间件或工具包装层；超阈值输出落盘到 `mem://page/N`，仅保留「首尾预览 + 关键报错行 + 页句柄」。
  - **Track D2（KV-Cache 友好三明治排布）**：顶部 System Prompt 与通用 Rules 冻结；低水位时**绝对不改历史前缀**（保 100% 缓存命中）；触及高水位时整块折叠最旧 Epoch 为外部页存根；本轮动态预取仅放在底部 `ephemeral` 临时槽位。
  - **Track D0（按需注入与严格配额）**：探索通过 Cordis 作用域控制规则/工具暴露粒度，对预取内容实施单会话去重与字符上限（复用 C09 预算模型），强制 L1→L4 渐进披露。
- **兜底路径**：若 `dsh` 暂不开放请求体/工具结果改写钩子，则记录上游边界，并在需要全自动分页的场景下通过 `TransparentLlmProxy`（带 `x-memd-captured` 防重）提供透明分页能力。

#### 目标 2：工具利用提效（Tool Utilization Efficiency）
- **核心痛点**：模型忘记过往踩过的坑、重复盲调工具试错；超长工具结果被截断后被迫重跑昂贵命令；不同模型家族在工具调用参数与节奏上存在系统性短板。
- **关键手段**：
  - **Track D0 + D2（上下文感知避坑预取）**：订阅 Cordis 会话上下文中的工具报错、重试次数、工作目录与用户纠正信号；一旦命中历史 `pitfall` / `verified` 记录，仅在当前轮底部注入 1–2 条高相关避坑提示，及时打断无效重试循环。
  - **Track D1（跨轮无损结果复用）**：落盘至 `mem://page/N` 的大输出可随时通过 `memory_read_page` 按预算精准回读，避免为了查看截断细节而反复重跑构建/测试/查询命令。
  - **Track D3（按模型动态注入 Skill 补丁）**：实时感知当前会话 `modelId`（包括中途切换模型），在不改动磁盘共享文件的前提下动态投喂 `base.md + models/{family}.md`（严守 C10）。
  - **Track D4（原生 `/learn` 快速回流）**：探索注册 `dsh` 原生斜杠命令与状态回执，把刚验证成功的工具链与排错套路一键沉淀到 NAS（低风险分级自动发布，立即可被所有机器复用到下一次工具调用）。

#### 目标 3：上下文不漂移（Context Non-Drift & Anchor Stability）
- **核心痛点**：长程多轮任务或触发上下文压缩后，模型逐步偏离最初目标、遗忘已确认的架构边界与约束；中间排错噪音稀释注意力；内部元数据或冲突记忆干扰推理。
- **关键手段**：
  - **Track D0 + D2（不可变目标与约束锚点 Pinning）**：探索在 Cordis `systemPrompt` 或请求前装配钩子中维护一个极简、受配额限制的「当前会话约束锚点」（初始目标 + 已确认决策 + 不可违背红线），在长程多轮与上下文压缩后依然稳定锚定，不被噪音冲淡。
  - **Track D0（跨压缩记忆桥接与缺页抖动自诊断）**：探测 `dsh` 压缩/折叠生命周期事件；在旧上下文被折叠前，将关键决策与事实摘要写入 `mem://page/N` 并留下结构化存根；结合 `paging_snapshots.jsonl` 统计**缺页抖动率**（刚折叠 1–2 轮内即被迫紧急召回的比例），反向优化折叠水位与保留窗口。
  - **硬核防污染守卫（C02 + C14）**：严格校验任何内部分布式 ID（`head_id`/`tail_id`/`machine_id`/`event_id`）绝不进入模型可见上下文（C02）；所有历史决策与避坑均经四道防污染门控与证据溯源（C14），防止幻觉或过期记忆引发注意力漂移。

---

## 四、统一实验流程（每条 Track 必须闭环）

每推进一条主线（D0 / D1 / D2 / D3 / D4），统一按以下 5 步交付，拒绝“拍脑袋拍板”：

1. **Cordis 探针实测**：编写最小无副作用探针脚本/插件，打印并核实目标 `dsh` 版本实际挂载的 Cordis 服务名、方法签名、事件载荷与调用顺序（同步/异步、只读/可改写）。
2. **填写能力边界矩阵**：将实测结论登记到下方「第五节 边界登记表」（区分 `Native-Supported` / `Partial` / `Host-Blocked`）。
3. **实现与分层兜底**：原生支持则直接做成 `packages/plugin-dsh/src/components/` 下的独立可开关组件；受宿主阻塞则沉淀上游提案并评估分层兜底方案。
4. **契约与回归测试**：在 `tests/` 中补充 Cordis 契约单测与故障静默放行测试，确保 `node scripts/test/run-suite.mjs --tier all` 100% 通过。
5. **A/B 量化对照验证**：运行下方第六节定义的对照组基准，记录实测数据变化并更新文档。

---

## 五、`dsh` 宿主 Cordis 上下文能力边界登记表（已实证：`dsh 0.2.2-rc.5`）

> 复现命令：`npm run probe:dsh`（即 `node scripts/dsh/probe-cordis-surface.mjs --verify-plugin`，自动探测本机 `dsh` 并执行 B04–B09 边界探针 + 真实编译产物 `dsh-entry.js` 的 10/10 端到端集成验证）。

| 编号 | 探索能力面 | 所属主线 | `dsh` 实测版本 | 宿主状态 | 实测 Cordis 服务 / 事件签名与关键边界发现 | 当前采用方案（原生 / 兜底） |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- |
| **B01** | 会话只读事件流采集 | 基线 | `dsh 0.2.2-rc.5` | `Native-Supported` | `inject(['sessions'])` + `session/created`、`session/event`、`session/disposed`、`agent/error` | 原生 `session-capture.ts` |
| **B02** | 原生工具静态注册 | 基线 | `dsh 0.2.2-rc.5` | `Native-Supported` | `inject(['tools'])` + `tools.register(...)` | 原生 `memory-tools.ts` |
| **B03** | 系统提示词静态分段注入 | 基线 | `dsh 0.2.2-rc.5` | `Native-Supported` | `inject(['systemPrompt'])` + `systemPrompt.section(...)` | 原生 `prompt-rules.ts` |
| **B04** | 读取活跃上下文水位 / 消息历史 / 压缩事件 | D0 | `dsh 0.2.2-rc.5` | `Native-Supported` | `session.surface.nodes`、`session.eventAt(seq)`、`tokenMeter.measure()` / `contextPressure()`、`compaction/{start,summary,end}` 事件。**关键发现**：在 `dsh-web-app` 中 `compaction-basic` 与 `tool-result-pruner` 位于 preset 隔离域，但 `sessions`/`tokenMeter`/`compaction/*` 事件仍流向宿主机面。 | 原生 `context-governance.ts`（监听宿主机面 `session/event`） |
| **B05** | 工具返回结果拦截与改写（>4KB 卸载 `mem://page/N`） | D1 | `dsh 0.2.2-rc.5` | `Native-Supported` | `ctx.on('tools/post-execute', async (exec, result, next) => PostToolDecision)`，支持原位改写 `content` 与挂载 `additionalContexts`（与内置 `spill-policy` `12500` tokens 阈值和平共存）。 | 原生 `context-governance.ts`（4KB 卸载 + 报错避坑注入） |
| **B06** | 请求前动态 `ephemeral` 上下文注入（不破坏前缀缓存） | D2 | `dsh 0.2.2-rc.5` | `Partial` | `agent/pre-step` waterfall 尾部追加消息 100% 保持低水位 KV-Cache 前缀一致，但因 `dsh` 强制「模型可见 ⇔ 日志可重建」不变量，消息会持久留在会话日志中不会自动回收；`llm/stream` 收到深度冻结（`deepFreeze`）参数且 `next()` 无参，改写直接抛 `TypeError`。 | **原生**：`agent/pre-step` + C09 去重与配额上限；**纯瞬时槽位兜底**：`TransparentLlmProxy` |
| **B07** | 上下文压缩/折叠钩子与锚点常驻（Pinning） | D0 / D2 | `dsh 0.2.2-rc.5` | `Partial` | `systemPrompt.context({ required: true })` 在普通未变轮次**零重复输出**（护 KV-Cache），压缩后**自动重注**；`session/event` `compaction/summary` 携带 `shadowedSeqs` 支持无损归档至 `mem://page/N`。**上游边界**：`BasicCompactionEngine` 暂未暴露 `compaction/before` 或 `compaction/instruction` waterfall（仅有 `compaction/summary-error`）。 | 原生 `systemPrompt.context({ required: true })` + `compaction/summary` 归档桥接 |
| **B08** | 按会话 `modelId` 动态渲染 Skill / Prompt | D3 | `dsh 0.2.2-rc.5` | `Native-Supported` / `Partial (typing)` | `AssembleContext` 与 `agent/pre-step` 原生携带实时 `modelSelection`；`ctx.skills.registerProvider()` 的 `get()` 可在真实 Agent 调用时读取 `options.scope.model.current()` 内存拼接模型补丁（`list()` 缓存键为 `(cwd, scopeChain, revision)`）。 | 原生 `SkillProvider`（并向 `/local/prefetch` 传 `includeSkillOverlays: false` 避免双注） |
| **B09** | 自定义斜杠命令注册（原生 `/learn`）与状态回执 | D4 | `dsh 0.2.2-rc.5` | `Native-Supported` | `ctx.commands.register({ definitionId, name, description, input, handler })`，卸载时自动清理，执行自动记入 `command/run`、`command/done` 持久事件。 | 原生 `learn-command.ts`（`status`/`anchors` 零 Token 直查） |

### 实测发现的上游接口提案点（Boundary Gaps）
1. **B06（纯瞬时 `ephemeral` 轮次消息槽位）**：若 `dsh` 未来支持「日志可审计、但仅对当前 1 轮可见」的 ephemeral 上下文节点，可进一步省去历史预取消息在后续轮次中的残余 Token。
2. **B07（压缩前自定义指令钩子 `compaction/before` / `compaction/instruction`）**：目前只能靠 `required: true` 锚点在压缩后重注 + `compaction/summary` 事后无损归档；若上游开放压缩指令注入钩子，可直接指导压缩模型在摘要内保留更多关键决策细节。

---

## 六、三大目标量化评测基线与实测 A/B 对照结果

### 复现方式
```bash
# 1. 运行离线可复现 A/B 量化对照实验（24 轮、多模型切换 deepseek-chat -> qwen3-coder、多轮压缩）
npm run bench:dsh
# 可选落盘报告：node scripts/dsh/ab-benchmark.mjs --md-out test-reports/dsh-ab-benchmark.md --json-out test-reports/dsh-ab-benchmark.json

# 2. 在本机已安装 DeepSeek Harness 时运行真实宿主探针 + 真实插件 10/10 端到端校验
npm run probe:dsh

# 3. 作为自动化测试回归运行（已合入 Vitest 与 L1 全量门禁）
npx vitest run tests/dsh-context-governance.test.ts
```

### 实测量化对比表（`ab-benchmark.mjs` v1.0.0，16/16 门禁 PASS，严格确定性可复现）

> **实验设定**：Control A（裸 `dsh` 仿真运行时）与 Treatment B（挂载编译后 `packages/plugin-dsh/dist/dsh-entry.js` + 真实 `WorkerDaemon`）执行完全相同的 24 轮确定性工程任务与策略；Control A 触发 6 次压缩，Treatment B 因大输出卸载仅触发 2 次压缩。

| 目标维度 | 量化指标 | Control A（裸对话） | Treatment B（Cordis 治理） | 实测变化 / 硬门禁 |
| :--- | :--- | ---: | ---: | :--- |
| **1. 节省上下文 Token** | 累计输入 Token | `172,026` | `98,869` | **-42.53%** |
| | 单步峰值输入 Token | `8,730` | `6,386` | **-26.85%** |
| | 低水位 KV-Cache 前缀一致率（C11） | `100.0%` | `100.0%` | **100% 硬门禁 PASS** |
| | `>4KB` 工具输出压缩比 | `0.0%` | `87.98%` | **≥ 70% 门禁 PASS**（6 页卸载） |
| **2. 工具利用提效** | 总工具调用次数 | `21` | `17` | **-19.05%** |
| | 业务领域工具调用次数（不含 `memory_*`） | `21` | `13` | **-38.10%** |
| | 同类报错重复试错次数 | `5` | `0` | **-100%**（避坑预取打断盲试） |
| | 昂贵命令重跑次数（Turn 11） | `1` | `0` | 跨轮复用 `mem://page/N`（1 次召回） |
| | 记忆召回精准度（0 干扰项 / 0 盲拉 L4） | N/A | `100.0%` | 干扰项 `0`，盲拉 L4 `0` |
| | C09 预取预算占用 | N/A | `3/3`（`491 chars`） | 严格 ≤3 条 & ≤2400 chars |
| | 按模型动态 Skill 补丁（C10） | 无 | DeepSeek + Qwen 均命中 | 切换模型内存实时解析 |
| **3. 上下文不漂移** | 长程红线约束遵循率（24 轮，≥2 次压缩） | `0.0%` | `100.0%` | **+100 pp** |
| | 压缩后锁定决策保留率 | `0.0%` | `100.0%` | **+100 pp** |
| | 缺页抖动率（≤2 轮内紧急回读） | N/A | `0.0%` | `0/8` 页 |
| | C02 内部追踪 ID 泄露数 | `0` | `0` | **严格 = 0 硬门禁 PASS** |

---

## 七、推进里程碑状态

1. **Milestone 1（D0 测绘 + A/B 仿真基准）**：**已完成** — 完成 `dsh 0.2.2-rc.5` B04–B09 全项实测登记、10/10 真实插件校验与 16/16 确定性 A/B 量化对照基准。
2. **Milestone 2（省 Token + 不漂移核心闭环）**：**已完成** — 落地 Track D1（`tools/post-execute` >4KB 自动卸载）与 Track D2（KV 友好尾部预取 + 报错避坑 + `required: true` 锚点 Pinning + `compaction/summary` 无损归档桥接）。
3. **Milestone 3（工具提效与 `/learn` 闭环）**：**已完成** — 落地 Track D3（`ctx.skills.registerProvider` 按模型动态 Skill 补丁）与 Track D4（`ctx.commands.register` 原生 `/learn` 命令），后续将持续在更多真实多机/长程工程任务中收集线上指标并跟进 `dsh` 上游 B06/B07 钩子演进。
