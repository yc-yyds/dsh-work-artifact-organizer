# 功能更新 1.4.0 验收记录（2026-12-26）

版本：`dsh-work-artifact-organizer` 1.4.0

## 功能目标

- 全新安装的通用分类首次被读取或写入时，自动写入一个名为「其他」的默认分类，模型调用 `work_artifact_categories` 可直接看到它。
- 默认「其他」可由用户改名、修改说明或删除；删光后不会自动复活，升级前已有的自定义分类保持原样且不混入默认分类。
- 工作台选中某个工作区时，只读展示该工作区已有的一级目录分类：优先读取 `备份\工作区目录.md`，没有时回退到工作区根目录 `工作区目录.md`；点击「保存为规则」仅把名称和说明带入新建表单，由用户确认保存后才写入规则。
- 当分类为空或只有未修改的默认「其他」时，工具返回 `customized: false`，提示模型先只读查看工作区一级目录再自主或临时归类；临时分类不会写回工作台。
- 同时更新中英文界面文案、插件介绍、技能正文、README 与验证脚本。

## 主要改动

- `lib/category-store.js`：默认分类常量、带持久化 `{seeded:true}` 标记的惰性一次性初始化，以及 `isDefaultOnly()` 判断；`其他` 不再是保留名称。
- `lib/index.js`：只读工作区一级目录发现 `discoverWorkspaceCategories()`、分类工具 `customized` 字段与分支提示、分类路由返回 `customized` 和 `autoCategories`。
- `lib/client.js`：工作台默认分类提示条、只读一级目录分区与「已保存 / 保存为规则」按钮、新建表单预填，以及配套中英文字典和样式。
- `scripts/verify.mjs`：补充默认分类初始化、旧数据兼容、删除不复活、并发初始化一次、初始化失败可重试、目录发现只读、API 与客户端断言。
- `README.md`、`skill/work-artifact-organizer/SKILL.md`、`locale/zh.json`、`locale/en.json`、`package.json`：同步 1.4.0 行为说明与版本号。

## 自动验证

在 Node.js v24.21.0 下执行：

```powershell
node scripts/verify.mjs
```

17 组检查全部通过，退出码 0，包括：分类工具默认「其他」与 `customized` 标记、分类 API 增删改查与校验、并发初始化、删除和重开后不复活、旧分类保留、客户端 bundle 与双语文案、清理阶段等。

另外执行 `git diff --check` 通过，无空白错误。

## 当前状态

- 改动已于 2026-12-26 提交为 `aef6cc9`（`main`）并推送到 GitHub；尚未发布到 npm 或 dsh-market。
- 1.4.0 安装包已生成：`dsh-work-artifact-organizer-1.4.0.tgz`。
- 改进清单 #5（npm 发布与 dsh-market 提交）按用户要求继续暂缓，待 `npm login` 后执行。
