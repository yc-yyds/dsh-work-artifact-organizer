// @ts-check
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
 *     saved level-1 category definitions and archive folder/index settings.
 *  4. Registers `work_artifact_save_categories`, which saves assistant-chosen
 *     level-1 categories as formal workbench rules when the effective rules
 *     are still the untouched default (never overwrites user customizations).
 *  5. Registers `work_artifact_plan_reorg`, a read-only dry-run tool that
 *     validates proposed moves, detects conflicts and links, and hashes source
 *     files with SHA-256 without modifying the filesystem.
 *  6. Opens the plugin-private category store and exposes CRUD routes for the
 *     Client workbench under `/api/work-artifact-organizer/categories/*`.
 *
 * The plugin has zero npm dependencies: Node built-ins plus the injected
 * harness services (`skills`, `tools`, `workingDirectory`, `storageDomain`)
 * and the optional `connection` service that carries the workbench routes.
 */
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync } from "node:fs";
import { lstat, readFile, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, posix, resolve, sep, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CategoryError,
  createCategoryStore,
  DEFAULT_BACKUP_DIR,
  DEFAULT_INDEX_NAME,
  FALLBACK_CATEGORY_NAME,
  isDefaultOnly,
  fallbackRecord,
  revision,
  publicCategory,
  validateArchiveSettings,
} from "./category-store.js";

/**
 * @typedef {{ backupDir?: string, indexFile?: string }} AuditOptions
 * @typedef {{ name: string, kind: "file" | "dir", size?: number, modified?: number }} ProjectFileEntry
 * @typedef {{ name: string, path: string, modified: number, listed: boolean, files?: ProjectFileEntry[], totalEntries?: number }} ArchiveProject
 * @typedef {{ name: string, projects: ArchiveProject[] }} ArchiveGroup
 * @typedef {{ relPath: string, size: number, sha256: string }} ReorgFileHash
 * @typedef {{
 *   from: string,
 *   to: string,
 *   status: "ready" | "missing" | "conflict" | "linked" | "invalid",
 *   reason?: string,
 *   kind?: "file" | "dir",
 *   files: ReorgFileHash[],
 *   skippedLinks: string[],
 *   truncated?: boolean,
 * }} ReorgItem
 */

export const name = "dsh-work-artifact-organizer";

/** Services this plugin requires; the fiber stays pending until they exist. */
export const inject = ["skills", "tools", "workingDirectory", "storageDomain"];

const SKILL_NAME = "work-artifact-organizer";
const PLUGIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_VERSION = JSON.parse(readFileSync(join(PLUGIN_DIR, "package.json"), "utf8")).version;
const SKILL_DIR = join(PLUGIN_DIR, "skill", SKILL_NAME);
const SKILL_FILE = join(SKILL_DIR, "SKILL.md");
const TOOL_NAME = "work_artifact_audit";
const CATEGORIES_TOOL_NAME = "work_artifact_categories";
const SAVE_CATEGORIES_TOOL_NAME = "work_artifact_save_categories";
const PLAN_REORG_TOOL_NAME = "work_artifact_plan_reorg";
const ARCHIVE_TOOL_NAME = "work_artifact_archive";
const CATEGORY_API_PREFIX = "/api/work-artifact-organizer/categories";
const ARCHIVE_API_PREFIX = "/api/work-artifact-organizer/archive";
const MAX_PROJECT_FILES = 50;
const MAX_REORG_OPS = 500;
const MAX_REORG_FILES = 2000;
const MAX_REORG_BYTES = 256 * 1024 * 1024;
const IGNORED_FOLDERS = new Set(["node_modules", "__pycache__", "dist", "build", "coverage", "tmp", "temp", "venv"]);
const EXTERNAL_URI_SCHEME = /^(?:#|(?:https?|mailto|tel|ftps?|data):)/i;
const MISSING_FS_CODES = new Set(["ENOENT", "ENOTDIR", "EINVAL", "ENAMETOOLONG", "ERR_INVALID_ARG_VALUE"]);

/**
 * Minimal YAML-frontmatter parser for SKILL.md files, mirroring the format
 * consumed by the skills service: only `name`, `description` and `whenToUse`
 * scalar fields are extracted. Returns { data, body }.
 * @param {string} text
 * @returns {{ data: Record<string, string>, body: string }}
 */
function parseFrontmatter(text) {
  const firstLineEnd = text.indexOf("\n");
  const isFenced = firstLineEnd >= 0 && text.slice(0, firstLineEnd).replace(/\r$/, "") === "---";
  if (!isFenced) return { data: {}, body: text.trim() };
  const end = text.indexOf("\n---", firstLineEnd + 1);
  const body = end === -1 ? "" : text.slice(end + 4).trim();
  const header = text.slice(firstLineEnd + 1, end === -1 ? text.length : end);
  /** @type {Record<string, string>} */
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

/** @param {string} value */
function normKey(value) {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

/** @param {string} indexName */
function createSkipRootNames(indexName) {
  return new Set([".git", "AGENTS.md", indexName].map(normKey));
}

/** @param {string} value */
function splitParts(value) {
  const pattern = process.platform === "win32" ? /[\\/]+/ : /\/+/;
  return value.split(pattern).filter((part) => part.length > 0 && part !== ".");
}

/** @param {string} value */
function isAnchor(value) {
  if (process.platform === "win32") return win32.isAbsolute(value) || /^[A-Za-z]:/.test(value);
  return posix.isAbsolute(value);
}

/** @param {string} href */
function decodeHref(href) {
  const raw = href.split("#")[0];
  try {
    return decodeURIComponent(raw);
  } catch {
    // Python's urllib.parse.unquote keeps malformed escapes; keep the text too.
    return raw;
  }
}

/** @param {AuditOptions | undefined} options */
function normalizeAuditOptions(options) {
  const backupDir = options?.backupDir ?? DEFAULT_BACKUP_DIR;
  const indexName = options?.indexFile ?? DEFAULT_INDEX_NAME;
  return validateArchiveSettings({ backupDir, indexFile: indexName });
}

// Both entry points drive the same filesystem checks. A failed synchronous
// operation is thrown inside the generator, just like a rejected promise.
const syncIO = { lstat: lstatSync, readFile: readFileSync, readdir: readdirSync };
const asyncIO = { lstat, readFile, readdir };

/** @param {Generator<any, any, any>} iterator */
function runSync(iterator) {
  let step = iterator.next();
  while (!step.done) step = iterator.next(step.value);
  return step.value;
}

/**
 * @param {Generator<any, any, any>} iterator
 * @param {AbortSignal | undefined} [signal]
 */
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

/**
 * @param {string} rootArg
 * @param {AuditOptions} [options]
 */
export function auditWorkspace(rootArg, options) {
  return runSync(scanWorkspace(rootArg, syncIO, undefined, undefined, options));
}

/**
 * @param {string} rootArg
 * @param {AbortSignal | undefined} signal
 * @param {AuditOptions} [options]
 */
function auditForSession(rootArg, signal, options) {
  return runAsync(scanWorkspace(rootArg, asyncIO, signal, undefined, options), signal);
}

/**
 * @param {string} targetPath
 * @param {any} io
 * @returns {Generator<any, any, any>}
 */
function* checkPath(targetPath, io) {
  const chain = [];
  for (let cursor = targetPath; dirname(cursor) !== cursor; cursor = dirname(cursor)) chain.push(cursor);
  let info;
  for (const current of chain.reverse()) {
    info = yield io.lstat(current);
    if (info.isSymbolicLink()) {
      throw new CategoryError("linked_path", "已停止读取，路径中存在符号链接或目录联接。", undefined, 409);
    }
  }
  return info ?? (yield io.lstat(targetPath));
}

/**
 * @param {string} root
 * @param {any} io
 * @param {AbortSignal | undefined} signal
 * @param {string} indexName
 * @returns {Generator<any, string, any>}
 */
function* readIndex(root, io, signal, indexName) {
  const index = join(root, indexName);
  const info = yield io.lstat(index);
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new CategoryError("linked_path", "索引必须是普通文件，不能是目录或链接。", undefined, 409);
  }
  return (yield io.readFile(index, { encoding: "utf8", signal })).replace(/^\uFEFF/, "");
}

/**
 * Inline Markdown destinations only. Ignore examples and respect balanced
 * parentheses, escaped punctuation, angle brackets and optional titles.
 * @param {string} content
 * @returns {Generator<string, void, unknown>}
 */
function* indexLinks(content) {
  /** @type {string | null} */
  let fence = null;
  for (let line of content.split(/\r?\n/)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
      continue;
    }
    if (marker) { fence = marker[1]; continue; }
    if (/^(?: {4}|\t)/.test(line) && !/^(?:[-*+]|\d+[.)])\s/.test(line.trimStart())) continue;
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
        if (href && !EXTERNAL_URI_SCHEME.test(href)) yield href;
        start = i - 1;
        break;
      }
      if (depth) break;
    }
  }
}

