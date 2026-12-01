# 分布式多机 AI 记忆、上下文工程与跨模型进化系统 — 架构与全量约束规格书

> **文档状态**：v2.0（已合入 Cordis 铁核/插件分层、主机四道防污染、上下文分页与混合预取、Jev System-1 槽位、`dsh` & Antigravity 原生接入及 8 项红队排雷约束）  
> **技术栈**：TypeScript（Node.js LTS）+ Cordis Monorepo  
> **核心目标**：构建一套部署在局域网内、7×24 稳健运行、多机隔离协作、兼具「白天上下文虚拟内存分页 + 夜间睡眠整理与跨模型技能蒸馏」的通用 AI 记忆基础设施。

---

## 1. 核心定位与架构铁律

本系统采用 **「不可卸载铁核（Hard Core）+ Cordis 组件化插件层（Plugin Layer）」** 的双层微内核设计，遵循以下 7 条不可违背的铁律：

1. **单写多读（Single-Writer）**：所有从机（Worker）严禁修改任何长期记忆；主机（Master）拥有唯一记忆仲裁与发布权，下发给从机的记忆视图与技能包一律**只读且带 SHA-256 校验**。
2. **铁核保护边界**：设备配对鉴权、SQLite WAL 持久化、三区物理隔离写盘、底线敏感信息脱敏、快照校验与版本回滚固化在**不可热卸载、不可被 AI 修改的铁核**中；只有数据插件（Skill / 记忆视图）与外围能力插件（Adapter / Decider / Distiller / Sync）走 Cordis 热插拔。
3. **上下文零污染**：跨机分布式链路 ID（`head_id` / `tail_id`、机器码、会话码、事件码）**严禁注入实时 LLM 对话上下文**；上下文工程的外溢回查只向模型暴露极简本地页码（`mem://page/N`），由 `memd` 内部映射到真实文件。
4. **因果优先于物理时钟**：不强依赖跨机高精度时钟同步；单机本地单调时钟记录精准步骤耗时，跨机顺序优先按因果链（`head_id == prev.tail_id`）和主机单调入账序号裁定。
5. **绝不阻塞前台 Agent**：从机写入先落本地 SQLite WAL 发件箱异步上报；同步型 Hook（如 Antigravity）设毫秒级硬超时与故障静默放行，任何采集或同步异常**绝不允许拖垮前台对话**。
6. **被动全量采集 + 主动按需检索 + 混合预取**：写路径由基础设施无感接管，杜绝依赖模型主动上报导致漏报与过程美化；读路径兼具 4 级逐级下钻 MCP 检索与 System-1（Jev / 规则）混合预取。
7. **跨机显式协议与向后兼容**：Cordis 仅管单进程内插件组合与可逆副作用；进程/机器间严格走显式版本化 JSON 协议（`protocol_version`），新版 Master 必须向后兼容旧版 `memd`。

---

## 2. 局域网硬件拓扑与部署规范

采用 **「控制/存储面（NAS 7×24 常驻）与 执行/算力面（PC/笔记本按需在线）解耦」** 架构：

| 设备 | 硬件条件 | 系统角色 | 运行组件与部署约束 |
| :--- | :--- | :--- | :--- |
| **局域网 Master 主机** | x86_64 Linux 服务器 / Docker NAS（建议 8G+ 内存、SSD/NVMe + 大容量盘） | **Master（唯一主机）** | Docker 运行 Node.js 22 LTS `mem-master`。**硬约束**：① 路由器绑定静态局域网 IP；② SQLite 与热索引必须挂载本机 **SSD / NVMe Volume**（严禁放 SMB/NFS 共享盘）；③ 每日自动在线热备 SQLite 滚动保留 7 天。 |
| **主力桌面端（Desktop A）** | Windows / Linux / macOS（可选独显 GPU） | **Worker + 可选 Compute 节点** | `memd`（Node.js 22 LTS 后台常驻）+ `dsh` 原生插件。日常采集与只读挂载；后续可运行本地 System-1 Jev 小模型或承接 Master 委派的 QLoRA 后训练。 |
| **副机桌面端（Desktop B）** | 常规桌面主机 | **Worker（可选中继）** | `memd` 后台常驻，可作为二级中继转发下挂子设备流水。 |
| **移动笔记本（Laptop）** | 无独显、高频休眠 / 弱网 | **Worker（弱网休眠型）** | `memd` 后台常驻；强依赖本地 SQLite WAL 队列 + 应用层心跳防 TCP 半开假死。 |
| **GitHub（可选外置）** | Private Repo | **固化层异地灾备** | **严禁**用于局域网实时同步，**严禁**包含 `raw/` 与 `staging/`；仅在发布成功后单向白名单推送 `topics/` 与 `skills/`。 |

