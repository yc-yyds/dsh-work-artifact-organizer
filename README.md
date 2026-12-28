# dsh-work-artifact-organizer

DeepSeek Harness（DSH）插件（零 npm 依赖，支持 Node.js `>=20` 与 DSH `^0.4.0-alpha.2`）。

内置 `work-artifact-organizer` 技能、5 个助手工具与左侧栏「更多 → 工作成果归档」工作台：助手把每次任务的正式成果与必要材料按主题复制到当前工作区下的归档目录（默认 `备份`，可配置），通过 SHA-256 校验与版本链长期留存，按需维护相对链接索引（默认 `工作区目录.md`，可配置）。用户当次指令与工作区 `AGENTS.md` 规则优先；普通问答不保存；工作台绝不移动旧成果；按工作区开启的轮末自动归档默认关闭。

---

## 安装与卸载

在 DSH 插件入口选择插件目录，或使用 CLI 安装（将 `<profile>` 替换为目标 profile，本机桌面端通常为 `desktop`）：

```sh
dsh plugin --profile desktop add "<插件目录>"
```

安装完成后新会话即可使用技能与 5 个工具，左侧栏「更多」菜单中出现「工作成果归档」入口。升级源码后，请**完整退出并重开 DSH**，确保宿主与工作台加载同一版本。

卸载（仅移除插件注册，不删除工作区文件或已保存分类数据）：

```sh
dsh plugin --profile desktop remove dsh-work-artifact-organizer
```

---

## 核心能力一览

| 能力模块 | 提供的内容 |
| --- | --- |
| **技能与助手工具** | 内置双语技能 `work-artifact-organizer`，提供 5 个工具：`work_artifact_categories`、`work_artifact_save_categories`、`work_artifact_archive`、`work_artifact_audit`、`work_artifact_plan_reorg`。 |
| **校验归档与版本库** | 复制前后计算 SHA-256，原子非覆盖发布并支持失败回滚；同内容完好副本自动去重复用；同名更新自动递增版本（支持 `previousArchiveId` 指定延续链）；自动记录 DSH 会话 ID 与标题；支持全量副本完整性复核与「恢复副本」（写入 `已恢复成果/`，不覆盖原件）。 |
| **分类规则与多工作区** | 支持通用分类与按 DSH 工作区 ID 隔离的专属分类；未自定义规则时，助手先只读识别工作区目录并自主确立一级分类，自动保存为正式规则；已有自定义规则时返回 `409 rules_customized` 防止覆盖；支持自定义 `backupDir` / `indexFile`、兜底分类与 JSON 规则导入导出（含乐观锁预览）。 |
| **预览、全文检索与 OCR** | 支持纯文本/代码、常见图片（≤4 MiB）、零依赖提取 `.docx`/`.xlsx`/`.pptx` 正文（≤16 MiB），以及可选本机 `pdftotext` / RapidOCR 识别 PDF（含扫描件与混合 PDF）；正文索引按工作区分 128 组压缩持久化至本机 DSH 存储，重启复用，支持手动更新、批量识别 PDF 与一键清除。 |
| **多维版本对比** | 同组任意两版本并排对比：文本行对齐与 Unicode 行内高亮；同尺寸图片分界线拖动与变化像素图；Office（DOCX/XLSX/PPTX）离线 OOXML 版式与图表属性对比；Windows 下可选调用本机桌面 Office 对可信文档进行页面与像素差异对比（同对文件翻页复用临时 PDF 缓存）。 |
| **历史回填与轮末收集** | 「回填历史成果」扫描当前工作区 DSH 会话的交付记录与成功写入/编辑，生成 10 分钟有效清单，默认全不选，提交前二次核验路径与时间；「每轮结束自动归档」按工作区独立开关，**默认关闭**。 |
| **目录体检与干跑整理** | 共享扫描快速检出失效链接、分类散件、未列项目、符号链接/目录联接，支持一键复制待补索引 Markdown 与修复提示词；`work_artifact_plan_reorg` 严格只读干跑，提前暴露源缺失、目标冲突、链接越界并输出 SHA-256。 |