/**
 * @param {string} entryName
 * @param {Set<string>} skipRootNames
 */
function candidate(entryName, skipRootNames) {
  return !entryName.startsWith(".")
    && !skipRootNames.has(normKey(entryName))
    && !IGNORED_FOLDERS.has(entryName.toLowerCase());
}

/**
 * @param {string} content
 * @param {string} root
 * @param {any} io
 * @param {string} [onlyCategory] Limit discovery when expanding a single project.
 * @returns {Generator<any, Array<{ href: string, parts?: string[], category?: boolean }>, any>}
 */
function* linkTargets(content, root, io, onlyCategory) {
  /** @type {Array<{ href: string, parts?: string[], category?: boolean }>} */
  const targets = [];
  /** @type {Map<string, boolean>} */
  const directories = new Map();
  const recognized = new Set();
  for (const href of indexLinks(content)) {
    const decoded = decodeHref(href);
    const parts = splitParts(decoded);
    if (onlyCategory && (!parts.length || normKey(parts[0]) !== normKey(onlyCategory))) continue;
    if (isAnchor(decoded) || parts.includes("..") || !parts.length || decoded.includes("\0")) {
      targets.push({ href });
      continue;
    }
    // Once one link establishes the category, subsequent project links don't
    // need a stat here. The audit still checks every target against the tree.
    const key = normKey(parts[0]);
    let category = recognized.has(key) || parts.length >= 3 || decoded.endsWith("/");
    if (!category && parts.length <= 2) {
      let prefix = root;
      for (const part of parts) {
        prefix = join(prefix, part);
        if (!directories.has(prefix)) {
          try {
            const info = yield io.lstat(prefix);
            directories.set(prefix, info.isDirectory() && !info.isSymbolicLink());
          } catch (error) {
            if (!MISSING_FS_CODES.has(/** @type {any} */ (error)?.code)) throw error;
            directories.set(prefix, false);
          }
        }
        category = directories.get(prefix) === true;
        if (!category) break;
      }
    }
    if (category) recognized.add(key);
    targets.push({ href, parts, category });
    if (onlyCategory && category) break;
  }
  return targets;
}

/**
 * @param {string} root
 * @param {any} io
 * @param {AbortSignal | undefined} signal
 * @param {boolean} browse
 * @param {AuditOptions} [options]
 * @returns {Generator<any, any, any>}
 */
function* locateIndex(root, io, signal, browse, options) {
  const settings = normalizeAuditOptions(options);
  yield* checkPath(root, io);
  const backup = join(root, settings.backupDir);
  let exists = false;
  try {
    const info = yield io.lstat(backup);
    if (info.isSymbolicLink()) throw new CategoryError("linked_path", "备份目录是链接，已停止读取。", undefined, 409);
    exists = info.isDirectory();
    if (exists) {
      return {
        root: backup,
        content: yield* readIndex(backup, io, signal, settings.indexFile),
        archive: true,
        settings,
      };
    }
  } catch (error) {
    if (/** @type {any} */ (error)?.code !== "ENOENT") throw error;
  }
  if (browse && exists) return { root: backup, archive: true, missing: true, settings };
  try {
    return {
      root,
      content: yield* readIndex(root, io, signal, settings.indexFile),
      archive: false,
      settings,
    };
  } catch (error) {
    if (/** @type {any} */ (error)?.code !== "ENOENT") throw error;
    return null;
  }
}

/**
 * @param {string} rootArg
 * @param {any} io
 * @param {AbortSignal | undefined} signal
 * @param {AuditOptions} [options]
 * @returns {Generator<any, string[], any>}
 */
function* discover(rootArg, io, signal, options) {
  if (typeof rootArg !== "string" || !rootArg.trim()) return [];
  const settings = normalizeAuditOptions(options);
  const found = yield* locateIndex(resolve(rootArg), io, signal, false, settings);
  if (!found) return [];
  const skipRootNames = createSkipRootNames(settings.indexFile);
  /** @type {Set<string>} */
  const names = new Set();
  /** @type {Set<string>} */
  const seen = new Set();
  for (const { parts, category } of yield* linkTargets(found.content, found.root, io)) {
    if (!category || !parts || !candidate(parts[0], skipRootNames)) continue;
    const entryName = parts[0];
    const key = normKey(entryName);
    if (seen.has(key)) continue;
    seen.add(key);
    try {
      const info = yield io.lstat(join(found.root, entryName));
      if (info.isDirectory() && !info.isSymbolicLink()) names.add(entryName);
    } catch (error) {
      if (/** @type {any} */ (error)?.code !== "ENOENT") throw error;
    }
  }
  return [...names];
}

/**
 * @param {string} rootArg
 * @param {AuditOptions} [options]
 * @returns {string[]}
 */
export function discoverWorkspaceCategories(rootArg, options) {
  try { return runSync(discover(rootArg, syncIO, undefined, options)); } catch { return []; }
}