```mermaid
flowchart TD
    subgraph LAN["局域网零信任内网 (静态 IP + mDNS + 设备配对凭证)"]
        M["Master: Docker 主机 / NAS (Node 22 LTS)\n铁核 + Cordis宿主 + SSD SQLite + 三区隔离文件库"]
        W1["主力桌面端 (Desktop A)\nmemd + dsh插件 + Antigravity插件 + 可选本地Jev/QLoRA"]
        W2["副机桌面端 (Desktop B)\nmemd / 可选中继"]
        W3["移动笔记本 (Laptop / 常休眠)\nmemd + WAL断网发件箱"]

        W1 <-->|"版本化JSON协议 / 应用层心跳 / 只读快照"| M
        W2 <-->|"版本化JSON协议 / 应用层心跳 / 只读快照"| M
        W3 <-->|"断点续传 / 主动探活 / 只读快照"| M
    end

    API["云端大模型 API (Teacher)\n单晚硬预算封顶 + LOCAL_ONLY隔离"]
    JEV["System-1 决策服务 (ctx.decider)\n规则兜底 -> 云端Jev / 本地GPU Jev"]
    GH["GitHub Private Repo (可选)\n白名单仅备份 topics/ & skills/"]

    M -->|"夜间低噪精选片段"| API
    M -.-> JEV
    W1 -.-> JEV
    M -.->|"发布后单向容灾"| GH
```

---

## 3. Cordis 微内核架构与核心服务抽象

采用单一 TypeScript Monorepo（7 个核心包）统一管理全部协议、铁核、服务端与端侧适配器，保证强类型协议在编译期全链路联动校验（当前实际仓库结构如下）：

```text
dsh-lan-memory/
├── packages/
│   ├── protocol/               # 跨机版本化 JSON 协议、事件/步骤/分页/快照/提案 Schema（唯一真相）
│   ├── core-kernel/            # 不可卸载铁核 + Cordis 宿主封装 + 插件异常熔断 + 规则/Jev Decider + 脱敏 + SQLite WAL
│   ├── master/                 # 局域网 Master 主机（状态机、探活、因果缝合、四道防污染发布流、Web 审核观测台）
│   ├── worker-daemon/          # 本地守护进程 memd（WAL 发件箱、心跳、只读同步、6 工具 MCP Server、ContextPager、TransparentLlmProxy）
│   ├── plugin-dsh/             # DeepSeek Harness (dsh) 原生 Cordis 插件（v0.1 采集/6 工具/规则 + Phase 2 上下文治理主战场）
│   ├── plugin-antigravity/     # Antigravity 原生插件包（hooks.json + mcp_config + rules/ + 后台 transcript tailer）
│   └── plugin-sleep-distiller/ # 夜间三级漏斗整理 + 跨模型 Skill 蒸馏 + DPO 语料归档 + Master 组合入口
├── scripts/                    # 部署、绿色打包、dsh/Antigravity 接入与 L0/L1/L2 测试调度脚本
├── tests/                      # 9 套 Vitest 自动化套件 + 5 份黄金 Fixture 数据集
└── docs/                       # 基线报告、架构规格、事件清单、dsh 探索指南与测试工程体系
```

> **规划扩展槽位**：独立 `backup-git`（E12）、实战回归自动回滚器（E11）、Skill 运行时零重启热切换增强（E14）、局域网动态 GPU 算力挂载（E16）及元诊断插件（E17）均预留标准 Cordis / 路由槽位，后续按需以独立插件包形式接入。

