/**
 * dsh-work-artifact-organizer — DeepSeek Harness (DSH) host plugin.
 *
 * Contributions on activation:
 *  1. Registers the bundled `work-artifact-organizer` skill through
 *     `ctx.skills.register(...)`, so every session of the profile sees it in
 *     the skill catalog and can load it with the `skill` tool.
 *  2. Registers the read-only `work_artifact_audit` tool through
 *     `ctx.tools.register(...)`. It reproduces the checks of the bundled
 *     `scripts/audit.py` in Node (same output lines, no Python needed) and
 *     never moves, deletes, or modifies files.
 *  3. Registers `work_artifact_categories`, a read-only tool returning the
 *     saved level-1 category definitions for the archive skill.
 *  4. Opens the plugin-private category store and exposes CRUD routes for the
 *     Client workbench under `/api/work-artifact-organizer/categories/*`.
 *
 * The plugin has zero npm dependencies: Node built-ins plus the injected
 * harness services (`skills`, `tools`, `workingDirectory`, `storageDomain`)
 * and the optional `connection` service that carries the workbench routes.
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CategoryError,
  createCategoryStore,
  FALLBACK_CATEGORY_NAME,
  isDefaultOnly,
  fallbackRecord,
  revision,
  publicCategory,
} from "./category-store.js";

export const name = "dsh-work-artifact-organizer";

/** Services this plugin requires; the fiber stays pending until they exist. */
export const inject = ["skills", "tools", "workingDirectory", "storageDomain"];

const SKILL_NAME = "work-artifact-organizer";
const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_VERSION = JSON.parse(readFileSync(join(PLUGIN_DIR, "package.json"), "utf8")).version;
const SKILL_DIR = join(PLUGIN_DIR, "skill", SKILL_NAME);
const SKILL_FILE = join(SKILL_DIR, "SKILL.md");
const INDEX_NAME = "工作区目录.md";
const TOOL_NAME = "work_artifact_audit";
const CATEGORIES_TOOL_NAME = "work_artifact_categories";
const CATEGORY_API_PREFIX = "/api/work-artifact-organizer/categories";
/**
 * Built-in category folders recognized by the read-only audit. Workspace index
 * links add any temporary or custom categories; keep in sync with
 * `scripts/audit.py`.
 */
const BASE_CATEGORIES = [
  "学习与课程",
  "校园事务",
  "工具与维护",
  "网页与动画",
  "together work",
  "其他",
];
const SKIP_ROOT_NAMES = new Set([".git", "AGENTS.md", INDEX_NAME]);

/**
 * Minimal YAML-frontmatter parser for SKILL.md files, mirroring the format
 * consumed by the skills service: only `name`, `description` and `whenToUse`
 * scalar fields are extracted. Returns { data, body }.
 */
function parseFrontmatter(text) {
  const firstLineEnd = text.indexOf("\n");
  const isFenced = firstLineEnd >= 0 && text.slice(0, firstLineEnd).replace(/\r$/, "") === "---";
  if (!isFenced) return { data: {}, body: text.trim() };
  const end = text.indexOf("\n---", firstLineEnd + 1);
  const body = end === -1 ? "" : text.slice(end + 4).trim();
  const header = text.slice(firstLineEnd + 1, end === -1 ? text.length : end);
  const data = {};
  for (const rawLine of header.split("\n")) {
    const line = rawLine.trim();
    const match = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key === "name" || key === "description" || key === "whenToUse") data[key] = value;
  }
  return { data, body };
}

// ---------------------------------------------------------------------------
// Read-only workspace index audit (port of scripts/audit.py)
// ---------------------------------------------------------------------------

function splitParts(value) {
  const pattern = process.platform === "win32" ? /[\\/]+/ : /\/+/;
  return value.split(pattern).filter((part) => part.length > 0 && part !== ".");
}

function isAnchor(value) {
  if (process.platform === "win32") return win32.isAbsolute(value) || /^[A-Za-z]:/.test(value);
  return posix.isAbsolute(value);
}