---

## 提供的技能与 5 个助手工具

| 名称 | 类型 | 职责与边界 |
| --- | --- | --- |
| `work-artifact-organizer` | 技能 | 指导助手在产出正式交付物时先读规则、按主题归档至最多三级目录（`<backupDir>/<分类>/<任务或项目>/<可选分组>`），并核对索引；同时包含英文规则参考。 |
| `work_artifact_categories` | 只读工具 | 读取当前会话工作区生效的 `categories`、`fallbackCategory`、`customized`、`backupDir` 与 `indexFile`。 |
| `work_artifact_save_categories` | 规则工具 | 仅当 `customized === false` 时由助手调用，将本次确定的一级分类保存为正式规则并保留兜底分类；已自定义时以 `409 rules_customized` 拒绝。 |
| `work_artifact_archive` | 归档工具 | 将当前工作区内的文件（不可在归档目录中）校验归档、去重或递增版本、追加相对链接索引并记入台账；不修改、不删除源文件。 |
| `work_artifact_audit` | 只读工具 | 审计 `root`（默认当前会话目录，不自动跳到 `备份`）下的索引与一级分类结构，输出与打包 `audit.py` 一致的报告；不修改任何文件。 |
| `work_artifact_plan_reorg` | 只读工具 | 对整理移动方案做干跑校验：拦截符号链接/目录联接、检测缺失与目标/批次冲突、输出就绪文件 SHA-256，不执行移动。 |

### 审计报告速查

| 报告行 | 含义 | 建议处理 |
| --- | --- | --- |
| `有效路径 N，失效链接 M` | 索引中可解析与不可解析的相对链接总数 | 先确认 `M` 是否为 0 |
| `失效 <路径>` | 索引指向的文件或目录不存在 | 恢复目标，或修正/移除该条索引 |
| `需人工核对 <原始链接>` | 绝对路径或含 `..` 的链接 | 人工确认实际归属与目标 |
| `跳过链接 <路径>` | 路径含符号链接或 Windows 目录联接（junction） | 有意保留可忽略；否则改为真实目录 |
| `原位保留，核对用途 <名称>` | 根目录项既非已知分类也非保留项 | `.git`/`AGENTS.md`/索引可忽略；其余确认归属 |
| `分类散件 <路径>` | 文件直接放在分类目录下，无项目子目录 | 归入对应二级项目目录或确认为说明文件 |
| `未列项目 <路径>` | 分类下子目录未被索引链接覆盖 | 在索引补齐链接或确认非独立项目 |

---

## 工作台与规则迁移

从左侧栏「更多 → 工作成果归档」进入工作台，包含 4 个视图：

1. **分类管理**：维护通用规则或指定工作区的专属规则（支持搜索、从工作区已有目录一键带入新建表单、一键复制通用规则作为起点、未保存草稿保护与 `Ctrl/Cmd+S` 保存）。保存第一条专属规则后该工作区独立生效，删光后重新继承通用规则。
2. **归档成果**：默认进入「成果档案」（按版本组每页 50 组分页、文件类型/来源会话筛选、全文搜索、更新/清除本地索引、批量识别 PDF、预览、恢复、对比、校验全部副本、历史回填、轮末自动归档开关与操作历史）；可切回「归档目录」按分类浏览项目与按需展开子文件，支持「只看未列入」。
3. **目录体检**：与归档浏览共享单次扫描，展开问题建议，一键复制待补索引 Markdown、完整报告或修复提示词。
4. **规则设置**：配置兜底分类、自定义归档目录名与索引文件名，以及 JSON 规则导出/导入（文件上限 16 MiB、2000 条，含 `revision` 乐观锁冲突检测）。