/** @param {any[]} entries */
function sortedEntries(entries) {
  return entries.sort((a, b) => {
    const left = normKey(a.name);
    const right = normKey(b.name);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/**
 * @param {string} rootArg
 * @param {any} io
 * @param {AbortSignal | undefined} [signal]
 * @param {any} [browse]
 * @param {AuditOptions} [options]
 * @returns {Generator<any, any, any>}
 */
function* scanWorkspace(rootArg, io, signal, browse, options) {
  const settings = browse?.settings
    ? normalizeAuditOptions(browse.settings)
    : normalizeAuditOptions(options);
  const indexName = settings.indexFile;
  const skipRootNames = createSkipRootNames(indexName);
  const root = resolve(rootArg);
  const index = join(root, indexName);
  let content;
  try {
    const info = yield* checkPath(root, io);
    if (!info.isDirectory()) throw new Error(`工作区根目录不存在或不是目录：${root}`);
  } catch (error) {
    const code = /** @type {any} */ (error)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new Error(`工作区根目录不存在或不是目录：${root}`);
    }
    throw error;
  }
  try {
    content = browse ? browse.content ?? "" : yield* readIndex(root, io, signal, indexName);
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "ENOENT") throw new Error(`找不到${indexName}：${index}`);
    throw error;
  }

  // Discover categories strictly from folder links, project-level links, and
  // regular top-level folders inside the configured archive directory.
  /** @type {Set<string>} */
  const categories = new Set();
  const targets = yield* linkTargets(content, root, io);
  for (const { category, parts } of targets) {
    if (category && parts) categories.add(normKey(parts[0]));
  }

  // Reuse the two levels we already have to enumerate. Never cache across runs.
  const archiveRoot = browse?.archive || normKey(basename(root)) === normKey(settings.backupDir);
  const entries = sortedEntries(yield io.readdir(root, { withFileTypes: true }));
  /** @type {Map<string, any[]>} */
  const children = new Map();
  /** @type {Map<string, any>} */
  const known = new Map();
  for (const entry of entries) {
    const entryName = entry.name;
    const key = normKey(entryName);
    known.set(entryName, entry);
    if (archiveRoot && candidate(entryName, skipRootNames)) categories.add(key);
    if (skipRootNames.has(key) || !categories.has(key) || !entry.isDirectory() || entry.isSymbolicLink()) continue;
    const items = sortedEntries(yield io.readdir(join(root, entryName), { withFileTypes: true }));
    children.set(entryName, items);
    for (const item of items) known.set(entryName + sep + item.name, item);
  }

  /** @type {Set<string>} */
  const links = new Set();
  /** @type {Set<string>} */
  const coveredProjects = new Set();
  /** @type {string[]} */
  const invalidLinkPaths = [];
  /** @type {string[]} */
  const manualReview = [];
  /** @type {string[]} */
  const skippedLinks = [];
  /** @type {string[]} */
  const inPlace = [];
  /** @type {string[]} */
  const categoryLooseFiles = [];
  /** @type {string[]} */
  const unlistedProjects = [];
  /** @type {string[]} */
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
          if (!MISSING_FS_CODES.has(/** @type {any} */ (error)?.code)) throw error;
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

  for (const { name: entryName } of entries) {
    if (skipRootNames.has(normKey(entryName))) continue;
    if (!children.has(entryName)) {
      inPlace.push(entryName);
      report.push(`原位保留，核对用途 ${entryName}`);
      continue;
    }
    for (const child of children.get(entryName) ?? []) {
      const rel = entryName + sep + child.name;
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
    browse.groups = yield readArchiveGroups(root, children, coveredProjects, browse.summary, signal);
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

/**
 * @param {string} path
 * @param {AbortSignal} [signal]
 */
async function readProjectFiles(path, signal) {
  signal?.throwIfAborted();
  const entries = sortedEntries(await readdir(path, { withFileTypes: true }))
    .filter((entry) => !entry.isSymbolicLink());
  const visible = entries.slice(0, MAX_PROJECT_FILES);
  /** @type {ProjectFileEntry[]} */
  const files = [];
  for (let offset = 0; offset < visible.length; offset += 8) {
    signal?.throwIfAborted();
    const batch = visible.slice(offset, offset + 8);
    const resolved = await Promise.all(batch.map(async (entry) => {
      if (entry.isDirectory()) return /** @type {ProjectFileEntry} */ ({ name: entry.name, kind: "dir" });
      if (!entry.isFile()) return null;
      const info = await lstat(join(path, entry.name)).catch(() => null);
      if (info?.isFile() && !info.isSymbolicLink()) {
        return /** @type {ProjectFileEntry} */ ({ name: entry.name, kind: "file", size: info.size, modified: info.mtimeMs });
      }
      return null;
    }));
    for (const item of resolved) if (item) files.push(item);
  }
  signal?.throwIfAborted();
  return { files, totalEntries: entries.length };
}

/**
 * Only the async workbench needs project timestamps. Bound outstanding stats
 * and preserve directory order even if a later operation finishes first.
 * @param {string} root
 * @param {Map<string, any[]>} children
 * @param {Set<string>} covered
 * @param {boolean} summary
 * @param {AbortSignal} [signal]
 */
async function readArchiveGroups(root, children, covered, summary, signal) {
  /** @type {ArchiveGroup[]} */
  const groups = [];
  const batchSize = summary ? 8 : 1;
  for (const [category, entries] of children) {
    /** @type {ArchiveProject[]} */
    const projects = [];
    const dirs = entries.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink());
    for (let offset = 0; offset < dirs.length; offset += batchSize) {
      signal?.throwIfAborted();
      const batch = dirs.slice(offset, offset + batchSize);
      const stats = await Promise.all(batch.map((entry) => lstat(join(root, category, entry.name))));
      for (const [i, info] of stats.entries()) {
        if (!info.isDirectory() || info.isSymbolicLink()) continue;
        const name = batch[i].name;
        const path = join(root, category, name);
        const listed = covered.has(normKey(join(category, name)));
        const project = { name, path, modified: info.mtimeMs, listed };
        if (summary) {
          projects.push(project);
        } else {
          // Preserve the original /archive response for existing callers.
          const detail = await readProjectFiles(path, signal).catch(() => {
            signal?.throwIfAborted();
            return { files: [], totalEntries: 0 };
          });
          projects.push({ ...project, ...detail });
        }
      }
    }
    groups.push({ name: category, projects });
  }
  return groups;
}

/**
 * Resolve both names from actual directory entries. Never join or open a
 * client-supplied path. Also enforce the same visibility rules as the list
 * when the archive falls back to a workspace root index.
 * @param {any} browse
 * @param {Record<string, any>} body
 * @param {AbortSignal} signal
 */
async function readArchiveProject(browse, body, signal) {
  const stale = new CategoryError("project_unavailable", "项目已变化，请重新检查目录。", undefined, 409);
  if (!browse || body.root !== browse.root) throw stale;
  const { root, settings, content } = browse;
  let path = root;
  for (const name of [body.category, body.project]) {
    signal.throwIfAborted();
    const entries = await readdir(path, { withFileTypes: true });
    const entry = entries.find((item) => item.name === name);
    if (entry?.isSymbolicLink()) throw new CategoryError("linked_path", "路径包含链接，已停止读取。", undefined, 409);
    if (!entry?.isDirectory()) throw stale;
    if (path === root) {
      const skip = createSkipRootNames(settings.indexFile);
      if (skip.has(normKey(name))) throw stale;
      const archiveRoot = browse.archive || normKey(basename(root)) === normKey(settings.backupDir);
      if (!archiveRoot || !candidate(name, skip)) {
        const targets = await runAsync(linkTargets(content ?? "", root, asyncIO, name), signal);
        if (!targets.some((/** @type {any} */ target) => target.category)) throw stale;
      }
    }
    path = join(path, entry.name);
  }
  await runAsync(checkPath(path, asyncIO), signal);
  return readProjectFiles(path, signal);
}

// ---------------------------------------------------------------------------
// Read-only reorganization dry-run planner (SHA-256 + conflict checks)
// ---------------------------------------------------------------------------

/**
 * @param {string} raw
 * @returns {{ ok: true, parts: string[], rel: string } | { ok: false, reason: string }}
 */
function parseRelativeOpPath(raw) {
  if (typeof raw !== "string") return { ok: false, reason: "路径必须是字符串。" };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "路径不能为空。" };
  if (trimmed.includes("\0")) return { ok: false, reason: "路径包含非法空字节。" };
  if (isAnchor(trimmed)) return { ok: false, reason: "只允许相对于 root 的路径。" };
  const parts = splitParts(trimmed);
  if (parts.length === 0) return { ok: false, reason: "路径不能指向根目录本身。" };
  if (parts.includes("..")) return { ok: false, reason: "不允许使用 .. 越出工作区。" };
  return { ok: true, parts, rel: parts.join(sep) };
}

/**
 * @param {string} filePath
 * @param {AbortSignal | undefined} signal
 * @returns {Promise<string>}
 */
async function hashFileSha256(filePath, signal) {
  signal?.throwIfAborted();
  const hash = createHash("sha256");
  const stream = createReadStream(filePath);
  try {
    for await (const chunk of stream) {
      signal?.throwIfAborted();
      hash.update(chunk);
    }
  } finally {
    stream.destroy();
  }
  return hash.digest("hex");
}

/**
 * Check every existing component along `parts` under `root`.
 * Returns `{ state: "linked" | "missing" | "exists", info?, badPart? }`.
 * @param {string} root
 * @param {string[]} parts
 * @param {AbortSignal | undefined} signal
 */
async function inspectRelChain(root, parts, signal) {
  let cursor = root;
  let lastInfo = null;
  for (let i = 0; i < parts.length; i += 1) {
    signal?.throwIfAborted();
    cursor = join(cursor, parts[i]);
    let info;
    try {
      info = await lstat(cursor);
    } catch (error) {
      if (MISSING_FS_CODES.has(/** @type {any} */ (error)?.code)) {
        return { state: "missing", info: null, missingAt: i };
      }
      throw error;
    }
    if (info.isSymbolicLink()) {
      return { state: "linked", info, linkedRel: parts.slice(0, i + 1).join(sep) };
    }
    lastInfo = info;
  }
  return { state: "exists", info: lastInfo };
}

/**
 * @param {string} root
 * @param {string} baseRel
 * @param {string[]} startParts
 * @param {AbortSignal | undefined} signal
 */
async function collectSourceHashes(root, baseRel, startParts, signal) {
  const startAbs = join(root, ...startParts);
  const startInfo = await lstat(startAbs);
  /** @type {ReorgFileHash[]} */
  const files = [];
  /** @type {string[]} */
  const skippedLinks = [];
  let totalBytes = 0;
  let truncated = false;

  if (startInfo.isFile()) {
    const sha256 = await hashFileSha256(startAbs, signal);
    files.push({ relPath: baseRel, size: startInfo.size, sha256 });
    return { kind: /** @type {"file"} */ ("file"), files, skippedLinks, truncated };
  }

  /** @type {Array<{ abs: string, rel: string }>} */
  const stack = [{ abs: startAbs, rel: baseRel }];
  while (stack.length > 0) {
    signal?.throwIfAborted();
    const current = /** @type {{ abs: string, rel: string }} */ (stack.pop());
    const entries = sortedEntries(await readdir(current.abs, { withFileTypes: true }));
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const entry = entries[i];
      const entryAbs = join(current.abs, entry.name);
      const entryRel = current.rel + sep + entry.name;
      if (entry.isSymbolicLink()) {
        skippedLinks.push(entryRel);
        continue;
      }
      if (entry.isDirectory()) {
        stack.push({ abs: entryAbs, rel: entryRel });
        continue;
      }
      if (!entry.isFile()) continue;
      if (files.length >= MAX_REORG_FILES) {
        truncated = true;
        return { kind: /** @type {"dir"} */ ("dir"), files, skippedLinks, truncated };
      }
      const stat = await lstat(entryAbs);
      if (stat.isSymbolicLink()) {
        skippedLinks.push(entryRel);
        continue;
      }
      if (totalBytes + stat.size > MAX_REORG_BYTES) {
        truncated = true;
        return { kind: /** @type {"dir"} */ ("dir"), files, skippedLinks, truncated };
      }
      const sha256 = await hashFileSha256(entryAbs, signal);
      totalBytes += stat.size;
      files.push({ relPath: entryRel, size: stat.size, sha256 });
    }
  }
  return { kind: /** @type {"dir"} */ ("dir"), files, skippedLinks, truncated };
}

/**
 * Dry-run reorganization planner. Strictly read-only: validates relative paths,
 * detects missing sources, target/batch collisions and symlinks/junctions, and
 * records SHA-256 checksums for ready entries without touching disk.
 * @param {string} rootArg
 * @param {Array<{ from: string, to: string }>} operations
 * @param {AbortSignal | undefined} [signal]
 */
export async function planReorganization(rootArg, operations, signal) {
  if (!Array.isArray(operations) || operations.length === 0 || operations.length > MAX_REORG_OPS) {
    throw new Error(`${PLAN_REORG_TOOL_NAME}: operations must be an array with 1 to ${MAX_REORG_OPS} items`);
  }
  const root = resolve(rootArg);
  signal?.throwIfAborted();
  const rootInfo = await runAsync(checkPath(root, asyncIO), signal);
  if (!rootInfo.isDirectory()) {
    throw new Error(`工作区根目录不存在或不是目录：${root}`);
  }

  /** @type {ReorgItem[]} */
  const items = [];
  /** @type {Map<string, number>} */
  const destinationCounts = new Map();
  const parsedOps = operations.map((op) => {
    const rawFrom = op && typeof op === "object" ? op.from : "";
    const rawTo = op && typeof op === "object" ? op.to : "";
    const fromParsed = parseRelativeOpPath(rawFrom);
    const toParsed = parseRelativeOpPath(rawTo);
    if (toParsed.ok) {
      const destKey = normKey(toParsed.rel);
      destinationCounts.set(destKey, (destinationCounts.get(destKey) ?? 0) + 1);
    }
    return { rawFrom: String(rawFrom ?? ""), rawTo: String(rawTo ?? ""), fromParsed, toParsed };
  });

  let readyCount = 0;
  let conflictCount = 0;
  let errorCount = 0;
  let totalFiles = 0;
  const lines = [`只读干跑整理计划（未修改任何文件）：${root}`];

  for (const op of parsedOps) {
    signal?.throwIfAborted();
    if (!op.fromParsed.ok || !op.toParsed.ok) {
      const reason = !op.fromParsed.ok ? `源路径无效：${op.fromParsed.reason}` : `目标路径无效：${op.toParsed.reason}`;
      errorCount += 1;
      items.push({ from: op.rawFrom, to: op.rawTo, status: "invalid", reason, files: [], skippedLinks: [] });
      lines.push(`无效 ${op.rawFrom} -> ${op.rawTo}（${reason}）`);
      continue;
    }
    const fromRel = op.fromParsed.rel;
    const toRel = op.toParsed.rel;
    if (normKey(fromRel) === normKey(toRel)) {
      conflictCount += 1;
      const reason = "源路径与目标路径相同。";
      items.push({ from: fromRel, to: toRel, status: "conflict", reason, files: [], skippedLinks: [] });
      lines.push(`冲突 ${fromRel} -> ${toRel}（${reason}）`);
      continue;
    }

    const fromCheck = await inspectRelChain(root, op.fromParsed.parts, signal);
    if (fromCheck.state === "linked") {
      errorCount += 1;
      const reason = `源路径含符号链接或目录联接：${fromCheck.linkedRel}`;
      items.push({ from: fromRel, to: toRel, status: "linked", reason, files: [], skippedLinks: [fromCheck.linkedRel ?? fromRel] });
      lines.push(`跳过链接 ${fromRel} -> ${toRel}（${reason}）`);
      continue;
    }
    if (fromCheck.state === "missing") {
      errorCount += 1;
      const reason = "源路径不存在。";
      items.push({ from: fromRel, to: toRel, status: "missing", reason, files: [], skippedLinks: [] });
      lines.push(`缺失 ${fromRel} -> ${toRel}（${reason}）`);
      continue;
    }

    const toCheck = await inspectRelChain(root, op.toParsed.parts, signal);
    if (toCheck.state === "linked") {
      errorCount += 1;
      const reason = `目标路径含符号链接或目录联接：${toCheck.linkedRel}`;
      items.push({ from: fromRel, to: toRel, status: "linked", reason, files: [], skippedLinks: [toCheck.linkedRel ?? toRel] });
      lines.push(`跳过链接 ${fromRel} -> ${toRel}（${reason}）`);
      continue;
    }
    if (toCheck.state === "exists") {
      conflictCount += 1;
      const reason = "目标路径已存在，禁止覆盖。";
      items.push({ from: fromRel, to: toRel, status: "conflict", reason, files: [], skippedLinks: [] });
      lines.push(`冲突 ${fromRel} -> ${toRel}（${reason}）`);
      continue;
    }
    if ((destinationCounts.get(normKey(toRel)) ?? 0) > 1) {
      conflictCount += 1;
      const reason = "同批次有多个操作指向同一目标路径。";
      items.push({ from: fromRel, to: toRel, status: "conflict", reason, files: [], skippedLinks: [] });
      lines.push(`冲突 ${fromRel} -> ${toRel}（${reason}）`);
      continue;
    }

    const hashed = await collectSourceHashes(root, fromRel, op.fromParsed.parts, signal);
    readyCount += 1;
    totalFiles += hashed.files.length;
    items.push({
      from: fromRel,
      to: toRel,
      status: "ready",
      kind: hashed.kind,
      files: hashed.files,
      skippedLinks: hashed.skippedLinks,
      ...(hashed.truncated ? { truncated: true } : {}),
    });
    lines.push(`就绪 ${fromRel} -> ${toRel}（${hashed.files.length} 个文件${hashed.truncated ? "，已达上限截断" : ""}）`);
    for (const file of hashed.files) {
      lines.push(`  SHA-256 ${file.sha256}  ${file.size}B  ${file.relPath}`);
    }
    for (const link of hashed.skippedLinks) {
      lines.push(`  跳过链接 ${link}`);
    }
  }

  lines.push(`汇总：就绪 ${readyCount}，冲突 ${conflictCount}，异常 ${errorCount}，哈希文件 ${totalFiles}`);
  return {
    root,
    readyCount,
    conflictCount,
    errorCount,
    totalFiles,
    items,
    report: lines.join("\n"),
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

const PLAN_REORG_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    root: { type: "string" },
    readyCount: { type: "integer" },
    conflictCount: { type: "integer" },
    errorCount: { type: "integer" },
    totalFiles: { type: "integer" },
    items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          from: { type: "string" },
          to: { type: "string" },
          status: { type: "string" },
          reason: { type: "string" },
          kind: { type: "string" },
          files: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                relPath: { type: "string" },
                size: { type: "integer" },
                sha256: { type: "string" },
              },
              required: ["relPath", "size", "sha256"],
            },
          },
          skippedLinks: { type: "array", items: { type: "string" } },
          truncated: { type: "boolean" },
        },
        required: ["from", "to", "status", "files", "skippedLinks"],
      },
    },
    report: { type: "string" },
  },
  required: ["root", "readyCount", "conflictCount", "errorCount", "totalFiles", "items", "report"],
};

