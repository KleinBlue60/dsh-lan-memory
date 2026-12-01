# 仓内缺陷台账（Defect Log）

> 使用规范见 [05-execution-and-defects.md](./05-execution-and-defects.md)；新提缺陷可参考 [templates/bug-report-template.md](./templates/bug-report-template.md)。  
> 凡 **P0 / P1** 缺陷，修复闭环时必须填写「回归用例 / Fixture」列，确保防复发自动化落盘。

| 编号 | 级别 | 发现阶段 | 模块 / 用例 | 缺陷摘要 | 状态 | 责任人 | 修复版本 / 日期 | 回归用例 / Fixture |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BUG-EXAMPLE-000** | P2 | `[示例]` 规范展示 | `TC-ADAPTER-02` | *[示例记录，非未决问题]* Windows PowerShell 写入 `worker.json` 带 UTF-8 BOM 导致旧版直接 `JSON.parse` 报错 | `Closed` | — | 已在 Wave 1 修复 | `tests/wave123-regressions.test.ts` (Wave 1 #1) |
