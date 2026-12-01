# 缺陷提报单模板（Bug Report）

- **缺陷编号**：`BUG-YYYYMMDD-XX`
- **严重级别**：`P0 / P1 / P2 / P3`
- **关联用例 / 约束**：如 `TC-SYNC-03` / `C05` / `E05`
- **发现环境**：
  - OS / Node 版本：
  - Master / Worker 运行模式（Docker / 绿色包 / 开发源码）：
  - 客户端（Antigravity / `dsh` / LLM Proxy）：

## 1. 问题描述
> 简明描述实际行为与预期行为的差异。

## 2. 复现步骤
1.
2.
3.

## 3. 预期结果 vs 实际结果
- **预期**：
- **实际**：

## 4. 证据与日志（⚠️ 注意先确认无明文密钥）
- 错误堆栈 / `worker-ctl.ps1 logs` / `docker logs lan-memory-master` / `test-reports/latest-report.md` 摘录：

```text
（粘贴已脱敏日志）
```

## 5. 根因分析与回归防护（修复时填写）
- **根因**：
- **修复文件**：
- **新增自动化回归用例 / Fixture**：
