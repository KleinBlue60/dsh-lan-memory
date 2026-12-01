# 手工 / 真机验收测试执行报告模板

- **测试日期**：YYYY-MM-DD HH:mm
- **执行人**：
- **目标环境**：
  - NAS 主机（型号 / IP / 版本 / Compose 配置）：
  - 测试终端（PC1 / PC2 / Laptop / 客户端版本）：
- **关联自动化报告**：已附 `test-reports/latest-report.md`（L1 Verdict：`PASS / BLOCKED`）

---

## 1. 在线冒烟与控制台 UI 核对（`TC-DASHBOARD-07 ~ 08`）

| 检查项 | 结果 (`PASS/FAIL/N/A`) | 备注 / 截图 / F12 检查 |
| :--- | :--- | :--- |
| `scripts/smoke-live.ps1` 只读巡检全绿 | | |
| 控制台登录与总览统计/节点卡片展示 | | |
| 配对码生成、倒计时与吊销 | | |
| 时间轴过滤、游标加载、`raw/` 与因果链查看 | | |
| 提案编辑、Approve、发布新版本与 1 秒回滚 | | |
| 密钥档案新增/连通性测试（确认零明文泄露） | | |
| 浏览器 DevTools Console 0 报错 | | |

## 2. 部署与真机混沌场景（`TC-DEPLOY-04 ~ 06` & `TC-CHAOS-01 ~ 05`）

| 用例编号 | 场景摘要 | 结果 (`PASS/FAIL/N/A`) | 关键观测数据（耗时 / 数量 / 日志） |
| :--- | :--- | :--- | :--- |
| `TC-DEPLOY-04` | NAS Docker 重部署保留 `MASTER_ADMIN_TOKEN` 与挂载卷检查 | | |
| `TC-DEPLOY-05` | 绿色包解压安装、`worker-ctl.ps1` 及监督器自拉起 | | |
| `TC-DEPLOY-06` | Antigravity & `dsh` 插件安装与 `-Uninstall` | | |
| `TC-CHAOS-01` | 笔记本合盖休眠恢复（TCP 半开自愈） | | |
| `TC-CHAOS-02` | 物理断网 + 强杀重启 `memd` 零丢零重续传 | | |
| `TC-CHAOS-03` | 从机本地只读快照篡改自愈 | | |
| `TC-CHAOS-04` | 双客户端 `/learn` 沉淀与跨机逐级检索召回 | | |
| `TC-CHAOS-05` | 夜间定时睡眠整理次日巡检 | | |

## 3. 新发现缺陷汇总

- 新增缺陷编号（同步登记至 `docs/testing/defect-log.md`）：

## 4. 最终验收结论

- **结论**：`[ ] 准予发布 / 上线`  `[ ] 阻塞（说明阻塞项）`
- **遗留风险与后续行动**：