### 3.1 Cordis 核心服务槽位（`Context` 契约）
- **`ctx.storage`**（铁核）：不可卸载的原子落盘与 SQLite WAL 存储引擎。
- **`ctx.auth`**（铁核）：设备配对鉴权、吊销、`machine_id` 越权拦截。
- **`ctx.redact`**（铁核）：底线脱敏过滤器（插件只允许追加更严规则，严禁关闭底线规则）。
- **`ctx.decider`**（可插拔 System-1 服务）：统一暴露 `choice(state, options)`、`score(state, rubric)`、`noul(state, proposition)` 三个类型化决策原语。MVP 默认挂载 `HeuristicDeciderService`（零成本规则版），后续一行配置即可热切换为云端 Jev 或本地 GPU 复现小模型（`JevDeciderService`）。
- **`ctx.llm`**（可插拔 System-2 服务）：云端/本地慢思考大模型接口，内置单晚 Token/美元硬预算闸门。
- **插件异常熔断约束（E15）**：任何非铁核插件连续抛出未捕获异常超过阈值，宿主自动卸载该插件并触发 Cordis 可逆清理（LIFO 回滚副作用），记录诊断事件并降级透传，绝不崩溃主进程。

---

## 4. 节点状态机、主动探活与因果链规范

### 4.1 节点状态机与防假死心跳
- 状态集合：`ONLINE_IDLE` / `ONLINE_BUSY` / `SUSPECT` / `OFFLINE`。
- **防 Windows 休眠 TCP 半开假死**：不信任操作系统 TCP 连接态，强制走**应用层双向 Ping/Pong（周期 10~15s，读超时 5s 自动重连）**，唤醒重连后立即触发 Outbox 补传。
- **超时主动探活（不盲等）**：若某事件的上游 `head_id` 缺失：
  - 上游机器已为 `OFFLINE` → 立刻标 `PENDING_LINK` 入库，不等待；
  - 上游机器为 `ONLINE_BUSY` → 超 `T_probe`（默认 15~30s）后向该从机发 `GET /probe?token=...` 询问状态；若仍在执行则异步跟踪，若无响应切 `OFFLINE` 并标 `PENDING_LINK`，主机立刻去处理其他设备任务；
  - 后续上游补传到达瞬间按 `head_id == prev.tail_id` 自动缝合。

### 4.2 两级行动颗粒度与极简短 ID
- **事件级（Event）**：挂上主机全局时间轴，带 `head_id`、`tail_id` 与显式终结态 `tail_status`（`HANDOFF` / `DONE` / `ABORTED`）。
- **步骤级（Step）**：隶属于 Event，**每一次思考（`thinking`）与每一次工具调用（`tool_call` / `tool_result`）**独立成步，带本地单调时钟 `duration_ms`、`model_id`、`tool_name`、入参出参、状态及硬信号（`has_error`、`retry_count`、`user_interrupted`、`user_corrected`）。
- **多采集器防重硬约束**：主采集源（如 `plugin-dsh`）在转发请求头自动附加 `X-Memd-Captured: <event_id>`；下游 `llm-proxy` / `mcp-proxy` 识别后**严禁重复建事件**，仅将底层耗时或大输出页追加到同一 `event_id`。
- **人工跨机会话分流**：参与主机事件（Attach 模式）由主机签发上游 `tail_id` 作为新 `head_id`；不参与主机事件（Standalone 模式）独立起 Root 链（`head_id = null`）。

---

## 5. 上下文工程：虚拟内存分页与混合预取

将白天的**短期上下文管理**与**长期记忆文件底座**彻底统一：

1. **每次操作自动落盘**：每一步操作与超长工具返回（默认 >4KB）自动保存为本机/主机记忆文件，并用极简本地页码（`mem://page/N`）对外标识。
2. **KV-Cache 友好三明治排布（`dsh` / 透明 LLM 代理）**：
   - **顶部（不变，100% 吃满前缀缓存）**：System Prompt + 通用长期 Rules；
   - **中部（分块 Epoch 折叠，严禁每轮滑 1 条）**：平时只追加；触及上下文高水位（如 60% 或满 N 轮）时，一次性将旧块整批折叠为轻量外部存根，保留最近临近对话；
   - **底部（每轮动态区，不破坏前面缓存）**：本轮 `ctx.decider` 混合预取的临时页（`ephemeral`，下轮自动卸载）+ 当前用户输入。
3. **混合预取（Active Prefetch + Passive Page-In）**：
   - **主动预取**：每轮新提问前，由 `ctx.decider`（规则/Jev）在 100~200ms 内评估已折叠页摘要与当前问题的相关性，高概率（如 `> 0.7`）自动挂载 1~2 页；
   - **被动召回**：模型看到外部页存根或需要更深细节时，主动调 MCP 工具按 `mem://page/N` 精准拉取原文。