/**
 * @param {any} ctx
 * @param {any} store
 * @param {any} workspaces
 */
function createTool(ctx, store, workspaces) {
  return {
    name: TOOL_NAME,
    description:
      "Read-only audit of a work-artifact workspace. Reads the workspace index file (default 工作区目录.md) at the "
      + "workspace root and reports: valid relative links, broken links, links needing manual review, skipped symlinked "
      + "paths, root items kept in place, loose files directly inside a category, and category child projects not listed "
      + "in the index. It never moves, deletes, or edits files. Pass root to choose the workspace; omit it to audit the "
      + "current session working directory.",
    parameters: {
      type: "object",
      properties: {
        root: {
          type: "string",
          description:
            "Workspace root directory that contains the index file. Accepts an absolute path or a path relative "
            + "to the current session working directory. Omit to audit the current session working directory.",
        },
        indexFile: {
          type: "string",
          description:
            "Optional index file name (must end with .md). Defaults to the workspace setting or 工作区目录.md.",
        },
      },
    },
    output: {
      schema: OUTPUT_SCHEMA,
      /** @param {any} _args @param {any} value */
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    /** @param {any} args @param {any} exec */
    async execute(args, exec) {
      const input = args === undefined || args === null ? {} : args;
      if (typeof input !== "object" || Array.isArray(input)) {
        throw new Error(`${TOOL_NAME}: arguments must be an object`);
      }
      const rawRootArg = input.root;
      if (rawRootArg !== undefined && typeof rawRootArg !== "string") {
        throw new Error(`${TOOL_NAME}: root must be a string`);
      }
      const rawIndexFile = input.indexFile;
      if (rawIndexFile !== undefined && typeof rawIndexFile !== "string") {
        throw new Error(`${TOOL_NAME}: indexFile must be a string`);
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
      let indexFile = rawIndexFile?.trim() || "";
      if (!indexFile && store && workspaces && exec?.agent !== undefined) {
        try {
          const settings = await store.getSettings(await workspaces.forAgent(exec));
          indexFile = settings.indexFile;
        } catch {
          indexFile = DEFAULT_INDEX_NAME;
        }
      }
      const options = indexFile ? { indexFile } : undefined;
      return auditForSession(root, exec?.signal, options);
    },
  };
}

/** @param {any} ctx */
function createPlanReorgTool(ctx) {
  return {
    name: PLAN_REORG_TOOL_NAME,
    description:
      "Read-only dry-run planner for reorganizing archived files or folders. Checks relative paths, detects missing "
      + "sources, target/batch collisions, and symlinks/junctions, and computes SHA-256 checksums for every ready file "
      + "so moves can be verified and rolled back safely. Never creates, moves, copies, renames, or deletes files.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        root: {
          type: "string",
          description:
            "Workspace root directory for relative operation paths. Omit to use the current session working directory.",
        },
        operations: {
          type: "array",
          minItems: 1,
          maxItems: MAX_REORG_OPS,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              from: { type: "string", description: "Source path relative to root." },
              to: { type: "string", description: "Destination path relative to root." },
            },
            required: ["from", "to"],
          },
        },
      },
      required: ["operations"],
    },
    output: {
      schema: PLAN_REORG_OUTPUT_SCHEMA,
      /** @param {any} _args @param {any} value */
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    /** @param {any} args @param {any} exec */
    async execute(args, exec) {
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        throw new Error(`${PLAN_REORG_TOOL_NAME}: arguments must be an object`);
      }
      const rawRootArg = args.root;
      if (rawRootArg !== undefined && typeof rawRootArg !== "string") {
        throw new Error(`${PLAN_REORG_TOOL_NAME}: root must be a string`);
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
      return planReorganization(root, args.operations, exec?.signal);
    },
  };
}