function decodeHref(href) {
  const raw = href.split("#")[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    // Python's urllib.parse.unquote keeps malformed escapes; keep the text too.
    return raw;
  }
}

// Both entry points drive the same filesystem checks. A failed synchronous
// operation is thrown inside the generator, just like a rejected promise.
const syncIO = { lstat: lstatSync, readFile: readFileSync, readdir: readdirSync };
const asyncIO = { lstat, readFile, readdir };

function runSync(iterator) {
  let step = iterator.next();
  while (!step.done) step = iterator.next(step.value);
  return step.value;
}

async function runAsync(iterator, signal) {
  signal?.throwIfAborted();
  let step = iterator.next();
  while (!step.done) {
    let value;
    try {
      value = await step.value;
    } catch (error) {
      step = iterator.throw(error);
      continue;
    }
    signal?.throwIfAborted();
    step = iterator.next(value);
  }
  return step.value;
}

export function auditWorkspace(rootArg) {
  return runSync(scanWorkspace(rootArg, syncIO));
}

function auditForSession(rootArg, signal) {
  return runAsync(scanWorkspace(rootArg, asyncIO, signal), signal);
}

function* checkPath(path, io) {
  const chain = [];
  for (let cursor = path; dirname(cursor) !== cursor; cursor = dirname(cursor)) chain.push(cursor);
  let info;
  for (const current of chain.reverse()) {
    info = yield io.lstat(current);
    if (info.isSymbolicLink()) {
      throw new CategoryError("linked_path", "已停止读取，路径中存在符号链接或目录联接。", undefined, 409);
    }
  }
  return info ?? (yield io.lstat(path));
}

function* readIndex(root, io, signal) {
  const index = join(root, INDEX_NAME);
  const info = yield io.lstat(index);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new CategoryError("linked_path", "索引必须是普通文件，不能是目录或链接。", undefined, 409);
  }
  return (yield io.readFile(index, { encoding: "utf8", signal })).replace(/^\uFEFF/, "");
}