4. **折叠快照同步主机与自诊断**：每次分页折叠摘要、预取命中、缺页召回事件同步回主机；夜间分析**缺页抖动（刚折叠就被紧急召回）**与**预取实际利用率**，持续优化折叠水位与预取阈值。

---

## 6. 首发双客户端原生接入规范（`dsh` + `Antigravity`）

### 6.1 `dsh`（DeepSeek Harness）原生 Cordis 插件
- 以 `@lan-memory/plugin-dsh`（入口 `dsh-entry.js`）直接挂载到 `dsh` 的 Cordis 上下文；
- **v0.1 基线已落地**：注入 `sessions` 监听实时事件流无感采集（含 HMR 游标防重）、注入 `tools` 注册 6 个 L1–L4 / 分页 / `/learn` 原生工具、注入 `systemPrompt` 挂载检索与沉淀规范；
- **Phase 2 探索主线（见 [04-dsh-plugin-exploration.md](./04-dsh-plugin-exploration.md)）**：进一步测绘 `dsh` Cordis 上下文读/写/生命周期调用面，推进超长输出自动卸载（`mem://page/N`）、KV-Cache 友好分页与动态预取、约束锚点防漂移、按当前 `model_id` 自动注入 `base.md + models/{model_family}.md` 以及原生 `/learn` 交互。

### 6.2 `Antigravity` 原生 Plugin（`plugins/lan-memory/`）
单目录打包 `plugin.json` + `hooks.json` + `mcp_config.json` + `rules/AGENTS.md` + `skills/`，严格遵守 3 条防踩坑硬约束：
1. **零延迟后台采集（避免同步 Hook 卡顿）**：
   - `SessionStart` 极速通知 `memd` 登记 `conversationId`、`transcriptPath`、`modelName`，随后由 `memd` **在后台异步增量 tail `transcript.jsonl`** 获取完整思考与工具出参，避免在每次 `Pre/PostToolUse` 上同步冷启重进程卡住对话；
   - `Stop` 钩子精准采集 `terminationReason`（`NO_TOOL_CALL`→`DONE`，`USER_CANCELED`→`ABORTED`+中断标记，`ERROR`→报错标记）并切回 `ONLINE_IDLE`；
   - 所有同步 Hook 客户端强制 **300ms 硬超时 + 故障静默返回 `{}` 放行**。
2. **`PreInvocation` 混合预取配额与去重**：
   - 因 Antigravity `injectSteps.systemMessage` 会持久保留在对话轨迹中，`memd` 必须记录本会话已注入记忆集合，**严禁重复注入**，并限制单会话累计预取配额（如最多 3 次 / ≤1500 tokens，只注精炼提示与页句柄，全文走 MCP 召回）。
3. **多窗口切模型防打架（静动分离）**：
   - 磁盘只读目录 `skills/<name>/SKILL.md` **仅存放模型无关的通用 `base.md`**（Antigravity 原生渐进式披露，多窗口并发零冲突）；
   - 模型专属补丁 `models/{model_family}.md` 不写死在共享磁盘，改为在 `PreInvocation`（自带 `modelName`）或 MCP 检索结果中按会话动态返回。

---

## 7. 主机三区物理隔离、四道防污染防线与双视图目录

### 7.1 三区隔离与双视图目录结构
```text
/data/memory_root/
├── raw/                                  # 【区 1：不可变原始归档，Append-Only，按机隔离】
│   └── {machine_id}/{YYYY-MM-DD}/{session_id}/
│       ├── session_meta.json             # 短ID、头尾链、模型、终结态
│       ├── paging_snapshots.jsonl        # 上下文折叠快照、预取与缺页召回记录
│       └── events/{event_id}.json        # 原子写入，含完整步骤级耗时与脱敏内容
│
├── staging/                              # 【区 2：夜间草稿区，睡眠引擎唯一可写目录，绝不暴露给从机】
│   ├── pending_proposals/                # 待审提案（决策偏好 / 避坑 / 做对标记 / 模型专属Skill）
│   └── dpo_corpus/                       # 自动积累 (context, chosen, rejected, verdict) 后训练语料
│
└── published/                            # 【区 3：不可变版本快照库，仅铁核发布器可写，只读同步给从机】
    ├── current -> rev_0042               # 原子指针，支持 1 秒切回任意历史版本
    └── rev_0042/
        ├── manifest.json                 # 全文件 SHA-256 校验清单 + 版本号
        ├── timeline/{YYYY-MM-DD}.md      # 全局时间轴简介（显式标出 [ERR/PITFALL] 与 [VERIFIED]）
        ├── topics/
        │   ├── decisions/                # 已生效决策偏好
        │   ├── pitfalls/                 # 犯过的错与避坑指南（带强化分）
        │   ├── verified/                 # 主机单独标记“做对的事情”
        │   └── features/{tag}/index.md   # 特征标签跨机索引
        └── skills/{skill_name}/
            ├── manifest.json             # 版本号 + 实战回归指标
            ├── base.md                   # 通用最佳实践（同步至 Antigravity 静态 SKILL.md）
            └── models/{model_family}.md  # 跨模型蒸馏补丁（按会话动态投喂）
```