// ---------------------------------------------------------------------------
// Saved category definitions: assistant tool + workbench HTTP routes
// ---------------------------------------------------------------------------

/**
 * @param {Array<{ name: string, description: string }>} categories
 * @param {string} fallbackCategory
 * @param {boolean} [customized]
 * @param {{ backupDir?: string, indexFile?: string }} [settings]
 */
function formatCategoriesText(categories, fallbackCategory, customized = false, settings = undefined) {
  const backupDir = settings?.backupDir ?? DEFAULT_BACKUP_DIR;
  const indexFile = settings?.indexFile ?? DEFAULT_INDEX_NAME;
  const defaultOnly = categories.length === 0 || isDefaultOnly(categories);
  const englishNote = defaultOnly
    ? `[Summary] backupDir="${backupDir}", indexFile="${indexFile}", fallbackCategory="${fallbackCategory}", `
      + "customized=false. Read-only tool. This is not a taxonomy: after deciding the level-1 categories for this "
      + "archive task (new or reused from clear existing workspace folders), call work_artifact_save_categories once "
      + "with those non-fallback categories so they become formal workbench rules reused next time; the fallback "
      + "category is preserved automatically. Skip the call when only the fallback is used."
    : `[Summary] backupDir="${backupDir}", indexFile="${indexFile}", fallbackCategory="${fallbackCategory}", `
      + "customized=true. Read-only: these are saved rules; do not rewrite them. The "
      + "work_artifact_save_categories tool refuses to overwrite rules that already contain a user customization.";
  if (defaultOnly) {
    return [
      categories.length === 0
        ? "当前没有已保存的一级分类。"
        : "当前只有内置默认分类「其他」，还没有自定义分类规则。",
      `这不代表所有成果都要放进「其他」：先只读查看工作区的一级目录和 ${backupDir}\\${indexFile}。若工作区已有明确、仍适用的一级目录，就沿用；若没有，可按本次成果内容自主归类。`,
      `确定本次的一级分类后，调用 ${SAVE_CATEGORIES_TOOL_NAME} 提交这些分类（不要包含「其他」），把它们保存为工作台里的正式分类规则：下次归档可直接沿用，用户也能在工作台看到。兜底分类「${fallbackCategory}」会自动保留。若本次只使用了「${fallbackCategory}」，不需要调用。`,
      `确实无法判断归属或暂不适合单列的成果，再归入 ${backupDir}\\${fallbackCategory}\\<二级任务或项目>\\。`,
      "",
      englishNote,
    ].join("\n");
  }
  const lines = [
    customized
      ? "已保存的一级分类（这些是用户明确设置或确认的规则，优先按名称和说明归类）："
      : "当前可参考的分类：",
    ...categories.map((category) => `- ${category.name}：${category.description.replace(/\s*\n\s*/g, " ")}`),
    "",
    `确实没有匹配的成果，归入「${backupDir}」下的「${fallbackCategory}」分类，再按任务或项目建立二级文件夹。`,
    "不要擅自改写已保存的分类定义；如有需要可建议用户在分类定义工作台补充。",
    "",
    englishNote,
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
    backupDir: { type: "string" },
    indexFile: { type: "string" },
  },
  required: ["categories", "fallbackCategory", "customized", "backupDir", "indexFile"],
};

// Registry access is optional for headless profiles. The workbench selection
// is never used to infer the workspace of a conversation.
/** @param {any} ctx */
function workspaceAccess(ctx) {
  /** @type {any} */
  let registry;
  if (typeof ctx.inject === "function") {
    ctx.inject(["workspaceRegistry"], (/** @type {any} */ scoped) => {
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
      return registry.list().map((/** @type {any} */ { id, title, defaultEnvironmentId }) => ({
        id: typeof id === "string" ? id : String(id ?? ""),
        title: typeof title === "string" ? title : "",
        path: typeof registry.environments?.mainDirectory === "function"
          ? String(registry.environments.mainDirectory(defaultEnvironmentId) ?? "")
          : "",
      })).filter((/** @type {any} */ item) => item.id !== "");
    },
    /** @param {string} id */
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
    /** @param {Record<string, unknown>} body */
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
    /** @param {string} id */
    ownerOf(id) {
      try { return id ? registry?.resolveBySession?.(id)?.id : undefined; }
      catch { return undefined; }
    },
    /** @param {any} exec */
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

/**
 * @param {any} store
 * @param {any} workspaces
 */
function createCategoriesTool(store, workspaces) {
  return {
    name: CATEGORIES_TOOL_NAME,
    description:
      "Read-only: returns the level-1 category definitions (name and description), fallbackCategory, customized flag, "
      + "and configured backupDir/indexFile saved in the Work Artifact Organizer workbench for this session's DSH "
      + "workspace (or shared rules if none are set). Call this before archiving a new task. When customized is true, "
      + "the saved categories are user preferences and should guide first-level backup folders. When customized is false, "
      + "do not treat 其他 as a complete taxonomy: inspect the workspace and its index read-only, reuse clear existing "
      + "folders, or group deliverables by content; use fallbackCategory only when nothing else fits. Once the level-1 "
      + "categories for this archive task are decided, call work_artifact_save_categories once with the non-fallback "
      + "categories so they become formal workbench rules reused next time (the fallback category is preserved "
      + "automatically); when customized is true, do not call it. The tool never creates, renames, deletes, or moves "
      + "files or category definitions.",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    output: {
      schema: CATEGORY_OUTPUT_SCHEMA,
      /** @param {any} _args @param {any} value */
      render: (_args, value) => [
        {
          type: "text",
          text: formatCategoriesText(
            value.categories,
            value.fallbackCategory,
            value.customized,
            { backupDir: value.backupDir, indexFile: value.indexFile },
          ),
        },
      ],
    },
    /** @param {any} _args @param {any} exec */
    async execute(_args, exec) {
      const { records, settings } = await store.forSessionWithSettings(await workspaces.forAgent(exec));
      const categories = records.map((/** @type {any} */ record) => ({
        name: record.name,
        description: record.description,
      }));
      return {
        categories,
        fallbackCategory: fallbackRecord(records)?.name ?? FALLBACK_CATEGORY_NAME,
        customized: !isDefaultOnly(categories),
        backupDir: settings.backupDir,
        indexFile: settings.indexFile,
      };
    },
  };
}

const CATEGORY_ITEM_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    description: { type: "string" },
  },
  required: ["name", "description"],
};

const SAVE_CATEGORIES_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    saved: { type: "boolean" },
    savedTo: { type: "string", enum: ["workspace", "shared"] },
    added: { type: "array", items: { type: "string" } },
    categories: { type: "array", items: CATEGORY_ITEM_SCHEMA },
    fallbackCategory: { type: "string" },
    customized: { type: "boolean" },
    backupDir: { type: "string" },
    indexFile: { type: "string" },
  },
  required: ["saved", "savedTo", "added", "categories", "fallbackCategory", "customized", "backupDir", "indexFile"],
};

