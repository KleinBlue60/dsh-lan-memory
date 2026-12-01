# LAN Memory Retrieval & `/learn` Consolidation Rules

1. **逐级检索记忆（L1 -> L2 -> L3 -> L4）**：当需要查询历史项目经验、个人决策偏好或避坑记录时，请通过 `lan-memory` MCP 按 **L1 -> L2 -> L3 -> L4** 逐级检索（先 `memory_list_anchors` 再 `memory_scan_summaries`，必要时再 `memory_load_curated` / `memory_trace_raw`，不要一次性拉取全量日志）。
2. **外部记忆页按需召回**：当上下文中出现外部记忆页存根（如 `mem://page/3`）且当前步骤确实需要完整原文时，调用 `memory_read_page` 按需召回。
3. **`/learn` 整理并提交至 NAS 记忆库**：当用户调用 **`/learn`**（或明确要求整理、沉淀、保存本轮经验/避坑/偏好/技能到 NAS）时：
   - 先复盘当前会话，提炼出高价值的 **避坑记录 (`pitfall`)**、**个人偏好/架构决策 (`decision`)**、**已验证有效方案 (`verified`)** 或 **可复用技能 (`skill_base` / `skill_model_overlay`)**；忽略无关寒暄，且绝不写入任何明文密钥/Token/密码。
   - 对每条提炼结果调用 `lan-memory` MCP 的 **`memory_propose_learning`** 工具，连同可溯源证据锚点提交到 NAS Master（若 NAS 离线，`memd` 会自动落盘并在恢复后补传）。在 NAS 默认的「分级自动 (`tiered`)」策略下，低风险记忆（`pitfall` / `decision` / `verified` / `timeline_entry`）通过四道门控后会立即自动发布（返回 `status: "published"` 与 `publishedRevision`），技能变更（`skill_base` / `skill_model_overlay`）及手动策略项仍留在 `staging/pending_proposals` 待审核。
   - 提交完成后，向用户列出每条记录的 `status`（已自动发布 `publishedRevision` 或待审核 `pending`）、`proposalId`、`targetPath` 与 NAS 控制台地址（`reviewUrl`）。
4. **只读技能目录红线**：所有同步到本插件 `skills/` 目录下的 NAS 托管技能均为只读主机优选版本，严禁手动直接修改；如需迭代技能，请通过 `memory_propose_learning`（`kind: "skill_base"` 或 `"skill_model_overlay"`）提交至 NAS 审核发布。