// Inline Markdown destinations only. Ignore examples and respect balanced
// parentheses, escaped punctuation, angle brackets and optional titles.
function* indexLinks(content) {
  let fence;
  for (let line of content.split(/\r?\n/)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    if (/^(?: {4}|\t)/.test(line) && !line.trimStart().match(/^[-*+]\s/)) continue;
    line = line.replace(/(\x60+).*?\1/g, "");
    for (let start = line.indexOf("]("); start >= 0; start = line.indexOf("](", start + 2)) {
      let depth = 1;
      const begin = start + 2;
      let angle = line[begin] === "<";
      let quote = "";
      for (let i = begin; i < line.length; i++) {
        const ch = line[i];
        if (ch === "\\" && /[()\\\x22\x27]/.test(line[i + 1] ?? "")) { i++; continue; }
        if (angle) { if (ch === ">") angle = false; continue; }
        if (quote) { if (ch === quote) quote = ""; continue; }
        if ((ch === '"' || ch === "'") && /\s/.test(line[i - 1])) { quote = ch; continue; }
        if (ch === "(") depth++;
        if (ch !== ")" || --depth !== 0) continue;
        const href = line.slice(begin, i).trim().replace(/\s+(?:"[^"]*"|'[^']*'|\([^()]*\))$/, "")
          .replace(/^<(.+)>$/, "$1").replace(/\\([()])/g, "$1");
        if (href && !/^(?:#|https?:)/i.test(href)) yield href;
        start = i - 1;
        break;
      }
      if (depth) break;
    }
  }
}

const ignoredFolders = new Set(["node_modules", "__pycache__", "dist", "build", "coverage", "tmp", "temp", "venv"]);
function candidate(name) {
  return !name.startsWith(".") && !SKIP_ROOT_NAMES.has(name) && !ignoredFolders.has(name.toLowerCase());
}

function* linkTargets(content, root, io) {
  const targets = [];
  const directories = new Map();
  for (const href of indexLinks(content)) {
    const decoded = decodeHref(href);
    const parts = splitParts(decoded);
    if (isAnchor(decoded) || parts.includes("..") || !parts.length || decoded.includes("\0")) {
      targets.push({ href });
      continue;
    }
    let category = parts.length >= 3 || decoded.endsWith("/");
    if (!category && parts.length <= 2) {
      let prefix = root;
      for (const part of parts) {
        prefix = join(prefix, part);
        if (!directories.has(prefix)) {
          try {
            const info = yield io.lstat(prefix);
            directories.set(prefix, info.isDirectory() && !info.isSymbolicLink());
          } catch (error) {
            if (!["ENOENT", "ENOTDIR", "EINVAL", "ENAMETOOLONG", "ERR_INVALID_ARG_VALUE"].includes(error.code)) throw error;
            directories.set(prefix, false);
          }
        }
        category = directories.get(prefix);
        if (!category) break;
      }
    }
    targets.push({ href, parts, category });
  }
  return targets;
}

function* locateIndex(root, io, signal, browse) {
  yield* checkPath(root, io);
  const backup = join(root, "备份");
  let exists = false;
  try {
    const info = yield io.lstat(backup);
    if (info.isSymbolicLink()) throw new CategoryError("linked_path", "备份目录是链接，已停止读取。", undefined, 409);
    exists = info.isDirectory();
    if (exists) return { root: backup, content: yield* readIndex(backup, io, signal), archive: true };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (browse && exists) return { root: backup, archive: true, missing: true };
  try {
    return { root, content: yield* readIndex(root, io, signal), archive: false };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function* discover(rootArg, io, signal) {
  if (typeof rootArg !== "string" || !rootArg.trim()) return [];
  const found = yield* locateIndex(resolve(rootArg), io, signal, false);
  if (!found) return [];
  const names = new Set();
  const seen = new Set();
  for (const { parts, category } of yield* linkTargets(found.content, found.root, io)) {
    if (!category || !candidate(parts[0])) continue;
    const name = parts[0];
    const key = process.platform === "win32" ? name.toLowerCase() : name;
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const info = yield io.lstat(join(found.root, name));
      if (info.isDirectory() && !info.isSymbolicLink()) names.add(name);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return [...names];
}

export function discoverWorkspaceCategories(rootArg) {
  try { return runSync(discover(rootArg, syncIO)); } catch { return []; }
}

function sortedEntries(entries) {
  const key = (name) => process.platform === "win32" ? name.toLowerCase() : name;
  return entries.sort((a, b) => key(a.name) < key(b.name) ? -1 : key(a.name) > key(b.name) ? 1 : 0);
}

function* scanWorkspace(rootArg, io, signal, browse) {
  const isWin = process.platform === "win32";
  const normKey = (value) => (isWin ? value.toLowerCase() : value);
  const root = resolve(rootArg);
  const index = join(root, INDEX_NAME);
  let content;
  try {
    const info = yield* checkPath(root, io);
    if (!info.isDirectory()) throw new Error(`工作区根目录不存在或不是目录：${root}`);
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") {
      throw new Error(`工作区根目录不存在或不是目录：${root}`);
    }
    throw error;
  }
  try {
    content = browse ? browse.content ?? "" : yield* readIndex(root, io, signal);
  } catch (error) {
    if (error?.code === "ENOENT") throw new Error(`找不到工作区目录.md：${index}`);
    throw error;
  }

  // Discover custom categories from folder links and project-level links.
  const categories = new Set(BASE_CATEGORIES.map(normKey));
  const targets = yield* linkTargets(content, root, io);
  for (const { category, parts } of targets) {
    if (category) categories.add(normKey(parts[0]));
  }

  // Reuse the two levels we already have to enumerate. Never cache across runs.
  const archiveRoot = browse?.archive || basename(root) === "备份";
  const entries = sortedEntries(yield io.readdir(root, { withFileTypes: true }));
  const children = new Map();
  const known = new Map();
  for (const entry of entries) {
    const name = entry.name;
    known.set(name, entry);
    if (archiveRoot && candidate(name)) categories.add(normKey(name));
    if (SKIP_ROOT_NAMES.has(name) || !categories.has(normKey(name)) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    const items = sortedEntries(yield io.readdir(join(root, name), { withFileTypes: true }));
    children.set(name, items);
    for (const item of items) known.set(name + sep + item.name, item);
  }

  const links = new Set();
  const coveredProjects = new Set();
  const invalidLinkPaths = [];
  const manualReview = [];
  const skippedLinks = [];
  const inPlace = [];
  const categoryLooseFiles = [];
  const unlistedProjects = [];
  const report = [];
  for (const { href, parts } of targets) {
    if (!parts) {
      manualReview.push(href);
      report.push(`需人工核对 ${href}`);
      continue;
    }
    const rel = parts.join(sep);
    let prefix = "";
    let info;
    for (const part of parts) {
      prefix = prefix ? prefix + sep + part : part;
      if (!known.has(prefix)) {
        // Deeper paths and different casing require a real filesystem check.
        // Stop at the first missing component or link, including junctions.
        try {
          info = yield io.lstat(join(root, prefix));
        } catch (error) {
          if (!["ENOENT", "ENOTDIR", "EINVAL", "ENAMETOOLONG", "ERR_INVALID_ARG_VALUE"].includes(error.code)) throw error;
          info = null;
        }
        known.set(prefix, info);
      } else {
        info = known.get(prefix);
      }
      if (!info || info.isSymbolicLink()) break;
    }
    if (!info) {
      invalidLinkPaths.push(rel);
      report.push(`失效 ${rel}`);
    } else if (info.isSymbolicLink()) {
      skippedLinks.push(rel);
      report.push(`跳过链接 ${rel}`);
    } else {
      links.add(normKey(rel));
      if (parts.length >= 2) coveredProjects.add(normKey(parts[0] + sep + parts[1]));
    }
  }

  for (const { name } of entries) {
    if (SKIP_ROOT_NAMES.has(name)) continue;
    if (!children.has(name)) {
      inPlace.push(name);
      report.push(`原位保留，核对用途 ${name}`);
      continue;
    }
    for (const child of children.get(name)) {
      const rel = name + sep + child.name;
      if (child.isSymbolicLink()) {
        skippedLinks.push(rel);
        report.push(`跳过链接 ${rel}`);
      } else if (child.isFile()) {
        categoryLooseFiles.push(rel);
        report.push(`分类散件 ${rel}`);
      } else if (!coveredProjects.has(normKey(rel))) {
        unlistedProjects.push(rel);
        report.push(`未列项目 ${rel}`);
      }
    }
  }

  if (browse) {
    browse.groups = [];
    for (const [name, items] of children) {
      const projects = [];
      for (const item of items) {
        if (!item.isDirectory() || item.isSymbolicLink()) continue;
        const path = join(root, name, item.name);
        const info = yield io.lstat(path);
        if (info.isSymbolicLink() || !info.isDirectory()) continue;
        projects.push({ name: item.name, path, modified: info.mtimeMs,
          listed: coveredProjects.has(normKey(join(name, item.name))) });
      }
      browse.groups.push({ name, projects });
    }
  }
  const errors = invalidLinkPaths.length;
  report.push(`有效路径 ${links.size}，失效链接 ${errors}`);
  return {
    root,
    index,
    validPaths: links.size,
    invalidLinks: errors,
    invalidLinkPaths,
    manualReview,
    skippedLinks,
    inPlace,
    categoryLooseFiles,
    unlistedProjects,
    report: report.join("\n"),
  };
}

const OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    root: { type: "string" },
    index: { type: "string" },
    validPaths: { type: "integer" },
    invalidLinks: { type: "integer" },
    invalidLinkPaths: { type: "array", items: { type: "string" } },
    manualReview: { type: "array", items: { type: "string" } },
    skippedLinks: { type: "array", items: { type: "string" } },
    inPlace: { type: "array", items: { type: "string" } },
    categoryLooseFiles: { type: "array", items: { type: "string" } },
    unlistedProjects: { type: "array", items: { type: "string" } },
    report: { type: "string" },
  },
  required: [
    "root",
    "index",
    "validPaths",
    "invalidLinks",
    "invalidLinkPaths",
    "manualReview",
    "skippedLinks",
    "inPlace",
    "categoryLooseFiles",
    "unlistedProjects",
    "report",
  ],
};

function createTool(ctx) {
  return {
    name: TOOL_NAME,
    description:
      "Read-only audit of a work-artifact workspace. Reads 工作区目录.md at the workspace root and reports: "
      + "valid relative links, broken links, links needing manual review, skipped symlinked paths, root items kept "
      + "in place, loose files directly inside a category, and category child projects not listed in the index. "
      + "It never moves, deletes, or edits files. Pass root to choose the workspace; omit it to audit the current "
      + "session working directory.",
    parameters: {
      type: "object",
      properties: {
        root: {
          type: "string",
          description:
            "Workspace root directory that contains 工作区目录.md. Accepts an absolute path or a path relative "
            + "to the current session working directory. Omit to audit the current session working directory.",
        },
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    async execute(args, exec) {
      const input = args === undefined || args === null ? {} : args;
      if (typeof input !== "object" || Array.isArray(input)) {
        throw new Error(`${TOOL_NAME}: arguments must be an object`);
      }
      const rawRootArg = input.root;
      if (rawRootArg !== undefined && typeof rawRootArg !== "string") {
        throw new Error(`${TOOL_NAME}: root must be a string`);
      }
      const rawRoot = rawRootArg?.trim() ?? "";
      let root;
      if (rawRoot !== "" && isAbsolute(rawRoot)) {
        root = rawRoot;
      } else {
        const sessionCwd = exec?.agent !== undefined
          ? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
          : process.cwd();
        root = rawRoot === "" ? sessionCwd : resolve(sessionCwd, rawRoot);
      }
      return auditForSession(root, exec?.signal);
    },
  };
}

// ---------------------------------------------------------------------------
// Saved category definitions: assistant tool + workbench HTTP routes
// ---------------------------------------------------------------------------

function formatCategoriesText(categories, fallbackCategory, customized = false) {
  if (categories.length === 0 || isDefaultOnly(categories)) {
    return [
      categories.length === 0
        ? "当前没有已保存的一级分类。"
        : "当前只有内置默认分类「其他」，还没有自定义分类规则。",
      "这不代表所有成果都要放进「其他」：先只读查看工作区的一级目录和 备份\\工作区目录.md。若工作区已有明确、仍适用的一级目录，就沿用；若没有，可按本次成果内容临时归类。",
      `确实无法判断归属或暂不适合单列的成果，再归入 备份\\${fallbackCategory}\\<二级任务或项目>\\。`,
      "工作台中的分类定义由用户维护；不要自动把临时分类写回工作台。",
    ].join("\n");
  }
  const lines = [
    customized
      ? "已保存的一级分类（这些是用户明确设置或确认的规则，优先按名称和说明归类）："
      : "当前可参考的分类：",
    ...categories.map((category) => `- ${category.name}：${category.description.replace(/\s*\n\s*/g, " ")}`),
    "",
    `确实没有匹配的成果，归入「备份」下的「${fallbackCategory}」分类，再按任务或项目建立二级文件夹。`,
    "不要擅自改写已保存的分类定义；如有需要可建议用户在分类定义工作台补充。",
  ];
  return lines.join("\n");
}

const CATEGORY_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    categories: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string" },
          description: { type: "string" },
        },
        required: ["name", "description"],
      },
    },
    fallbackCategory: { type: "string" },
    customized: { type: "boolean" },
  },
  required: ["categories", "fallbackCategory", "customized"],
};

// Registry access is optional for headless profiles. The workbench selection
// is never used to infer the workspace of a conversation.
function workspaceAccess(ctx) {
  let registry;
  if (typeof ctx.inject === "function") {
    ctx.inject(["workspaceRegistry"], (scoped) => {
      const current = scoped.get("workspaceRegistry");
      registry = current;
      return () => {
        if (registry === current) registry = undefined;
      };
    });
  } else {
    registry = ctx.get?.("workspaceRegistry");
  }
  return {
    choices() {
      if (!registry) return [];
      return registry.list().map(({ id, title, defaultEnvironmentId }) => ({
        id: typeof id === "string" ? id : String(id ?? ""),
        title: typeof title === "string" ? title : "",
        path: typeof registry.environments?.mainDirectory === "function"
          ? String(registry.environments.mainDirectory(defaultEnvironmentId) ?? "")
          : "",
      })).filter((item) => item.id !== "");
    },
    pathOf(id) {
      if (!registry || typeof registry.environments?.mainDirectory !== "function") return "";
      const target = typeof registry.get === "function" ? registry.get(id) : undefined;
      if (!target) return "";
      try {
        return String(registry.environments.mainDirectory(target.defaultEnvironmentId) ?? "");
      } catch {
        return "";
      }
    },
    validate(body) {
      const id = body.workspaceId;
      if (id === undefined || id === "") return "";
      if (typeof id !== "string" || !id.trim()) {
        throw new CategoryError("invalid_input", "工作区 ID 无效。", "workspaceId");
      }
      if (!registry?.get(id)) {
        throw new CategoryError("workspace_unavailable", "工作区不可用，请刷新后重新选择。", "workspaceId", 404);
      }
      return id;
    },
    async forAgent(exec) {
      const current = registry;
      const agent = exec?.agent;
      if (!current || !agent) return "";
      const sessionId = agent.session?.header?.id ?? agent.session?.id;
      const owner = sessionId && current.resolveBySession(sessionId);
      if (owner) return owner.id;
      const cwd = await ctx.workingDirectory.ensure(agent, exec.signal);
      const matches = await current.findByMainDirectory(cwd);
      return matches.length === 1 ? matches[0].id : "";
    },
  };
}

function createCategoriesTool(store, workspaces) {
  return {
    name: CATEGORIES_TOOL_NAME,
    description:
      "Read-only: returns the level-1 category definitions (name and description) saved in the Work Artifact "
      + "Organizer's 分类定义工作台 for this session's DSH workspace, or shared rules if none are set. "
      + "Call this before archiving a new task. The built-in default category 其他 is preinstalled and can be edited or deleted. "
      + "When customized is true, the saved categories are user preferences and should guide first-level backup folders. "
      + "When customized is false (the list is empty or contains only the untouched built-in default), do not treat 其他 as a "
      + "complete taxonomy: first inspect the workspace and its directory index read-only, reuse clear existing first-level "
      + "folders, or temporarily group the current deliverables by content; choose the returned fallbackCategory only when nothing else fits. Use "
      + `备份\\<fallbackCategory>\\<task or project> only for items that truly cannot be classified. Categories are returned in creation order. The tool never creates, `
      + "renames, deletes, or moves files or category definitions.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: CATEGORY_OUTPUT_SCHEMA,
      render: (_args, value) => [
        { type: "text", text: formatCategoriesText(value.categories, value.fallbackCategory, value.customized) },
      ],
    },
    async execute(_args, exec) {
      const records = await store.forSession(await workspaces.forAgent(exec));
      const categories = records.map((record) => ({ name: record.name, description: record.description }));
      return {
        categories,
        fallbackCategory: fallbackRecord(records)?.name ?? FALLBACK_CATEGORY_NAME,
        customized: !isDefaultOnly(categories),
      };
    },
  };
}

function jsonResponse(payload, status = 200) {
  return Response.json({ ...payload, pluginVersion: PLUGIN_VERSION }, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function apiSuccess(categories, extra = {}) {
  return jsonResponse({
    ok: true,
    ...extra,
    categories: categories.map(publicCategory),
    fallbackId: fallbackRecord(categories)?.id ?? null,
    revision: revision(categories),
  });
}

function apiError(error) {
  if (error instanceof CategoryError) {
    const payload = { code: error.code, message: error.message };
    if (typeof error.field === "string") payload.field = error.field;
    return jsonResponse({ ok: false, error: payload }, error.status);
  }
  console.error(`[${name}] unexpected API error:`, error);
  return jsonResponse(
    { ok: false, error: { code: "internal_error", message: "操作失败，请稍后重试。" } },
    500,
  );
}

async function readJsonObject(request, { allowEmpty = false } = {}) {
  let text;
  try {
    text = await request.text();
  } catch {
    throw new CategoryError("bad_json", "请求内容不是有效的 JSON。", undefined, 400);
  }
  if (text.length > 18 * 1024 * 1024) throw new CategoryError("bad_rules", "请求过大。", undefined, 413);
  if (allowEmpty && text.trim() === "") return {};
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new CategoryError("bad_json", "请求内容不是有效的 JSON。", undefined, 400);
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new CategoryError("invalid_input", "请求内容格式不正确。", undefined, 400);
  }
  // Existing API callers without a version can still use the original routes.
  if (body.clientVersion !== undefined && body.clientVersion !== PLUGIN_VERSION) {
    throw new CategoryError("version_mismatch", "插件版本不一致，请完整退出并重新打开 DSH。", undefined, 409);
  }
  return body;
}

function createCategoryRoutes(store, workspaces) {
  async function customizedFor(workspaceId, categories) {
    let effective = categories;
    if (workspaceId && categories.length === 0) effective = await store.list("");
    return !isDefaultOnly(effective);
  }
  async function autoCategoriesFor(workspaceId, signal) {
    if (!workspaceId) return { autoCategories: [] };
    const path = workspaces.pathOf(workspaceId);
    if (!isAbsolute(path)) return { autoCategories: [] };
    try {
      return { autoCategories: await runAsync(discover(path, asyncIO, signal), signal) };
    } catch (error) {
      return { autoCategories: [], discoveryWarning: error.code === "linked_path" ? "linked_path" : "archive_error" };
    }
  }
  return {
    rules: async (request) => {
      try {
        const body = await readJsonObject(request);
        const workspaceId = workspaces.validate(body);
        const { categories, ...extra } = await store.changeRules(body, workspaceId);
        try {
          return apiSuccess(categories, { ...extra, customized: await customizedFor(workspaceId, categories) });
        } catch {
          return apiSuccess(categories, { ...extra, inheritanceUnavailable: true });
        }
      } catch (error) {
        return apiError(error);
      }
    },
    archive: async (request) => {
      try {
        const workspaceId = workspaces.validate(await readJsonObject(request));
        const path = workspaceId && workspaces.pathOf(workspaceId);
        if (!path || !isAbsolute(path)) throw new CategoryError("workspace_unavailable", "请选择有效工作区。", "workspaceId", 404);
        const { signal } = request;
        const browse = await runAsync(locateIndex(resolve(path), asyncIO, signal, true), signal);
        if (!browse) return apiSuccess([], { archive: null });
        const audit = await runAsync(scanWorkspace(browse.root, asyncIO, signal, browse), signal);
        return apiSuccess([], { archive: { audit, groups: browse.groups, missing: !!browse.missing, backup: browse.archive } });
      } catch (error) {
        return apiError(error instanceof CategoryError ? error : new CategoryError("archive_error", "无法读取归档目录，请检查访问权限。", undefined, 503));
      }
    },
    list: async (request) => {
      try {
        const body = request.body === null ? {} : await readJsonObject(request, { allowEmpty: true });
        const workspaceId = workspaces.validate(body);
        const discovery = await autoCategoriesFor(workspaceId, request.signal);
        if (body.includeWorkspaces === true) {
          const rawChoices = workspaces.choices();
          const { records, sharedCount, counts } = await store.listWithSummary(
            workspaceId,
            rawChoices.map((item) => item.id),
          );
          return apiSuccess(records, {
            customized: await customizedFor(workspaceId, records),
            ...discovery,
            workspaces: rawChoices.map((item) => ({
              ...item,
              categoryCount: counts[item.id] ?? 0,
            })),
            sharedCount,
          });
        }
        const records = await store.list(workspaceId);
        return apiSuccess(records, {
          customized: await customizedFor(workspaceId, records),
          ...discovery,
        });
      } catch (error) {
        return apiError(error);
      }
    },
    create: async (request) => {
      try {
        const body = await readJsonObject(request);
        const workspaceId = workspaces.validate(body);
        const { category, categories } = await store.create(body, workspaceId);
        return apiSuccess(categories, {
          customized: await customizedFor(workspaceId, categories),
          category: publicCategory(category),
        });
      } catch (error) {
        return apiError(error);
      }
    },
    update: async (request) => {
      try {
        const body = await readJsonObject(request);
        const workspaceId = workspaces.validate(body);
        const { category, categories } = await store.update(body, workspaceId);
        return apiSuccess(categories, {
          customized: await customizedFor(workspaceId, categories),
          category: publicCategory(category),
        });
      } catch (error) {
        return apiError(error);
      }
    },
    delete: async (request) => {
      try {
        const body = await readJsonObject(request);
        const workspaceId = workspaces.validate(body);
        const { categories } = await store.remove(body.id, workspaceId);
        // Deletion has committed. A failed inheritance lookup must not make
        // the client retry a deletion which already succeeded.
        try {
          return apiSuccess(categories, { customized: await customizedFor(workspaceId, categories) });
        } catch {
          return apiSuccess(categories, { inheritanceUnavailable: true });
        }
      } catch (error) {
        return apiError(error);
      }
    },
    "copy-shared": async (request) => {
      try {
        const body = await readJsonObject(request);
        const workspaceId = workspaces.validate(body);
        const { categories } = await store.copyFromShared(workspaceId);
        return apiSuccess(categories, { customized: await customizedFor(workspaceId, categories) });
      } catch (error) {
        return apiError(error);
      }
    },
  };
}

function registerCategoryRoutes(ctx, connection, store, workspaces) {
  const routes = createCategoryRoutes(store, workspaces);
  for (const [route, fetchRoute] of Object.entries(routes)) {
    const path = `${CATEGORY_API_PREFIX}/${route}`;
    ctx.effect(
      () => connection.fetch.register({
        path,
        methods: ["POST"],
        requestBody: "buffered",
        fetch: (request) => fetchRoute(request),
      }),
      `${name}: route ${path}`,
    );
  }
}

function installCategoryRoutes(ctx, store, workspaces) {
  const register = (scoped) => {
    const connection = typeof scoped.get === "function" ? scoped.get("connection") : undefined;
    if (connection && typeof connection.fetch?.register === "function") {
      registerCategoryRoutes(scoped, connection, store, workspaces);
    }
  };
  if (typeof ctx.inject === "function") {
    // `connection` is optional: profiles without a web connection keep the
    // skill, both tools, and storage working, and routes appear once ready.
    ctx.inject(["connection"], register);
  } else {
    register(ctx);
  }
}

export function apply(ctx) {
  const raw = readFileSync(SKILL_FILE, "utf8");
  const { data, body } = parseFrontmatter(raw);
  const description = data.description?.trim()
    || "Work artifact organizer for DeepSeek Harness: archive finished work by topic and audit workspace indexes.";
  const skill = {
    name: data.name?.trim() || SKILL_NAME,
    description,
    ...(data.whenToUse?.trim() ? { whenToUse: data.whenToUse.trim() } : {}),
    // Filesystem skills carry the frontmatter-stripped body; mirror that here.
    content: body,
    source: "dsh-work-artifact-organizer",
    metadata: { version: PLUGIN_VERSION, origin: "Codex skill" },
    resourceBase: { kind: "directory", path: SKILL_DIR },
  };

  const skillDisposer = ctx.skills.register(skill);
  ctx.effect(() => skillDisposer, `${name}: register skill ${skill.name}`);

  const tool = createTool(ctx);
  const toolDisposer = ctx.tools.register(tool);
  ctx.effect(() => toolDisposer, `${name}: register tool ${tool.name}`);

  const store = createCategoryStore(ctx.storageDomain);
  ctx.effect(() => () => store.close(), `${name}: close category store`);

  const workspaces = workspaceAccess(ctx);
  const categoriesTool = createCategoriesTool(store, workspaces);
  const categoriesToolDisposer = ctx.tools.register(categoriesTool);
  ctx.effect(() => categoriesToolDisposer, `${name}: register tool ${categoriesTool.name}`);

  installCategoryRoutes(ctx, store, workspaces);
}