/** @param {any} value */
function formatSavedCategoriesText(value) {
  const scopeLabel = value.savedTo === "workspace" ? "当前工作区" : "通用规则";
  return [
    `已把以下 ${value.added.length} 个一级分类保存为工作台的正式分类规则（${scopeLabel}），下次归档可直接沿用，用户也能在工作台看到：`,
    ...value.categories
      .filter((/** @type {any} */ category) => value.added.includes(category.name))
      .map((/** @type {any} */ category) => `- ${category.name}：${category.description.replace(/\s*\n\s*/g, " ")}`),
    "",
    `兜底分类：「${value.fallbackCategory}」。这些规则现在是用户偏好：后续归档按名称和说明归类，不要擅自改写；如需调整，请用户在工作台里修改。`,
    `[Summary] saved=true, savedTo="${value.savedTo}", added=${JSON.stringify(value.added)}, `
      + `fallbackCategory="${value.fallbackCategory}", customized=${value.customized}, `
      + `backupDir="${value.backupDir}", indexFile="${value.indexFile}"`,
  ].join("\n");
}

/**
 * @param {any} store
 * @param {any} workspaces
 */
function createSaveCategoriesTool(store, workspaces) {
  return {
    name: SAVE_CATEGORIES_TOOL_NAME,
    description:
      "Save the level-1 categories chosen by the assistant as formal Work Artifact Organizer workbench rules. Call this "
      + "once per archive task after calling work_artifact_categories, and only when it reports customized=false: inspect "
      + "the workspace read-only, decide the final level-1 categories by content (new categories or clearly applicable "
      + "existing folders), then call this tool with those categories (do not include the fallback category). The "
      + "categories are saved for this session's DSH workspace (or shared rules when the session has no workspace), "
      + "appear in the workbench, and are reused on later tasks. The built-in fallback category is kept automatically. "
      + "The call is refused with rules_customized when the workbench already contains user-customized rules, so user "
      + "preferences are never overwritten or appended to; after a refusal, follow the existing rules. Skip this tool "
      + "when only the fallback category is needed. A storage failure does not block archiving. The tool never creates, "
      + "renames, deletes, or moves files.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        categories: {
          type: "array",
          minItems: 1,
          maxItems: 2000,
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              name: {
                type: "string",
                description: "Level-1 category folder name (valid Windows folder name, at most 120 characters, not the fallback 其他).",
              },
              description: {
                type: "string",
                description: "What belongs in this category; used later to classify deliverables (required, at most 2000 characters).",
              },
            },
            required: ["name", "description"],
          },
        },
      },
      required: ["categories"],
    },
    output: {
      schema: SAVE_CATEGORIES_OUTPUT_SCHEMA,
      /** @param {any} _args @param {any} value */
      render: (_args, value) => [{ type: "text", text: formatSavedCategoriesText(value) }],
    },
    /** @param {any} args @param {any} exec */
    async execute(args, exec) {
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        throw new Error(`${SAVE_CATEGORIES_TOOL_NAME}: arguments must be an object`);
      }
      const workspaceId = await workspaces.forAgent(exec);
      const { added } = await store.adoptCategories(args.categories, workspaceId);
      const { records, settings } = await store.forSessionWithSettings(workspaceId);
      const categories = records.map((/** @type {any} */ record) => ({
        name: record.name,
        description: record.description,
      }));
      return {
        saved: true,
        savedTo: workspaceId ? "workspace" : "shared",
        added,
        categories,
        fallbackCategory: fallbackRecord(records)?.name ?? FALLBACK_CATEGORY_NAME,
        customized: !isDefaultOnly(categories),
        backupDir: settings.backupDir,
        indexFile: settings.indexFile,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Verified archiving: assistant tool + archive workbench HTTP routes
// ---------------------------------------------------------------------------

/**
 * Read the conversation identity from a DSH tool execution without assuming a
 * single session shape across DSH releases. Missing metadata never blocks an
 * archive; it only leaves session attribution empty. The live Session object
 * is passed to DSH's sessionTitle service when available so generated or
 * user-renamed titles are recorded, not just legacy title fields.
 * @param {any} ctx
 * @param {any} exec
 */
function sessionInfo(ctx, exec) {
  const session = exec?.agent?.session;
  const rawId = session?.header?.id ?? session?.id ?? "";
  let rawTitle = session?.header?.title ?? session?.title ?? session?.metadata?.title ?? "";
  if ((typeof rawTitle !== "string" || !rawTitle.trim()) && session) {
    try {
      let titles = typeof ctx?.get === "function" ? ctx.get("sessionTitle") : undefined;
      if (!titles) titles = ctx?.sessionTitle;
      const snapshot = typeof titles?.get === "function" ? titles.get(session) : undefined;
      if (typeof snapshot?.title === "string") rawTitle = snapshot.title;
    } catch {
      // Session titles are optional attribution; an archive must still succeed.
    }
  }
  return {
    sessionId: typeof rawId === "string" ? rawId : String(rawId ?? ""),
    sessionTitle: typeof rawTitle === "string" ? rawTitle.trim().slice(0, 300) : "",
  };
}

/**
 * Resolve the active workspace for a tool call. The registry's own main
 * directory wins; headless profiles fall back to workingDirectory.ensure.
 * @param {any} ctx
 * @param {any} workspaces
 * @param {any} exec
 */
async function toolWorkspace(ctx, workspaces, exec) {
  const workspaceId = await workspaces.forAgent(exec);
  let workspacePath = workspaceId ? workspaces.pathOf(workspaceId) : "";
  if (!workspacePath) {
    if (!exec?.agent) {
      throw new CategoryError("workspace_unavailable", "无法确定当前工作区目录。", "workspaceId", 404);
    }
    workspacePath = await ctx.workingDirectory.ensure(exec.agent, exec.signal);
  }
  if (!isAbsolute(workspacePath)) {
    throw new CategoryError("workspace_unavailable", "无法确定当前工作区目录。", "workspaceId", 404);
  }
  return { workspaceId, workspacePath };
}

/** @param {any} result */
function formatArchiveReport(result) {
  const archive = result.archive;
  if (result.status === "duplicate") {
    return [
      `没有重复复制：已存在内容完全一致的归档「${archive.archivedRel}」，SHA-256 一致。`,
      `已关联到原归档记录 ${archive.id}（第 ${archive.version} 版），归档索引未改动。`,
      `[Summary] status="duplicate", archiveId="${archive.id}", groupId="${archive.groupId}", `
        + `version=${archive.version}, archivedRel="${archive.archivedRel}", sha256="${archive.sha256}", verified=true`,
    ].join("\n");
  }
  const lines = [
    `已归档并完成复制后完整性校验：${archive.archivedRel}`,
    `分类：${archive.categoryName}；项目：${archive.project}`
      + (archive.group ? `；分组：${archive.group}` : "")
      + `；文件名：${archive.fileName}；第 ${result.version} 版。`,
    `归档记录：${archive.id}；版本组：${archive.groupId}；SHA-256：${archive.sha256}；大小：${archive.size} 字节。`,
    `副本已与归档索引登记一致。索引路径：${archive.backupDir}/${archive.indexFile}。`,
  ];
  if (archive.sessionId) lines.push(`会话关联：${archive.sessionTitle || archive.sessionId}（${archive.sessionId}）。`);
  if (result.historyWarning) lines.push("注意：副本与索引已归档，但本次操作历史暂未保存。");
  lines.push(
    `[Summary] status="archived", archiveId="${archive.id}", groupId="${archive.groupId}", `
      + `version=${result.version}, archivedRel="${archive.archivedRel}", sha256="${archive.sha256}", verified=true`,
  );
  return lines.join("\n");
}

/**
 * @param {any} ctx
 * @param {any} archive
 * @param {any} workspaces
 */
function createArchiveTool(ctx, archive, workspaces) {
  return {
    name: ARCHIVE_TOOL_NAME,
    description:
      "Archive one finished file from the current workspace into the category/project archive with a verified, "
      + "non-overwriting copy and a new entry in the workspace index. Before calling, read work_artifact_categories "
      + "for the current category rules. The tool records SHA-256 before and after copying; if the same content is "
      + "already archived and intact it returns duplicate without copying or rewriting the index. Archiving the same "
      + "project filename again automatically creates the next version; pass previousArchiveId to explicitly continue "
      + "a version chain. The tool records the current session's id/title when DSH exposes them. It only writes inside "
      + "the configured backupDir and index file; it never edits or deletes the source, and it rolls back the copy, "
      + "index and ledger if verification or persistence fails.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        source: {
          type: "string",
          description: "Source file inside the current workspace (relative path recommended; absolute paths are accepted only inside the workspace).",
        },
        project: {
          type: "string",
          description: "Level-2 project/task folder name under the category (valid Windows folder name, max 120 chars).",
        },
        category: {
          type: "string",
          description: "Level-1 category name from the current work_artifact_categories rules.",
        },
        name: {
          type: "string",
          description: "Optional archived file name. Defaults to the source basename. Later versions get a (vN) suffix automatically.",
        },
        group: {
          type: "string",
          description: "Optional third-level grouping folder inside the project.",
        },
        previousArchiveId: {
          type: "string",
          description: "Optional archive record id whose version chain this archive should continue.",
        },
        sessionTitle: {
          type: "string",
          description: "Optional human-readable session title; the session id is attached automatically when available.",
        },
      },
      required: ["source", "project", "category"],
    },
    output: {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { report: { type: "string" } },
        required: ["report"],
      },
      /** @param {any} _args @param {any} value */
      render: (_args, value) => [{ type: "text", text: value.report }],
    },
    /** @param {any} args @param {any} exec */
    async execute(args, exec) {
      if (args === null || typeof args !== "object" || Array.isArray(args)) {
        throw new Error(`${ARCHIVE_TOOL_NAME}: arguments must be an object`);
      }
      const { workspaceId, workspacePath } = await toolWorkspace(ctx, workspaces, exec);
      const session = sessionInfo(ctx, exec);
      const result = await archive.archive({
        workspaceId, workspacePath, signal: exec?.signal,
        source: args.source, project: args.project, category: args.category,
        name: args.name, group: args.group, previousArchiveId: args.previousArchiveId,
        sessionId: session.sessionId,
        sessionTitle: typeof args.sessionTitle === "string" && args.sessionTitle.trim()
          ? args.sessionTitle.trim() : session.sessionTitle,
      });
      return { report: formatArchiveReport(result) };
    },
  };
}

