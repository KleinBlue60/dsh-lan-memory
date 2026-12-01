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

## 二、起点解剖：真实 `dsh` 入口 vs 模拟原型差距

当前 `packages/plugin-dsh/` 内存在两层代码，清晰标明了「已跑通」与「待打通」的边界：

| 能力模块 | 真实入口 `src/dsh-entry.ts`（对接 `dsh` v0.2+） | 模拟原型 `src/index.ts`（单测契约） | `memd` / `core-kernel` 后端就绪度 |
| :--- | :--- | :--- | :--- |
| 会话全量轨迹采集 | **已落地**：`ctx.inject(['sessions'])` 监听 `session/event` 等只读流，支持 HMR 游标防重与错误隔离 | 模拟 `dsh/turn/complete` | **100% 就绪**（`/local/capture` + SQLite WAL） |
| 6 个渐进检索与 `/learn` 工具 | **已落地**：`ctx.inject(['tools'])` 静态注册 L1–L4、`memory_read_page`、`memory_propose_learning` | 未实现 | **100% 就绪**（`/local/memory/*`） |
| 静态系统提示词规范 | **已落地**：`ctx.inject(['systemPrompt'])` 注入 `lan-memory:retrieval-rules` | 未实现 | **100% 就绪** |
| **D0：Cordis 上下文读/写/生命周期调用** | **仅用到静态注入与只读事件**，尚未测绘请求构建、压缩、工具拦截与动态作用域接口 | 仅自建事件演示 | `MemoryKernel` 已支持可逆作用域与熔断 |
| **D1：`>4KB` 工具输出自动卸载分页** | **未接入**（只读 `session/event` 无法改写返给模型的工具内容） | 通过 `dsh/tools/result` 调 `/local/offload` | **100% 就绪**（`POST /local/offload` + `ContextPager`） |
| **D2：动态混合预取、KV-Cache 分页与锚点防漂移** | **未接入**（尚未接入每轮底部 `ephemeral` 挂载与跨压缩锚点保真） | 仅 `TransparentLlmProxy` + `ContextPager` 已实现基础能力 | **分页与预取引擎就绪**；锚点常驻与防抖动待增强 |
| **D3：按当前 `modelId` 自动注入 Skill 补丁** | **仅工具按需拉取**（调用 `memory_load_curated` 时自动匹配模型） | 通过 `dsh/pre-step` 调 `/local/skill/:name` | **100% 就绪**（`GET /local/skill/:name?modelId=`） |
| **D4：原生 `/learn` 交互升级** | **仅靠 Prompt 规则引导**，尚未接入原生命令/状态反馈 | 未实现 | **100% 就绪**（`POST /local/memory/propose`） |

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

## 五、`dsh` 宿主 Cordis 上下文能力边界登记表（实证模板）

> Phase 2 每次实测 `dsh` 版本后，在此持续更新实证结果；对外反馈可使用 `.github/ISSUE_TEMPLATE/dsh_boundary.yml`。

| 编号 | 探索能力面 | 所属主线 | `dsh` 实测版本 | 宿主状态 | 实测 Cordis 服务 / 事件签名 | 当前采用方案（原生 / 兜底） | 上游提案链接 |
| :--- | :--- | :---: | :--- | :--- | :--- | :--- | :--- |
| **B01** | 会话只读事件流采集 | 基线 | `dsh v0.2+` | `Native-Supported` | `inject(['sessions'])` + `session/event` 等 | 原生 `session-capture.ts` | — |
| **B02** | 原生工具静态注册 | 基线 | `dsh v0.2+` | `Native-Supported` | `inject(['tools'])` + `tools.register(...)` | 原生 `memory-tools.ts` | — |
| **B03** | 系统提示词静态分段注入 | 基线 | `dsh v0.2+` | `Native-Supported` | `inject(['systemPrompt'])` + `systemPrompt.section(...)` | 原生 `prompt-rules.ts` | — |
| **B04** | 读取活跃上下文水位 / 消息历史 / 压缩事件 | D0 | *待实测* | `Pending-Probe` | *待实测登记* | *待定* | — |
| **B05** | 工具返回结果拦截与改写（>4KB 卸载 `mem://page/N`） | D1 | *待实测* | `Pending-Probe` | *待实测登记* | *待定* | — |
| **B06** | 请求前动态 `ephemeral` 上下文注入（不破坏前缀缓存） | D2 | *待实测* | `Pending-Probe` | *待实测登记* | 候选兜底：`TransparentLlmProxy` | — |
| **B07** | 上下文压缩/折叠钩子与锚点常驻（Pinning） | D0 / D2 | *待实测* | `Pending-Probe` | *待实测登记* | *待定* | — |
| **B08** | 按会话 `modelId` 动态渲染 Skill / Prompt | D3 | *待实测* | `Pending-Probe` | *待实测登记* | 当前：工具侧 `memory_load_curated` 动态匹配 | — |
| **B09** | 自定义斜杠命令注册（原生 `/learn`）与 UI 状态回执 | D4 | *待实测* | `Pending-Probe` | *待实测登记* | 当前：Prompt 规则引导调用 `memory_propose_learning` | — |

