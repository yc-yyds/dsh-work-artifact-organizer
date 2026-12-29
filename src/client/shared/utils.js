// Shared formatting, translation, clipboard, and markdown audit helpers.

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

function normalizeCategoryName(value) {
  return String(value || "").trim().normalize("NFC").toLowerCase();
}

function fileTypeBadge(typeOrName) {
  let type = typeOrName || "other";
  if (typeof type === "string" && type.includes(".")) {
    const ext = type.slice(type.lastIndexOf(".")).toLowerCase();
    if ([".docx", ".doc", ".odt", ".rtf"].includes(ext)) type = "word";
    else if (ext === ".pdf") type = "pdf";
    else if ([".xlsx", ".xls", ".ods", ".csv", ".tsv"].includes(ext)) type = "sheet";
    else if ([".pptx", ".ppt", ".odp"].includes(ext)) type = "slides";
    else if ([".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg", ".tif", ".tiff", ".avif"].includes(ext)) type = "image";
    else if ([".md", ".markdown", ".txt", ".html", ".htm", ".tex", ".rst"].includes(ext)) type = "text";
    else if ([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".mp4", ".webm", ".mov", ".mkv"].includes(ext)) type = "media";
    else type = "other";
  }
  const map = {
    word: { text: "DOC", tone: "doc" },
    pdf: { text: "PDF", tone: "pdf" },
    sheet: { text: "XLS", tone: "xls" },
    slides: { text: "PPT", tone: "ppt" },
    image: { text: "IMG", tone: "img" },
    text: { text: "TXT", tone: "txt" },
    media: { text: "AV", tone: "media" },
  };
  return map[type] || { text: "FILE", tone: "other" };
}

async function copyText(value) {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function formatBytes(size) {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return "";
  if (size < 1024) return size + " B";
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + " KB";
  if (size < 1024 * 1024 * 1024) return (size / (1024 * 1024)).toFixed(1) + " MB";
  return (size / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

function formatDateTime(value) {
  if (typeof value === "string") value = Date.parse(value);
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function archiveSessionName(t, record) {
  if (record && record.sessionTitle) return record.sessionTitle;
  if (record && record.sessionId) {
    return translate(t, "archive.library.sessionFallback", { id: record.sessionId });
  }
  return translate(t, "archive.library.noSession");
}

function groupArchiveVersions(archives) {
  const groups = new Map();
  for (const record of archives) {
    const key = record.groupId || record.id;
    if (!groups.has(key)) groups.set(key, { groupId: key, versions: [] });
    groups.get(key).versions.push(record);
  }
  return [...groups.values()].map((group) => {
    group.versions.sort((left, right) => (right.version || 0) - (left.version || 0));
    return { ...group, latest: group.versions[0] };
  });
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
