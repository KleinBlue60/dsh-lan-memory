# 按事件拆解的全量工程清单与约束验收矩阵（v2.0）

> **拆解原则**：按系统真实发生的 **17 个核心事件（E01–E17）**拆透全部工作项与依赖 DAG，并标记出首个可跑通端到端昼夜闭环的 **MVP 切片**，便于直接执行并在真实运行中持续迭代。

---

## 一、全量事件依赖关系总览（DAG）

```mermaid
flowchart LR
    E01["E01 设备入网与配对 [MVP]"] --> E02["E02 状态机与主动探活 [MVP]"]
    E01 --> E05["E05 WAL缓冲与断网续传 [MVP]"]
    E01 --> E10["E10 审核发布与只读快照 [MVP]"]

    E13["E13 Cordis Profile装配 [MVP]"] --> E01
    E13 --> E15["E15 插件异常隔离熔断 [MVP]"]

    E03["E03 会话启动与跨机承接 [MVP]"] --> E04["E04 步骤采集与防重脱敏 [MVP]"]
    E04 --> E05
    E05 --> E06["E06 主机入账与因果缝合 [MVP]"]
    E02 --> E06

    E06 --> E08["E08 睡眠触发与中断让路 [MVP]"]
    E02 --> E08
    E08 --> E09["E09 三级漏斗提炼与蒸馏 [MVP]"]
    E09 --> E10
    E10 --> E07["E07 逐级检索与混合预取 [MVP]"]
    E06 --> E07
    E10 --> E14["E14 Skill可逆热切换"]

    E07 --> E11["E11 实战回归与自动回滚"]
    E06 --> E11
    E11 --> E09
    E11 --> E17["E17 元诊断与策略升级提案"]

    E10 --> E12["E12 白名单灾备与离线只读"]
    E13 --> E16["E16 局域网动态算力挂载"]
    E09 --> E16
```

---

## 二、MVP 首发切片总览（1 铁核 + 6 核心插件，完整打通一昼一夜）

| 组件 | 涵盖事件 | MVP 核心目标 |
| :--- | :--- | :--- |
| **不可卸载铁核（`core-kernel`）** | E01 / E13 / E15 | Cordis 宿主封装 + 熔断隔离 + 鉴权 + SQLite WAL/FULL + 三层精准脱敏与 `LOCAL_ONLY` + 三区隔离原子写盘 |
| **插件 1：`node-health`** | E02 | 应用层双向 Ping/Pong 心跳 + `IDLE/BUSY/SUSPECT/OFFLINE` 状态机 + 超时主动探活 |
| **插件 2：`adapters`（`dsh` + `Antigravity` + `llm-proxy`）** | E03 / E04 / E05 | `dsh` 原生 Cordis 插件 + Antigravity 后台 `transcript.jsonl` 增量采集 + 透明 LLM 代理 + `X-Memd-Captured` 防重 + WAL 断网续传 |
| **插件 3：`causal-stitcher`** | E06 | 主机单调入账、`raw/` 隔离归档、`head_id/tail_id` 缝合与 `PENDING_LINK` 自动补缝 |
| **插件 4：`context-and-mcp`** | E07 | 4 级逐级检索 MCP Server + KV-Cache 友好分页 + `ctx.decider`（规则版）混合预取 + 分页快照回传 + 只读快照防篡改同步 |
| **插件 5：`sleep-distiller`** | E08 / E09 | 无人锁/手动触发 + 有界 Flush + 2KB 骨架裁剪 + 单晚预算闸门 + `LOCAL_ONLY` 过滤 + 产出 `timeline/`（标错/标对）与 `staging/` 提案 |
| **插件 6：`review-release`** | E10（阶段 A） | 轻量审核 API/CLI/Web + 发布前铁核门控（证据溯源校验 + 脱敏复检 + 20% 幅度熔断）+ 不可变版本签发 + 1 秒回滚 |

> **MVP 先挂标准插件槽位、跑稳后再一键插入的插件**：多级中继转发、E11 实战自动回归回滚、E12 GitHub 白名单灾备、E14 运行时 Skill 零重启热切换增强、`decider-jev` 接入云端/本地 Jev、E16 局域网空闲 GPU 算力委派与 QLoRA 后训练、E17 元诊断提案。注：阶段 B 分级自动发布策略（`manual` / `tiered` / `full_auto`）与 `/learn` 主动记忆沉淀已提前合入 v0.1 基线。

---

## 三、17 类核心事件明细（已同步至 v0.1 基线实测状态）