---

## 六、三大目标量化评测基线与 A/B 仿真对照组方案

为了客观衡量「Cordis 记忆插件调用上下文」是否真正达成目标，Phase 2 将建立两层评测载体：
- **载体 A（离线 Cordis 仿真基准）**：基于标准多轮长程任务脚本与黄金数据集，在本地离线可复现地对比 **对照组（裸对话，无记忆上下文治理）** 与 **实验组（开启 Cordis 记忆上下文治理）**，用于每次迭代的自动化回归。
- **载体 B（真实 `dsh` 会话实证）**：在真实编码与排错任务中记录 `paging_snapshots.jsonl`、`memory_hits` 与会话耗时/步数日志。

### 核心评测指标与验收门禁

| 目标维度 | 量化指标 | 计算口径 | 目标 / 门禁要求 |
| :--- | :--- | :--- | :--- |
| **1. 节省上下文 Token** | 累计输入 Token 降幅 | `(对照组总输入 Token - 实验组总输入 Token) / 对照组总输入 Token` | 较对照组显著下降（记录每轮与整任务曲线） |
| | KV-Cache 前缀一致率 | 低水位连续轮次中，历史消息前缀字节完全一致的轮次占比 | **100%**（C11 不可违背硬门禁） |
| | 大工具输出压缩比 | `1 - (存根字符数 / 原始 >4KB 工具输出字符数)` | 典型日志场景 **≥ 70%** |
| **2. 工具利用提效** | 完成同任务工具调用总次数 | 单任务从开始到验证通过累计发起的 `tool_call` 数 | 较对照组明显减少 |
| | 同类报错重复试错次数 | 同一工具/同类错误连续重试次数 | 命中历史 `pitfall` 后显著下降 |
| | 记忆工具精准召回率 | 实际被后续决策引用的记忆召回次数 / 总记忆工具调用次数 | 随 L1→L3 渐进披露持续提升，杜绝盲拉 L4 |
| **3. 上下文不漂移** | 长程目标与红线约束遵循率 | 经过 ≥20 轮对话或 ≥2 次上下文折叠/压缩后，最终产出仍满足全部初始约束的比例 | 较对照组显著提升，核心红线零违背 |
| | 压缩后关键决策保留率 | 折叠/压缩后无需用户重申即可准确引用早期已锁定决策的比例 | 通过锚点 Pinning + 外部页桥接保持高保留率 |
| | 缺页抖动率（Thrashing Rate） | 折叠后 1–2 轮内即被迫触发 `memory_read_page` 紧急回读的页占比 | 持续收敛降低，用于反向校准折叠水位 |
| | 内部追踪 ID 泄露数 | `detectInternalTraceIdLeak(outboundMessages)` 检出条数 | **严格 = 0**（C02 硬门禁） |

---

## 七、推荐推进节奏（Phase 2 里程碑）

1. **Milestone 1（D0 测绘与仿真基准先行）**：完成 `dsh` 宿主 B04–B09 实测登记，并在本仓搭建离线 Cordis A/B 仿真基准框架（先跑出对照组基线数据）。
2. **Milestone 2（省 Token + 不漂移核心闭环）**：落地 Track D1（>4KB 自动卸载）与 Track D2（KV 友好分页 + 动态预取 + 约束锚点 Pinning / 跨压缩桥接），验证 Token 降幅与长程防漂移指标。
3. **Milestone 3（工具提效与 `/learn` 闭环）**：落地 Track D3（按模型自动 Skill 补丁）与 Track D4（原生 `/learn` 交互），在真实多机与多模型 `dsh` 会话中完成端到端实证并发布边界报告。