| 导入模式 | 同名规则 | 文件外旧规则 | 兜底分类 |
| --- | --- | --- | --- |
| 跳过同名（默认） | 保留原说明 | 保留 | 优先保留已指定项 |
| 合并并更新同名 | 采用文件内说明 | 保留 | 优先采用文件指定项 |
| 替换全部规则 | 采用文件内说明与顺序 | 移除 | 采用文件指定项或默认值 |

---

## 安全边界、可选依赖与容量限制

### 安全与持久化边界

- **非破坏与链接隔离**：全程不删改源文件、不移动旧归档；所有目录遍历与文件读写逐级校验符号链接与 Windows Junction，遇链接即停止或跳过；名称校验在全平台统一拦截 Windows 禁用字符与保留设备名（`CON`/`NUL`/`COM1` 等），保证跨平台可移植。
- **台账存储与大库升级**：台账与分类保存在 DSH `storageDomain`（不写入工作区）；正文索引存于独立可丢弃存储域 `work_artifact_organizer_text_index`，**不额外加密**，且自动跳过 `.env`/`.ssh`/`secrets`/`credentials` 等常见敏感路径，仍请按原文件敏感度保护本机 DSH 数据目录。台账不超过 10,000 条沿用 v1 格式；超过后写入时自动切为 v2 分段格式（每段 2,000 条，先写段再原子切头），**旧版插件无法读取 v2**，大库升级前请在完全退出 DSH 后备份个人 DSH 数据目录与工作区。
- **回填与自动归档范围**：仅收集当前工作区内支持的常见文档/图片/文本/音视频（单文件 ≤100 MiB），跳过归档目录、恢复目录、隐藏目录、构建缓存、链接和常见敏感文件名；仅读取会话事件中的交付与成功 `write`/`edit` 路径，不保存对话正文，也不监控整个磁盘。含敏感材料的工作区建议保持关闭。

### 容量上限与检索说明

- **扫描与分页**：单次最多扫描 150,000 份文件；成果档案每页 50 组、操作历史每页 50 条（保留最近 2,000 条）；回填每批最多扫描 200 个会话 / 2,000 个路径 / 100 份候选；内部批处理每批最多 1,000 份（并发上限 12）。
- **全文检索**：采用路径优先 + 逐篇子串匹配（最多 8 个关键词、默认返回 50 条，手动更新索引不受 50 条限制）。单次最多新读 256 MiB 源文件（其中 PDF 最多 48 份、单次调用 OCR 最多 24 份）；内存正文缓存估算上限 192 MiB，持久索引单桶上限 8 MiB；文件复用基于设备/inode/大小/修改与状态变化时间，不等同于哈希校验（核对副本请用「校验全部副本」）。
- **预览与文本对比**：纯文本预览上限 256 KiB、检索上限 512 KiB；图片预览与像素对比上限 4 MiB（像素差异要求同尺寸、总像素 ≤4,194,304、单边 ≤8192）；Office 文件上限 16 MiB；文本差异最多列出 400 行、每行 800 字符。

### 可选本地组件（缺少时自动降级，不影响基础功能）

外部工具均从工作区之外的可信路径解析，Python 辅助脚本统一以隔离模式（`-I -B -X utf8`）通过标准输入接收字节流，不传工作区路径：

| 增强能力 | 所需本机组件 | 限制与安全说明 |
| --- | --- | --- |
| PDF 文字层检索与预览 | Poppler 或 MiKTeX 的 `pdftotext` | 单份 ≤16 MiB、前 200 页、超时 12 秒 |
| 扫描件 / 混合 PDF OCR | Python 3 + `pymupdf` + `rapidocr-onnxruntime` | 不自动下载模型；每份前 200 页、超时 600 秒；数字与表格请对照原件复核 |
| Office 版式与图表属性对比 | Python 3 + `defusedxml` | 离线解析 OOXML，最多展示 180 处差异，不启动 Office |
| Office 页面与像素差异对比 | **仅 Windows**：桌面版 Office + PowerShell + Python 3 + `pymupdf` + `Pillow` + `defusedxml` | **仅限可信文件**；导出前拦截 VBA 宏、ActiveX、OLE、DDE、外链与加密包，并以只读禁宏模式导出临时副本；PowerPoint 运行中会跳过 PPTX；同对文件翻页复用临时 PDF 缓存并在服务关闭时自动清理 |
| 手工运行 `audit.py` | Python 3.12+（使用 `Path.is_junction()`） | 插件内置 `work_artifact_audit` 为纯 Node 实现，无需 Python |