> 状态约定：`[x]` 表示已在 v0.1 基线落地并通过自动化覆盖（详见 [testing/03-traceability-matrix.md](./testing/03-traceability-matrix.md)）；`[ ]` 表示规划扩展项或 Phase 2 `dsh` 真实宿主深度钩子探索项（见 [04-dsh-plugin-exploration.md](./04-dsh-plugin-exploration.md)）。

### E01：设备入网、发现与身份配对 `[MVP · Implemented]`
- [x] 定义 `packages/protocol` 版本化协议（`protocol_version: "1.0"`，向后兼容）与节点配置契约。
- [x] 提供 Docker Master 部署配置（Node 22 LTS、SSD/NVMe SQLite Volume 与大容量 `raw/` 挂载分离、静态 IP 约束说明）。
- [x] 实现一次性配对码签发/兑换专属 Token（强绑定 `machine_id`）及主机一键吊销接口。
- [x] 实现主机鉴权中间件，拦截未配对或越权 `machine_id` 请求。

### E02：心跳状态机、防假死与超时主动探活 `[MVP · Implemented]`
- [x] 实现主机节点状态机：`ONLINE_IDLE` / `ONLINE_BUSY` / `SUSPECT` / `OFFLINE`。
- [x] 实现应用层双向 Ping/Pong 心跳（10~15s 周期，5s 超时重连），解决笔记本休眠后 TCP 半开假死。
- [x] 在 `memd` 暴露独立局域网鉴权 `GET /probe?token=...` 探活端点；主机对超过 `T_probe` 未到的预期链路发主动探活，对方无响应立刻切 `OFFLINE` 不盲等。

### E03：会话启动、终结与跨机承接 `[MVP · Implemented]`
- [x] 生成极简短码（`machine_code` / `session_code` / `event_code` / `handoff_token`），严禁注入实时 LLM 上下文。
- [x] 支持 Standalone（独立新 Root 链）与 Attach（参与主机事件，由主机下发上游 `tail_id` 作为新 `head_id`）分流。
- [x] 强制写入显式终结态：`HANDOFF` / `DONE` / `ABORTED`。

### E04：步骤级无感采集、防重去重与三层脱敏 `[MVP · Implemented]`
- [x] 标准化 `Event` + `Step`（`thinking` / `tool_call` / `tool_result`）+ `duration_ms` + `model_id` + 轻量硬信号（报错、重试次数、中断与纠正标记）。
- [x] 实现主采集权与 `X-Memd-Captured` 穿透去重头，杜绝 `dsh` + `llm-proxy` 重复记账。
- [x] 实现 **`plugin-dsh` v0.1 原生入口**（`dsh-entry.ts`：`sessions` 实时采集 + 6 个 `memory_*` 工具 + `systemPrompt` 规则；深度拦截卸载与动态上下文装配进入 Phase 2 Track D0–D4）。
- [x] 实现 **`plugin-antigravity`**（`SessionStart` 交出 `transcriptPath` 后由 `memd` 后台异步 tail，300ms 硬超时保护，零卡顿采集完整思考与出参）。
- [x] 实现 **`TransparentLlmProxy`**（OpenAI 兼容透明 HTTP/SSE 代理，内置 `ContextPager` 分页与 `>4KB` 输出卸载能力）。
- [x] 实现铁核三层精准脱敏（白名单豁免 UUID/40位 Git SHA/短 ID + 键名上下文识别 + `LOCAL_ONLY` 项目隐私标签）。

### E05：本地 SQLite WAL 发件箱与断网续传 `[MVP · Implemented]`
- [x] `memd` 本地嵌入 SQLite（`WAL + synchronous=FULL + busy_timeout=5000`）先落盘后异步批量上报，并具备毒丸消息死信队列（DLQ）隔离。
- [x] 携带 `idempotency_key` 幂等重试；主机 `ACK` 后按配额滚动清理本地旧队列。
- [x] 预留多级中继转发字段 `relay_path`（供后续二级从机扩展）。

### E06：主机时间轴入账、隔离归档与非阻塞因果缝合 `[MVP · Implemented]`
- [x] 主机分配全局单调 `host_seq`，以「写临时文件 → `fsync` → 原子 `rename`」落盘 `raw/{machine}/{date}/{session}/events/{event_id}.json`。
- [x] 维护因果边表与非阻塞缝合器：上游缺失不死等，标 `PENDING_LINK`；迟到上游补传到达瞬间自动缝合。
- [x] 同步接收并存储各机回传的上下文分页快照（`paging_snapshots.jsonl`）。

