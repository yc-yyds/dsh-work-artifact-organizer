window.__ModuleLoader__.load({
  id: "dsh-work-artifact-organizer",
  factory(require) {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require("react");
    const ReactDOM = require("react-dom");
    const h = React.createElement;
    const { useEffect, useMemo, useRef, useState } = React;

    const PLUGIN_ID = "dsh-work-artifact-organizer";
    const NS = "dsh-work-artifact-organizer";
    const PANEL_KEY = "work-artifact-organizer";
    const API_BASE = "api/work-artifact-organizer/categories";
    const STYLE_ID = "wa-workbench-styles";
    const CLIENT_VERSION = "1.8.0";
    const LAST_WORKSPACE = PLUGIN_ID + ".lastWorkspace";
    const DEFAULT_BACKUP_DIR = "备份";
    const DEFAULT_INDEX_NAME = "工作区目录.md";
    const NAME_MAX = 120;
    const DESCRIPTION_MAX = 2000;
    let rememberedId = "";
    let styleMountCount = 0;

    function lastWorkspace() {
      try { return window.localStorage.getItem(LAST_WORKSPACE) || ""; }
      catch { return rememberedId; }
    }

    function rememberWorkspace(id) {
      rememberedId = id;
      try {
        if (id) window.localStorage.setItem(LAST_WORKSPACE, id);
        else window.localStorage.removeItem(LAST_WORKSPACE);
      } catch {
        // If storage is disabled, the current workbench remains usable.
      }
    }

    const ZH = {
      "tab.categories": "分类管理",
      "tab.archive": "归档成果",
      "tab.audit": "目录体检",
      "tab.rules": "规则设置",
      "archive.stats": "{{groups}} 个分类 · {{count}} 个项目",
      "archive.filteredStats": "筛选出 {{count}} 个项目，共 {{total}} 个",
      "archive.retry": "重新检查",
      "archive.report": "复制报告",
      "archive.full": "完整报告",
      "archive.manual": "无法访问剪贴板，请选中文字手动复制。",
      "archive.copied": "已复制",
      "archive.select": "请先从上方选择一个工作区。",
      "archive.loading": "正在检查目录…",
      "archive.empty": "未找到备份目录或工作区索引。",
      "archive.none": "还没有可展示的分类。",
      "archive.missing": "备份内缺少索引文件，暂时把项目标为未列入。",
      "archive.root": "未找到备份目录，当前显示工作区根索引中的分类。",
      "archive.search": "搜索分类或项目",
      "archive.sort": "排序方式",
      "archive.sort.modified": "按修改时间",
      "archive.sort.name": "按名称",
      "archive.sort.status": "未列入优先",
      "archive.valid": "有效索引路径 {{count}} 条",
      "archive.expand": "全部展开",
      "archive.collapse": "全部收起",
      "archive.time": "目录修改时间",
      "archive.listed": "已收录",
      "archive.unlisted": "未列入",
      "archive.unlistedOnly": "只看未列入",
      "archive.noMatches": "没有符合条件的项目。",
      "archive.filesLoading": "正在读取项目文件…",
      "archive.copy": "复制路径",
      "archive.files": "查看文件",
      "archive.hideFiles": "收起文件",
      "archive.filesEmpty": "此项目暂无直接子项（或仅含符号链接）。",
      "archive.filesTruncated": "仅显示前 {{shown}} 项，共 {{total}} 项。",
      "archive.dir": "目录",
      "archive.more": "显示更多",
      "audit.invalidLinkPaths": "失效链接",
      "audit.unlistedProjects": "未列项目",
      "audit.categoryLooseFiles": "分类散件",
      "audit.manualReview": "需人工核对",
      "audit.skippedLinks": "跳过的链接",
      "audit.inPlace": "原位保留项",
      "audit.copyIndexMd": "复制待补索引 Markdown",
      "audit.copyFixPrompt": "复制修复提示词",
      "hint.invalidLinkPaths": "核对目标是否已移动，修正索引中的相对路径。",
      "hint.unlistedProjects": "确认是独立项目后，在索引补充入口。",
      "hint.categoryLooseFiles": "确认是否需要归入项目，保留必要的分类说明。",
      "hint.manualReview": "手动确认绝对路径和上级目录引用。",
      "hint.skippedLinks": "未跟随符号链接或目录联接，请核实用途。",
      "hint.inPlace": "确认根目录保留项的用途，避免移动项目依赖。",
      "rules.dirty": "请先回到分类管理保存或撤销修改。",
      "rules.settings": "归档目录与索引文件",
      "rules.settingsHint": "控制新任务归档与只读体检默认查找的文件夹和 Markdown 索引文件名；留空将恢复默认值。",
      "rules.settingsInherited": "当前继承通用设置，修改后将仅应用于此工作区。",
      "rules.settingsSaved": "归档设置已保存",
      "rules.backupDir": "归档目录名",
      "rules.indexFile": "索引文件名",
      "rules.saveSettings": "保存设置",
      "rules.resetSettings": "恢复继承通用设置",
      "rules.resetDefaults": "恢复默认名称",
      "rules.fallback": "兜底分类",
      "rules.inherit": "当前继承通用规则。先建立或复制专属分类，才能在此单独设置兜底。",
      "rules.explain": "仅在无法匹配时使用。改名后自动跟随，删除后回到内置默认分类或“其他”。",
      "rules.other": "其他（默认）",
      "rules.choose": "设为兜底分类",
      "rules.transfer": "规则导入与导出",
      "rules.export": "导出 JSON",
      "rules.scope": "仅处理当前所选范围的规则，不含项目文件。替换前建议先导出备份。仅导入可信文件，分类说明会提供给 AI。",
      "rules.mode": "导入方式",
      "rules.skip": "跳过同名，保留原兜底",
      "rules.merge": "合并并更新同名",
      "rules.replace": "替换全部规则",
      "rules.preview": "预览差异",
      "rules.added": "新增",
      "rules.changed": "更新",
      "rules.removed": "移除",
      "rules.skipped": "跳过",
      "rules.next": "导入后兜底 · {{name}}",
      "rules.apply": "确认导入",
      "rules.confirm": "确认保存这批规则？",
      "rules.local": "当前工作区",
      "rules.warning": "将更新{{scope}}，移除 {{count}} 条旧规则。已归档的文件保持原位。",
      "rules.saved": "规则已保存",
      "rules.unavailable": "修改已保存，暂时无法读取继承规则，请刷新。",
      "error.bad_rules": "分类文件无效，请检查 JSON 结构、兜底名称和大小限制。",
      "error.rules_changed": "规则已被修改，请刷新后重新预览。",
      "error.linked_path": "路径包含链接或索引不是普通文件，已停止读取。",
      "error.archive_error": "无法读取归档目录，请检查访问权限。",
      "error.project_unavailable": "项目或归档位置已变化，请重新检查目录。",
      "error.bad_backup_dir": "归档目录名无效：不能含路径非法字符、以点结尾或使用保留名称。",
      "error.bad_index_file": "索引文件名无效：必须以 .md 结尾、不能含非法字符且不能与归档目录同名。",
      "nav.title": "工作成果归档",
      "page.title": "分类定义工作台",
      "workspace.label": "工作区",
      "workspace.shared": "通用分类",
      "workspace.refresh": "刷新列表",
      "workspace.default": "未设置专属分类的工作区使用通用分类。修改规则不会移动已有文件。",
      "workspace.inherit": "当前沿用通用分类。保存第一条专属分类后，此工作区只使用自己的规则。",
      "workspace.active": "仅用于此工作区。修改分类不会影响其他工作区或已归档的文件。",
      "workspace.empty": "还没有专属分类。AI 会沿用通用分类与工作区一级目录；点击「新建分类」可单独设置规则。",
      "workspace.defaultHint": "当前只有默认分类「其他」，或尚未自定义规则。AI 会先只读查看工作区已有的一级目录，沿用合理结构；没有可沿用的结构时按成果内容自主分类，并自动保存为工作台的正式分类规则，下次可直接沿用。只有无法归类才放入「其他」。",
      "workspace.last": "删除「{{name}}」后，此工作区将重新使用通用分类。已归档的文件不受影响。",
      "workspace.copyShared": "复制通用分类作为起点（{{count}} 条）",
      "workspace.copying": "复制中…",
      "error.workspace_unavailable": "工作区已移除或暂时不可用，请刷新列表后重新选择。",
      "error.workspace_not_empty": "当前工作区已有专属分类，无法覆盖复制。",
      "error.shared_empty": "通用分类为空，没有可复制的规则。",
      "list.heading": "分类",
      "list.new": "新建分类",
      "list.search": "搜索名称或说明",
      "list.noMatches": "没有匹配的分类",
      "list.emptyNote": "还没有保存分类规则。首次归档时，AI 会先只读查看工作区，再按本次内容自主分类，并自动保存为工作台的正式分类规则。",
      "auto.heading": "工作区一级分类",
      "auto.hint": "从工作区目录索引中只读发现，不会写入分类规则。AI 会参考这些已有分类；需要复用时可保存为规则。",
      "auto.saved": "已保存为规则",
      "auto.saveRule": "保存为规则",
      "auto.description": "沿用工作区「{{name}}」一级目录归档的成果。",
      "detail.placeholderTitle": "从左侧选择分类，或点击「新建分类」",
      "detail.placeholderBody": "分类名称会成为新任务备份文件夹的第一级；分类说明用于判断哪些成果应该归入这里。没有保存规则时，AI 会先按内容自主分类，并把确定的分类自动保存为正式规则。",
      "form.editTitle": "编辑分类",
      "form.createTitle": "新建分类",
      "form.editSubtitle": "修改已保存的分类定义，保存后只影响之后的新任务。",
      "form.createSubtitle": "填写名称和说明，保存后即可用于之后新任务的归档。",
      "form.nameLabel": "分类名称",
      "form.namePlaceholder": "例如：项目资料",
      "form.nameHint": "会用作归档目录下的一级文件夹名；「其他」是默认分类，可以改名、改说明或删除。",
      "form.descriptionLabel": "分类说明",
      "form.descriptionPlaceholder": "说明这个分类适合放哪些成果、项目和素材。",
      "form.descriptionHint": "之后归档时，助手会依据这段说明判断归属。",
      "form.save": "保存",
      "form.saving": "保存中…",
      "form.revert": "撤销修改",
      "form.cancel": "取消",
      "form.delete": "删除",
      "form.deleting": "删除中…",
      "form.unsaved": "有未保存的修改",
      "form.savedState": "已保存",
      "modal.unsaved.title": "放弃未保存的修改？",
      "modal.unsaved.body": "当前有尚未保存的修改，继续操作会丢失这些修改。",
      "modal.revert.body": "当前有尚未保存的修改，撤销后这些修改会丢失。",
      "modal.unsaved.confirm": "放弃修改",
      "modal.unsaved.cancel": "继续编辑",
      "modal.delete.title": "删除这个分类？",
      "modal.delete.body": "删除「{{name}}」只影响之后的新任务，不会移动、重命名或删除已经归档的文件。",
      "modal.delete.confirm": "删除分类",
      "modal.delete.cancel": "取消",
      "loading": "正在读取分类…",
      "loadError.title": "无法读取分类定义",
      "loadError.retry": "重试",
      "loadError.backToShared": "返回通用分类",
      "toast.saved": "已保存",
      "toast.created": "已新建分类",
      "toast.deleted": "已删除分类",
      "toast.copiedShared": "已从通用分类复制",
      "common.working": "处理中…",
      "error.network": "无法连接到插件后端，请确认插件已启用后重试。",
      "error.version_mismatch": "工作台与插件服务版本不一致。请从「应用 → 退出」完整退出 DeepSeek Harness，再重新打开。若仍有提示，请确认安装的是同一版本。",
      "workspace.edit": "编辑范围",
      "workspace.affected": "修改通用规则将影响以下 {{count}} 个沿用通用分类的工作区",
      "workspace.none": "当前没有工作区沿用通用分类。新工作区会默认使用这些规则。",
      "workspace.only": "仅修改「{{name}}」的专属规则",
      "workspace.gone": "上次选择的工作区不可用",
      "rules.addTitle": "确认新增分类？",
      "rules.mergeTitle": "确认更新规则？",
      "rules.removeTitle": "确认移除并更新规则？",
      "rules.changeInfo": "{{scope}} · 新增 {{added}} 条，更新 {{changed}} 条，跳过 {{skipped}} 条。{{fallback}}",
      "rules.removeInfo": "会移除 {{count}} 条旧规则，已归档的文件不受影响。",
      "error.bad_response": "插件返回了无法识别的响应。",
      "error.generic": "操作失败，请稍后重试。",
      "error.internal_error": "操作失败，请稍后重试。",
      "error.storage_unavailable": "插件存储暂时不可用，请稍后重试。",
      "error.empty_name": "请填写分类名称。",
      "error.empty_description": "请填写分类说明。",
      "error.name_too_long": "分类名称不能超过 120 个字符。",
      "error.description_too_long": "分类说明不能超过 2000 个字符。",
      "error.invalid_name": "分类名称包含文件夹不允许的字符、以点结尾，或使用了 Windows / 工作区保留名称。",
      "error.duplicate_name": "已有同名分类，请换一个名称。",
      "error.not_found": "分类不存在，可能已被删除。",
      "error.invalid_input": "提交的内容格式不正确，请检查后重试。",
      "error.bad_json": "请求内容格式不正确，请重试。",
    };

    const EN = {
      "tab.categories": "Categories",
      "tab.archive": "Projects",
      "tab.audit": "Index check",
      "tab.rules": "Rules",
      "archive.stats": "{{groups}} categories · {{count}} projects",
      "archive.filteredStats": "Showing {{count}} of {{total}} projects",
      "archive.retry": "Check again",
      "archive.report": "Copy report",
      "archive.full": "Full report",
      "archive.manual": "Clipboard unavailable. Select and copy the text manually.",
      "archive.copied": "Copied",
      "archive.select": "Select a workspace above.",
      "archive.loading": "Checking folders…",
      "archive.empty": "No backup folder or index found.",
      "archive.none": "No categories to show.",
      "archive.missing": "The backup index file is missing. Projects are shown as unlisted.",
      "archive.root": "No backup folder. Showing categories from the workspace index.",
      "archive.search": "Search categories or projects",
      "archive.sort": "Sort by",
      "archive.sort.modified": "Modified time",
      "archive.sort.name": "Name",
      "archive.sort.status": "Unlisted first",
      "archive.valid": "{{count}} valid index paths",
      "archive.expand": "Expand all",
      "archive.collapse": "Collapse all",
      "archive.time": "Folder modified",
      "archive.listed": "Indexed",
      "archive.unlisted": "Unlisted",
      "archive.unlistedOnly": "Unlisted only",
      "archive.noMatches": "No matching projects.",
      "archive.filesLoading": "Loading project files…",
      "archive.copy": "Copy path",
      "archive.files": "Files",
      "archive.hideFiles": "Hide files",
      "archive.filesEmpty": "No direct entries (or symlinks only).",
      "archive.filesTruncated": "Showing first {{shown}} of {{total}} entries.",
      "archive.dir": "Folder",
      "archive.more": "Show more",
      "audit.invalidLinkPaths": "Broken links",
      "audit.unlistedProjects": "Unlisted projects",
      "audit.categoryLooseFiles": "Loose files",
      "audit.manualReview": "Manual review",
      "audit.skippedLinks": "Skipped links",
      "audit.inPlace": "Root items",
      "audit.copyIndexMd": "Copy index Markdown",
      "audit.copyFixPrompt": "Copy fix prompt",
      "hint.invalidLinkPaths": "Check the target and correct its relative path.",
      "hint.unlistedProjects": "Add confirmed projects to the index.",
      "hint.categoryLooseFiles": "Group files by project and keep category notes in place.",
      "hint.manualReview": "Check absolute and parent paths manually.",
      "hint.skippedLinks": "Review skipped symlinks and junctions.",
      "hint.inPlace": "Check root entries before moving project dependencies.",
      "rules.dirty": "Save or discard edits under Categories first.",
      "rules.settings": "Archive folder and index file",
      "rules.settingsHint": "Controls the folder and Markdown index file name used for new archives and read-only checks. Leave blank for defaults.",
      "rules.settingsInherited": "Inheriting shared settings. Saving creates workspace-specific settings.",
      "rules.settingsSaved": "Archive settings saved",
      "rules.backupDir": "Archive folder name",
      "rules.indexFile": "Index file name",
      "rules.saveSettings": "Save settings",
      "rules.resetSettings": "Inherit shared settings",
      "rules.resetDefaults": "Reset to defaults",
      "rules.fallback": "Fallback category",
      "rules.inherit": "Using shared rules. Create or copy workspace categories to set a local fallback.",
      "rules.explain": "Used when nothing fits. Renaming follows the category. Deletion restores the built-in default or 其他.",
      "rules.other": "其他 (default)",
      "rules.choose": "Set fallback",
      "rules.transfer": "Import and export",
      "rules.export": "Export JSON",
      "rules.scope": "Only the selected scope is affected. Export a backup before replacing rules. Import trusted files only. Descriptions are given to the AI.",
      "rules.mode": "Import mode",
      "rules.skip": "Skip duplicates, keep fallback",
      "rules.merge": "Merge and update duplicates",
      "rules.replace": "Replace all rules",
      "rules.preview": "Preview",
      "rules.added": "Added",
      "rules.changed": "Updated",
      "rules.removed": "Removed",
      "rules.skipped": "Skipped",
      "rules.next": "Fallback after import · {{name}}",
      "rules.apply": "Import",
      "rules.confirm": "Save these rules?",
      "rules.local": "Current workspace",
      "rules.warning": "Update {{scope}} and remove {{count}} old rules. Archived files stay in place.",
      "rules.saved": "Rules saved",
      "rules.unavailable": "Saved. Shared rules unavailable. Please refresh.",
      "error.bad_rules": "Check the JSON format, fallback and size limits.",
      "error.rules_changed": "Rules changed. Refresh and preview again.",
      "error.linked_path": "Stopped because the path is linked or the index is not a regular file.",
      "error.archive_error": "Cannot read the archive. Check permissions.",
      "error.project_unavailable": "The project or archive location changed. Check the folders again.",
      "error.bad_backup_dir": "Invalid folder name: avoid reserved names, trailing dots, or forbidden characters.",
      "error.bad_index_file": "Invalid index file: must end with .md, avoid forbidden characters, and differ from folder name.",
      "nav.title": "Work Artifact Archive",
      "page.title": "Category Workbench",
      "workspace.label": "Workspace",
      "workspace.shared": "Shared categories",
      "workspace.refresh": "Refresh list",
      "workspace.default": "Workspaces without their own categories use these rules. Changes never move archived files.",
      "workspace.inherit": "Using shared categories. Save the first category here to use only this workspace’s rules.",
      "workspace.active": "These rules apply only to this workspace. Changes never affect other workspaces or archived files.",
      "workspace.empty": "No workspace categories yet. The AI will reuse shared categories and existing workspace folders; select New category to add rules here.",
      "workspace.defaultHint": "Only the default category “其他” is present, or no custom rules are set. The AI first inspects existing first-level workspace folders read-only and reuses a clear structure; otherwise it groups work by content and saves those categories as formal rules for next time, using “其他” only when nothing fits.",
      "workspace.last": "Deleting “{{name}}” will restore shared categories for this workspace. Archived files are unaffected.",
      "workspace.copyShared": "Copy shared categories ({{count}})",
      "workspace.copying": "Copying…",
      "error.workspace_unavailable": "This workspace is unavailable. Refresh the list and select a workspace again.",
      "error.workspace_not_empty": "This workspace already has its own categories.",
      "error.shared_empty": "Shared categories are empty.",
      "list.heading": "Categories",
      "list.new": "New category",
      "list.search": "Search names or descriptions",
      "list.noMatches": "No matching categories",
      "list.emptyNote": "No saved category rules yet. On the first archive, the AI inspects the workspace read-only, groups work by content, and saves the chosen categories as formal rules on the workbench.",
      "auto.heading": "Workspace categories",
      "auto.hint": "Read-only categories discovered from the workspace directory index. The AI uses them as existing structure; save one as a rule to reuse it.",
      "auto.saved": "Saved as rule",
      "auto.saveRule": "Save as rule",
      "auto.description": "Workspace deliverables archived under the existing “{{name}}” folder.",
      "detail.placeholderTitle": "Select a category, or create a new one",
      "detail.placeholderBody": "A category name becomes the first-level folder for a new task's backup. Its description tells the assistant what belongs there. Without saved rules, the AI groups work by content and saves the chosen categories as formal rules.",
      "form.editTitle": "Edit category",
      "form.createTitle": "New category",
      "form.editSubtitle": "Changes take effect for future tasks only.",
      "form.createSubtitle": "Give this category a name and description. It will be available for future task backups.",
      "form.nameLabel": "Category name",
      "form.namePlaceholder": "For example: Project references",
      "form.nameHint": "Used as the level-1 folder name under the archive directory; 其他 is the default category and can be renamed, edited, or deleted.",
      "form.descriptionLabel": "Description",
      "form.descriptionPlaceholder": "Describe which deliverables, projects, and materials belong in this category.",
      "form.descriptionHint": "The assistant uses this description to choose where new work belongs.",
      "form.save": "Save",
      "form.saving": "Saving…",
      "form.revert": "Revert changes",
      "form.cancel": "Cancel",
      "form.delete": "Delete",
      "form.deleting": "Deleting…",
      "form.unsaved": "Unsaved changes",
      "form.savedState": "Saved",
      "modal.unsaved.title": "Discard unsaved changes?",
      "modal.unsaved.body": "You have unsaved changes. Continuing will discard them.",
      "modal.revert.body": "You have unsaved changes. Reverting will discard them.",
      "modal.unsaved.confirm": "Discard changes",
      "modal.unsaved.cancel": "Keep editing",
      "modal.delete.title": "Delete this category?",
      "modal.delete.body": "Deleting \"{{name}}\" only affects future tasks. Already archived files will not be moved, renamed, or deleted.",
      "modal.delete.confirm": "Delete category",
      "modal.delete.cancel": "Cancel",
      "loading": "Loading categories…",
      "loadError.title": "Could not load categories",
      "loadError.retry": "Retry",
      "loadError.backToShared": "Back to shared categories",
      "toast.saved": "Saved",
      "toast.created": "Category created",
      "toast.deleted": "Category deleted",
      "toast.copiedShared": "Copied from shared categories",
      "common.working": "Working…",
      "error.network": "Could not reach the plugin backend. Confirm the plugin is enabled and try again.",
      "error.version_mismatch": "The workbench and plugin service versions differ. Quit DeepSeek Harness from the Application menu and reopen it. If this persists, check that both versions match.",
      "workspace.edit": "Editing",
      "workspace.affected": "Shared changes affect {{count}} workspaces",
      "workspace.none": "No current workspaces inherit these rules. New workspaces will use them by default.",
      "workspace.only": "Only rules for “{{name}}” will change",
      "workspace.gone": "Last workspace unavailable",
      "rules.addTitle": "Add categories?",
      "rules.mergeTitle": "Update rules?",
      "rules.removeTitle": "Remove and update rules?",
      "rules.changeInfo": "{{scope}} · Add {{added}}, update {{changed}}, skip {{skipped}}. {{fallback}}",
      "rules.removeInfo": "This removes {{count}} old rules. Archived files stay in place.",
      "error.bad_response": "The plugin returned a response that could not be read.",
      "error.generic": "Something went wrong. Please try again.",
      "error.internal_error": "Something went wrong. Please try again.",
      "error.storage_unavailable": "Plugin storage is temporarily unavailable. Please try again.",
      "error.empty_name": "Enter a category name.",
      "error.empty_description": "Enter a description.",
      "error.name_too_long": "The category name cannot exceed 120 characters.",
      "error.description_too_long": "The description cannot exceed 2000 characters.",
      "error.invalid_name": "The name contains characters not allowed in folders, ends with a dot, or uses a reserved Windows or workspace name.",
      "error.duplicate_name": "A category with this name already exists. Choose another name.",
      "error.not_found": "This category no longer exists. It may have been deleted.",
      "error.invalid_input": "The submitted content is not valid. Check it and try again.",
      "error.bad_json": "The request could not be read. Please try again.",
    };

    class ApiError extends Error {
      constructor(code, message, field) {
        super(message || "");
        this.name = "ApiError";
        this.code = code || "generic";
        this.field = field;
      }
    }

    function translate(t, key, vars) {
      let text = t(key);
      if (typeof text !== "string" || text === key) text = "";
      if (vars) {
        for (const [name, value] of Object.entries(vars)) {
          text = text.split("{{" + name + "}}").join(String(value));
        }
      }
      return text;
    }

    function errorText(t, error) {
      const code = error && typeof error.code === "string" ? error.code : "generic";
      const known = translate(t, "error." + code);
      if (known) return known;
      if (error && typeof error.message === "string" && error.message !== "") return error.message;
      return translate(t, "error.generic");
    }

    function isCategory(value) {
      return value && typeof value.id === "string" && value.id.length > 0
        && typeof value.name === "string" && typeof value.description === "string";
    }

    function formatBytes(size) {
      if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return "";
      if (size < 1024) return size + " B";
      if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KB";
      if (size < 1024 * 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + " MB";
      return (size / (1024 * 1024 * 1024)).toFixed(2) + " GB";
    }

    function formatMarkdownHref(rawPath) {
      const normalized = String(rawPath || "").replace(/\\/g, "/").replace(/^\/+/, "");
      const href = normalized.endsWith("/") ? normalized : normalized + "/";
      return /[\s()]/.test(href) ? "<" + href + ">" : href;
    }

    function buildUnlistedIndexMarkdown(paths) {
      const grouped = new Map();
      for (const raw of paths) {
        const parts = String(raw || "").split(/[\\/]+/).filter(Boolean);
        if (!parts.length) continue;
        const category = parts.length >= 2 ? parts[0] : ".";
        const name = parts[parts.length - 1];
        if (!grouped.has(category)) grouped.set(category, []);
        grouped.get(category).push({ name, href: formatMarkdownHref(parts.join("/")) });
      }
      const lines = [];
      for (const [category, items] of grouped) {
        if (category !== ".") {
          lines.push("## [" + category + "](" + formatMarkdownHref(category) + ")");
        }
        for (const item of items) {
          lines.push("- [" + item.name + "](" + item.href + ")");
        }
        lines.push("");
      }
      return lines.join("\n").trim();
    }

    function buildAuditFixPrompt(audit, missing, indexFile) {
      const lines = [
        "请基于以下只读目录体检结果，协助我核对并修复归档目录索引（" + (indexFile || DEFAULT_INDEX_NAME) + "）：",
        "目标目录：" + audit.root,
      ];
      if (missing) lines.push("注意：归档目录缺少索引文件，请先确认是否需要创建。");
      const sections = [
        ["失效链接", audit.invalidLinkPaths],
        ["未列项目", audit.unlistedProjects],
        ["分类散件", audit.categoryLooseFiles],
        ["需人工核对", audit.manualReview],
        ["跳过的链接", audit.skippedLinks],
      ];
      for (const [label, list] of sections) {
        const unique = [...new Set(list || [])];
        if (!unique.length) continue;
        lines.push("", label + "（" + unique.length + "）：");
        for (const item of unique.slice(0, 50)) lines.push("- " + item);
        if (unique.length > 50) lines.push("- …（共 " + unique.length + " 项）");
      }
      lines.push(
        "",
        "要求：先调用 work_artifact_audit 复核；如需移动旧文件，请先调用只读工具 work_artifact_plan_reorg 生成干跑计划与 SHA-256 哈希供我确认，不要直接删除或覆盖文件。",
      );
      return lines.join("\n");
    }

    async function apiPost(route, body, signal) {
      let response;
      try {
        response = await fetch(API_BASE + "/" + route, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...body, clientVersion: CLIENT_VERSION }),
          signal,
        });
      } catch (error) {
        throw new ApiError("network", error && error.message ? error.message : "");
      }
      let payload;
      try {
        payload = await response.json();
      } catch {
        const missingRoute = response.status === 404 || response.status === 405;
        throw new ApiError(missingRoute ? "version_mismatch" : "bad_response", "");
      }
      if (!payload || typeof payload !== "object") {
        throw new ApiError("bad_response", "");
      }
      if ((payload.ok === true || payload.pluginVersion !== undefined) && payload.pluginVersion !== CLIENT_VERSION) {
        throw new ApiError("version_mismatch");
      }
      if (payload.ok !== true) {
        const info = payload.error && typeof payload.error === "object" ? payload.error : {};
        throw new ApiError(info.code || "generic", info.message || "", info.field);
      }
      if (route === "archive") {
        if (!("archive" in payload)) throw new ApiError("version_mismatch");
        return payload;
      }
      if (typeof payload.revision !== "string" || !("fallbackId" in payload)) {
        throw new ApiError("version_mismatch");
      }
      if (!Array.isArray(payload.categories) || !payload.categories.every(isCategory)) {
        throw new ApiError("bad_response", "");
      }
      if ((route === "create" || route === "update") && !isCategory(payload.category)) {
        throw new ApiError("bad_response", "");
      }
      return payload;
    }

    function iconProps(size, extra) {
      return {
        width: size,
        height: size,
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.8,
        strokeLinecap: "round",
        strokeLinejoin: "round",
        "aria-hidden": true,
        focusable: false,
        ...extra,
      };
    }

    function WorkbenchIcon(props) {
      const size = props && typeof props.size === "number" ? props.size : 18;
      return h(
        "svg",
        iconProps(size),
        h("path", { d: "M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" }),
        h("path", { d: "M7.5 11.8h9" }),
        h("path", { d: "M7.5 15.3h5.5" }),
      );
    }

    function PlusIcon(props) {
      const size = props && typeof props.size === "number" ? props.size : 16;
      return h("svg", iconProps(size), h("path", { d: "M12 5v14" }), h("path", { d: "M5 12h14" }));
    }

    function EditIcon({ size }) {
      return h("svg", iconProps(size),
        h("path", { d: "M14 5l5 5M4 15l12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1z" }));
    }

    function TrashIcon(props) {
      const size = props && typeof props.size === "number" ? props.size : 16;
      return h(
        "svg",
        iconProps(size),
        h("path", { d: "M4 7h16" }),
        h("path", { d: "M9.5 7V4.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7" }),
        h("path", { d: "M6.3 7l.8 11.2a1.8 1.8 0 0 0 1.8 1.6h6.2a1.8 1.8 0 0 0 1.8-1.6L17.7 7" }),
        h("path", { d: "M10 11v5.5" }),
        h("path", { d: "M14 11v5.5" }),
      );
    }

    function CheckIcon(props) {
      const size = props && typeof props.size === "number" ? props.size : 16;
      return h("svg", iconProps(size), h("path", { d: "M5 12.5l4.2 4.2L19 7" }));
    }

    function DialogAlertIcon(props) {
      const size = props && typeof props.size === "number" ? props.size : 20;
      return h(
        "svg",
        iconProps(size),
        h("path", { d: "M12 4.5l8.2 14.2H3.8z" }),
        h("path", { d: "M12 9.5v4.2" }),
        h("path", { d: "M12 16.7h.01" }),
      );
    }

    function useWorkbenchStyles() {
      useEffect(() => {
        if (typeof document === "undefined" || !document.head) return undefined;
        styleMountCount += 1;
        let styleEl = document.getElementById(STYLE_ID);
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.id = STYLE_ID;
          styleEl.textContent = CSS;
          document.head.appendChild(styleEl);
        }
        return () => {
          styleMountCount = Math.max(0, styleMountCount - 1);
          if (styleMountCount === 0) {
            const existing = document.getElementById(STYLE_ID);
            if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
          }
        };
      }, []);
    }

    function ConfirmDialog(props) {
      const { t, title, body, confirmLabel, cancelLabel, tone, busy, onConfirm, onCancel } = props;
      const cancelRef = useRef(null);
      useEffect(() => {
        const previousFocus = typeof document !== "undefined" ? document.activeElement : null;
        if (cancelRef.current && typeof cancelRef.current.focus === "function") cancelRef.current.focus();
        return () => {
          if (previousFocus && typeof previousFocus.focus === "function"
              && typeof document !== "undefined" && document.contains(previousFocus)) {
            previousFocus.focus();
          }
        };
      }, []);
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        };
        document.addEventListener("keydown", onKeyDown, true);
        return () => document.removeEventListener("keydown", onKeyDown, true);
      }, [busy, onCancel]);
      const symbol = { danger: TrashIcon, add: PlusIcon, update: EditIcon }[tone] || DialogAlertIcon;
      const confirmClass = tone === "danger" ? "wa-btn wa-btn-danger-solid" : "wa-btn wa-btn-primary";
      return ReactDOM.createPortal(
        h(
          "div",
          {
            className: "wa-modal-overlay",
            onMouseDown(event) {
              if (event.target === event.currentTarget && !busy) onCancel();
            },
          },
          h(
            "div",
            { className: "wa-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "wa-modal-title", "aria-describedby": "wa-modal-body" },
            h("div", { className: "wa-modal-icon" + (tone === "danger" ? " is-danger" : "") }, h(symbol, { size: 20 })),
            h("h2", { className: "wa-modal-title", id: "wa-modal-title" }, title),
            h("p", { className: "wa-modal-body", id: "wa-modal-body" }, body),
            h(
              "div",
              { className: "wa-modal-actions" },
              h("button", { ref: cancelRef, type: "button", className: "wa-btn wa-btn-secondary", onClick: onCancel, disabled: busy }, cancelLabel),
              h("button", { type: "button", className: confirmClass, onClick: onConfirm, disabled: busy }, busy ? translate(t, "common.working") : confirmLabel),
            ),
          ),
        ),
        document.body,
      );
    }

    function CategoryCard(props) {
      const { category, selected, disabled, onSelect, badge } = props;
      return h(
        "button",
        {
          type: "button",
          className: "wa-category-card" + (selected ? " is-selected" : ""),
          onClick: onSelect,
          disabled,
          "aria-current": selected ? "true" : undefined,
          title: category.name,
        },
        h("span", { className: "wa-category-name" }, category.name,
          badge ? h("small", { className: "wa-good" }, badge) : null),
        h("span", { className: "wa-category-desc" }, category.description.replace(/\s+/g, " ").trim()),
      );
    }

    function normalizeCategoryName(value) {
      return String(value || "").trim().normalize("NFC").toLowerCase();
    }

    function action(label, onClick, disabled = false, primary = false) {
      return h("button", {
        type: "button",
        onClick,
        disabled,
        className: "wa-btn wa-btn-compact " + (primary ? "wa-btn-primary" : "wa-btn-secondary"),
      }, label);
    }

    /** Shared read-only archive scan across ArchivePanel and AuditPanel. */
    function useArchiveScan(workspaceId, reloadKey, active, t) {
      const [result, setResult] = useState(null);
      const [attempt, setAttempt] = useState(0);
      const scanKey = workspaceId + ":" + reloadKey + ":" + attempt;
      const loadedKeyRef = useRef("");

      useEffect(() => {
        if (!active || !workspaceId) return undefined;
        if (loadedKeyRef.current === scanKey) return undefined;
        const controller = new AbortController();
        setResult(null);
        apiPost("archive", { workspaceId, view: "summary" }, controller.signal).then((payload) => {
          if (controller.signal.aborted) return;
          const data = payload.archive;
          if (data !== null && (!data?.audit || !Array.isArray(data.groups))) throw new ApiError("bad_response");
          loadedKeyRef.current = scanKey;
          setResult({ key: scanKey, data, files: new Map() });
        }).catch((error) => {
          if (!controller.signal.aborted) {
            loadedKeyRef.current = scanKey;
            setResult({ key: scanKey, error: errorText(t, error) });
          }
        });
        return () => controller.abort();
      }, [active, workspaceId, scanKey]);

      const refresh = () => {
        loadedKeyRef.current = "";
        setAttempt((value) => value + 1);
      };
      return {
        result: result && result.key === scanKey ? result : null,
        refresh,
      };
    }

    function ProjectFiles({ t, workspaceId, result, category, item, refresh }) {
      const [detail, setDetail] = useState(() => result.files.get(item.path));
      const [error, setError] = useState(null);
      const [attempt, setAttempt] = useState(0);
      const label = (key, vars) => translate(t, key, vars);

      useEffect(() => {
        if (result.files.has(item.path)) return;
        const controller = new AbortController();
        apiPost("archive", {
          workspaceId, view: "project", root: result.data.audit.root, category, project: item.name,
        }, controller.signal).then(({ archive }) => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(archive?.files) || !Number.isInteger(archive.totalEntries)) {
            throw new ApiError("bad_response");
          }
          result.files.set(item.path, archive);
          setDetail(archive);
        }).catch((err) => {
          if (!controller.signal.aborted) setError(err);
        });
        return () => controller.abort();
      }, [workspaceId, result, category, item, attempt]);

      if (error) {
        const retry = () => { setError(null); setAttempt((n) => n + 1); };
        return h("div", { className: "wa-project-files wa-flex", role: "alert" },
          errorText(t, error), action(label("archive.retry"), error.code === "project_unavailable" ? refresh : retry));
      }
      if (!detail) return h("div", { className: "wa-project-files", role: "status" }, label("archive.filesLoading"));
      const { files, totalEntries } = detail;
      return h("div", { className: "wa-project-files" },
        files.length === 0
          ? h("div", { className: "wa-path" }, label("archive.filesEmpty"))
          : files.map((entry) => h("div", { key: entry.name, className: "wa-file-row" },
              h("span", { className: "wa-file-name" }, (entry.kind === "dir" ? "📁 " : "📄 ") + entry.name),
              h("span", { className: "wa-path" }, entry.kind === "dir" ? label("archive.dir") : formatBytes(entry.size)))),
        totalEntries > files.length
          ? h("div", { className: "wa-path" }, label("archive.filesTruncated", { shown: files.length, total: totalEntries }))
          : null);
    }

    function ArchivePanel({ t, workspaceId, scan }) {
      const [query, setQuery] = useState("");
      const [unlistedOnly, setUnlistedOnly] = useState(false);
      const [sortBy, setSortBy] = useState("modified");
      const [notice, setNotice] = useState("");
      const [expanded, setExpanded] = useState(new Set());
      const [openProjects, setOpenProjects] = useState(new Set());
      const [limits, setLimits] = useState({});
      const label = (key, vars) => translate(t, key, vars);

      useEffect(() => {
        setNotice("");
        setExpanded(new Set());
        setOpenProjects(new Set());
        setLimits({});
      }, [workspaceId]);

      async function copy(value) {
        try {
          await navigator.clipboard.writeText(value);
          setNotice(label("archive.copied"));
        } catch {
          setNotice(label("archive.manual"));
        }
      }

      const groups = scan.result?.data?.groups;
      const term = normalizeCategoryName(query);
      const filtered = !!term || unlistedOnly;
      const sorted = useMemo(() => {
        const byTime = (a, b) => (b.modified || 0) - (a.modified || 0);
        const byStatus = (a, b) => Number(a.listed) - Number(b.listed) || byTime(a, b);
        const byName = (a, b) => normalizeCategoryName(a.name).localeCompare(normalizeCategoryName(b.name));
        const compare = sortBy === "name" ? byName : sortBy === "status" ? byStatus : byTime;
        return (groups || []).map(({ name, projects }) => ({
          name, projects: [...projects].sort(compare),
        }));
      }, [groups, sortBy]);

      const rows = useMemo(() => {
        if (!term && !unlistedOnly) return sorted;
        const matches = [];
        for (const group of sorted) {
          const matchGroup = !term || normalizeCategoryName(group.name).includes(term);
          const projects = group.projects.filter((item) =>
            (!unlistedOnly || !item.listed) && (matchGroup || normalizeCategoryName(item.name).includes(term)));
          if (projects.length || (matchGroup && !unlistedOnly)) matches.push({ name: group.name, projects });
        }
        return matches;
      }, [sorted, term, unlistedOnly]);

      const state = (text, retry) => h("div", { className: "wa-state-full", role: "status" },
        text, retry ? action(label("archive.retry"), scan.refresh) : null);
      if (!workspaceId) return state(label("archive.select"));
      if (!scan.result) return state(label("archive.loading"));
      if (scan.result.error) return state(scan.result.error, true);
      if (!scan.result.data) return state(label("archive.empty"), true);

      const { audit, missing, backup } = scan.result.data;
      const projectCount = (list) => list.reduce((sum, group) => sum + group.projects.length, 0);
      const count = projectCount(groups);
      const stats = filtered
        ? label("archive.filteredStats", { count: projectCount(rows), total: count })
        : label("archive.stats", { count, groups: groups.length });

      return h("section", { className: "wa-scroll" },
        h("div", { className: "wa-flex" },
          h("div", { className: "wa-grow" },
            h("strong", null, stats),
            h("div", { className: "wa-path" }, audit.root)),
          action(label("archive.retry"), scan.refresh, false, true)),
        h("div", { role: "status", className: "wa-path" }, notice),
        missing || !backup ? h("p", { className: "wa-default-hint" }, label(missing ? "archive.missing" : "archive.root")) : null,
        h("div", { className: "wa-flex wa-filter" },
          h("input", {
            className: "wa-input wa-grow", type: "search", value: query,
            placeholder: label("archive.search"), "aria-label": label("archive.search"),
            onChange: (event) => { setQuery(event.target.value); setLimits({}); setExpanded(new Set()); },
          }),
          h("select", {
            className: "wa-input", value: sortBy, "aria-label": label("archive.sort"),
            onChange: (event) => setSortBy(event.target.value),
          },
            ["modified", "name", "status"].map((key) => h("option", { key, value: key }, label("archive.sort." + key)))),
          h("label", { className: "wa-flex wa-unlisted-only" },
            h("input", {
              type: "checkbox", checked: unlistedOnly,
              onChange: (event) => { setUnlistedOnly(event.target.checked); setLimits({}); setExpanded(new Set()); },
            }), label("archive.unlistedOnly")),
          action(label("archive.expand"), () => setExpanded(new Set(filtered ? [] : rows.map((group) => group.name)))),
          action(label("archive.collapse"), () => setExpanded(new Set(filtered ? rows.map((group) => group.name) : [])))),
        !rows.length ? h("p", null, label(filtered ? "archive.noMatches" : "archive.none")) : null,
        rows.map(({ name, projects }) => {
          const open = filtered ? !expanded.has(name) : expanded.has(name);
          const groupLimit = Object.hasOwn(limits, name) ? limits[name] : 100;
          return h("div", { key: name, className: "wa-group" },
            h("button", {
              type: "button", className: "wa-tree", "aria-expanded": open,
              onClick: () => {
                const next = new Set(expanded);
                if (next.has(name)) next.delete(name); else next.add(name);
                setExpanded(next);
              },
            }, open ? "▾ " : "▸ ", name, h("span", { className: "wa-count" }, projects.length)),
            open ? projects.slice(0, groupLimit).map((item) => {
              const filesOpen = openProjects.has(item.path);
              return h("div", { key: item.path, className: "wa-project-wrap" },
                h("div", { className: "wa-flex wa-project" },
                  h("div", { className: "wa-grow" },
                    h("strong", null, item.name),
                    h("div", { className: "wa-path" }, item.path),
                    h("div", { className: "wa-path" }, label("archive.time") + " " + new Date(item.modified).toLocaleString())),
                  h("span", { className: item.listed ? "wa-good" : "wa-review" },
                    label(item.listed ? "archive.listed" : "archive.unlisted")),
                  action(label(filesOpen ? "archive.hideFiles" : "archive.files"), () => {
                    const next = new Set(openProjects);
                    if (next.has(item.path)) next.delete(item.path); else next.add(item.path);
                    setOpenProjects(next);
                  }),
                  action(label("archive.copy"), () => copy(item.path))),
                filesOpen ? h(ProjectFiles, {
                  key: scan.result.key, t, workspaceId, result: scan.result, category: name, item, refresh: scan.refresh,
                }) : null);
            }) : null,
            open && projects.length > groupLimit
              ? action(label("archive.more"), () => setLimits((prev) => ({ ...prev, [name]: groupLimit + 100 })))
              : null);
        }));
    }

    function AuditPanel({ t, workspaceId, scan }) {
      const [notice, setNotice] = useState("");
      const label = (key, vars) => translate(t, key, vars);

      async function copy(value) {
        try {
          await navigator.clipboard.writeText(value);
          setNotice(label("archive.copied"));
        } catch {
          setNotice(label("archive.manual"));
        }
      }

      const state = (text, retry) => h("div", { className: "wa-state-full", role: "status" },
        text, retry ? action(label("archive.retry"), scan.refresh) : null);
      if (!workspaceId) return state(label("archive.select"));
      if (!scan.result) return state(label("archive.loading"));
      if (scan.result.error) return state(scan.result.error, true);
      if (!scan.result.data) return state(label("archive.empty"), true);

      const { groups, audit, missing, backup, settings } = scan.result.data;
      const count = groups.reduce((sum, group) => sum + group.projects.length, 0);
      const issues = ["invalidLinkPaths", "unlistedProjects", "categoryLooseFiles", "manualReview", "skippedLinks", "inPlace"];
      const hasAnyIssue = issues.some((field) => field !== "inPlace" && Array.isArray(audit[field]) && audit[field].length > 0);
      const unlistedUnique = [...new Set(audit.unlistedProjects || [])];

      return h("section", { className: "wa-scroll" },
        h("div", { className: "wa-flex" },
          h("div", { className: "wa-grow" },
            h("strong", null, label("archive.stats", { count, groups: groups.length })),
            h("div", { className: "wa-path" }, audit.root)),
          unlistedUnique.length > 0 ? action(label("audit.copyIndexMd"), () =>
            copy(buildUnlistedIndexMarkdown(unlistedUnique))) : null,
          hasAnyIssue || missing ? action(label("audit.copyFixPrompt"), () =>
            copy(buildAuditFixPrompt(audit, missing, settings?.indexFile))) : null,
          action(label("archive.report"), () =>
            copy([audit.root, missing ? label("archive.missing") : "", audit.report].filter(Boolean).join("\n"))),
          action(label("archive.retry"), scan.refresh, false, true)),
        h("div", { role: "status", className: "wa-path" }, notice),
        missing || !backup ? h("p", { className: "wa-default-hint" }, label(missing ? "archive.missing" : "archive.root")) : null,
        h("p", { className: "wa-summary" }, label("archive.valid", { count: audit.validPaths })),
        issues.map((field) => {
          const items = [...new Set(audit[field])];
          return h("details", { key: field, className: "wa-group" },
            h("summary", null, label("audit." + field), h("span", { className: "wa-count" }, items.length)),
            h("p", { className: "wa-path" }, label("hint." + field)),
            items.map((path) => h("div", { key: path, className: "wa-finding" }, path)));
        }),
        h("details", { className: "wa-group" },
          h("summary", null, label("archive.full")),
          h("pre", { className: "wa-report" }, audit.report)));
    }

    function RulesPanel({ t, workspaceId, scopeName, categories, revision, fallbackId, archiveSettings, onResult, onSettingsSaved, setBusy, busy, dirty }) {
      const [mode, setMode] = useState("skip");
      const [file, setFile] = useState(null);
      const [preview, setPreview] = useState(null);
      const [error, setError] = useState("");
      const [settingsError, setSettingsError] = useState("");
      const [confirm, setConfirm] = useState(false);
      const [selected, setSelected] = useState(fallbackId ?? "");
      const [backupDir, setBackupDir] = useState(archiveSettings?.backupDir ?? DEFAULT_BACKUP_DIR);
      const [indexFile, setIndexFile] = useState(archiveSettings?.indexFile ?? DEFAULT_INDEX_NAME);
      const input = useRef(null);
      const label = (key, vars) => translate(t, key, vars);
      const fallback = categories.find((item) => item.id === fallbackId)?.name;
      const locked = busy || dirty;

      useEffect(() => {
        setBackupDir(archiveSettings?.backupDir ?? DEFAULT_BACKUP_DIR);
        setIndexFile(archiveSettings?.indexFile ?? DEFAULT_INDEX_NAME);
      }, [archiveSettings?.backupDir, archiveSettings?.indexFile, workspaceId]);

      function download() {
        const value = {
          version: 1,
          categories: categories.map(({ name, description }) => ({ name, description })),
          fallbackCategory: fallback ?? null,
        };
        const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
        const link = document.createElement("a");
        link.download = "archive-rules-" + (workspaceId ? "workspace" : "shared") + ".json";
        link.href = url;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }

      async function saveSettings(reset = false) {
        if (locked) return;
        setBusy("settings");
        setSettingsError("");
        try {
          const body = {
            workspaceId,
            revision,
            action: "settings",
            ...(reset ? { reset: true } : { settings: { backupDir, indexFile } }),
          };
          const result = await apiPost("rules", body);
          if (result.archiveSettings) {
            setBackupDir(result.archiveSettings.backupDir);
            setIndexFile(result.archiveSettings.indexFile);
            onSettingsSaved(result);
          }
        } catch (err) {
          setSettingsError(errorText(t, err));
        } finally {
          setBusy("");
        }
      }

      async function run(type) {
        if (locked) return;
        setBusy(type);
        setError("");
        try {
          let body = { workspaceId, revision, action: type };
          if (type === "fallback") body.id = selected;
          else {
            body.mode = mode;
            if (type === "preview") {
              setPreview(null);
              if (!file || file.size > 16777216) throw new ApiError("bad_rules");
              try { body.file = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); }
              catch { throw new ApiError("bad_rules"); }
            } else body.file = preview.file;
          }
          const result = await apiPost("rules", body);
          if (type === "preview") {
            if (!result.changes || !["added", "changed", "removed", "skipped"].every((key) => Array.isArray(result.changes[key]))) {
              throw new ApiError("bad_response");
            }
            setPreview({ ...result, file: body.file });
          } else {
            setPreview(null);
            if (input.current) input.current.value = "";
            setFile(null);
            setSelected(result.fallbackId ?? "");
            onResult(result);
          }
        } catch (err) {
          setError(errorText(t, err));
        } finally {
          setConfirm(false);
          setBusy("");
        }
      }

      const settingsDirty = backupDir !== (archiveSettings?.backupDir ?? DEFAULT_BACKUP_DIR)
        || indexFile !== (archiveSettings?.indexFile ?? DEFAULT_INDEX_NAME);
      const changes = preview?.changes;
      const removes = changes?.removed.length ?? 0;
      const updates = changes?.changed.length ?? 0;
      const nextFallback = preview && label("rules.next", {
        name: workspaceId && mode === "replace" && !preview.file.categories.length
          ? label("workspace.shared") : preview.nextFallback,
      });
      const modifies = updates || !changes?.added.length || (fallback && fallback !== preview?.nextFallback);
      const tone = removes ? "danger" : modifies ? "update" : "add";
      const title = { danger: "rules.removeTitle", update: "rules.mergeTitle", add: "rules.addTitle" }[tone];

      return h("section", { className: "wa-rules" },
        h("div", { className: "wa-scroll wa-rule-fields" },
          dirty ? h("p", { role: "alert" }, label("rules.dirty")) : null,
          h("h2", null, label("rules.settings")),
          h("p", { className: "wa-path" }, label("rules.settingsHint")),
          workspaceId && archiveSettings?.inherited
            ? h("p", { className: "wa-default-hint" }, label("rules.settingsInherited"))
            : null,
          h("div", { className: "wa-settings-grid" },
            h("div", { className: "wa-field" },
              h("label", { className: "wa-label", htmlFor: "wa-backup-dir" }, label("rules.backupDir")),
              h("input", {
                id: "wa-backup-dir", className: "wa-input", type: "text", maxLength: NAME_MAX,
                value: backupDir, disabled: locked, placeholder: DEFAULT_BACKUP_DIR,
                onChange: (event) => { setBackupDir(event.target.value); setSettingsError(""); },
              })),
            h("div", { className: "wa-field" },
              h("label", { className: "wa-label", htmlFor: "wa-index-file" }, label("rules.indexFile")),
              h("input", {
                id: "wa-index-file", className: "wa-input", type: "text", maxLength: NAME_MAX,
                value: indexFile, disabled: locked, placeholder: DEFAULT_INDEX_NAME,
                onChange: (event) => { setIndexFile(event.target.value); setSettingsError(""); },
              }))),
          settingsError ? h("p", { role: "alert", className: "wa-review" }, settingsError) : null,
          h("div", { className: "wa-flex", style: { marginTop: "10px" } },
            action(label("rules.saveSettings"), () => saveSettings(false), locked || !settingsDirty, true),
            workspaceId && archiveSettings && !archiveSettings.inherited
              ? action(label("rules.resetSettings"), () => saveSettings(true), locked)
              : action(label("rules.resetDefaults"), () => {
                  setBackupDir(DEFAULT_BACKUP_DIR);
                  setIndexFile(DEFAULT_INDEX_NAME);
                  setSettingsError("");
                }, locked)),
          h("hr"),
          h("h2", null, label("rules.fallback")),
          h("p", { className: "wa-path" }, label(workspaceId && !categories.length ? "rules.inherit" : "rules.explain")),
          categories.length ? h("div", { className: "wa-flex" },
            h("select", {
              className: "wa-input wa-grow", "aria-label": label("rules.fallback"), value: selected, disabled: locked,
              onChange: (event) => setSelected(event.target.value),
            },
              !fallbackId ? h("option", { value: "" }, label("rules.other")) : null,
              categories.map((item) => h("option", { key: item.id, value: item.id }, item.name))),
            action(label("rules.choose"), () => run("fallback"), locked || !selected || selected === fallbackId, true)) : null,
          h("hr"),
          h("div", { className: "wa-flex" },
            h("h2", { className: "wa-grow" }, label("rules.transfer")),
            action(label("rules.export"), download, busy || !categories.length)),
          h("p", { className: "wa-path" }, label("rules.scope")),
          h("div", { className: "wa-flex" },
            h("input", {
              type: "file", className: "wa-grow", accept: ".json,application/json", ref: input,
              disabled: locked, "aria-label": label("rules.transfer"),
              onChange: (event) => { setFile(event.target.files[0]); setPreview(null); setError(""); },
            }),
            h("select", {
              className: "wa-input", value: mode, disabled: locked, "aria-label": label("rules.mode"),
              onChange: (event) => { setMode(event.target.value); setPreview(null); setError(""); },
            },
              ["skip", "merge", "replace"].map((key) => h("option", { key, value: key }, label("rules." + key)))),
            action(label("rules.preview"), () => run("preview"), locked || !file, true)),
          error ? h("p", { role: "alert", className: "wa-review" }, error) : null,
          preview ? h("div", { className: "wa-preview" },
            ["added", "changed", "removed", "skipped"].map((key) => {
              const items = preview.changes[key];
              const descriptions = key === "added" ? new Map(preview.file.categories.map((entry) => [entry.name.trim(), entry.description])) : null;
              return h("details", { key, open: key !== "skipped" && items.length > 0, className: "wa-group" },
                h("summary", null, label("rules." + key), " · ", items.length),
                items.map((item, i) => h("div", { key: i, className: "wa-finding" },
                  key === "changed"
                    ? [item.before, item.after].map((rule) => rule.name + " · " + rule.description).join(" → ")
                    : descriptions ? item + " · " + descriptions.get(item) : item)));
            }),
          ) : null),
        preview ? h("footer", { className: "wa-preview-actions" },
          h("span", { className: "wa-preview-summary" }, nextFallback),
          h("div", { className: "wa-flex" },
            action(label("form.cancel"), () => setPreview(null), busy),
            action(label("rules.apply"), () => setConfirm(true), locked, true))) : null,
        confirm && changes ? h(ConfirmDialog, {
          t, title: label(title),
          body: label("rules.changeInfo", {
            scope: scopeName, added: changes.added.length, changed: updates, skipped: changes.skipped.length, fallback: nextFallback,
          }) + (removes ? " " + label("rules.removeInfo", { count: removes }) : ""),
          confirmLabel: label("rules.apply"), cancelLabel: label("form.cancel"), tone, busy,
          onCancel: () => setConfirm(false), onConfirm: () => run("import"),
        }) : null);
    }

    function WorkspaceHeader(props) {
      const { t, page, dirty, busyNow, loadState, loadErrorCode, workspaceId, workspaces, chosen, scopeName, warning, categories, customized, onSelectTab, onSelectWorkspace, onRefresh } = props;
      const editing = page === "categories" || page === "rules";
      const inherited = workspaces.filter((item) => item.categoryCount === 0);
      return h(
        "header",
        { className: "wa-page-head" },
        h("h1", { className: "wa-page-title" }, translate(t, "nav.title")),
        h("nav", { className: "wa-tabs" },
          ["categories", "archive", "audit", "rules"].map((key) =>
            h("button", {
              key, type: "button", disabled: busyNow, "aria-current": page === key ? "page" : undefined,
              onClick: () => onSelectTab(key),
            },
              translate(t, "tab." + key),
              key === "categories" && dirty ? h("span", { className: "wa-dirty-dot", "aria-label": translate(t, "form.unsaved") }) : null))),
        h("div", { className: "wa-scope" },
          h("label", { htmlFor: "wa-workspace" }, translate(t, editing ? "workspace.edit" : "workspace.label")),
          h("select", {
            id: "wa-workspace", className: "wa-input", value: workspaceId,
            disabled: busyNow || loadState === "loading",
            onChange: (event) => onSelectWorkspace(event.target.value),
          },
            workspaceId && !chosen ? h("option", { value: workspaceId, disabled: true },
              translate(t, loadState === "loading" ? "loading" : "workspace.gone")) : null,
            h("option", { value: "" }, translate(t, "workspace.shared")),
            workspaces.map((item) => h("option", { key: item.id, value: item.id },
              item.title + (item.categoryCount > 0 ? " (" + item.categoryCount + ")" : "") + " · " + item.path))),
          h("button", {
            type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact",
            disabled: busyNow || loadState === "loading",
            onClick: () => onRefresh(loadErrorCode === "workspace_unavailable"),
          }, translate(t, "workspace.refresh"))),
        editing && loadState === "ready" ? h("div", { className: "wa-scope-info" },
          workspaceId
            ? h("strong", { title: chosen?.path }, translate(t, "workspace.only", { name: scopeName }))
            : inherited.length
              ? h("details", { key: "shared" },
                  h("summary", null, translate(t, "workspace.affected", { count: inherited.length })),
                  h("ul", null, inherited.map((item) =>
                    h("li", { key: item.id }, [item.title, item.path].filter(Boolean).join(" · ") || item.id))))
              : h("span", null, translate(t, "workspace.none"))) : null,
        warning && page === "categories" ? h("p", { role: "alert", className: "wa-review" }, warning) : null,
        loadState === "ready" && page === "categories" && !warning ? [
          workspaceId && !categories.length ? h("p", { key: "subtitle", className: "wa-page-subtitle", role: "status" },
            translate(t, "workspace.inherit")) : null,
          !customized
            ? h("p", { key: "default-hint", className: "wa-default-hint", role: "status" },
                translate(t, "workspace.defaultHint"))
            : null,
        ] : null,
      );
    }

    function CategoryList(props) {
      const { t, workspaceId, categories, fallbackId, autoCategories, query, setQuery, view, busy, busyNow, canCopyShared, sharedCount, onSelect, onCopyShared } = props;
      const search = query.trim().toLowerCase();
      const cards = useMemo(() => {
        const visible = search ? categories.filter((item) =>
          item.name.toLowerCase().includes(search) || item.description.toLowerCase().includes(search)
        ) : categories;
        return visible.map((category) =>
          h(
            "div",
            { key: category.id, role: "listitem" },
            h(CategoryCard, {
              category,
              badge: category.id === fallbackId ? translate(t, "rules.fallback") : "",
              selected: view.kind === "edit" && view.id === category.id,
              disabled: busyNow,
              onSelect: () => onSelect({ kind: "edit", id: category.id }),
            }),
          ),
        );
      }, [categories, search, view, busyNow, fallbackId]);

      const savedNameSet = new Set(categories.map((item) => normalizeCategoryName(item.name)));
      const autoItems = autoCategories
        .map((name, index) => {
          const description = translate(t, "auto.description", { name });
          return { key: String(index) + ":" + name, name, description, saved: savedNameSet.has(normalizeCategoryName(name)) };
        })
        .filter((item) => !search || item.name.toLowerCase().includes(search) || item.description.toLowerCase().includes(search));

      const autoSection = workspaceId !== "" && autoCategories.length > 0
        ? h(
            "section",
            { className: "wa-auto-section", "aria-label": translate(t, "auto.heading") },
            h("div", { className: "wa-auto-head" },
              h("span", { className: "wa-auto-heading" }, translate(t, "auto.heading")),
              h("span", { className: "wa-count" }, String(autoCategories.length))),
            h("p", { className: "wa-auto-hint" }, translate(t, "auto.hint")),
            autoItems.map((item) => h(
              "div",
              { key: item.key, className: "wa-auto-card", role: "listitem" },
              h("div", { className: "wa-auto-main" },
                h("span", { className: "wa-auto-name", title: item.name }, item.name),
                h("span", { className: "wa-auto-desc" }, item.description)),
              item.saved
                ? h("span", { className: "wa-status is-saved" }, translate(t, "auto.saved"))
                : h("button", {
                    type: "button",
                    className: "wa-btn wa-btn-secondary wa-btn-compact wa-auto-save",
                    disabled: busyNow,
                    onClick: () => onSelect({ kind: "create", preset: { name: item.name, description: item.description } }),
                  }, translate(t, "auto.saveRule")))),
          )
        : null;

      const displayCount = search ? cards.length + "/" + categories.length : categories.length;
      return h(
        "aside",
        { className: "wa-list-pane", "aria-label": translate(t, "list.heading") },
        h("div", { className: "wa-list-head" },
          h("div", { className: "wa-list-heading" },
            h("span", null, translate(t, "list.heading")),
            h("span", { className: "wa-count", "aria-label": String(displayCount) }, String(displayCount))),
          h("button", {
            type: "button", className: "wa-btn wa-btn-primary wa-btn-compact",
            onClick: () => onSelect({ kind: "create" }), disabled: busyNow,
          }, h(PlusIcon, { size: 15 }), h("span", null, translate(t, "list.new")))),
        categories.length > 0 ? h("div", { className: "wa-search" },
          h("input", {
            type: "search", className: "wa-input", value: query,
            placeholder: translate(t, "list.search"), "aria-label": translate(t, "list.search"),
            onChange: (event) => setQuery(event.target.value), disabled: busyNow,
          })) : null,
        h("div", { className: "wa-category-list", role: "list" },
          cards.length === 0
            ? h("p", { className: "wa-list-note", role: "status" },
                translate(t, categories.length ? "list.noMatches" : workspaceId ? "workspace.empty" : "list.emptyNote"))
            : null,
          canCopyShared
            ? h("button", {
                type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact wa-copy-shared",
                onClick: onCopyShared, disabled: busyNow,
              }, translate(t, busy === "copying" ? "workspace.copying" : "workspace.copyShared", { count: sharedCount }))
            : null,
          cards,
          autoSection),
      );
    }

    function CategoryForm(props) {
      const { t, view, selectedCategory, draft, fieldErrors, formError, dirty, busy, busyNow, canCopyShared, sharedCount, onCopyShared, onUpdateDraft, onSave, onCancel, onDelete } = props;
      if ((view.kind !== "edit" && view.kind !== "create") || (view.kind === "edit" && !selectedCategory)) {
        return h(
          "div",
          { className: "wa-placeholder" },
          h("div", { className: "wa-placeholder-icon" }, h(WorkbenchIcon, { size: 26 })),
          h("p", { className: "wa-placeholder-title" }, translate(t, "detail.placeholderTitle")),
          h("p", { className: "wa-placeholder-body" }, translate(t, "detail.placeholderBody")),
          formError ? h("div", { className: "wa-alert wa-placeholder-alert", role: "alert" }, h(DialogAlertIcon, { size: 17 }), h("span", null, formError)) : null,
          canCopyShared
            ? h("button", {
                type: "button", className: "wa-btn wa-btn-secondary wa-copy-shared-main",
                onClick: onCopyShared, disabled: busyNow,
              }, translate(t, busy === "copying" ? "workspace.copying" : "workspace.copyShared", { count: sharedCount }))
            : null,
        );
      }

      const isCreate = view.kind === "create";
      const formKey = isCreate ? "create" : "edit:" + view.id;
      const statusBadge = dirty
        ? h("span", { className: "wa-status is-dirty" }, translate(t, "form.unsaved"))
        : (!isCreate ? h("span", { className: "wa-status is-saved" }, translate(t, "form.savedState")) : null);
      const showCancel = isCreate || dirty;

      return h(
        "section",
        { className: "wa-detail-pane", "aria-label": translate(t, isCreate ? "form.createTitle" : "form.editTitle") },
        h("div", { className: "wa-detail-head" },
          h("div", null,
            h("h2", { className: "wa-detail-title" }, translate(t, isCreate ? "form.createTitle" : "form.editTitle")),
            h("p", { className: "wa-detail-subtitle" }, translate(t, isCreate ? "form.createSubtitle" : "form.editSubtitle"))),
          statusBadge),
        h("form", {
          key: formKey, className: "wa-form", noValidate: true,
          onSubmit(event) { event.preventDefault(); void onSave(); },
        },
          formError ? h("div", { className: "wa-alert", role: "alert" }, h(DialogAlertIcon, { size: 17 }), h("span", null, formError)) : null,
          h("div", { className: "wa-field" },
            h("div", { className: "wa-label-row" },
              h("label", { className: "wa-label", htmlFor: "wa-category-name" },
                translate(t, "form.nameLabel"), h("span", { className: "wa-required", "aria-hidden": true }, "*")),
              h("span", { className: "wa-char-count" + (draft.name.length >= Math.floor(NAME_MAX * 0.9) ? " is-near" : "") },
                draft.name.length + " / " + NAME_MAX)),
            h("input", {
              id: "wa-category-name", className: "wa-input" + (fieldErrors.name ? " is-invalid" : ""),
              type: "text", value: draft.name, onChange: (event) => onUpdateDraft("name", event.target.value),
              placeholder: translate(t, "form.namePlaceholder"), maxLength: NAME_MAX, autoComplete: "off",
              spellCheck: false, autoFocus: isCreate, disabled: busyNow,
              "aria-invalid": fieldErrors.name ? "true" : undefined,
              "aria-describedby": fieldErrors.name ? "wa-name-hint wa-name-error" : "wa-name-hint",
            }),
            fieldErrors.name ? h("p", { className: "wa-field-error", id: "wa-name-error", role: "alert" }, fieldErrors.name) : null,
            h("p", { className: "wa-hint", id: "wa-name-hint" }, translate(t, "form.nameHint"))),
          h("div", { className: "wa-field" },
            h("div", { className: "wa-label-row" },
              h("label", { className: "wa-label", htmlFor: "wa-category-description" },
                translate(t, "form.descriptionLabel"), h("span", { className: "wa-required", "aria-hidden": true }, "*")),
              h("span", { className: "wa-char-count" + (draft.description.length >= Math.floor(DESCRIPTION_MAX * 0.9) ? " is-near" : "") },
                draft.description.length + " / " + DESCRIPTION_MAX)),
            h("textarea", {
              id: "wa-category-description", className: "wa-textarea" + (fieldErrors.description ? " is-invalid" : ""),
              value: draft.description, onChange: (event) => onUpdateDraft("description", event.target.value),
              placeholder: translate(t, "form.descriptionPlaceholder"), rows: 7, maxLength: DESCRIPTION_MAX,
              spellCheck: false, disabled: busyNow,
              "aria-invalid": fieldErrors.description ? "true" : undefined,
              "aria-describedby": fieldErrors.description ? "wa-description-hint wa-description-error" : "wa-description-hint",
            }),
            fieldErrors.description ? h("p", { className: "wa-field-error", id: "wa-description-error", role: "alert" }, fieldErrors.description) : null,
            h("p", { className: "wa-hint", id: "wa-description-hint" }, translate(t, "form.descriptionHint"))),
          h("div", { className: "wa-form-actions" },
            !isCreate
              ? h("button", { type: "button", className: "wa-btn wa-btn-danger", onClick: onDelete, disabled: busyNow },
                  h(TrashIcon, { size: 15 }), h("span", null, translate(t, busy === "deleting" ? "form.deleting" : "form.delete")))
              : h("span", { className: "wa-form-actions-spacer", "aria-hidden": true }),
            h("div", { className: "wa-form-actions-right" },
              showCancel
                ? h("button", { type: "button", className: "wa-btn wa-btn-secondary", onClick: onCancel, disabled: busyNow },
                    translate(t, isCreate ? "form.cancel" : "form.revert"))
                : null,
              h("button", { type: "submit", className: "wa-btn wa-btn-primary", disabled: busyNow || !dirty },
                translate(t, busy === "saving" ? "form.saving" : "form.save"))))),
      );
    }

    function Workbench(props) {
      const { t } = props;
      useWorkbenchStyles();
      const [page, setPage] = useState("categories");
      const [revision, setRevision] = useState("");
      const [fallbackId, setFallbackId] = useState(null);
      const [archiveSettings, setArchiveSettings] = useState({ backupDir: DEFAULT_BACKUP_DIR, indexFile: DEFAULT_INDEX_NAME, inherited: false });
      const [warning, setWarning] = useState("");
      const [workspaces, setWorkspaces] = useState([]);
      const [workspaceId, setWorkspaceId] = useState(lastWorkspace);
      const [sharedCount, setSharedCount] = useState(0);
      const [categories, setCategories] = useState([]);
      const [customized, setCustomized] = useState(false);
      const [autoCategories, setAutoCategories] = useState([]);
      const [query, setQuery] = useState("");
      const [loadState, setLoadState] = useState("loading");
      const [loadError, setLoadError] = useState("");
      const [loadErrorCode, setLoadErrorCode] = useState("");
      const [reloadKey, setReloadKey] = useState(0);
      const [view, setView] = useState({ kind: "empty" });
      const [draft, setDraft] = useState({ name: "", description: "" });
      const [baseline, setBaseline] = useState({ name: "", description: "" });
      const [fieldErrors, setFieldErrors] = useState({});
      const [formError, setFormError] = useState("");
      const [busy, setBusy] = useState("");
      const [pendingAction, setPendingAction] = useState(null);
      const [toast, setToast] = useState(null);
      const mountedRef = useRef(true);
      const preserveSelectionRef = useRef(null);
      const shortcutRef = useRef(null);

      const archiveScan = useArchiveScan(workspaceId, reloadKey, loadState === "ready" && (page === "archive" || page === "audit"), t);

      useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
      }, []);

      useEffect(() => {
        const controller = new AbortController();
        setLoadState("loading");
        setLoadError("");
        setLoadErrorCode("");
        apiPost("list", { workspaceId, includeWorkspaces: true }, controller.signal)
          .then((payload) => {
            if (controller.signal.aborted || !mountedRef.current) return;
            if (!Array.isArray(payload.workspaces)
                || !payload.workspaces.every((item) => item && typeof item.id === "string" && item.id
                  && typeof item.title === "string" && typeof item.path === "string"
                  && (item.categoryCount === undefined
                    || (Number.isInteger(item.categoryCount) && item.categoryCount >= 0)))
                || (payload.sharedCount !== undefined
                  && (!Number.isInteger(payload.sharedCount) || payload.sharedCount < 0))
                || (payload.customized !== undefined && typeof payload.customized !== "boolean")
                || (payload.autoCategories !== undefined
                  && (!Array.isArray(payload.autoCategories)
                    || !payload.autoCategories.every((name) => typeof name === "string")))
                || (workspaceId && !payload.workspaces.some((item) => item.id === workspaceId))) {
              throw new ApiError("bad_response", "");
            }
            const preservedId = preserveSelectionRef.current;
            preserveSelectionRef.current = null;
            rememberWorkspace(workspaceId);
            setWorkspaces(payload.workspaces);
            setSharedCount(typeof payload.sharedCount === "number" ? payload.sharedCount : 0);
            setCategories(payload.categories);
            setRevision(payload.revision);
            setFallbackId(payload.fallbackId);
            if (payload.archiveSettings && typeof payload.archiveSettings === "object") {
              setArchiveSettings(payload.archiveSettings);
            }
            setWarning(payload.discoveryWarning ? translate(t, "error." + payload.discoveryWarning) : "");
            setCustomized(payload.customized === true);
            setAutoCategories(Array.isArray(payload.autoCategories) ? payload.autoCategories : []);
            if (preservedId) {
              const matched = payload.categories.find((item) => item.id === preservedId);
              if (matched) {
                setView({ kind: "edit", id: matched.id });
                setDraft({ name: matched.name, description: matched.description });
                setBaseline({ name: matched.name, description: matched.description });
              } else {
                setView({ kind: "empty" });
                setDraft({ name: "", description: "" });
                setBaseline({ name: "", description: "" });
              }
            }
            setLoadState("ready");
          })
          .catch((error) => {
            if (controller.signal.aborted || !mountedRef.current) return;
            preserveSelectionRef.current = null;
            setLoadErrorCode(error && typeof error.code === "string" ? error.code : "generic");
            setLoadError(errorText(t, error));
            setLoadState("error");
          });
        return () => controller.abort();
      }, [reloadKey, workspaceId]);

      useEffect(() => {
        if (!toast) return undefined;
        const timer = setTimeout(() => setToast(null), 2600);
        return () => clearTimeout(timer);
      }, [toast]);

      const dirty = (view.kind === "edit" || view.kind === "create") && (draft.name !== baseline.name || draft.description !== baseline.description);
      const selectedCategory = useMemo(
        () => view.kind === "edit" ? categories.find((category) => category.id === view.id) : null,
        [categories, view],
      );
      const busyNow = busy !== "";

      function resetMessages() {
        setFieldErrors({});
        setFormError("");
      }

      function syncWorkspaceCount(targetWorkspaceId, nextCount) {
        if (targetWorkspaceId === "") {
          setSharedCount(nextCount);
          return;
        }
        setWorkspaces((current) => current.map((item) => (
          item.id === targetWorkspaceId ? { ...item, categoryCount: nextCount } : item
        )));
      }

      function applyCategoriesResult(payload, targetWorkspaceId) {
        const nextCategories = payload.categories;
        setCategories(nextCategories);
        setRevision(payload.revision);
        setFallbackId(payload.fallbackId);
        if (payload.inheritanceUnavailable) setWarning(translate(t, "rules.unavailable"));
        syncWorkspaceCount(targetWorkspaceId, nextCategories.length);
        if (typeof payload.customized === "boolean") setCustomized(payload.customized);
        return nextCategories;
      }

      function applyTarget(target) {
        resetMessages();
        if (target.kind === "tab") {
          setPage(target.page);
          setToast(null);
          if (view.kind === "edit" || view.kind === "create") {
            setView({ kind: "empty" });
            setDraft({ name: "", description: "" });
            setBaseline({ name: "", description: "" });
          }
          return;
        }
        if (target.kind === "workspace") {
          const isSameWorkspaceRefresh = target.preserveSelection === true && target.id === workspaceId;
          preserveSelectionRef.current = isSameWorkspaceRefresh && view.kind === "edit" ? view.id : null;
          setWorkspaceId(target.id);
          setReloadKey((value) => value + 1);
          setLoadState("loading");
          setToast(null);
          if (!isSameWorkspaceRefresh) setQuery("");
          setWarning("");
          setCategories([]);
          setCustomized(false);
          setAutoCategories([]);
          setView({ kind: "empty" });
          setDraft({ name: "", description: "" });
          setBaseline({ name: "", description: "" });
          return;
        }
        if (target.kind === "create") {
          const preset = target.preset && typeof target.preset === "object" ? target.preset : null;
          setView({ kind: "create" });
          setDraft({
            name: preset && typeof preset.name === "string" ? preset.name : "",
            description: preset && typeof preset.description === "string" ? preset.description : "",
          });
          setBaseline({ name: "", description: "" });
          return;
        }
        if (target.kind === "edit") {
          const category = categories.find((item) => item.id === target.id);
          if (!category) {
            setView({ kind: "empty" });
            setDraft({ name: "", description: "" });
            setBaseline({ name: "", description: "" });
            return;
          }
          setView({ kind: "edit", id: category.id });
          setDraft({ name: category.name, description: category.description });
          setBaseline({ name: category.name, description: category.description });
          return;
        }
        setView({ kind: "empty" });
        setDraft({ name: "", description: "" });
        setBaseline({ name: "", description: "" });
      }

      function requestSelect(target) {
        if (busyNow || loadState === "loading") return;
        if (target.kind === "tab") {
          if (target.page === page) return;
          if (page === "categories" && dirty) {
            setPendingAction({ type: "switch", target });
            return;
          }
          setPage(target.page);
          setToast(null);
          return;
        }
        if (target.kind === "edit" && view.kind === "edit" && target.id === view.id) return;
        if (target.kind === "create" && view.kind === "create" && !target.preset) return;
        if (dirty) {
          setPendingAction({ type: "switch", target });
          return;
        }
        applyTarget(target);
      }

      function updateDraft(field, value) {
        setDraft((current) => ({ ...current, [field]: value }));
        setFieldErrors((current) => {
          if (!current[field]) return current;
          const next = { ...current };
          delete next[field];
          return next;
        });
        if (formError) setFormError("");
      }

      function matchesSearch(category, rawSearch) {
        const needle = rawSearch.trim().toLowerCase();
        if (!needle) return true;
        return category.name.toLowerCase().includes(needle)
          || category.description.toLowerCase().includes(needle);
      }

      async function save() {
        if (busyNow || !dirty || page !== "categories") return;
        const wasCreate = view.kind === "create";
        const currentWorkspaceId = workspaceId;
        setFormError("");
        setFieldErrors({});
        setBusy("saving");
        try {
          const payload = wasCreate
            ? await apiPost("create", { workspaceId: currentWorkspaceId, name: draft.name, description: draft.description })
            : await apiPost("update", { workspaceId: currentWorkspaceId, id: view.id, name: draft.name, description: draft.description });
          if (!mountedRef.current) return;
          const saved = payload.category;
          applyCategoriesResult(payload, currentWorkspaceId);
          if (wasCreate || (query.trim() && !matchesSearch(saved, query))) setQuery("");
          setView({ kind: "edit", id: saved.id });
          setDraft({ name: saved.name, description: saved.description });
          setBaseline({ name: saved.name, description: saved.description });
          setToast({ type: "success", text: translate(t, wasCreate ? "toast.created" : "toast.saved") });
        } catch (error) {
          if (!mountedRef.current) return;
          if (error && (error.field === "name" || error.field === "description")) {
            setFieldErrors({ [error.field]: errorText(t, error) });
          } else {
            setFormError(errorText(t, error));
          }
        } finally {
          if (mountedRef.current) setBusy("");
        }
      }

      async function copyShared() {
        if (busyNow || !workspaceId || categories.length > 0 || sharedCount === 0) return;
        const currentWorkspaceId = workspaceId;
        resetMessages();
        setBusy("copying");
        try {
          const payload = await apiPost("copy-shared", { workspaceId: currentWorkspaceId });
          if (!mountedRef.current) return;
          const nextCategories = applyCategoriesResult(payload, currentWorkspaceId);
          setQuery("");
          const first = nextCategories[0] || null;
          if (first) {
            setView({ kind: "edit", id: first.id });
            setDraft({ name: first.name, description: first.description });
            setBaseline({ name: first.name, description: first.description });
          } else {
            setView({ kind: "empty" });
          }
          setToast({ type: "success", text: translate(t, "toast.copiedShared") });
        } catch (error) {
          if (!mountedRef.current) return;
          setFormError(errorText(t, error));
        } finally {
          if (mountedRef.current) setBusy("");
        }
      }

      function requestCopyShared() {
        if (busyNow || loadState === "loading" || !workspaceId || categories.length > 0 || sharedCount === 0) return;
        if (dirty) {
          setPendingAction({ type: "copyShared" });
          return;
        }
        void copyShared();
      }

      function requestCancel() {
        if (busyNow) return;
        if (view.kind === "create") {
          requestSelect({ kind: "empty" });
          return;
        }
        if (view.kind === "edit" && dirty) {
          setPendingAction({ type: "revert" });
        }
      }

      function requestDelete() {
        if (busyNow || view.kind !== "edit" || !selectedCategory) return;
        setPendingAction({ type: "delete", category: selectedCategory });
      }

      async function confirmDelete() {
        if (!pendingAction || pendingAction.type !== "delete") return;
        const category = pendingAction.category;
        const currentWorkspaceId = workspaceId;
        const prevVisible = categories.filter((item) => matchesSearch(item, query));
        const oldVisibleIndex = prevVisible.findIndex((item) => item.id === category.id);
        setBusy("deleting");
        try {
          const payload = await apiPost("delete", { workspaceId: currentWorkspaceId, id: category.id });
          if (!mountedRef.current) return;
          const nextCategories = applyCategoriesResult(payload, currentWorkspaceId);
          const nextVisible = nextCategories.filter((item) => matchesSearch(item, query));
          setPendingAction(null);
          const neighbor = nextVisible.length > 0
            ? nextVisible[Math.min(Math.max(oldVisibleIndex, 0), nextVisible.length - 1)]
            : null;
          if (neighbor) {
            setView({ kind: "edit", id: neighbor.id });
            setDraft({ name: neighbor.name, description: neighbor.description });
            setBaseline({ name: neighbor.name, description: neighbor.description });
          } else {
            setView({ kind: "empty" });
            setDraft({ name: "", description: "" });
            setBaseline({ name: "", description: "" });
          }
          resetMessages();
          setToast({ type: "success", text: translate(t, "toast.deleted") });
        } catch (error) {
          if (!mountedRef.current) return;
          setPendingAction(null);
          setFormError(errorText(t, error));
        } finally {
          if (mountedRef.current) setBusy("");
        }
      }

      shortcutRef.current = {
        pendingAction,
        view: page === "categories" ? view : { kind: "empty" },
        dirty,
        busyNow,
        save,
        closeCreate() { applyTarget({ kind: "empty" }); },
      };

      useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onKeyDown = (event) => {
          const current = shortcutRef.current;
          if (!current || current.pendingAction !== null) return;
          if (current.view.kind !== "edit" && current.view.kind !== "create") return;
          if ((event.ctrlKey || event.metaKey) && typeof event.key === "string" && event.key.toLowerCase() === "s") {
            event.preventDefault();
            if (current.dirty && !current.busyNow) void current.save();
          } else if (event.key === "Escape" && current.view.kind === "create" && !current.dirty && !current.busyNow) {
            event.preventDefault();
            current.closeCreate();
          }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
      }, []);

      function confirmPending() {
        if (!pendingAction) return;
        if (pendingAction.type === "delete") {
          void confirmDelete();
          return;
        }
        const pending = pendingAction;
        setPendingAction(null);
        if (pending.type === "revert") {
          setDraft({ name: baseline.name, description: baseline.description });
          resetMessages();
          return;
        }
        if (pending.type === "copyShared") {
          void copyShared();
          return;
        }
        applyTarget(pending.target);
      }

      let dialog = null;
      if (pendingAction) {
        if (pendingAction.type === "delete") {
          dialog = h(ConfirmDialog, {
            t, title: translate(t, "modal.delete.title"),
            body: translate(t, workspaceId && categories.length === 1 ? "workspace.last" : "modal.delete.body",
              { name: pendingAction.category.name }),
            confirmLabel: translate(t, "modal.delete.confirm"), cancelLabel: translate(t, "modal.delete.cancel"),
            tone: "danger", busy: busy === "deleting",
            onConfirm: confirmPending,
            onCancel: () => { if (busy !== "deleting") setPendingAction(null); },
          });
        } else {
          dialog = h(ConfirmDialog, {
            t, title: translate(t, "modal.unsaved.title"),
            body: translate(t, pendingAction.type === "revert" ? "modal.revert.body" : "modal.unsaved.body"),
            confirmLabel: translate(t, "modal.unsaved.confirm"), cancelLabel: translate(t, "modal.unsaved.cancel"),
            tone: "danger", busy: false,
            onConfirm: confirmPending, onCancel: () => setPendingAction(null),
          });
        }
      }

      const chosen = workspaces.find((item) => item.id === workspaceId);
      const scopeName = workspaceId ? chosen?.title || chosen?.path || workspaceId : translate(t, "workspace.shared");
      const canCopyShared = workspaceId !== "" && categories.length === 0 && sharedCount > 0;

      let content = null;
      if (loadState === "loading") {
        content = h("div", { className: "wa-state-full", role: "status" },
          h("span", { className: "wa-spinner", "aria-hidden": true }),
          h("p", { className: "wa-state-title" }, translate(t, "loading")));
      } else if (loadState === "error") {
        const isWorkspaceGone = loadErrorCode === "workspace_unavailable";
        content = h("div", { className: "wa-state-full", role: "alert" },
          h("div", { className: "wa-state-icon" }, h(DialogAlertIcon, { size: 24 })),
          h("p", { className: "wa-state-title" }, translate(t, "loadError.title")),
          h("p", { className: "wa-state-body" }, loadError),
          h("div", { className: "wa-state-actions" },
            isWorkspaceGone
              ? h("button", { type: "button", className: "wa-btn wa-btn-primary", onClick: () => applyTarget({ kind: "workspace", id: "" }) },
                  translate(t, "loadError.backToShared"))
              : h("button", { type: "button", className: "wa-btn wa-btn-primary", onClick: () => setReloadKey((value) => value + 1) },
                  translate(t, "loadError.retry")),
            !isWorkspaceGone && workspaceId
              ? h("button", { type: "button", className: "wa-btn wa-btn-secondary", onClick: () => applyTarget({ kind: "workspace", id: "" }) },
                  translate(t, "loadError.backToShared"))
              : null));
      } else if (page === "rules") {
        content = h(RulesPanel, {
          key: workspaceId + ":" + reloadKey, t, workspaceId, scopeName, categories, fallbackId, revision,
          archiveSettings, setBusy, busy: busyNow, dirty,
          onResult(payload) {
            applyCategoriesResult(payload, workspaceId);
            applyTarget({ kind: "empty" });
            setQuery("");
            setToast({ type: "success", text: translate(t, "rules.saved") });
          },
          onSettingsSaved(payload) {
            setArchiveSettings(payload.archiveSettings);
            setReloadKey((value) => value + 1);
            setToast({ type: "success", text: translate(t, "rules.settingsSaved") });
          },
        });
      } else if (page === "archive") {
        content = h(ArchivePanel, { t, workspaceId, scan: archiveScan });
      } else if (page === "audit") {
        content = h(AuditPanel, { t, workspaceId, scan: archiveScan });
      } else {
        content = h("div", { className: "wa-columns" },
          h(CategoryList, {
            t, workspaceId, categories, fallbackId, autoCategories, query, setQuery, view, busy, busyNow,
            canCopyShared, sharedCount, onSelect: requestSelect, onCopyShared: requestCopyShared,
          }),
          h("div", { className: "wa-divider", "aria-hidden": true }),
          h(CategoryForm, {
            t, view, selectedCategory, draft, fieldErrors, formError, dirty, busy, busyNow,
            canCopyShared, sharedCount, onCopyShared: requestCopyShared,
            onUpdateDraft: updateDraft, onSave: save, onCancel: requestCancel, onDelete: requestDelete,
          }));
      }

      return h(
        "section",
        { className: "wa-workbench", "aria-busy": loadState === "loading" ? "true" : undefined },
        h(WorkspaceHeader, {
          t, page, dirty, busyNow, loadState, loadErrorCode, workspaceId, workspaces, chosen, scopeName, warning,
          categories, customized,
          onSelectTab: (key) => requestSelect({ kind: "tab", page: key }),
          onSelectWorkspace: (id) => requestSelect({ kind: "workspace", id }),
          onRefresh: (resetToShared) => requestSelect(
            resetToShared ? { kind: "workspace", id: "" } : { kind: "workspace", id: workspaceId, preserveSelection: true },
          ),
        }),
        h("div", { className: "wa-shell" }, content),
        toast
          ? h("div", { className: "wa-toast", role: "status" },
              h("span", { className: "wa-toast-icon", "aria-hidden": true }, h(CheckIcon, { size: 14 })),
              h("span", null, toast.text))
          : null,
        dialog,
      );
    }

    function apply(ctx) {
      ctx.effect(
        () => ctx.locale.register(NS, { zh: ZH, en: EN }),
        PLUGIN_ID + ": dictionaries",
      );
      const t = ctx.locale.bind(NS);
      function WorkbenchPanel() {
        return h(Workbench, { t });
      }
      ctx.slots.inject("main", () =>
        ctx.slots.register(
          { name: "main", key: PANEL_KEY, locale: NS },
          WorkbenchPanel,
        ),
      );
      ctx.slots.inject("sidebar.panellist", () =>
        ctx.slots.register(
          {
            name: "sidebar.panellist",
            id: PANEL_KEY,
            order: 30,
            label: () => t("nav.title"),
            locale: NS,
          },
          WorkbenchIcon,
        ),
      );
    }

    const CSS = `
.wa-workbench {
  position: relative;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  padding: 24px 28px 24px;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  overflow: hidden;
}
.wa-workbench *, .wa-workbench *::before, .wa-workbench *::after {
  box-sizing: border-box;
}
.wa-page-head {
  flex: 0 0 auto;
  padding-bottom: 16px;
}
.wa-scope {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}
.wa-scope label { font-weight: 600; }
.wa-scope-info { margin-top: 8px; font-size: 13px; overflow-wrap: anywhere; }
.wa-scope-info summary { cursor: pointer; font-weight: 600; }
.wa-scope-info ul { max-height: 12vh; overflow-y: auto; margin: 6px 0 0; padding-left: 20px; }
.wa-scope-info strong { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wa-rules { display: flex; flex-direction: column; min-height: 0; flex: 1; }
.wa-rule-fields { flex: 1; }
.wa-settings-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; margin-top: 8px; }
.wa-dirty-dot { display: inline-block; width: 6px; height: 6px; margin-left: 6px; border-radius: 50%; background: var(--dsw-alias-state-warn-primary); vertical-align: middle; }
.wa-preview-actions {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  flex: none; flex-wrap: wrap; padding: 12px 20px; border-top: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
}
.wa-preview-summary { flex: 1 1 165px; font-size: 13px; overflow-wrap: anywhere; max-height: 4.5em; overflow-y: auto; }
.wa-preview-actions .wa-flex { margin-left: auto; }
.wa-modal-body { overflow-wrap: anywhere; }
.wa-scope .wa-input { min-width: 0; padding: 7px 10px; cursor: pointer; }
.wa-scope option { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.wa-page-title {
  margin: 0; font-size: 22px; line-height: 1.35; font-weight: 650; letter-spacing: -0.01em;
  color: var(--dsw-alias-label-primary);
}
.wa-page-subtitle { margin: 6px 0 0; max-width: 760px; font-size: 13px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.wa-default-hint {
  margin: 6px 0 0; max-width: 760px; padding: 7px 10px;
  border-left: 2px solid var(--dsw-alias-brand-primary); border-radius: 0 6px 6px 0;
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 6%, transparent);
  font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary);
}
.wa-shell {
  position: relative; flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px;
  box-shadow: 0 10px 30px color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent);
}
.wa-columns { flex: 1 1 auto; min-height: 0; display: flex; overflow: hidden; }
.wa-list-pane { flex: 0 0 clamp(240px, 27%, 320px); min-width: 0; display: flex; flex-direction: column; background: var(--dsw-alias-bg-layer-2); }
.wa-list-head { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 16px 14px 12px 18px; }
.wa-list-heading { display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 12px; font-weight: 650; letter-spacing: 0.04em; text-transform: uppercase; color: var(--dsw-alias-label-secondary); }
.wa-count {
  display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 20px;
  padding: 0 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-tertiary);
  font-size: 11px; font-weight: 600; letter-spacing: 0;
}
.wa-search { padding: 0 12px 10px; }
.wa-category-list { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 8px; padding: 2px 12px 14px; scrollbar-width: thin; }
.wa-category-card {
  appearance: none; -webkit-appearance: none; display: flex; flex-direction: column; align-items: stretch; gap: 5px;
  width: 100%; margin: 0; padding: 12px 13px; text-align: left; font: inherit; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
  cursor: pointer; transition: background-color 140ms ease, border-color 140ms ease, box-shadow 140ms ease;
}
.wa-category-card:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l3); }
.wa-category-card:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.wa-category-card.is-selected {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, var(--dsw-alias-bg-layer-1));
  border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary);
}
.wa-category-card:disabled { cursor: default; opacity: 0.72; }
.wa-category-name { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 14px; font-weight: 600; line-height: 1.45; color: var(--dsw-alias-label-primary); }
.wa-category-desc { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.wa-list-note { margin: 0; padding: 4px 4px 6px; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-tertiary); }
.wa-auto-section { display: flex; flex-direction: column; gap: 8px; margin-top: 6px; padding-top: 12px; border-top: 1px dashed var(--dsw-alias-border-l2); }
.wa-auto-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 2px; }
.wa-auto-heading { font-size: 12px; font-weight: 650; color: var(--dsw-alias-label-secondary); }
.wa-auto-hint { margin: 0; padding: 0 2px; font-size: 11px; line-height: 1.55; color: var(--dsw-alias-label-tertiary); }
.wa-auto-card { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 11px; border: 1px dashed var(--dsw-alias-border-l2); border-radius: 10px; background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 65%, transparent); }
.wa-auto-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.wa-auto-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.wa-auto-desc { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; font-size: 11px; line-height: 1.5; color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
.wa-auto-save { flex: 0 0 auto; white-space: nowrap; padding: 4px 8px; font-size: 11px; }
.wa-copy-shared { width: 100%; margin-top: 2px; white-space: normal; text-align: center; }
.wa-copy-shared-main { margin-top: 16px; }
.wa-placeholder-alert { margin-top: 14px; max-width: 380px; text-align: left; }
.wa-placeholder-icon, .wa-state-icon { display: inline-flex; align-items: center; justify-content: center; width: 52px; height: 52px; border-radius: 15px; background: var(--dsw-alias-bg-layer-3); border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-tertiary); }
.wa-placeholder-title, .wa-state-title { margin: 14px 0 0; font-size: 14px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.wa-placeholder-body, .wa-state-body { margin: 6px 0 0; max-width: 310px; font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-secondary); }
.wa-divider { flex: 0 0 1px; background: var(--dsw-alias-border-l2); }
.wa-detail-pane { flex: 1 1 auto; min-width: 0; overflow-y: auto; padding: 26px 30px 24px; scrollbar-width: thin; }
.wa-detail-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.wa-detail-title { margin: 0; font-size: 18px; line-height: 1.4; font-weight: 650; color: var(--dsw-alias-label-primary); }
.wa-detail-subtitle { margin: 5px 0 0; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); }
.wa-status { flex: 0 0 auto; display: inline-flex; align-items: center; margin-top: 2px; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-tertiary); font-size: 11px; font-weight: 500; line-height: 1.5; white-space: nowrap; }
.wa-status.is-dirty { color: var(--dsw-alias-state-warn-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 9%, transparent); }
.wa-status.is-saved { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 32%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 9%, transparent); }
.wa-placeholder { flex: 1 1 auto; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 40px; }
.wa-placeholder .wa-placeholder-title { margin-top: 16px; font-size: 15px; }
.wa-placeholder .wa-placeholder-body { max-width: 380px; margin-top: 7px; font-size: 13px; }
.wa-form { display: flex; flex-direction: column; gap: 20px; max-width: 760px; }
.wa-alert { display: flex; align-items: flex-start; gap: 9px; padding: 10px 12px; border-radius: 10px; border: 1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); color: var(--dsw-alias-state-error-primary); font-size: 13px; line-height: 1.55; }
.wa-alert svg { flex: 0 0 auto; margin-top: 2px; }
.wa-field { display: flex; flex-direction: column; }
.wa-label-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
.wa-label { display: inline-flex; align-items: baseline; gap: 4px; margin: 0; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
.wa-char-count { flex: 0 0 auto; font-size: 11px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary); }
.wa-char-count.is-near { color: var(--dsw-alias-state-warn-primary); }
.wa-required { color: var(--dsw-alias-state-error-primary); }
.wa-input, .wa-textarea {
  width: 100%; margin: 0; padding: 10px 12px; color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 9px;
  font: inherit; font-size: 14px; line-height: 1.55; outline: none;
  transition: border-color 140ms ease, box-shadow 140ms ease, background-color 140ms ease;
}
.wa-input::placeholder, .wa-textarea::placeholder { color: var(--dsw-alias-label-tertiary); }
.wa-input:hover:not(:disabled), .wa-textarea:hover:not(:disabled) { border-color: var(--dsw-alias-border-l3); }
.wa-input:focus, .wa-textarea:focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 18%, transparent); }
.wa-input.is-invalid, .wa-textarea.is-invalid { border-color: var(--dsw-alias-state-error-primary); }
.wa-input.is-invalid:focus, .wa-textarea.is-invalid:focus { box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-error-primary) 16%, transparent); }
.wa-input:disabled, .wa-textarea:disabled { opacity: 0.65; cursor: default; }
.wa-textarea { min-height: 148px; max-height: 360px; resize: vertical; }
.wa-hint { margin: 7px 0 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-label-tertiary); }
.wa-field-error { margin: 7px 0 0; font-size: 12px; line-height: 1.55; color: var(--dsw-alias-state-error-primary); }
.wa-form-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 2px; padding-top: 18px; border-top: 1px solid var(--dsw-alias-border-l1); }
.wa-form-actions-spacer { flex: 0 0 auto; }
.wa-form-actions-right { display: flex; align-items: center; gap: 10px; margin-left: auto; }
.wa-btn {
  appearance: none; -webkit-appearance: none; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  min-height: 34px; margin: 0; padding: 0 14px; border-radius: 9px; border: 1px solid transparent;
  font: inherit; font-size: 13px; font-weight: 550; line-height: 1; white-space: nowrap; cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, opacity 140ms ease;
}
.wa-btn:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.wa-btn:disabled { opacity: 0.55; cursor: default; }
.wa-btn-compact { min-height: 30px; padding: 0 10px; font-size: 12px; }
.wa-btn-primary { color: var(--dsw-alias-label-primary-foreground); background: var(--dsw-alias-button-primary-fill); border-color: transparent; }
.wa-btn-primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.wa-btn-secondary { color: var(--dsw-alias-label-primary); background: transparent; border-color: var(--dsw-alias-border-l2); }
.wa-btn-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l3); }
.wa-btn-danger { color: var(--dsw-alias-state-error-primary); background: transparent; border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 32%, transparent); }
.wa-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, transparent); }
.wa-btn-danger-solid { color: var(--dsw-alias-label-primary-foreground); background: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.wa-btn-danger-solid:hover:not(:disabled) { background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 88%, var(--dsw-alias-label-primary)); }
.wa-state-full { flex: 1 1 auto; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 40px; }
.wa-state-full .wa-state-title { margin-top: 14px; }
.wa-state-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 10px; margin-top: 16px; }
.wa-spinner { width: 26px; height: 26px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 22%, transparent); border-top-color: var(--dsw-alias-brand-primary); animation: wa-spin 800ms linear infinite; }
@keyframes wa-spin { to { transform: rotate(360deg); } }
.wa-toast {
  position: absolute; right: 30px; bottom: 28px; z-index: 5; display: inline-flex; align-items: center; gap: 8px;
  padding: 9px 13px; border-radius: 10px; background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 8px 24px color-mix(in srgb, var(--dsw-alias-label-primary) 12%, transparent);
  color: var(--dsw-alias-label-primary); font-size: 13px; line-height: 1.5;
}
.wa-toast-icon { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px; border-radius: 50%; background: color-mix(in srgb, var(--dsw-alias-state-success-primary) 15%, transparent); color: var(--dsw-alias-state-success-primary); }
.wa-modal-overlay { position: fixed; inset: 0; z-index: 1000; display: flex; align-items: center; justify-content: center; padding: 20px; background: var(--dsw-alias-bg-mask-1); backdrop-filter: blur(3px); }
.wa-modal {
  width: min(440px, calc(100vw - 32px)); box-sizing: border-box; padding: 22px; border-radius: 15px;
  background: var(--dsw-alias-bg-layer-3); border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 20px 56px color-mix(in srgb, var(--dsw-alias-label-primary) 18%, transparent);
  color: var(--dsw-alias-label-primary); font-family: inherit;
}
.wa-modal-icon { display: inline-flex; align-items: center; justify-content: center; width: 40px; height: 40px; border-radius: 11px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.wa-modal-icon.is-danger { color: var(--dsw-alias-state-error-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 30%, transparent); background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.wa-modal-title { margin: 14px 0 0; font-size: 17px; line-height: 1.4; font-weight: 650; color: var(--dsw-alias-label-primary); }
.wa-modal-body { margin: 8px 0 0; font-size: 13px; line-height: 1.7; color: var(--dsw-alias-label-secondary); }
.wa-modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 22px; }
.wa-modal-actions .wa-btn { min-width: 76px; }
@media (max-width: 760px) {
  .wa-workbench { padding: 16px; }
  .wa-list-pane { flex-basis: 220px; }
  .wa-detail-pane { padding: 20px; }
  .wa-detail-head { flex-direction: column; gap: 8px; }
}
.wa-tabs, .wa-flex { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.wa-tabs { margin-top: 10px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
.wa-tabs button, .wa-tree { appearance: none; color: inherit; font: inherit; cursor: pointer; background: none; border: 0; padding: 9px 6px; border-bottom: 2px solid transparent; }
.wa-tabs button[aria-current] { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); font-weight: 600; }
.wa-scroll { overflow: auto; min-height: 0; padding: 20px 22px; overflow-wrap: anywhere; }
.wa-grow { flex: 1 1 180px; min-width: 0; }
.wa-flex select.wa-input { width: auto; max-width: 100%; }
.wa-path { font-size: 13px; color: var(--dsw-alias-label-secondary); margin: 4px 0; user-select: text; }
.wa-rules h2 { margin: 0; font-size: 16px; }
.wa-rules hr { border: 0; border-top: 1px solid var(--dsw-alias-border-l2); margin: 24px 0; }
.wa-rules .wa-path { margin: 8px 0 16px; }
.wa-preview, .wa-filter { margin: 18px 0; }
.wa-unlisted-only { gap: 6px; font-size: 13px; cursor: pointer; }
.wa-unlisted-only input { margin: 0; accent-color: var(--dsw-alias-brand-primary); }
.wa-group { border-top: 1px solid var(--dsw-alias-border-l1); }
.wa-group summary, .wa-tree { padding: 13px 2px; text-align: left; width: 100%; font-weight: 600; cursor: pointer; }
.wa-group .wa-count, .wa-category-name .wa-good { margin-left: 10px; }
.wa-group summary:hover, .wa-tree:hover { background: var(--dsw-alias-interactive-bg-hover); }
.wa-project-wrap { border-top: 1px dashed var(--dsw-alias-border-l1); }
.wa-project, .wa-finding { padding: 10px 14px; user-select: text; }
.wa-project-files { margin: 0 14px 10px 28px; padding: 8px 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
.wa-file-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 3px 0; font-size: 13px; }
.wa-file-name { min-width: 0; overflow-wrap: anywhere; }
.wa-finding, .wa-report { white-space: pre-wrap; user-select: text; }
.wa-good, .wa-review { font-size: 13px; color: var(--dsw-alias-state-success-primary); }
.wa-review { color: var(--dsw-alias-state-error-primary); }
@media (max-width: 640px) {
  .wa-workbench { padding: 12px; }
  .wa-tabs { gap: 4px; }
  .wa-tabs button { padding: 7px 4px; font-size: 13px; }
  .wa-scroll { padding: 14px; }
  .wa-form-actions { flex-wrap: wrap; }
  .wa-scope { grid-template-columns: minmax(0, 1fr) auto; }
  .wa-scope label { grid-column: 1 / -1; }
  .wa-columns { flex-direction: column; }
  .wa-list-pane { flex: 0 0 auto; max-height: 240px; }
  .wa-divider { flex: 0 0 1px; width: auto; height: 1px; }
  .wa-detail-pane { padding: 18px 16px; }
}
`;

    exports.inject = ["slots", "locale"];
    exports.apply = apply;

    return module.exports;
  },
});