/**
 * Workbench endpoints for the archive workspace tab. These routes are kept
 * separate from the category rule API so the existing optimistic-concurrency
 * contract (revision/fallbackId) stays intact.
 * @param {any} archive
 * @param {any} workspaces
 */
function createArchiveRoutes(archive, workspaces, collection) {
  /** @param {Record<string, any>} body */
  function requireWorkspace(body) {
    const workspaceId = workspaces.validate(body);
    const workspacePath = workspaceId ? workspaces.pathOf(workspaceId) : "";
    if (!workspaceId || !isAbsolute(workspacePath)) {
      throw new CategoryError("workspace_unavailable", "请选择有效工作区。", "workspaceId", 404);
    }
    return { workspaceId, workspacePath };
  }
  /** @param {(body: Record<string, any>, request: Request) => Promise<Response>} handler */
  function route(handler) {
    /** @param {Request} request */
    return async (request) => {
      try {
        const body = await readJsonObject(request);
        return await handler(body, request);
      } catch (error) {
        return apiError(
          error instanceof CategoryError
            ? error
            : new CategoryError("archive_error", "归档读取失败，请检查工作区访问权限。", undefined, 503),
        );
      }
    };
  }
  return {
    automatic: route(async (body) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      const update = body.enabled === undefined ? undefined : { enabled: body.enabled, revision: body.revision };
      return jsonResponse({ ok: true, policy: await collection.options(workspaceId, workspacePath, update) });
    }),
    history: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      if (body.action === "scan") {
        return jsonResponse({ ok: true, plan: await collection.scan(workspaceId, workspacePath, request.signal, body.cursor) });
      }
      if (body.action === "commit") {
        return jsonResponse({ ok: true, report: await collection.commit(workspaceId, workspacePath, body) });
      }
      throw new CategoryError("invalid_input", "未知的回填操作。");
    }),
    restore: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      return jsonResponse({ ok: true, restored: await archive.restore(workspaceId, workspacePath, body.id, request.signal) });
    }),
    compare: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      return jsonResponse({ ok: true, diff: await archive.compare(workspaceId, workspacePath, body.left, body.right, request.signal, body.visualPage) });
    }),
    library: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      return jsonResponse({ ok: true, library: await archive.library(workspaceId, workspacePath, request.signal, body.page) });
    }),
    search: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      return jsonResponse({
        ok: true,
        search: await archive.search(workspaceId, workspacePath, body.query, request.signal, body.type, body.indexAction),
      });
    }),
    preview: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      return jsonResponse({
        ok: true,
        preview: await archive.preview(workspaceId, workspacePath, {
          id: body.id, rel: body.rel, category: body.category, project: body.project,
          group: body.group, name: body.name, signal: request.signal,
        }),
      });
    }),
    verify: route(async (body, request) => {
      const { workspaceId, workspacePath } = requireWorkspace(body);
      return jsonResponse({
        ok: true,
        integrity: await archive.verify(workspaceId, workspacePath, request.signal, body.findingsOnly === true),
      });
    }),
  };
}

/**
 * @param {Record<string, unknown>} payload
 * @param {number} [status]
 */