### E07：4 级逐级检索、上下文分页与混合预取 `[MVP · Implemented]`
- [x] 在 `memd` 暴露标准 MCP Server 与本地 HTTP 接口：`memory_list_anchors`（L1）、`memory_scan_summaries`（L2）、`memory_load_curated`（L3，强制 Token 配额）、`memory_trace_raw`（L4）、`memory_read_page`（按 `mem://page/N` 召回折叠页）及 `memory_propose_learning`（`/learn` 主动提交）。
- [x] 实现 KV-Cache 友好三明治排布与分块 Epoch 折叠引擎（`ContextPager` + `TransparentLlmProxy`；真实 `dsh` 原生接入见 Phase 2 Track D0–D2）。
- [x] 实现基于 `ctx.decider`（MVP 默认规则插件，预留 `JevDeciderService` 槽位）的混合预取：
  - `ContextPager` / `TransparentLlmProxy` 放底部 `ephemeral` 临时挂载区；
  - Antigravity `PreInvocation` 强制单会话注入去重 + 累计配额上限（≤3 次 / ≤4500 chars，重启持久化）。
- [x] 静态只读 `skills/<name>/SKILL.md` 仅同步模型无关 `base.md`；模型专属补丁按当前会话 `model_id` 动态投喂，杜绝多窗口打架。

### E08：无人时段睡眠触发、有界 Flush 与中断让路 `[MVP · Implemented]`
- [x] 支持无人时间窗口定时触发 + 手动触发；校验全局互斥锁与在线节点 `ONLINE_IDLE`。
- [x] 广播有界 `FLUSH` 收齐缓冲；整理按 Checkpoint 分批执行，中途有设备切 `ONLINE_BUSY` 则保存断点优雅让路。
- [x] 睡前自动触发主机 SQLite 索引库热备（滚动保留 7 天）。

### E09：三级漏斗记忆提炼与跨模型技能蒸馏 `[MVP · Implemented]`
- [x] 第 1 级：>2KB 原始刷屏输出骨架裁剪（首尾预览 + 报错行）；过滤 `LOCAL_ONLY` 隐私会话严禁出云端。
- [x] 第 2 级：经硬信号 + `ctx.decider` 初筛高价值链（报错重试、用户纠正、高耗时、上下文缺页抖动）。
- [x] 第 3 级：单晚硬预算封顶（`daily_max_teacher_tokens` / `daily_max_usd`），调 `ctx.llm`（无 Key 时自动规则降级）产出当日 `timeline/` 简介（标 `[ERR/PITFALL]` 与 `[VERIFIED]`）、决策偏好/避坑以及 `base.md + models/{model}.md` 提案，同时归档 `dpo_corpus/`。
- [x] 全部产物仅允许写入 `staging/pending_proposals/`。

### E10：人机审核定基调、四道防污染门控与不可变快照发布 `[MVP · Implemented]`
- [x] 提供完整图形化审核与观测台（HTTP API + Web UI + SSE）：支持 Approve / Edit / Reject、`manual`/`tiered`/`full_auto` 策略热切换与多档案密钥保险库。
- [x] 发布前铁核硬校验：① 证据溯源校验（指向真实 `raw/` 事件 ID）；② 脱敏复检；③ 变更幅度熔断（单晚删改超 20% 存量记忆直接拦截）。
- [x] 生成不可变 `published/rev_xxxx/` + 全文件 SHA-256 `manifest.json`，原子切换 `current` 指针，支持 1 秒全网回滚。
- [x] 从机拉取快照校验哈希后原子切换本地只读缓存；本地误改自动覆盖修复。

### E11：实战效果回归验证、记忆强化衰减与自动回滚 `[Planned 扩展]`
- [ ] 关联命中日志与后续任务指标（步数、报错率、耗时、用户纠正）；有效命中强化 `+1`，引发报错/纠正即降权隔离，长期未用自然衰减。
- [ ] 新版模型专属 Skill 样本量达标后若指标劣化，自动回滚上一稳定版并向 Teacher 提交负优化重蒸馏反馈。

### E12：固化层白名单异地灾备与离线只读 `[Planned 扩展]`
- [ ] 发布成功后仅单向推送白名单 `topics/` 与 `skills/` 至私有 GitHub 或局域网本地 Git，严禁触碰 `raw/` 与 `staging/`；失败绝不影响主链路。

### E13：Cordis Profile 装配与服务上下线联动 `[MVP · Implemented]`
- [x] 通过 Profile 配置驱动节点装载插件集合；依赖服务（如 `masterLink`）下线自动挂起下游插件、上线自动唤醒。