---

## 目录结构与路由

```text
dsh-work-artifact-organizer/
├─ package.json          # 清单、exports、engines（零 npm 依赖）
├─ cordis.patch.yml      # DSH profile host 注入配置
├─ lib/
│  ├─ index.js           # Host 入口：技能、5 个工具、15 个 POST 路由、审计与整理计划
│  ├─ category-store.js  # 分类校验、工作区继承、规则导入导出与持久化
│  ├─ archive.js         # 校验归档、版本链、v1/v2 台账、检索、预览、恢复与多维对比
│  ├─ collection.js      # 会话历史回填清单与轮末自动归档监听
│  ├─ catalog.js         # 版本组分页与 LRU 内存正文缓存
│  ├─ index-cache.js     # 128 组分块异步压缩持久正文索引
│  ├─ versions.js        # 文件类型分类、LCS 行级与 Unicode 行内 diff
│  ├─ pdf.js             # pdftotext 与可选 OCR 协作提取
│  ├─ local-tools.js     # 工作区外可信工具解析与隔离 Python 调用
│  ├─ ocr.py             # 离线扫描件 PDF 按页 OCR
│  ├─ office.py          # 离线 OOXML 版式、样式与图表属性比对
│  ├─ render.py / .ps1   # Office 安全预检、Windows 只读导出与页面像素差异图
│  └─ client.js          # Client 入口：免构建工作台产物（由 src/client/ 经 npm run build:client 生成）
├─ src/client/           # 工作台模块化源码（styles.css、i18n/{zh,en}.json、shared/archive/panels）
├─ locale/               # en.json / zh.json 插件展示元数据
├─ docs/                 # DETAIL.md / DETAIL.zh.md / preview.svg
├─ skill/work-artifact-organizer/
│  ├─ SKILL.md           # 技能正文（中英双语）
│  └─ scripts/audit.py   # 手工复查审计脚本
├─ scripts/
│  ├─ build-client.mjs   # 零依赖前端组装脚本（自动注入 package.json 版本号）
│  └─ verify.mjs         # 零依赖 node:test 自动化验证套件
├─ CHANGELOG.md          # 完整逐版变更记录（1.1.0–1.13.0）
└─ LICENSE
```

Host 路由统一挂载在 `POST /api/work-artifact-organizer/categories/{list,create,update,delete,copy-shared,rules,archive}` 与 `POST /api/work-artifact-organizer/archive/{library,search,preview,verify,restore,compare,history,automatic}`，响应携带 `pluginVersion` 并附 `cache-control: no-store`。

---

## 验证

无需安装任何依赖，直接运行：

```sh
npm run verify
# 或：node scripts/verify.mjs
```

自动化套件覆盖 8 大模块、28 项测试：清单与配图契约、审计引擎与 `audit.py` 逐字对照、只读干跑整理计划、分类存储与乐观锁导入、校验归档与 v2 分段台账/回滚、持久文本索引重启复用与 LRU 磁盘保留、`local-tools` 路径隔离、`office.py` OOXML 比对、`render.py` 恶意包拦截与缓存 PDF 像素差异、`ocr.py` 文本提取与容错、插件 5 工具/15 路由/23 disposer 卸载，以及客户端免构建 bundle 契约。CI 矩阵在 Windows 与 Ubuntu 的 Node 20 / 22 上持续运行。

完整版本演进与历史迁移细节请参阅 [CHANGELOG.md](./CHANGELOG.md)。