function jsonResponse(payload, status = 200) {
  return Response.json({ ...payload, pluginVersion: PLUGIN_VERSION }, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

/**
 * @param {any[]} categories
 * @param {Record<string, unknown>} [extra]
 */
function apiSuccess(categories, extra = {}) {
  return jsonResponse({
    ok: true,
    ...extra,
    categories: categories.map(publicCategory),
    fallbackId: fallbackRecord(categories)?.id ?? null,
    revision: revision(categories),
  });
}

/** @param {unknown} error */
function apiError(error) {
  if (error instanceof CategoryError) {
    /** @type {Record<string, unknown>} */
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

/**
 * @param {Request} request
 * @param {{ allowEmpty?: boolean }} [options]
 * @returns {Promise<Record<string, any>>}
 */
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

/**
 * @param {any} store
 * @param {any} workspaces
 */
function createCategoryRoutes(store, workspaces) {
  /**
   * @param {string} workspaceId
   * @param {any[]} categories
   */
  async function customizedFor(workspaceId, categories) {
    let effective = categories;
    if (workspaceId && categories.length === 0) effective = await store.list("");
    return !isDefaultOnly(effective);
  }
  /**
   * @param {string} workspaceId
   * @param {AbortSignal | undefined} signal
   * @param {AuditOptions | undefined} settings
   */
  async function autoCategoriesFor(workspaceId, signal, settings) {
    if (!workspaceId) return { autoCategories: [] };
    const wsPath = workspaces.pathOf(workspaceId);
    if (!isAbsolute(wsPath)) return { autoCategories: [] };
    try {
      return { autoCategories: await runAsync(discover(wsPath, asyncIO, signal, settings), signal) };
    } catch (error) {
      return {
        autoCategories: [],
        discoveryWarning: /** @type {any} */ (error)?.code === "linked_path" ? "linked_path" : "archive_error",
      };
    }
  }
  return {
    /** @param {Request} request */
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
    /** @param {Request} request */
    archive: async (request) => {
      try {
        const body = await readJsonObject(request);
        const workspaceId = workspaces.validate(body);
        const wsPath = workspaceId && workspaces.pathOf(workspaceId);
        if (!wsPath || !isAbsolute(wsPath)) {
          throw new CategoryError("workspace_unavailable", "请选择有效工作区。", "workspaceId", 404);
        }
        const settings = await store.getSettings(workspaceId);
        const scanOptions = { backupDir: settings.backupDir, indexFile: settings.indexFile };
        const { signal } = request;
        const browse = await runAsync(locateIndex(resolve(wsPath), asyncIO, signal, true, scanOptions), signal);
        if (body.view === "project") {
          return jsonResponse({ ok: true, archive: await readArchiveProject(browse, body, signal) });
        }
        if (!browse) return jsonResponse({ ok: true, archive: null });
        browse.summary = body.view === "summary";
        const audit = await runAsync(scanWorkspace(browse.root, asyncIO, signal, browse, scanOptions), signal);
        return jsonResponse({
          ok: true,
          archive: {
            audit,
            groups: browse.groups,
            missing: !!browse.missing,
            backup: browse.archive,
            settings: scanOptions,
          },
        });
      } catch (error) {
        return apiError(
          error instanceof CategoryError
            ? error
            : new CategoryError("archive_error", "无法读取归档目录，请检查访问权限。", undefined, 503),
        );
      }
    },
    /** @param {Request} request */
    list: async (request) => {
      try {
        const body = request.body === null ? {} : await readJsonObject(request, { allowEmpty: true });
        const workspaceId = workspaces.validate(body);
        if (body.includeWorkspaces === true) {
          const rawChoices = workspaces.choices();
          const { records, settings, sharedCount, counts, customized } = await store.listWithSummary(
            workspaceId,
            rawChoices.map((/** @type {any} */ item) => item.id),
          );
          const discovery = await autoCategoriesFor(workspaceId, request.signal, settings);
          return apiSuccess(records, {
            customized,
            archiveSettings: settings,
            ...discovery,
            workspaces: rawChoices.map((/** @type {any} */ item) => ({
              ...item,
              categoryCount: counts[item.id] ?? 0,
            })),
            sharedCount,
          });
        }
        const records = await store.list(workspaceId);
        const settings = await store.getSettings(workspaceId);
        const discovery = await autoCategoriesFor(workspaceId, request.signal, settings);
        return apiSuccess(records, {
          customized: await customizedFor(workspaceId, records),
          archiveSettings: settings,
          ...discovery,
        });
      } catch (error) {
        return apiError(error);
      }
    },
    /** @param {Request} request */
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
    /** @param {Request} request */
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
    /** @param {Request} request */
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
    /** @param {Request} request */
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

/**
 * @param {any} ctx
 * @param {any} connection
 * @param {any} store
 * @param {any} workspaces
 * @param {any} archive
 */
function registerCategoryRoutes(ctx, connection, store, workspaces, archive, collection) {
  const groups = [
    [CATEGORY_API_PREFIX, createCategoryRoutes(store, workspaces)],
    [ARCHIVE_API_PREFIX, createArchiveRoutes(archive, workspaces, collection)],
  ];
  for (const [prefix, routes] of groups) {
    for (const [route, fetchRoute] of Object.entries(routes)) {
      const path = `${prefix}/${route}`;
      ctx.effect(
        () => connection.fetch.register({
          path,
          methods: ["POST"],
          requestBody: "buffered",
          fetch: (/** @type {Request} */ request) => fetchRoute(request),
        }),
        `${name}: route ${path}`,
      );
    }
  }
}

/**
 * @param {any} ctx
 * @param {any} store
 * @param {any} workspaces
 * @param {any} archive
 */
function installCategoryRoutes(ctx, store, workspaces, archive, collection) {
  /** @param {any} scoped */
  const register = (scoped) => {
    const connection = typeof scoped.get === "function" ? scoped.get("connection") : undefined;
    if (connection && typeof connection.fetch?.register === "function") {
      registerCategoryRoutes(scoped, connection, store, workspaces, archive, collection);
    }
  };
  if (typeof ctx.inject === "function") {
    // `connection` is optional: profiles without a web connection keep the
    // skill, tools, and storage working, and routes appear once ready.
    ctx.inject(["connection"], register);
  } else {
    register(ctx);
  }
}

/** @type {{ name: string, description: string, whenToUse?: string, content: string } | null} */
let cachedSkillSpec = null;

function loadSkillSpec() {
  if (cachedSkillSpec) return cachedSkillSpec;
  const raw = readFileSync(SKILL_FILE, "utf8");
  const { data, body } = parseFrontmatter(raw);
  const description = data.description?.trim()
    || "Work artifact organizer for DeepSeek Harness: archive finished work by topic and audit workspace indexes.";
  cachedSkillSpec = {
    name: data.name?.trim() || SKILL_NAME,
    description,
    ...(data.whenToUse?.trim() ? { whenToUse: data.whenToUse.trim() } : {}),
    // Filesystem skills carry the frontmatter-stripped body; mirror that here.
    content: body,
  };
  return cachedSkillSpec;
}

/** @param {any} ctx */
export function apply(ctx) {
  const skill = {
    ...loadSkillSpec(),
    source: "dsh-work-artifact-organizer",
    metadata: { version: PLUGIN_VERSION, origin: "bundled" },
    resourceBase: { kind: "directory", path: SKILL_DIR },
  };

  const skillDisposer = ctx.skills.register(skill);
  ctx.effect(() => skillDisposer, `${name}: register skill ${skill.name}`);

  const store = createCategoryStore(ctx.storageDomain);
  ctx.effect(() => () => store.close(), `${name}: close category store`);

  // Defer parsing archive/collection/zlib/pdf/OCR helpers until an archive
  // tool, route, or workspace turn actually needs them, keeping host boot lean.
  /** @type {Promise<any> | null} */
  let archivePromise = null;
  let archiveClosed = false;
  function getArchive() {
    if (archiveClosed) return Promise.reject(new CategoryError("storage_unavailable", "插件存储已关闭。", undefined, 503));
    archivePromise ??= import("./archive.js").then(({ createArchiveService }) =>
      createArchiveService({ storageDomain: ctx.storageDomain, categories: store }),
    );
    return archivePromise;
  }
  const archive = {
    /** @param {any} args */
    archive: (args) => getArchive().then((svc) => svc.archive(args)),
    /** @param {any} requests */
    archiveMany: (requests) => getArchive().then((svc) => svc.archiveMany(requests)),
    /** @param {any[]} args */
    library: (...args) => getArchive().then((svc) => svc.library(...args)),
    /** @param {any[]} args */
    search: (...args) => getArchive().then((svc) => svc.search(...args)),
    /** @param {any[]} args */
    preview: (...args) => getArchive().then((svc) => svc.preview(...args)),
    /** @param {any[]} args */
    verify: (...args) => getArchive().then((svc) => svc.verify(...args)),
    /** @param {any[]} args */
    automatic: (...args) => getArchive().then((svc) => svc.automatic(...args)),
    /** @param {any[]} args */
    restore: (...args) => getArchive().then((svc) => svc.restore(...args)),
    /** @param {any[]} args */
    compare: (...args) => getArchive().then((svc) => svc.compare(...args)),
    async close() {
      archiveClosed = true;
      if (!archivePromise) return;
      const svc = await archivePromise.catch(() => null);
      await svc?.close?.();
    },
  };
  ctx.effect(() => () => archive.close(), `${name}: close archive service`);

  const workspaces = workspaceAccess(ctx);
  const tool = createTool(ctx, store, workspaces);
  const toolDisposer = ctx.tools.register(tool);
  ctx.effect(() => toolDisposer, `${name}: register tool ${tool.name}`);

  const categoriesTool = createCategoriesTool(store, workspaces);
  const categoriesToolDisposer = ctx.tools.register(categoriesTool);
  ctx.effect(() => categoriesToolDisposer, `${name}: register tool ${categoriesTool.name}`);

  const saveCategoriesTool = createSaveCategoriesTool(store, workspaces);
  const saveCategoriesToolDisposer = ctx.tools.register(saveCategoriesTool);
  ctx.effect(() => saveCategoriesToolDisposer, `${name}: register tool ${saveCategoriesTool.name}`);

  const planReorgTool = createPlanReorgTool(ctx);
  const planReorgToolDisposer = ctx.tools.register(planReorgTool);
  ctx.effect(() => planReorgToolDisposer, `${name}: register tool ${planReorgTool.name}`);

  const archiveTool = createArchiveTool(ctx, archive, workspaces);
  const archiveToolDisposer = ctx.tools.register(archiveTool);
  ctx.effect(() => archiveToolDisposer, `${name}: register tool ${archiveTool.name}`);

  /** @type {Promise<any> | null} */
  let collectionPromise = null;
  function getCollection() {
    collectionPromise ??= import("./collection.js").then(({ createCollection }) =>
      createCollection(ctx, workspaces, store, archive, { bindEvents: false }),
    );
    return collectionPromise;
  }
  const collection = {
    /** @param {any[]} args */
    options: (...args) => getCollection().then((svc) => svc.options(...args)),
    /** @param {any[]} args */
    scan: (...args) => getCollection().then((svc) => svc.scan(...args)),
    /** @param {any[]} args */
    commit: (...args) => getCollection().then((svc) => svc.commit(...args)),
  };
  let sessionEventQueue = Promise.resolve();
  ctx.on?.("session/event", (/** @type {any} */ session, /** @type {any} */ event) => {
    if (archiveClosed) return;
    if (event?.type !== "turn/start" && event?.type !== "turn/end") return;
    const id = session?.header?.id ?? session?.id;
    const workspaceId = workspaces.ownerOf(id);
    if (!workspaceId || !isAbsolute(workspaces.pathOf(workspaceId))) return;
    sessionEventQueue = sessionEventQueue
      .then(() => getCollection())
      .then((svc) => { svc.handleSessionEvent(session, event); })
      .catch(() => undefined);
  });

  installCategoryRoutes(ctx, store, workspaces, archive, collection);
}
