# dsh-work-artifact-organizer 改进清单（2026-12-26）

基于同类项目对比（本地备份《同类项目对比与完成度评分-2026-12-26.md》，未纳入仓库），当前完成度综合 72 分。按「解锁价值 × 成本 × 依赖关系」排序，分三批。

> **进度（2026-12-26）**：#1 ✅ 仓库已公开（[yc-yyds/dsh-work-artifact-organizer](https://github.com/yc-yyds/dsh-work-artifact-organizer)，首个提交 `5f65878`）；#2 ✅ 个人路径已清理（SKILL.md 第 10 行、README.md 第 77/78/109 行）；#3 ✅ CI 已提交（`e6b74a8`），首轮 4 个矩阵任务全部通过；#4 ✅ 真实模型端到端验收通过（本地备份《真实模型端到端验收-2026-12-26/证据/验收结果-2026-12-26.md》，未纳入仓库）：deepseek-flash 在无归档提示的新会话中完成完整闭环，自动核验 8/8、A1–A9 全部 PASS、可选 A10 PASS；测试中发现的验收脚本编码缺陷已修复。另：1.4.0 默认分类与工作区一级分类功能已实现并通过全部验证，已提交并推送 `aef6cc9`（[功能更新-1.4.0 验收记录](功能更新-1.4.0-验收记录-2026-12-26.md)），尚未发布。剩余 #5 npm 发布（需 `npm login`）与 dsh-market 提交。

## 第一批：先做（合计约 1 个工作日，预期总分 72 → 84）

| # | 改进项 | 为什么先做 | 成本 | 完成标准 |
|---|---|---|---|---|
| 1 | `git init` + `.gitignore` + 推送到 GitHub | 一切后续动作的前提：CI、发布、市场收录、社区反馈、重构安全网都依赖它；同赛道 8 个竞品全部在 GitHub 上，本项目 GitHub 搜索结果为 0 | 30 分钟 | 仓库公开可见；首次提交只含插件文件，`备份/`、`真机验收-*/`、根目录的 `GPT-Workspace-回滚核对-*` 不入库 |
| 2 | 删除技能正文和 README 中的个人路径 | [SKILL.md](../../../skill/work-artifact-organizer/SKILL.md) 第 10 行、[README.md](../../../README.md) 第 77 行曾包含本机个人绝对路径；这段文字会随技能发给模型，既泄露个人信息又误导其他用户的模型 | 10 分钟 | 两处改为通用示例（如 `<工作文件夹>\备份`）；`node scripts/verify.mjs` 通过 |
| 3 | GitHub Actions：Windows + Ubuntu 矩阵跑 `node scripts/verify.mjs` | 零成本补上「仅 Windows 实测」的空白；为第二批的重构提供安全网。依赖 #1 | 1 小时 | 两个平台绿勾；Ubuntu 上若目录联接（junction）夹具失败，改为按平台条件跳过并在 README 记录 |
| 4 | 用真实模型跑一次端到端归档并留证据 | 本地备份《工作区分类记录.md》自己承认的唯一空白；整个插件的价值前提是「技能能让模型正确归档」，而这从未被观察过。若技能不触发或归类错误，后面所有改进都是次要的 | 1 小时 | 新会话中产出一份成果，确认：技能被加载、`work_artifact_categories` 被调用、文件出现在 `备份/<分类>/<项目>/`、索引被更新；截图和工具调用记录存入本文件夹 |
| 5 | 发布到 npm，提交到 dsh-market / awesome-dsh-plugins | 唯一的传播渠道；dsh-market 15.5k★。依赖 #1、#2（不要带着个人路径发布） | 1–2 小时 + 审核等待 | `dsh plugin add dsh-work-artifact-organizer` 可安装；市场页面可见 |

## 第二批：接着做（1–2 周）

| # | 改进项 | 为什么 | 成本 | 备注 |
|---|---|---|---|---|
| 6 | 「重新整理」流程工具化为 dry-run 计划 | [SKILL.md](../../../skill/work-artifact-organizer/SKILL.md) 第 57 行描述的手工哈希回滚流程没有工具支撑；3 个竞品有 `dryRun` / 回收站 / 恢复日志。新增只读工具 `work_artifact_plan_reorg`，输出拟移动清单和 SHA-256，不执行 | 半天 | 与现有 `work_artifact_audit` 同为只读，不改变「工具不动文件」的设计原则 |
| 7 | 英文版技能正文和工具输出文本 | [SKILL.md](../../../skill/work-artifact-organizer/SKILL.md) 全文和 `formatCategoriesText()`（[lib/index.js](../../../lib/index.js) 第 369–386 行）只有中文，国际用户的模型读不到英文规则。注意：审计 `report` 的中文行受 Python 对照契约约束，要改需同步 `audit.py`，或维持中文并在 README 说明 | 2–3 小时 | UI 层错误码已完整双语（client.js 第 84–93、160–169 行），不需要改 |
| 8 | 工作台增加「归档结果」只读视图 | 对比 dsh-artifacts / dsh-plugin-artifacts 的预览能力；不必做文件浏览器，只需展示 `备份` 的分类/项目树和最近一次审计结果，让工作台从「只配置规则」变成「配置 + 看结果」 | 1–2 天 | 复用 `work_artifact_audit` 的返回字段即可 |

## 第三批：顺手做（改到相关代码时一起）

| # | 改进项 | 说明 | 成本 |
|---|---|---|---|
| 9 | 拆分 client.js 的 `Workbench` 组件 | [lib/client.js](../../../lib/client.js) 第 399–1133 行约 730 行；verify.mjs 已有客户端 bundle 契约测试兜底；可拆成 CategoryList / CategoryForm / WorkspacePicker，仍无需构建步骤 | 半天 |
| 10 | 删除 `BASE_CATEGORIES` 遗留硬编码 | [lib/index.js](../../../lib/index.js) 第 51 行的 6 个中文分类名是 v1.0 遗留；索引链接推断分类已能覆盖；删除后同步更新 `audit.py` 和 verify.mjs 夹具 | 30 分钟 |
| 11 | verify.mjs 迁移到 `node:test` | 仍是零依赖；获得标准 TAP 输出和逐用例报告，CI 更友好 | 2–3 小时 |
| 12 | 补 JSDoc 类型 + `// @ts-check` | 不引入构建步骤的前提下获得类型检查 | 1 天 |

## 明确不做（避免范围蔓延）

- **会话归属回放**（dsh-artifact-vault 的做法）：设计哲学不同，成本高；按路径判断已够用。
- **回收站**：本插件工具只读、技能只复制不移动；回收站只对「重新整理」流程有意义，#6 已覆盖。
- **产物缩略图 / 预览**：dsh-artifacts、dsh-plugin-artifacts 已做得很好，定位为共存互补而非竞争。

## 已知但保留现状

- **Windows 保留名校验在所有平台生效**（macOS 上 `CON` 是合法名）：建议保留并在 README 说明——分类名会成为文件夹名，应跨平台可移植，这是有意为之而非缺陷。
- **Host 端中文错误 message**：仅作为客户端字典缺键时的回退，当前 16 个码全部有翻译，无用户可见影响。