### E14：Skill 与策略可逆热切换 `[Planned 扩展]`
- [ ] 收到新版本快照或回滚通知时，不重启 `memd`、不中断活跃对话，利用 Cordis 可逆副作用 LIFO 卸载旧 Skill 并挂载新版。

### E15：插件故障隔离与自动熔断 `[MVP · Implemented]`
- [x] 任意外围插件连续异常超阈值，铁核自动卸载熔断并回滚副作用，透传正常流量并上报诊断事件，守护进程永不崩溃。

### E16：局域网动态算力发现与挂载 `[Planned 扩展]`
- [ ] 局域网空闲 GPU 节点上线宣告 `capability: gpu-8gb-idle`，主机动态注入 `ctx.remoteGpu`，自动唤醒本地 Jev / 向量化 / QLoRA 插件；显卡被前台占用时自动保存断点卸载。

### E17：元诊断与安全自进化提案 `[Planned 扩展]`
- [ ] 某 Skill 连续回滚 ≥2 次或审核频繁推翻某类提案时，暂停该类自动蒸馏并生成策略诊断报告，由人批准后更新蒸馏策略插件。

---

## 四、全量约束验收矩阵（全部锁定，逐条验证）

| # | 约束项 | 硬性标准 | 验证方式 |
| :--- | :--- | :--- | :--- |
| **C01** | 单写多读与防篡改 | 从机无法写入主机记忆；修改从机本地只读快照后自动恢复 | 集成测试：篡改从机文件并触发同步 |
| **C02** | 上下文零污染 | 实时 LLM 请求体中绝不出现 `head_id`/`tail_id`/`machine_id`/`event_id` | 断言检查代理转发的请求 messages |
| **C03** | 铁核不可绕过 | 任何外围插件无法卸载鉴权、脱敏底线或直写 `published/` | 单元测试：模拟越权插件注册被拦截 |
| **C04** | 插件故障熔断 | 模拟坏插件抛异常，宿主熔断隔离，主进程和其他插件 100% 正常 | 单元测试：注入抛错插件验证存活 |
| **C05** | 弱网零丢零重 | 断网写 20 事件、强杀重启 `memd` 后联网，主机收到精准 20 条无重复 | 集成测试：断网+重启+幂等重放 |
| **C06** | 主动探活不盲等 | 节点 `OFFLINE` 或探活超时不阻塞其他节点；迟到上游自动缝合 `PENDING_LINK` | 集成测试：乱序到达+模拟宕机节点 |
| **C07** | 多采集器防重 | `dsh` 流量经过 `llm-proxy` 时只生成 1 条 Event | 集成测试：校验 `X-Memd-Captured` 透传 |
| **C08** | Antigravity 零卡顿 | Hook 300ms 硬超时、故障静默放行；后台 tail `transcript.jsonl` | 单元测试：模拟 `memd` 未启动时 Hook 耗时 <100ms |
| **C09** | Antigravity 预取防膨胀 | 同会话已注入记忆严格去重且不超过累计配额上限 | 单元测试：连续 10 轮 `PreInvocation` 校验 |
| **C10** | 多模型 Skill 不打架 | 磁盘 `SKILL.md` 只写 `base.md`；模型补丁按会话 `model_id` 动态返回 | 集成测试：并发两会话不同 `model_id` 请求 |
| **C11** | KV-Cache 友好分页 | 非高水位时不改历史前缀；超水位整块折叠；预取放底部 `ephemeral` | 单元测试：对比连续轮次 messages 前缀一致性 |
| **C12** | 三层精准脱敏与隐私域 | API Key/密码被遮蔽；UUID/40位 Git SHA 不误杀；`LOCAL_ONLY` 不出云端 | 单元测试：覆盖正反样例与出境拦截 |
| **C13** | 睡眠防溢出与预算封顶 | >2KB 输出骨架裁剪；超 `daily_max_budget` 截断顺延明晚 | 单元测试：构造超大规模日志与低预算配置 |
| **C14** | 主机防污染门控与回滚 | 无证据提案拒收；单晚删改 >20% 熔断；`rev` 回滚 1 秒生效 | 集成测试：注入幻觉提案与大删改提案 |
| **C15** | 数据落盘强一致 | SQLite `WAL + FULL` + 原子写盘（tmp→fsync→rename）+ 7天热备 | 单元测试：校验 PRAGMA 与备份产出 |
| **C16** | 跨机协议向后兼容 | `protocol_version` 校验，旧版小版本从机可安全上报新版主机 | 单元测试：构造旧版 payload 兼容测试 |