### 7.2 主机四道防污染防线
1. **三区物理权限隔离**：`raw/` 永不修改；睡眠引擎无权直接写 `published/`，只能输出到 `staging/`。
2. **代码插件与数据插件隔离**：主机运行期严禁 AI 修改、卸载或安装任何代码插件；只有数据提案进入审批流。
3. **发布前铁核硬门控**：
   - **证据溯源强校验**：每条新增记忆/Skill 必须指向真实存在的 `raw/` 事件 ID，无证据来源直接拒收；
   - **脱敏复检 + 可选 `ctx.decider` 矛盾检测**；
   - **变更幅度熔断（Diff Blast-Radius Guard）**：单晚若试图删改超过 20% 存量记忆或大面积覆写偏好，铁核直接熔断拦截告警。
4. **不可变版本快照 + 1 秒全网回滚 + 单机灰度**：任意时候发现异常，把 `current` 指针切回上一版本 `rev_N-1`，局域网全设备数秒内自动回滚干净。

---

## 8. 夜间睡眠整理、跨模型蒸馏与成本安全闸门

1. **空闲触发与优雅让路**：无人时间窗 + 全局在线节点 `ONLINE_IDLE` → 抢占互斥锁 → 广播有界 `FLUSH`（30~60s）→ 按 Checkpoint 推进；中途任意设备切 `ONLINE_BUSY`，5 秒内保存断点安全暂停。
2. **防上下文溢出与防烧穿账单（三级漏斗）**：
   - **第 1 级（零成本骨架裁剪）**：单条 >2KB 原始工具刷屏日志先压成「首尾预览 + 报错行」骨架（压缩 ~90%）；
   - **第 2 级（System-1 初筛）**：经硬信号 + `ctx.decider`（规则/Jev）跳过 80% 常规成功流水，只筛选**报错重试链、用户纠正链、高耗时链、上下文缺页抖动链**送入云端 Teacher；
   - **第 3 级（单晚硬预算熔断）**：配置硬上限 `daily_max_teacher_tokens` / `daily_max_usd`，超额自动顺延明晚队列。
3. **三层精准脱敏 + `LOCAL_ONLY` 隐私域**：
   - 白名单豁免 UUID、40 位 Git SHA、标准路径与系统短 ID，防止高熵误杀排错信息；
   - 键名上下文感知（`password`、`secret`、`token`、`cookie`、`.env`）；
   - 支持给敏感工作目录/设备打 `LOCAL_ONLY` 标签——白天照常落 NAS `raw/` 可查，但**严禁出外网调用云端 Teacher/Jev**。
4. **跨模型蒸馏 + 阶段 A→B 演进 + 回归自动回滚**：
   - Teacher 观察各异构模型步骤级试错轨迹，生成 `base.md + models/{model}.md` 并归档 `dpo_corpus/`；
   - 阶段 A 全量由你审批定基调 → 阶段 B 信任成熟后低风险自治、高风险/冲突仍拦截；
   - 追踪实战指标（步数、报错率、耗时），样本量达标后若新版 Skill 指标劣化，自动回滚上一版并将负优化反馈送回 Teacher 重蒸馏。

---

## 9. 全量事件清单与 MVP 切片

本项目不按传统时间分期（Phase 1/2/3）人为切碎需求，而是按系统全生命周期的 **17 类核心事件（E01–E17）**拆解依赖 DAG，并明确切出最小可运行 **MVP 昼夜闭环切片（1 铁核 + 6 插件）**。

完整事件拆解、依赖图、MVP 范围与全量约束验收矩阵见：[02-event-backlog.md](./02-event-backlog.md)。
