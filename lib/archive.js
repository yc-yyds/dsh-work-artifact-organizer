// @ts-check
/**
 * Transactional archive ledger for the Work Artifact Organizer.
 *
 * The archive directory stays human-readable and compatible with the existing
 * category/project layout. This module adds what the layout alone cannot
 * provide: verified copies, immutable version chains, duplicate detection,
 * session attribution, an operation history, search/preview, and integrity
 * checks. Metadata and archive content live in the DSH storage-domain named
 * `work_artifact_organizer_archive`; existing category schemas are untouched.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { constants as fsConstants, createReadStream } from "node:fs";
import {
  copyFile,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { inflateRawSync } from "node:zlib";
import { CategoryError, validateCategoryName } from "./category-store.js";
import { compareLines, fileType, validType } from "./versions.js";
import { extractPdf, PDF_BYTES } from "./pdf.js";
import { analyze } from "./local-tools.js";
import { TextIndex } from "./index-cache.js";
import { ledgerPage, SearchCache } from "./catalog.js";

export const ARCHIVE_DOMAIN_NAME = "work_artifact_organizer_archive";
export const ARCHIVE_TABLE_NAME = "ledger";
export const ARCHIVE_DOMAIN_SPEC = Object.freeze({
  name: ARCHIVE_DOMAIN_NAME,
  version: 1,
  tables: Object.freeze({
    [ARCHIVE_TABLE_NAME]: Object.freeze({
      valueSchema: Object.freeze({ parse: parseLedger }),
    }),
  }),
});

const MAX_OPERATIONS = 2000;
const MAX_SCAN_FILES = 150000;
const SEGMENT_SIZE = 2000;
const WRITE_WORKERS = 12;
const MAX_SCAN_DEPTH = 3;
const SCAN_BATCH_SIZE = 64;
const TEXT_BATCH_SIZE = 8;
const MAX_SEARCH_RESULTS = 50;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_SEARCH_BYTES = 256 * 1024 * 1024;
const MAX_PDFS = 48;
const MAX_PREVIEW_TEXT_BYTES = 256 * 1024;
const MAX_PREVIEW_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_OFFICE_FILE_BYTES = 16 * 1024 * 1024;
const MAX_OFFICE_XML_BYTES = 4 * 1024 * 1024;
const MAX_OFFICE_TEXT_CHARS = 512 * 1024;
const MAX_VISUAL_CACHE = 3;
const VISUAL_CACHE_TTL = 10 * 60 * 1000;

const TEXT_EXTENSIONS = new Set([
  ".md", ".markdown", ".txt", ".log", ".json", ".jsonl", ".js", ".mjs", ".cjs", ".jsx",
  ".ts", ".tsx", ".py", ".rb", ".go", ".rs", ".java", ".c", ".h", ".cpp", ".hpp", ".cs",
  ".css", ".scss", ".less", ".html", ".htm", ".xml", ".svg", ".yml", ".yaml", ".toml",
  ".ini", ".cfg", ".conf", ".csv", ".tsv", ".sql", ".sh", ".bash", ".zsh", ".ps1",
  ".bat", ".cmd", ".env", ".tex", ".rst", ".adoc",
]);
const IMAGE_EXTENSIONS = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
  [".bmp", "image/bmp"],
]);
const OFFICE_EXTENSIONS = new Set([".docx", ".xlsx", ".pptx"]);
/** @type {Record<string, string>} */
const XML_ENTITIES = { lt: "<", gt: ">", amp: "&", quot: "\"", apos: "'" };
const BUILD_MISSING = [""];

/** @param {unknown} raw */
function defaultLedger() {
  return { version: 1, revision: 0, archives: [], operations: [] };
}

/**
 * Validate the persisted ledger. Records are immutable after commit; malformed
 * state is rejected instead of guessed so an integrity report never lies.
 * @param {unknown} raw
 */
export function parseLedger(raw) {
  return structuredClone(validateLedger(raw));
}

/** @param {unknown} raw */
function validateLedger(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new Error("archive ledger must be an object");
  const value = /** @type {Record<string, any>} */ (raw);
  if (value.version === 2) {
    if (!Array.isArray(value.segments) || !value.segments.length ||
        value.segments.some(id => typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) ||
        new Set(value.segments).size !== value.segments.length) throw new Error("invalid ledger segment keys");
  } else if (value.version !== 1 || value.segments !== undefined) throw new Error("unsupported archive ledger version");
  if (!Number.isInteger(value.revision) || value.revision < 0) throw new Error("invalid archive ledger revision");
  if (!Array.isArray(value.archives) || !Array.isArray(value.operations)) throw new Error("invalid archive ledger arrays");
  for (const record of value.archives) {
    if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("invalid archive record");
    if (typeof record.id !== "string" || record.id === "") throw new Error("invalid archive record field: id");
    if (typeof record.groupId !== "string" || record.groupId === "") throw new Error("invalid archive record field: groupId");
    if (typeof record.archivedRel !== "string" || record.archivedRel === "") throw new Error("invalid archive record field: archivedRel");
    if (typeof record.sourceRel !== "string" || record.sourceRel === "") throw new Error("invalid archive record field: sourceRel");
    if (typeof record.sha256 !== "string" || record.sha256 === "") throw new Error("invalid archive record field: sha256");
    if (typeof record.fileName !== "string" || record.fileName === "") throw new Error("invalid archive record field: fileName");
    if (typeof record.categoryName !== "string" || record.categoryName === "") throw new Error("invalid archive record field: categoryName");
    if (typeof record.project !== "string" || record.project === "") throw new Error("invalid archive record field: project");
    if (!Number.isInteger(record.version) || record.version < 1) throw new Error("invalid archive record version");
    if (!Number.isInteger(record.size) || record.size < 0) throw new Error("invalid archive record size");
  }
  for (const operation of value.operations) {
    if (!operation || typeof operation !== "object" || Array.isArray(operation)) throw new Error("invalid archive operation");
    if (typeof operation.id !== "string" || typeof operation.action !== "string" || typeof operation.status !== "string") {
      throw new Error("invalid archive operation fields");
    }
  }
  return value;
}

/** @param {unknown} value @param {string} field */
function trimmed(value, field) {
  if (typeof value !== "string") throw new CategoryError("invalid_input", `${field} 必须是文本。`, field);
  return value.trim();
}

/** @param {string} code @param {string} message @param {string} [field] @param {number} [status] @param {unknown} [cause] */
function fail(code, message, field, status = 400, cause) {
  return new CategoryError(code, message, field, status, cause);
}

/** @param {string} code @param {string} field @param {unknown} cause */
function storageFail(code, field, cause) {
  return fail(code, "归档记录保存失败，本次归档已回滚，请稍后重试。", field, 503, cause);
}

/** @param {string} root @param {string} target */
function isWithin(root, target) {
  const rel = relative(resolve(root), resolve(target));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** @param {string} value */
function normKey(value) {
  return value.normalize("NFC").toLowerCase();
}

/** @param {string} workspaceId */
function workspaceKey(workspaceId) {
  return workspaceId ? `workspace:${workspaceId}` : "shared";
}

/** @param {unknown} raw @param {string} [field] */
function validateSegment(raw, field = "name") {
  try {
    return validateCategoryName(raw);
  } catch (error) {
    if (error instanceof CategoryError) {
      throw new CategoryError(error.code, error.message, field, error.status, error);
    }
    throw error;
  }
}

/** @param {unknown} raw @param {string} [field] */
function splitRelative(raw, field = "rel") {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw fail("invalid_input", "归档文件路径不能为空。", field);
  }
  const value = raw.trim();
  if (value.includes("\0") || /^[A-Za-z]:/.test(value) || value.startsWith("/") || value.startsWith("\\")) {
    throw fail("invalid_path", "只允许使用相对于归档目录的路径。", field, 400);
  }
  const parts = value.replace(/\\/g, "/").split("/");
  if (!parts.length || parts.some((part) => part === "" || part === "." || part === ".." || part.includes(":"))) {
    throw fail("invalid_path", "路径包含非法片段。", field, 400);
  }
  return parts;
}

/** @param {string} rel */
function storedParts(rel) {
  return splitRelative(rel, "archivedRel");
}

/** @param {string} rel */
function storedRel(parts) {
  return parts.join("/");
}

/** @param {unknown} error */
function isMissing(error) {
  return !!error && typeof error === "object" && /** @type {any} */ (error).code === "ENOENT";
}

/**
 * Walk an existing relative path under a trusted directory, rejecting every
 * symbolic link/junction and non-directory intermediate component.
 * @param {string} root
 * @param {string[]} parts
 * @param {{ signal?: AbortSignal, expectFile?: boolean }} [options]
 */
async function walkInside(root, parts, options = {}) {
  let current = resolve(root);
  /** @type {any} */
  let info;
  for (let index = 0; index < parts.length; index += 1) {
    options.signal?.throwIfAborted();
    current = join(current, parts[index]);
    try {
      info = await lstat(current);
    } catch (error) {
      if (isMissing(error)) throw fail("not_found", "归档文件不存在。", undefined, 404, error);
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw fail("linked_path", "路径中存在符号链接或目录联接，已停止读取。", undefined, 409);
    }
    if (index < parts.length - 1 && !info.isDirectory()) {
      throw fail("not_found", "归档文件不存在。", undefined, 404);
    }
  }
  if (options.expectFile && !info?.isFile()) {
    throw fail("not_found", "目标不是普通文件。", undefined, 404);
  }
  return { abs: current, info };
}

/**
 * Ensure each component exists as a real directory, creating missing ones.
 * @param {string} root
 * @param {string[]} parts
 * @param {{ signal?: AbortSignal }} [options]
 */
async function ensureDirInside(root, parts, options = {}) {
  let current = resolve(root);
  for (const part of parts) {
    options.signal?.throwIfAborted();
    current = join(current, part);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (!isMissing(error)) throw error;
      try {
        await mkdir(current);
      } catch (mkdirError) {
        if (!mkdirError || typeof mkdirError !== "object" || /** @type {any} */ (mkdirError).code !== "EEXIST") {
          throw mkdirError;
        }
      }
      info = await lstat(current);
    }
    if (info.isSymbolicLink()) {
      throw fail("linked_path", "归档路径中存在符号链接或目录联接，已停止写入。", undefined, 409);
    }
    if (!info.isDirectory()) {
      throw fail("archive_conflict", "归档路径中的同名位置不是文件夹。", undefined, 409);
    }
  }
  return current;
}

/** @param {string} abs */
async function exists(abs) {
  try {
    await lstat(abs);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/**
 * @param {string} abs
 * @param {AbortSignal} [signal]
 */
async function hashFile(abs, signal) {
  const hash = createHash("sha256");
  let size = 0;
  const stream = createReadStream(abs, signal ? { signal } : undefined);
  for await (const chunk of stream) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    hash.update(buffer);
    size += buffer.length;
  }
  return { sha256: hash.digest("hex"), size };
}

/** @param {string} rel */
function encodeLinkPath(rel) {
  return rel.split("/").map((part) => encodeURIComponent(part).replace(/[()]/g, (char) =>
    "%" + char.charCodeAt(0).toString(16).toUpperCase())).join("/");
}

/** @param {string} value */
function escapeLabel(value) {
  return value.replace(/\r?\n/g, " ").replace(/[[\]]/g, "\\$&");
}

/**
 * @param {string} abs
 * @param {string | Buffer} content
 */
async function writeAtomic(abs, content) {
  const temp = join(dirname(abs), `.${basename(abs)}.${randomBytes(5).toString("hex")}.tmp`);
  try {
    await writeFile(temp, content, { flag: "wx" });
    await rename(temp, abs);
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * @param {string} abs
 * @param {string | null} original
 */
async function restoreIndex(abs, original) {
  if (original === null) {
    await rm(abs, { force: true });
  } else {
    await writeAtomic(abs, original);
  }
}

/** @param {string} raw */
function appendIndexLine(raw, line) {
  const base = raw === null ? "# 工作区目录\n" : raw;
  const prefix = base.endsWith("\n") ? base : base + "\n";
  return (prefix.trim() === "" ? prefix + "\n" : prefix) + line + "\n";
}

/** @param {string} content @param {string} needle @param {number} [knownIndex] */
function makeSnippet(content, needle, knownIndex = -1) {
  const position = knownIndex >= 0 ? knownIndex : (needle ? content.toLowerCase().indexOf(needle.toLowerCase()) : -1);
  const index = position >= 0 ? position : 0;
  const start = Math.max(0, index - 60);
  const end = Math.min(content.length, index + (needle ? needle.length : 0) + 140);
  const snippet = content.slice(start, end).replace(/\s+/g, " ").trim();
  return (start > 0 ? "…" : "") + snippet + (end < content.length ? "…" : "");
}

/** @param {string} value */
function decodeXmlEntities(value) {
  if (!value.includes("&") && !value.includes("_x000")) return value;
  const code = (/** @type {string} */ raw, /** @type {number} */ radix) => {
    const parsed = Number.parseInt(raw, radix);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 0x10ffff) return raw;
    try {
      return String.fromCodePoint(parsed);
    } catch {
      return raw;
    }
  };
  return value
    .replace(/&#x([0-9a-f]+);/gi, (raw, hex) => code(hex, 16) === hex ? raw : code(hex, 16))
    .replace(/&#([0-9]+);/g, (raw, dec) => code(dec, 10) === dec ? raw : code(dec, 10))
    .replace(/&(lt|gt|amp|quot|apos);/g, (_raw, name) => XML_ENTITIES[name] ?? _raw)
    .replace(/_x000D_/gi, "")
    .replace(/_x000A_/gi, "\n")
    .replace(/_x0009_/gi, "\t");
}

/**
 * Read the central directory of a ZIP-based Office document without extracting
 * anything to disk. Only ordinary (non-ZIP64), unencrypted entries are read;
 * callers inflate individual XML parts with an explicit output limit.
 * @param {Buffer} buffer
 */
function zipDirectory(buffer) {
  if (buffer.length < 22) return null;
  const earliest = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let offset = buffer.length - 22; offset >= earliest; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) continue;
    if (offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length) { eocd = offset; break; }
  }
  if (eocd < 0) return null;
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) return null;
  if (offset + size > buffer.length) return null;
  const entries = [];
  let cursor = offset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) return null;
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    const next = nameEnd + extraLength + commentLength;
    if (next > buffer.length) return null;
    const name = buffer.toString("utf8", nameStart, nameEnd).replace(/\\/g, "/");
    entries.push({ name, flags, method, compressedSize, uncompressed, localOffset });
    cursor = next;
  }
  return entries;
}

/**
 * @param {Buffer} buffer
 * @param {{ flags: number, method: number, compressedSize: number, uncompressed: number, localOffset: number }} entry
 */
function readZipEntry(buffer, entry) {
  if ((entry.flags & 1) !== 0) return null;
  if (entry.uncompressed === 0) return Buffer.alloc(0);
  if (entry.uncompressed > MAX_OFFICE_XML_BYTES) return null;
  if (entry.method !== 0 && entry.method !== 8) return null;
  if (entry.localOffset + 30 > buffer.length || buffer.readUInt32LE(entry.localOffset) !== 0x04034b50) return null;
  const nameLength = buffer.readUInt16LE(entry.localOffset + 26);
  const extraLength = buffer.readUInt16LE(entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > buffer.length) return null;
  const compressed = buffer.subarray(start, end);
  if (entry.method === 0) {
    return compressed.length === entry.uncompressed && compressed.length <= MAX_OFFICE_XML_BYTES ? compressed : null;
  }
  try {
    const output = inflateRawSync(compressed, { maxOutputLength: entry.uncompressed });
    return output.length === entry.uncompressed ? output : null;
  } catch {
    return null;
  }
}

/** @param {string} text */
function tidyExtractedText(text) {
  return text.replace(/\r/g, "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** @param {string} xml */
function wordXmlToText(xml) {
  let text = "";
  const tokens = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>|<\/w:(?:p|tc)>/g;
  for (const match of xml.matchAll(tokens)) {
    if (match[1] !== undefined) text += decodeXmlEntities(match[1]);
    else if (match[2] === "tab") text += "\t";
    else if (match[2] === "br" || match[2] === "cr") text += "\n";
    else text += "\n";
  }
  return tidyExtractedText(text);
}

/** @param {string} xml */
function pptXmlToText(xml) {
  let text = "";
  const tokens = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>|<\/a:p>/g;
  for (const match of xml.matchAll(tokens)) {
    if (match[1] !== undefined) text += decodeXmlEntities(match[1]);
    else if (match[0].startsWith("<a:br")) text += "\n";
    else text += "\n";
  }
  return tidyExtractedText(text);
}

/** @param {string} xml */
function xlsxSharedStrings(xml) {
  const strings = [];
  for (const item of xml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)) {
    let value = "";
    const body = item[1].replace(/<rPh\b[^>]*>[\s\S]*?<\/rPh>/g, "");
    for (const part of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) value += decodeXmlEntities(part[1]);
    strings.push(value);
  }
  return strings;
}

/** @param {string} xml @param {string[]} strings */
function xlsxSheetToText(xml, strings) {
  const lines = [];
  for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cell of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1];
      const body = cell[2] ?? "";
      const type = /\bt\s*=\s*"([^"]+)"/.exec(attrs)?.[1] ?? "";
      let value = "";
      if (type === "inlineStr") {
        for (const part of body.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) value += decodeXmlEntities(part[1]);
      } else {
        const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
        value = type === "s" ? strings[Number(raw)] ?? "" : decodeXmlEntities(raw);
      }
      value = value.replace(/\s+/g, " ").trim();
      const reference = /\br\s*=\s*"([A-Z]+)[0-9]+"/i.exec(attrs)?.[1];
      if (reference) {
        let column = 0;
        for (let i = 0; i < reference.length; i += 1) {
          column = column * 26 + (reference.charCodeAt(i) & ~32) - 64;
        }
        column -= 1;
        while (cells.length < column) cells.push("");
      }
      cells.push(value);
    }
    while (cells.length && cells[cells.length - 1] === "") cells.pop();
    if (cells.some((value) => value !== "")) lines.push(cells.join("\t"));
  }
  return tidyExtractedText(lines.join("\n"));
}

/**
 * Extract readable text from a Word, Excel or PowerPoint file using only the
 * standard library. This is intentionally a plain-text preview/search index,
 * not a layout renderer; malformed or oversized parts are skipped safely.
 * @param {string} abs
 * @param {string} ext
 * @param {number} maxChars
 */
async function extractOfficeText(abs, ext, maxChars) {
  const buffer = await readFile(abs);
  if (buffer.length > MAX_OFFICE_FILE_BYTES) throw new Error("office document too large");
  const entries = zipDirectory(buffer);
  if (!entries) throw new Error("unsupported office document");
  let text = "";
  let truncated = false;
  /** @param {string} piece */
  const append = (piece) => {
    if (!piece) return;
    const remaining = maxChars - text.length;
    if (piece.length > remaining) {
      text += piece.slice(0, Math.max(0, remaining));
      truncated = true;
    } else {
      text += piece;
    }
  };
  /** @param {string} piece */
  const section = (piece) => {
    if (!piece) return;
    if (text) append("\n\n");
    append(piece);
  };

  if (ext === ".xlsx") {
    const sharedEntry = entries.find((entry) => entry.name.toLowerCase() === "xl/sharedstrings.xml");
    let strings = [];
    if (sharedEntry) {
      const raw = readZipEntry(buffer, sharedEntry);
      if (raw) strings = xlsxSharedStrings(raw.toString("utf8"));
      else truncated = true;
    }
    const sheets = entries.filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(entry.name))
      .sort((left, right) => Number(/(\d+)\.xml$/i.exec(left.name)?.[1]) - Number(/(\d+)\.xml$/i.exec(right.name)?.[1]));
    if (!sheets.length) throw new Error("office worksheet missing");
    for (const sheet of sheets) {
      if (text.length >= maxChars) { truncated = true; break; }
      const raw = readZipEntry(buffer, sheet);
      if (!raw) { truncated = true; continue; }
      section(xlsxSheetToText(raw.toString("utf8"), strings));
    }
    return { text: text.trim(), truncated };
  }

  const selected = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    let rank = -1;
    if (ext === ".docx") {
      if (name === "word/document.xml") rank = 1;
      else if (/^word\/header\d*\.xml$/.test(name) || /^word\/footer\d*\.xml$/.test(name)) rank = 10;
      else if (name === "word/footnotes.xml") rank = 20;
      else if (name === "word/endnotes.xml") rank = 21;
      else if (name === "word/comments.xml") rank = 30;
    } else if (ext === ".pptx") {
      const slide = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
      const notes = /^ppt\/notesslides\/notesslide(\d+)\.xml$/.exec(name);
      if (slide) rank = 1000 + Number(slide[1]);
      else if (notes) rank = 100000 + Number(notes[1]);
    }
    if (rank >= 0) selected.push({ entry, rank });
  }
  if (!selected.length) throw new Error("office content missing");
  selected.sort((left, right) => left.rank - right.rank);
  for (const { entry } of selected) {
    if (text.length >= maxChars) { truncated = true; break; }
    const raw = readZipEntry(buffer, entry);
    if (!raw) { truncated = true; continue; }
    const xml = raw.toString("utf8");
    section(ext === ".docx" ? wordXmlToText(xml) : pptXmlToText(xml));
  }
  return { text: text.trim(), truncated };
}

/**
 * @param {string} workspacePath
 * @param {{ backupDir: string, indexFile: string }} settings
 * @param {AbortSignal} [signal]
 */
async function scanArchiveFiles(workspacePath, settings, signal) {
  signal?.throwIfAborted();
  const root = resolve(workspacePath);
  const backupRoot = join(root, settings.backupDir);
  /** @type {Array<any>} */
  const files = [];
  /** @type {Map<string, { name: string, files: number, bytes: number }>} */
  const categoryMap = new Map();
  let truncated = false;
  let warning = "";
  try {
    const rootInfo = await lstat(backupRoot);
    if (rootInfo.isSymbolicLink()) return { files, byCategory: [], truncated, totalFiles: 0, warning: "linked_path" };
    if (!rootInfo.isDirectory()) return { files, byCategory: [], truncated, totalFiles: 0, warning: "backup_unavailable" };
  } catch (error) {
    if (isMissing(error)) return { files, byCategory: [], truncated, totalFiles: 0, warning: "" };
    throw error;
  }
  /**
   * @param {string} dirAbs
   * @param {string[]} parts
   */
  async function walk(dirAbs, parts) {
    signal?.throwIfAborted();
    if (files.length >= MAX_SCAN_FILES) { truncated = true; return; }
    let entries;
    try {
      entries = await readdir(dirAbs, { withFileTypes: true });
    } catch {
      warning = "scan_incomplete";
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (let offset = 0; offset < entries.length; offset += SCAN_BATCH_SIZE) {
      if (files.length >= MAX_SCAN_FILES) { truncated = true; return; }
      signal?.throwIfAborted();
      const batch = entries.slice(offset, offset + SCAN_BATCH_SIZE);
      const stats = await Promise.all(batch.map(async (entry) => {
        if (!entry.isFile() || entry.isSymbolicLink()) return;
        if (!parts.length && normKey(entry.name) === normKey(settings.indexFile)) return;
        try { return await lstat(join(dirAbs, entry.name)); }
        catch { warning = "scan_incomplete"; }
      }));
      // Keep deterministic traversal order even when metadata reads finish out of order.
      for (const [i, entry] of batch.entries()) {
        if (files.length >= MAX_SCAN_FILES) { truncated = true; return; }
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          if (parts.length < MAX_SCAN_DEPTH) await walk(join(dirAbs, entry.name), [...parts, entry.name]);
        } else if (stats[i]?.isFile()) {
          addFile(parts, entry.name, stats[i]);
        }
      }
    }
  }
  /** @param {string[]} parts @param {string} name @param {import("node:fs").Stats} info */
  function addFile(parts, name, info) {
    const rel = storedRel([...parts, name]);
    const category = parts[0] ?? "";
    files.push({
      name, rel, relFromWorkspace: storedRel([settings.backupDir, rel]), category,
      project: parts[1] ?? "", group: parts[2] ?? "", size: info.size, modified: info.mtimeMs,
      stamp: [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join("/"),
    });
    const key = category || "根目录";
    const bucket = categoryMap.get(key) ?? { name: key, files: 0, bytes: 0 };
    bucket.files += 1;
    bucket.bytes += info.size;
    categoryMap.set(key, bucket);
  }
  await walk(backupRoot, []);
  return {
    files,
    byCategory: [...categoryMap.values()].sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name)),
    truncated,
    totalFiles: files.length,
    warning,
  };
}

// Only DSH-declared, ordinary output files may be collected without a
// hand-picked source. Never search arbitrary directories for changed files.
function captureAllowed(parts, backupDir) {
  if (["已恢复成果", "备份", normKey(backupDir)].includes(normKey(parts[0]))) return false;
  if (parts.some(part => part.startsWith(".") || /^(?:node_modules|__pycache__|temp|tmp|cache|secrets?|credentials?|private|logs?|keys?|dist|build)$/i.test(part))) return false;
  const name = parts.at(-1);
  if (/^(?:AGENTS|SKILL|CLAUDE|GEMINI|工作区目录)\.md$/i.test(name)) return false;
  return fileType(name) !== "other" && !/^(~|\.)|密码|密钥|凭据|口令|(?:password|secret|credential|token|api[-_]?key|private[-_]?key)/i.test(name);
}

export async function inspectCandidate(root, path, backupDir) {
  if (typeof path !== "string" || !path.trim() || path !== path.trim()) return;
  const abs = resolve(root, path);
  if (!isWithin(root, abs)) return;
  const parts = storedParts(storedRel(relative(root, abs).split(sep)));
  if (!captureAllowed(parts, backupDir)) return;
  const { info } = await walkInside(root, parts, { expectFile: true });
  if (info.size > 100 * 1024 * 1024) return;
  return { source: storedRel(parts), size: info.size, modified: info.mtimeMs };
}

/**
 * @param {{ storageDomain: any, categories: any }} dependencies
 */
export function createArchiveService({ storageDomain, categories }) {
  /** @type {any} */
  let domain;
  let closed = false;
  let queue = Promise.resolve();
  let searches = Promise.resolve();
  const searchCache = new SearchCache();
  const index = new TextIndex(storageDomain, searchCache);
  /** @type {Map<string, { dir: string, expires: number }>} */
  const visualCache = new Map();

  /** @param {string} key */
  async function dropVisualCache(key) {
    const entry = visualCache.get(key);
    visualCache.delete(key);
    if (entry) await rm(entry.dir, { recursive: true, force: true }).catch(() => undefined);
  }

  async function pruneVisualCache() {
    const now = Date.now();
    for (const [key, entry] of [...visualCache]) {
      if (entry.expires <= now) await dropVisualCache(key);
    }
    while (visualCache.size > MAX_VISUAL_CACHE) {
      const oldest = visualCache.keys().next().value;
      if (oldest === undefined) break;
      await dropVisualCache(oldest);
    }
  }

  async function ensureDomain() {
    if (closed) throw fail("storage_unavailable", "插件存储已关闭。", undefined, 503);
    if (domain) return domain;
    try {
      domain = await storageDomain.open(ARCHIVE_DOMAIN_SPEC);
      return domain;
    } catch (error) {
      throw fail("storage_unavailable", "归档存储暂时不可用，请稍后重试。", undefined, 503, error);
    }
  }

  /** @param {string} workspaceId */
  async function readState(workspaceId, readOnly = false) {
    const opened = await ensureDomain();
    const raw = opened.table(ARCHIVE_TABLE_NAME).get(workspaceKey(workspaceId));
    if (raw === undefined) return /** @type {any} */ (defaultLedger());
    const head = validateLedger(raw);
    if (head.version === 1 && readOnly) return head;
    const archives = [];
    for (const id of head.segments || []) {
      const chunk = validateLedger(opened.table(ARCHIVE_TABLE_NAME).get(segmentKey(workspaceId, id)));
      if (chunk.version !== 1 || chunk.archives.length !== SEGMENT_SIZE) throw fail("invalid_ledger", "归档分段不完整。");
      archives.push(...chunk.archives);
    }
    // Only the arrays are mutated. Existing records and operations are immutable.
    return { ...head, archives: archives.concat(head.archives), operations: head.operations.slice() };
  }

  function segmentKey(workspaceId, id) {
    return "segment:" + workspaceId + ":" + id;
  }

  // Immutable full segments are published by one final head update. Failed
  // writes never make a partial batch visible. Small v1 ledgers stay intact.
  /**
   * @param {string} workspaceId
   * @param {any} state
   * @param {string[]} [changedPaths]
   */
  async function writeState(workspaceId, state, changedPaths = []) {
    const table = (await ensureDomain()).table(ARCHIVE_TABLE_NAME);
    const segments = [...(state.segments || [])];
    const created = [];
    let offset = segments.length * SEGMENT_SIZE;
    try {
      if (segments.length || state.archives.length > 10000) {
        while (state.archives.length - offset >= SEGMENT_SIZE) {
          const id = randomUUID();
          const key = segmentKey(workspaceId, id);
          await table.put(key, { ...defaultLedger(), archives: state.archives.slice(offset, offset + SEGMENT_SIZE) });
          created.push(key);
          segments.push(id);
          offset += SEGMENT_SIZE;
        }
      }
      const head = { ...state, revision: state.revision + 1, archives: state.archives.slice(offset) };
      if (segments.length) Object.assign(head, { version: 2, segments });
      await table.put(workspaceKey(workspaceId), head);
      if (changedPaths.length) index.invalidate(workspaceId, changedPaths);
    } catch (error) {
      for (const key of created) {
        try { await table.delete(key); } catch { /* Unreferenced segment, never part of a committed ledger. */ }
      }
      throw error;
    }
  }

  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  function enqueue(task, lane = "write") {
    // One search and one foreground read may run together. Writes and close
    // are barriers for both, including failed or aborted requests.
    const ready = lane === "search" ? searches : lane === "view" ? queue : Promise.all([queue, searches]);
    const result = ready.then(() => task());
    const done = result.then(() => undefined, () => undefined);
    if (lane !== "search") queue = done;
    if (lane !== "view") searches = done;
    return result;
  }

  /** @param {any} state @param {any} operation */
  function pushOperation(state, operation) {
    state.operations.push(operation);
    if (state.operations.length > MAX_OPERATIONS) {
      state.operations.splice(0, state.operations.length - MAX_OPERATIONS);
    }
  }

  /** @param {string} workspaceRoot @param {string} archivedRel */
  async function absoluteArchived(workspaceRoot, archivedRel) {
    const parts = storedParts(archivedRel);
    return walkInside(workspaceRoot, parts, { expectFile: false });
  }

  /**
   * @param {any} args
   */
  function archive(args) {
    return enqueue(() => archiveFile(args));
  }

  // History import only passes candidate records vetted by the host. Stage
  // verified copies individually, then commit one index and one ledger row.
  function archiveMany(requests) {
    return enqueue(async () => {
      if (!Array.isArray(requests) || !requests.length || requests.length > 1000) {
        throw fail("invalid_input", "一次仅可处理 1 到 1000 个文件。");
      }
      const { workspaceId, workspacePath } = requests[0];
      if (!workspaceId || !isAbsolute(workspacePath) || requests.some(item =>
        item.workspaceId !== workspaceId || item.workspacePath !== workspacePath || item.previousArchiveId)) {
        throw fail("invalid_input", "批次必须属于同一工作区。");
      }
      const effective = await categories.forSessionWithSettings(workspaceId);
      const state = await readState(workspaceId);
      const { backupDir, indexFile } = effective.settings;
      const indexPath = join(workspacePath, backupDir, indexFile);
      if (await exists(join(workspacePath, backupDir))) await walkInside(workspacePath, [backupDir]);
      const original = await readIndex(indexPath);
      const batch = {
        state, effective, original, lines: [], created: [], tracked: new Set(), roots: new Set(),
        byHash: new Map(), byName: new Map(), versions: new Map(),
      };
      for (const record of state.archives) addRecord(batch, record);
      const results = [];
      let written;
      try {
        const failed = error => ({ status: "failed", code: error instanceof CategoryError ? error.code : "archive_failed" });
        // Prepare hashes in parallel. Publish in order when two items share a
        // hash or a logical target, and always record results in input order.
        for (let i = 0; i < requests.length; i += WRITE_WORKERS) {
          const window = requests.slice(i, i + WRITE_WORKERS);
          for (const item of window) item.signal?.throwIfAborted();
          const jobs = await Promise.all(window.map(item => archiveFile(item, batch).catch(failed)));
          const active = jobs.filter(job => job.run);
          const conflict = ["key", "hash"].some(field => new Set(active.map(job => job[field])).size < active.length);
          const run = async job => job.run ? job.run().catch(failed) : job;
          if (conflict) {
            for (const job of jobs) results.push(await run(job));
          } else {
            results.push(...await Promise.all(jobs.map(run)));
          }
          for (const job of jobs) {
            if (job.operation) pushOperation(state, job.operation);
            if (job.record) {
              state.archives.push(job.record);
              batch.lines.push(job.indexLine);
            }
          }
          for (const item of window) item.signal?.throwIfAborted();
        }
        if (!results.some(result => result.status !== "failed")) return results;
        if (batch.lines.length) {
          await walkInside(workspacePath, [backupDir]);
          if (await readIndex(indexPath) !== original) throw fail("index_update_failed", "索引已变化，请重试。", undefined, 409);
          const next = appendIndexLine(original, batch.lines.join("\n"));
          await writeAtomic(indexPath, next);
          written = next;
        }
        await writeState(workspaceId, state, batch.created.map((/** @type {any} */ item) => item.archivedRel));
        return results;
      } catch (error) {
        let conflicts = false;
        for (const record of batch.created) {
          try {
            const path = await checkedCopy(workspacePath, record);
            await unlink(path);
          } catch { conflicts = true; }
        }
        if (written !== undefined) {
          try {
            await walkInside(workspacePath, [backupDir]);
            if (await readIndex(indexPath) === written) await restoreIndex(indexPath, original);
            else conflicts = true;
          } catch { conflicts = true; }
        }
        if (conflicts) throw fail("archive_rollback_failed", "部分文件或索引已变化，请核对归档。", undefined, 500);
        if (error instanceof CategoryError) throw error;
        throw storageFail("archive_store_failed", "archives", error);
      }
    });
  }

  function addRecord(batch, record) {
    batch.tracked.add(normKey(record.archivedRel));
    batch.roots.add(normKey(storedParts(record.archivedRel)[0]));
    if (!batch.byHash.has(record.sha256)) batch.byHash.set(record.sha256, []);
    batch.byHash.get(record.sha256).push(record);
    const key = normKey(record.targetDir + "/" + record.fileName);
    if (!batch.byName.has(key)) batch.byName.set(key, record);
    batch.versions.set(record.groupId, Math.max(record.version, batch.versions.get(record.groupId) || 0));
  }

  async function readIndex(indexPath) {
    try {
      const info = await lstat(indexPath);
      if (info.isSymbolicLink() || !info.isFile()) {
        throw fail("linked_path", "归档索引必须是普通文件，不能是目录或链接。", undefined, 409);
      }
      return await readFile(indexPath, "utf8");
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async function archiveFile(args, batch = null) {
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw fail("invalid_input", "归档参数必须是对象。");
    }
    const workspaceId = typeof args.workspaceId === "string" ? args.workspaceId : "";
    if (typeof args.workspacePath !== "string" || !isAbsolute(args.workspacePath)) {
      throw fail("workspace_unavailable", "无法确定当前工作区目录。", "workspaceId", 404);
    }
    const workspaceRoot = resolve(args.workspacePath);
    const signal = args.signal;
    signal?.throwIfAborted();
    const effective = batch?.effective ?? await categories.forSessionWithSettings(workspaceId);
    const records = effective.records;
    const settings = effective.settings;
    if (args.origin === "automatic") {
      const policy = await readPolicy(workspaceId, workspaceRoot);
      if (!policy.enabled || policy.revision !== args.policyRevision) {
        throw fail("automatic_disabled", "自动归档已关闭或设置已变化。", undefined, 409);
      }
    }
    if (args.candidate) {
      const current = await inspectCandidate(workspaceRoot, args.source, settings.backupDir);
      if (!current || current.modified !== args.candidate.modified || current.size !== args.candidate.size
        || settings.backupDir !== args.expectedDir) {
        throw fail("candidate_changed", "文件或归档目录已变化，请重新扫描。", undefined, 409);
      }
    }

    const categoryId = typeof args.categoryId === "string" ? args.categoryId.trim() : "";
    const categoryName = typeof args.category === "string" ? args.category.trim() : "";
    /** @type {any} */
    let category;
    if (categoryId) category = records.find((/** @type {any} */ item) => item.id === categoryId);
    else if (categoryName) category = records.find((/** @type {any} */ item) => normKey(item.name) === normKey(categoryName));
    if (!category) {
      throw fail("category_not_found", "找不到对应分类，请先读取最新分类规则。", categoryId ? "categoryId" : "category", 404);
    }
    const categoryFolder = validateSegment(category.name, "category");
    const project = validateSegment(args.project, "project");
    const group = args.group === undefined || args.group === null || args.group === ""
      ? "" : validateSegment(args.group, "group");
    if (typeof args.source !== "string" || args.source.trim() === "") {
      throw fail("invalid_input", "请指定要归档的源文件。", "source");
    }
    const sourceInput = args.source.trim();
    const backupRoot = join(workspaceRoot, settings.backupDir);
    const sourceAbs = isAbsolute(sourceInput) ? resolve(sourceInput) : resolve(workspaceRoot, sourceInput);
    if (!isWithin(workspaceRoot, sourceAbs)) {
      throw fail("source_outside_workspace", "只能归档当前工作区内的文件。", "source");
    }
    if (isWithin(backupRoot, sourceAbs)) {
      throw fail("source_in_archive", "源文件已经位于归档目录中，无需再次归档。", "source");
    }
    const sourceRelParts = relative(workspaceRoot, sourceAbs).split(sep).filter(Boolean);
    if (!sourceRelParts.length) throw fail("source_unavailable", "请选择具体文件。", "source", 404);
    const source = await walkInside(workspaceRoot, sourceRelParts, { signal, expectFile: true });
    const sourceRel = storedRel(sourceRelParts);
    let defaultName;
    try {
      defaultName = basename(sourceAbs);
    } catch {
      throw fail("invalid_archive_name", "无法从源文件得到文件名，请通过 name 指定。", "name");
    }
    const fileName = validateSegment(args.name === undefined || args.name === null || args.name === ""
      ? defaultName : args.name, "name");
    const previousId = typeof args.previousArchiveId === "string" ? args.previousArchiveId.trim() : "";
    const sessionId = typeof args.sessionId === "string" ? args.sessionId : "";
    const sessionTitle = typeof args.sessionTitle === "string" ? args.sessionTitle : "";

    const initialHash = await hashFile(source.abs, signal);
    signal?.throwIfAborted();
    const staged = { run: commit, hash: initialHash.sha256,
      key: normKey([categoryFolder, project, group, fileName].filter(Boolean).join("/")) };
    return batch ? staged : commit();

    async function commit() {
      const state = batch?.state ?? await readState(workspaceId);
      const now = new Date().toISOString();
      if (args.candidate && (batch ? batch.roots.has(normKey(sourceRelParts[0]))
        : state.archives.some(item => normKey(storedParts(item.archivedRel)[0]) === normKey(sourceRelParts[0])))) {
        throw fail("source_in_archive", "跳过历史归档目录。");
      }

      // Duplicate detection: only skip when an archived copy with the same
      // content still exists and hashes identically. A missing or damaged copy
      // never blocks creating a fresh, verified version.
      const candidates = (batch ? batch.byHash.get(initialHash.sha256) ?? [] : state.archives).filter((/** @type {any} */ item) =>
        item.sha256 === initialHash.sha256 && item.size === initialHash.size).reverse();
      for (const existing of candidates) {
        try {
          const found = await absoluteArchived(workspaceRoot, existing.archivedRel);
          if (!found.info.isFile()) continue;
          const actual = await hashFile(found.abs, signal);
          if (actual.sha256 !== initialHash.sha256 || actual.size !== initialHash.size) continue;
        } catch {
          continue;
        }
        const operation = {
          id: randomUUID(), at: now, action: "archive", status: "duplicate",
          archiveId: existing.id, groupId: existing.groupId, version: existing.version,
          sourceRel, archivedRel: existing.archivedRel, sha256: initialHash.sha256, size: initialHash.size,
          categoryName: existing.categoryName, project: existing.project, sessionId, sessionTitle,
        };
        let historyWarning = "";
        if (batch) staged.operation = operation;
        else {
          pushOperation(state, operation);
          try { await writeState(workspaceId, state); }
          catch { historyWarning = "duplicate_history_not_saved"; }
        }
        return {
          status: "duplicate", archive: structuredClone(existing), duplicateOf: structuredClone(existing),
          version: existing.version, groupId: existing.groupId, verified: true, indexUpdated: false,
          sha256: existing.sha256, archivedRel: existing.archivedRel, ...(historyWarning ? { historyWarning } : {}),
        };
      }

      const targetDirParts = [categoryFolder, project, ...(group ? [group] : [])];
      const targetDirRel = storedRel(targetDirParts);
      let groupId;
      let version;
      if (previousId) {
        const previous = state.archives.find((/** @type {any} */ item) => item.id === previousId);
        if (!previous) throw fail("previous_not_found", "找不到要延续的历史版本。", "previousArchiveId", 404);
        groupId = previous.groupId;
        version = Math.max(...state.archives.filter((/** @type {any} */ item) => item.groupId === groupId)
          .map((/** @type {any} */ item) => item.version)) + 1;
      } else if (batch) {
        const earlier = batch.byName.get(normKey(targetDirRel + "/" + fileName));
        groupId = earlier?.groupId ?? randomUUID();
        version = (batch.versions.get(groupId) ?? 0) + 1;
      } else {
        const sameLogical = state.archives.filter((/** @type {any} */ item) =>
          normKey(item.targetDir) === normKey(targetDirRel) && normKey(item.fileName) === normKey(fileName));
        if (sameLogical.length) {
          groupId = sameLogical[0].groupId;
          version = Math.max(...state.archives.filter((/** @type {any} */ item) => item.groupId === groupId)
            .map((/** @type {any} */ item) => item.version)) + 1;
        } else {
          groupId = randomUUID();
          version = 1;
        }
      }

      // Validate the index before creating any archive directory or file, so
      // an unusable index is a clean preflight failure with no side effects.
      const indexPath = join(backupRoot, settings.indexFile);
      const originalIndex = batch ? batch.original : await readIndex(indexPath);

      const targetDirAbs = await ensureDirInside(workspaceRoot, [settings.backupDir, ...targetDirParts], { signal });
      const ext = extname(fileName);
      const stem = ext ? fileName.slice(0, -ext.length) : fileName;
      const baseStem = version > 1 ? `${stem} (v${version})` : stem;
      const trackedRels = batch?.tracked ?? new Set(state.archives.map((/** @type {any} */ item) => normKey(item.archivedRel)));
      let destinationName = "";
      let destinationAbs = "";
      for (let suffix = 1; suffix <= 10000; suffix += 1) {
        const candidateName = suffix === 1 ? `${baseStem}${ext}` : `${baseStem} (${suffix})${ext}`;
        const candidateRel = storedRel([settings.backupDir, ...targetDirParts, candidateName]);
        const candidateAbs = join(targetDirAbs, candidateName);
        if (trackedRels.has(normKey(candidateRel))) continue;
        if (await exists(candidateAbs)) continue;
        // Validate the generated name too (length, reserved device names).
        validateSegment(candidateName, "name");
        destinationName = candidateName;
        destinationAbs = candidateAbs;
        break;
      }
      if (!destinationName) throw fail("archive_conflict", "该归档目录中同名文件过多，请换一个文件名。", "name", 409);

      const tempCopy = join(targetDirAbs, `.${destinationName}.${randomBytes(5).toString("hex")}.tmp`);
      let destinationCreated = false;
      let indexTouched = false;
      let indexBackup = originalIndex;
      const cleanupCopy = async () => {
        await rm(tempCopy, { force: true }).catch(() => undefined);
        if (destinationCreated) {
          await rm(destinationAbs, { force: true }).catch(() => undefined);
          destinationCreated = false;
        }
      };
      try {
        signal?.throwIfAborted();
        await copyFile(source.abs, tempCopy, fsConstants.COPYFILE_EXCL);
        const copied = await hashFile(tempCopy, signal);
        if (copied.sha256 !== initialHash.sha256 || copied.size !== initialHash.size) {
          throw fail("integrity_mismatch", "复制内容与源文件不一致，已取消本次归档。", undefined, 500);
        }
        signal?.throwIfAborted();
        try {
          await link(tempCopy, destinationAbs);
          destinationCreated = true;
          await unlink(tempCopy).catch(() => undefined);
        } catch (linkError) {
          const code = linkError && typeof linkError === "object" ? /** @type {any} */ (linkError).code : "";
          if (code === "EEXIST") throw fail("archive_conflict", "目标文件已存在，请重试。", undefined, 409, linkError);
          if (!["EPERM", "ENOTSUP", "EACCES", "EXDEV", "ENOSYS"].includes(code)) throw linkError;
          // Some filesystems do not support hard links. Publish exclusively.
          try {
            await copyFile(tempCopy, destinationAbs, fsConstants.COPYFILE_EXCL);
            destinationCreated = true;
          } catch (copyError) {
            if (copyError && typeof copyError === "object" && /** @type {any} */ (copyError).code === "EEXIST") {
              throw fail("archive_conflict", "目标文件已存在，请重试。", undefined, 409, copyError);
            }
            throw copyError;
          }
          await unlink(tempCopy).catch(() => undefined);
        }
        const finalCheck = await hashFile(destinationAbs, signal);
        if (finalCheck.sha256 !== initialHash.sha256 || finalCheck.size !== initialHash.size) {
          throw fail("integrity_mismatch", "归档副本校验失败，已回滚本次归档。", undefined, 500);
        }
        const verifiedAt = new Date().toISOString();
        const archivedRel = storedRel([settings.backupDir, ...targetDirParts, destinationName]);
        const relFromBackup = storedRel([...targetDirParts, destinationName]);
        const record = {
          id: randomUUID(), groupId, version, createdAt: now, verifiedAt,
          workspaceId, categoryId: category.id, categoryName: categoryFolder,
          project, group, fileName, targetDir: targetDirRel, sourceRel, sourceSize: initialHash.size,
          size: initialHash.size, sha256: initialHash.sha256, archivedRel, relFromBackup,
          backupDir: settings.backupDir, indexFile: settings.indexFile,
          sessionId, sessionTitle, origin: args.origin || "manual",
        };
        const linkLabel = [categoryFolder, project, ...(group ? [group] : []), destinationName].join(" / ");
        const indexLine = `- [${escapeLabel(linkLabel)}](${encodeLinkPath(relFromBackup)}) — 第 ${version} 版 · ${now.slice(0, 10)}`;
        if (!batch) {
          try {
            await writeAtomic(indexPath, appendIndexLine(originalIndex, indexLine));
            indexTouched = true;
          } catch (error) {
            throw fail("index_update_failed", "无法更新归档索引，本次归档已取消。", undefined, 503, error);
          }
        }
        const operation = {
          id: randomUUID(), at: now, action: "archive", status: "success",
          archiveId: record.id, groupId, version, sourceRel, archivedRel,
          sha256: record.sha256, size: record.size, categoryName: record.categoryName,
          project: record.project, sessionId, sessionTitle, origin: record.origin,
        };
        if (batch) {
          addRecord(batch, record);
          batch.created.push(record);
          Object.assign(staged, { record, operation, indexLine });
        } else {
          state.archives.push(record);
          pushOperation(state, operation);
          try { await writeState(workspaceId, state, [record.archivedRel]); }
          catch (error) { throw storageFail("archive_store_failed", "archives", error); }
        }
        return {
          status: "archived", archive: structuredClone(record), version, groupId,
          verified: true, indexUpdated: true, sha256: record.sha256, archivedRel: record.archivedRel,
        };
      } catch (error) {
        await cleanupCopy();
        if (indexTouched) {
          try {
            await restoreIndex(indexPath, indexBackup);
          } catch (rollbackError) {
            throw fail(
              "archive_rollback_failed",
              "归档失败且目录索引未能恢复，请检查归档目录。",
              undefined,
              500,
              rollbackError,
            );
          }
        }
        if (error instanceof CategoryError) throw error;
        throw fail("archive_failed", "归档失败，请检查文件权限和磁盘空间后重试。", undefined, 503, error);
      }
    }
  }

  /**
   * @param {string} workspaceId
   * @param {string} workspacePath
   * @param {AbortSignal} [signal]
   */
  async function library(workspaceId, workspacePath, signal, options = undefined) {
    return enqueue(async () => {
      signal?.throwIfAborted();
      const [state, settings] = await Promise.all([
        readState(workspaceId, true),
        categories.getSettings(workspaceId),
      ]);
      const selection = ledgerPage(state, options);
      const root = isAbsolute(workspacePath) ? resolve(workspacePath) : "";
      const scan = root
        ? await scanArchiveFiles(root, settings, signal)
        : { files: [], byCategory: [], truncated: false, totalFiles: 0, warning: "workspace_unavailable" };
      const trackedRels = new Set();
      const sessions = new Set();
      const groupVersions = new Map();
      for (const record of state.archives) {
        trackedRels.add(normKey(record.archivedRel));
        if (record.sessionId) sessions.add(record.sessionId);
        const prev = groupVersions.get(record.groupId) ?? 0;
        if (record.version > prev) groupVersions.set(record.groupId, record.version);
      }
      const scannedPaths = new Set();
      const categoryNames = new Set();
      const projectKeys = new Set();
      let totalBytes = 0;
      let untracked = 0;
      for (const file of scan.files) {
        scannedPaths.add(file.relFromWorkspace);
        totalBytes += file.size;
        categoryNames.add(file.category || "根目录");
        projectKeys.add(`${normKey(file.category)}\u0000${normKey(file.project)}`);
        if (!trackedRels.has(normKey(file.relFromWorkspace))) untracked += 1;
      }
      const archives = [];
      for (let offset = 0; offset < selection.records.length; offset += TEXT_BATCH_SIZE) {
        signal?.throwIfAborted();
        const chunk = selection.records.slice(offset, offset + TEXT_BATCH_SIZE);
        const checked = await Promise.all(chunk.map(async (record) => {
          // A scan hit already has fresh file metadata. Misses can belong to
          // an older backup directory or fall beyond the scan limit.
          let fileExists = scannedPaths.has(record.archivedRel);
          if (root && !fileExists) {
            try {
              const found = await absoluteArchived(root, record.archivedRel);
              fileExists = found.info.isFile();
            } catch {
              fileExists = false;
            }
          }
          return { ...record, exists: fileExists, type: fileType(record.fileName) };
        }));
        archives.push(...checked);
      }
      let versionGroups = 0;
      for (const max of groupVersions.values()) if (max > 1) versionGroups += 1;
      const stats = {
        tracked: state.archives.length,
        files: scan.files.length,
        bytes: totalBytes,
        categories: categoryNames.size,
        projects: projectKeys.size,
        sessions: sessions.size,
        versionGroups,
        untracked,
        operations: state.operations.length,
      };
      return {
        archives,
        operations: selection.history.map(item => ({ ...item })),
        ...(selection.page ? { page: selection.page } : {}),
        stats,
        byCategory: scan.byCategory,
        scanTruncated: scan.truncated,
        scanWarning: scan.warning,
        settings: { backupDir: settings.backupDir, indexFile: settings.indexFile },
        revision: state.revision,
      };
    }, "view");
  }

  /**
   * @param {string} workspaceId
   * @param {string} workspacePath
   * @param {unknown} rawQuery
   * @param {AbortSignal} [signal]
   * @param {string} [type]
   */
  async function search(workspaceId, workspacePath, rawQuery, signal, type = "", action = "") {
    return enqueue(async () => {
      signal?.throwIfAborted();
      const build = action === "build";
      const clear = action === "clear";
      const query = trimmed(rawQuery, "query");
      if (type && !validType(type)) throw fail("invalid_input", "未知文件类型。");
      if (!query && !type && !build && !clear) throw fail("invalid_query", "请输入要搜索的关键词。", "query");
      if (query.length > 200) throw fail("invalid_query", "搜索关键词不能超过 200 个字符。", "query");
      const terms = [...new Set(query.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, 8);
      if (!terms.length && !type && !build && !clear) throw fail("invalid_query", "请输入要搜索的关键词。", "query");
      const settings = await categories.getSettings(workspaceId);
      const root = resolve(workspacePath);
      const scope = JSON.stringify([workspaceId, root, settings.backupDir]);
      if (clear) {
        await index.prepare(scope, [], true, signal, workspaceId);
        return { results: [], scanned: 0, cleared: !index.failed, query };
      }
      const scan = await scanArchiveFiles(root, settings, signal);
      // Rank the entire scan by the best score each file can achieve. A
      // filename hit must not get crowded out by earlier, lower-ranked text.
      const candidates = [];
      for (const file of scan.files) {
        if (type && fileType(file.name) !== type) continue;
        const missing = build
          ? BUILD_MISSING
          : terms.filter((term) => !file.rel.toLowerCase().includes(term));
        const ext = extname(file.name).toLowerCase();
        const office = OFFICE_EXTENSIONS.has(ext);
        const pdf = ext === ".pdf";
        if (missing.length && !pdf && !office && !TEXT_EXTENSIONS.has(ext)) continue;
        if (missing.length && file.size > (pdf ? PDF_BYTES : office ? MAX_OFFICE_FILE_BYTES : MAX_SEARCH_FILE_BYTES)) continue;
        const score = (terms.length - missing.length) * 10 + (missing.length ? 1 : 0);
        candidates.push({ file, missing, ext, office, pdf, heavy: missing.length > 0 && (office || pdf), score });
      }
      candidates.sort((a, b) => b.score - a.score || b.file.modified - a.file.modified
        || a.file.rel.localeCompare(b.file.rel));

      await index.prepare(scope, scan.files, false, signal, workspaceId);
      let readCount = 0, cacheHits = 0, bytesRead = 0, pdfCount = 0;
      let limited = false, pdfWarning = "", skippedPdfs = 0;
      const ocrBudget = { remaining: 24 };
      /** @param {typeof candidates[number]} candidate */
      async function match({ file, missing, ext, office, pdf, score }) {
        let snippet = "";
        let page, recognized = false;
        if (missing.length) {
          let document = index.get(file);
          if (document) {
            cacheHits++;
          } else {
            if (bytesRead + file.size > MAX_SEARCH_BYTES || (pdf && pdfCount >= MAX_PDFS)) {
              limited = true;
              return;
            }
            try {
              const found = await walkInside(root, storedParts(file.relFromWorkspace), { expectFile: true, signal });
              if (found.info.size !== file.size || found.info.mtimeMs !== file.modified) {
                limited = true;
                return;
              }
              readCount++;
              bytesRead += file.size;
              if (pdf) {
                pdfCount++;
                document = await extractPdf(await readFile(found.abs, { signal }), root, signal, ocrBudget);
                if (document.reason) { pdfWarning = document.reason; skippedPdfs++; return; }
              } else if (office) {
                document = await extractOfficeText(found.abs, ext, MAX_OFFICE_TEXT_CHARS);
              } else {
                document = { text: await readFile(found.abs, { encoding: "utf8", signal }) };
              }
              if (ext !== ".env" && !document.ocrWarning) index.put(file, document);
            } catch {
              signal?.throwIfAborted();
              if (pdf) { pdfWarning = "pdf_unreadable"; skippedPdfs++; }
              return;
            }
          }
          if (document.ocrWarning) pdfWarning = document.ocrWarning;
          if (document.truncated) limited = true;
          if (build) return;
          // OCR engines often insert spaces between a Chinese word and a number.
          // Normalize only recognized pages for lookup, keeping preview text intact.
          const ocrSet = document.ocrPages?.length ? new Set(document.ocrPages) : null;
          const searchable = ocrSet
            ? document.text.split("\f").map((text, i) => ocrSet.has(i + 1)
              ? text.replace(/(?<=[\p{Script=Han}\d])[ \t\u00a0]+(?=[\p{Script=Han}\d])/gu, "") : text).join("\f")
            : document.text;
          const lower = searchable.toLowerCase();
          const firstPos = lower.indexOf(missing[0]);
          if (firstPos < 0) return;
          for (let i = 1; i < missing.length; i += 1) {
            if (!lower.includes(missing[i])) return;
          }
          snippet = makeSnippet(searchable, missing[0], firstPos);
          if (pdf) {
            page = lower.slice(0, firstPos).split("\f").length;
            recognized = ocrSet ? ocrSet.has(page) : false;
          }
        }
        return {
          rel: file.rel, relFromWorkspace: file.relFromWorkspace, name: file.name,
          category: file.category, project: file.project, size: file.size, modified: file.modified,
          matchedContent: missing.length > 0, snippet, score, ...(page ? { page, recognized } : {}),
        };
      }

      let cursor = 0;
      const results = [];
      while (cursor < candidates.length && results.length < MAX_SEARCH_RESULTS) {
        signal?.throwIfAborted();
        const first = candidates[cursor];
        const batch = [];
        const limit = Math.min(TEXT_BATCH_SIZE, MAX_SEARCH_RESULTS - results.length);
        while (cursor < candidates.length && batch.length < limit) {
          const item = candidates[cursor];
          if (batch.length && (first.heavy || item.heavy || first.score !== item.score)) break;
          batch.push(item);
          cursor++;
        }
        for (const result of await Promise.all(batch.map(match))) {
          if (result) results.push(result);
        }
      }
      if (!build && results.length > 0) {
        const state = await readState(workspaceId, true);
        const wanted = new Set(results.map((item) => normKey(item.relFromWorkspace)));
        /** @type {Map<string, any>} */
        const latestByRel = new Map();
        for (const record of state.archives) {
          const key = normKey(record.archivedRel);
          if (!wanted.has(key)) continue;
          const previous = latestByRel.get(key);
          if (!previous || record.version > previous.version) latestByRel.set(key, record);
        }
        for (const item of results) {
          const tracked = latestByRel.get(normKey(item.relFromWorkspace));
          if (tracked) {
            Object.assign(item, {
              archiveId: tracked.id, version: tracked.version, groupId: tracked.groupId,
              sessionId: tracked.sessionId, sessionTitle: tracked.sessionTitle,
            });
          }
        }
      }
      return {
        results,
        scanned: scan.files.length,
        readCount, cacheHits, diskHits: index.hits, persisted: await index.save(signal),
        indexed: searchCache.entries.size, skippedPdfs, pdfWarning,
        truncated: limited || cursor < candidates.length || scan.truncated,
        scanWarning: scan.warning,
        query,
      };
    }, "search");
  }

  /**
   * @param {string} workspaceId
   * @param {string} workspacePath
   * @param {Record<string, any>} options
   */
  async function preview(workspaceId, workspacePath, options) {
    return enqueue(async () => {
      if (!options || typeof options !== "object") throw fail("invalid_input", "预览参数无效。");
      if (typeof workspacePath !== "string" || !isAbsolute(workspacePath)) {
        throw fail("workspace_unavailable", "无法读取工作区。", "workspaceId", 404);
      }
      const root = resolve(workspacePath);
      const settings = await categories.getSettings(workspaceId);
      const state = await readState(workspaceId, true);
      let rel = "";
      /** @type {any} */
      let tracked;
      if (typeof options.id === "string" && options.id.trim()) {
        tracked = state.archives.find((/** @type {any} */ item) => item.id === options.id.trim());
        if (!tracked) throw fail("not_found", "找不到这份归档记录。", "id", 404);
        rel = tracked.relFromBackup;
      } else if (options.rel !== undefined) {
        rel = storedRel(splitRelative(options.rel, "rel"));
      } else if (typeof options.category === "string" && typeof options.project === "string"
        && typeof options.name === "string") {
        const category = validateSegment(options.category, "category");
        const project = validateSegment(options.project, "project");
        const group = typeof options.group === "string" && options.group !== ""
          ? validateSegment(options.group, "group") : "";
        const name = validateSegment(options.name, "name");
        rel = storedRel([category, project, ...(group ? [group] : []), name]);
      } else {
        throw fail("invalid_input", "请指定要预览的归档文件。", "rel");
      }
      // A record ID always identifies the original copy, even after a settings change.
      const workspaceParts = tracked ? storedParts(tracked.archivedRel) : [settings.backupDir, ...storedParts(rel)];
      const workspaceRel = storedRel(workspaceParts);
      const found = await walkInside(root, workspaceParts, { expectFile: true });
      if (!tracked) {
        tracked = state.archives.filter((/** @type {any} */ item) =>
          normKey(item.archivedRel) === normKey(workspaceRel))
          .sort((left, right) => right.version - left.version)[0];
      }
      const name = workspaceParts[workspaceParts.length - 1];
      const ext = extname(name).toLowerCase();
      const base = {
        rel, relFromWorkspace: workspaceRel, name,
        size: found.info.size, modified: found.info.mtimeMs,
        ...(tracked ? {
          archiveId: tracked.id, version: tracked.version, groupId: tracked.groupId,
          sessionId: tracked.sessionId, sessionTitle: tracked.sessionTitle,
        } : {}),
      };
      if (ext === ".pdf") {
        if (found.info.size > PDF_BYTES) return { ...base, kind: "unsupported", reason: "too_large" };
        const pdf = await extractPdf(await readFile(found.abs), root, options.signal);
        if (pdf.reason) return { ...base, kind: "unsupported", reason: pdf.reason };
        return { ...base, kind: "text", text: pdf.text.slice(0, MAX_PREVIEW_TEXT_BYTES), extracted: "pdf",
          ocrPages: pdf.ocrPages, ocrWarning: pdf.ocrWarning,
          truncated: pdf.truncated || pdf.text.length > MAX_PREVIEW_TEXT_BYTES };
      }
      if (IMAGE_EXTENSIONS.has(ext)) {
        if (found.info.size > MAX_PREVIEW_IMAGE_BYTES) {
          return { ...base, kind: "unsupported", reason: "too_large" };
        }
        const content = await readFile(found.abs);
        return { ...base, kind: "image", mime: IMAGE_EXTENSIONS.get(ext), dataUrl: `data:${IMAGE_EXTENSIONS.get(ext)};base64,${content.toString("base64")}` };
      }
      if (OFFICE_EXTENSIONS.has(ext)) {
        if (found.info.size > MAX_OFFICE_FILE_BYTES) {
          return { ...base, kind: "unsupported", reason: "too_large" };
        }
        try {
          const extracted = await extractOfficeText(found.abs, ext, MAX_PREVIEW_TEXT_BYTES);
          return {
            ...base, kind: "text", text: extracted.text, truncated: extracted.truncated, extracted: "office",
          };
        } catch {
          return { ...base, kind: "unsupported", reason: "unsupported_format" };
        }
      }
      if (TEXT_EXTENSIONS.has(ext)) {
        const length = Math.min(found.info.size, MAX_PREVIEW_TEXT_BYTES);
        const buffer = Buffer.alloc(length);
        const handle = await open(found.abs, "r");
        let bytesRead = 0;
        try {
          ({ bytesRead } = await handle.read(buffer, 0, length, 0));
        } finally {
          await handle.close();
        }
        const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer.subarray(0, bytesRead)).replace(/^\uFEFF/, "");
        return { ...base, kind: "text", text, truncated: found.info.size > bytesRead };
      }
      return { ...base, kind: "unsupported", reason: "unsupported_format" };
    }, "view");
  }

  /**
   * @param {string} workspaceId
   * @param {string} workspacePath
   */
  async function verify(workspaceId, workspacePath, signal, findingsOnly = false) {
    return enqueue(async () => {
      const root = resolve(workspacePath);
      const state = await readState(workspaceId, true);
      const records = [];
      let copiesOk = 0;
      let copiesMissing = 0;
      let copiesModified = 0;
      let copiesError = 0;
      let sourcesSame = 0;
      let sourcesChanged = 0;
      let sourcesMissing = 0;
      async function check(record) {
        signal?.throwIfAborted();
        /** @type {any} */
        const result = {
          id: record.id, archivedRel: record.archivedRel, version: record.version,
          status: "ok", ok: true, sourceStatus: "same",
        };
        try {
          const copy = await walkInside(root, storedParts(record.archivedRel), { expectFile: true, signal });
          const actual = await hashFile(copy.abs, signal);
          if (actual.sha256 !== record.sha256 || actual.size !== record.size) {
            result.status = "modified";
            result.ok = false;
            result.actualSha256 = actual.sha256;
            result.actualSize = actual.size;
            copiesModified += 1;
          } else {
            copiesOk += 1;
          }
        } catch (error) {
          if (error instanceof CategoryError && error.code === "not_found") {
            result.status = "missing";
            result.ok = false;
            copiesMissing += 1;
          } else {
            result.status = "error";
            result.ok = false;
            result.error = error instanceof CategoryError ? error.code : "read_error";
            copiesError += 1;
          }
        }
        try {
          const parts = storedParts(record.sourceRel);
          const source = await walkInside(root, parts, { expectFile: true, signal });
          const actual = await hashFile(source.abs, signal);
          if (actual.sha256 === record.sha256 && actual.size === record.size) {
            result.sourceStatus = "same";
            sourcesSame += 1;
          } else {
            result.sourceStatus = "changed";
            sourcesChanged += 1;
          }
        } catch (error) {
          if (error instanceof CategoryError && error.code === "not_found") {
            result.sourceStatus = "missing";
            sourcesMissing += 1;
          } else {
            result.sourceStatus = "unavailable";
          }
        }
        return result;
      }
      for (let i = 0; i < state.archives.length; i += 8) {
        const checked = await Promise.all(state.archives.slice(i, i + 8).map(check));
        // The workbench needs totals and failed paths. Keep full detail for existing API clients.
        records.push(...(findingsOnly ? checked.filter(record => !record.ok) : checked));
        signal?.throwIfAborted();
      }
      return {
        checkedAt: new Date().toISOString(),
        records,
        summary: {
          total: state.archives.length, copiesOk, copiesMissing, copiesModified, copiesError,
          sourcesSame, sourcesChanged, sourcesMissing, allOk: copiesOk === state.archives.length,
        },
      };
    });
  }

  // Small preference row, separate from the workspace's potentially large archive list.
  async function readPolicy(workspaceId, root) {
    const opened = await ensureDomain();
    const row = opened.table(ARCHIVE_TABLE_NAME).get("automatic:" + workspaceId);
    return { enabled: row?.enabled === true && row.root === resolve(root), revision: row?.revision ?? 0 };
  }

  function automatic(workspaceId, root, update) {
    return enqueue(async () => {
      const current = await readPolicy(workspaceId, root);
      if (!update) return current;
      if (typeof update.enabled !== "boolean" || update.revision !== current.revision) {
        throw fail("rules_changed", "设置已更改，请刷新档案后重试。", undefined, 409);
      }
      const next = { ...defaultLedger(), root: resolve(root), enabled: update.enabled, revision: current.revision + 1 };
      const opened = await ensureDomain();
      await opened.table(ARCHIVE_TABLE_NAME).put("automatic:" + workspaceId, next);
      return { enabled: next.enabled, revision: next.revision };
    });
  }

  async function checkedCopy(root, record, signal) {
    if (!record) throw fail("not_found", "找不到这份归档记录。", "id", 404);
    const copy = await walkInside(root, storedParts(record.archivedRel), { expectFile: true, signal });
    const actual = await hashFile(copy.abs, signal);
    if (actual.sha256 !== record.sha256 || actual.size !== record.size) {
      throw fail("integrity_mismatch", "副本已改变，校验未通过。", "id", 409);
    }
    return copy.abs;
  }

  function restore(workspaceId, root, id, signal) {
    return enqueue(async () => {
      const state = await readState(workspaceId);
      const record = state.archives.find(item => item.id === id);
      const copy = await checkedCopy(root, record, signal);
      const settings = await categories.getSettings(workspaceId);
      const dir = "已恢复成果";
      if ([settings.backupDir, ...state.archives.map(item => storedParts(item.archivedRel)[0])]
        .some(name => normKey(name) === normKey(dir))) {
        throw fail("archive_conflict", "恢复目录与归档目录冲突。", undefined, 409);
      }
      const target = await ensureDirInside(root, [dir], { signal });
      const name = validateSegment(record.fileName);
      const ext = extname(name);
      const stem = name.slice(0, name.length - ext.length);
      for (let attempt = 1; attempt <= 1000; attempt++) {
        signal?.throwIfAborted();
        const restored = stem + " (v" + record.version + ")" + (attempt === 1 ? "" : " (" + attempt + ")") + ext;
        const dest = join(target, restored);
        try { await copyFile(copy, dest, fsConstants.COPYFILE_EXCL); }
        catch (error) {
          if (error.code === "EEXIST") continue;
          throw fail("restore_failed", "无法创建恢复副本。", undefined, 503);
        }
        try {
          const actual = await hashFile(dest, signal);
          if (actual.sha256 !== record.sha256 || actual.size !== record.size) {
            throw fail("integrity_mismatch", "恢复副本校验失败。", undefined, 409);
          }
        } catch (error) {
          await unlink(dest);
          throw error;
        }
        const rel = storedRel([dir, restored]);
        pushOperation(state, {
          id: randomUUID(), at: new Date().toISOString(), action: "restore", status: "success",
          archiveId: id, version: record.version, sourceRel: record.archivedRel, archivedRel: rel,
          categoryName: record.categoryName, project: record.project, sessionId: record.sessionId,
          sessionTitle: record.sessionTitle, sha256: record.sha256, size: record.size,
        });
        // The verified user copy is useful even if the operation log is unavailable.
        let logged = true;
        try { await writeState(workspaceId, state); } catch { logged = false; }
        return { rel, verified: true, logged };
      }
      throw fail("archive_conflict", "恢复目录中有太多同名文件。", undefined, 409);
    });
  }

  function compare(workspaceId, root, leftId, rightId, signal, visualPage) {
    return enqueue(async () => {
      const state = await readState(workspaceId, true);
      const left = state.archives.find(item => item.id === leftId);
      const right = state.archives.find(item => item.id === rightId);
      if (!left || !right || left === right || left.groupId !== right.groupId) {
        throw fail("invalid_pair", "请选择同一组内两个不同版本。");
      }
      const a = await checkedCopy(root, left, signal);
      const b = await checkedCopy(root, right, signal);
      const metadata = { same: left.sha256 === right.sha256, sizeDelta: right.size - left.size };
      const ext = extname(a).toLowerCase();
      if (OFFICE_EXTENSIONS.has(ext) && ext === extname(b).toLowerCase()
        && Math.max(left.size, right.size) <= MAX_OFFICE_FILE_BYTES) {
        if (Number.isSafeInteger(visualPage) && visualPage >= 0) {
          const cacheKey = `${ext}:${left.sha256}:${right.sha256}`;
          await pruneVisualCache();
          const cached = visualCache.get(cacheKey);
          if (cached && await exists(join(cached.dir, "a.pdf")) && await exists(join(cached.dir, "b.pdf"))) {
            visualCache.delete(cacheKey);
            cached.expires = Date.now() + VISUAL_CACHE_TTL;
            visualCache.set(cacheKey, cached);
            const visual = await analyze(root, "visual", Buffer.alloc(0), signal, visualPage, cached.dir);
            if (!visual.reason) return { ...metadata, kind: "visual", visual };
            await dropVisualCache(cacheKey);
          }
          const pair = await Promise.all([readFile(a, { signal }), readFile(b, { signal })]);
          if (pair[0].length > MAX_OFFICE_FILE_BYTES || pair[1].length > MAX_OFFICE_FILE_BYTES) {
            return { ...metadata, kind: "visual", visual: { reason: "visual_failed" } };
          }
          const prefix = Buffer.alloc(4);
          prefix.writeUInt32BE(pair[0].length);
          const cacheDir = await mkdtemp(join(tmpdir(), "dsh-proof-cache-"));
          const visual = await analyze(root, "visual", Buffer.concat([prefix, ...pair]), signal, visualPage, cacheDir);
          if (!visual.reason && await exists(join(cacheDir, "a.pdf")) && await exists(join(cacheDir, "b.pdf"))) {
            visualCache.set(cacheKey, { dir: cacheDir, expires: Date.now() + VISUAL_CACHE_TTL });
            await pruneVisualCache();
          } else {
            await rm(cacheDir, { recursive: true, force: true }).catch(() => undefined);
          }
          return { ...metadata, kind: "visual", visual };
        }
        const pair = await Promise.all([readFile(a, { signal }), readFile(b, { signal })]);
        if (pair[0].length <= MAX_OFFICE_FILE_BYTES && pair[1].length <= MAX_OFFICE_FILE_BYTES) {
          const prefix = Buffer.alloc(4);
          prefix.writeUInt32BE(pair[0].length);
          metadata.layout = await analyze(root, "office", Buffer.concat([prefix, ...pair]), signal);
        }
      }
      async function textOf(path, size) {
        const ext = extname(path).toLowerCase();
        if (ext === ".pdf" && size <= PDF_BYTES) {
          const pdf = await extractPdf(await readFile(path, { signal }), root, signal);
          if (pdf.ocrPages?.length) metadata.ocr = true;
          if (pdf.reason?.startsWith("pdf_ocr_") || pdf.ocrWarning) metadata.pdfWarning = pdf.reason || pdf.ocrWarning;
          return pdf.reason ? null : { ...pdf, text: pdf.text.replaceAll("\f", "\n") };
        }
        if (OFFICE_EXTENSIONS.has(ext) && size <= MAX_OFFICE_FILE_BYTES) {
          try { return await extractOfficeText(path, ext, MAX_OFFICE_TEXT_CHARS); }
          catch { return null; }
        }
        if (!TEXT_EXTENSIONS.has(ext) || size > MAX_SEARCH_FILE_BYTES) return null;
        return { text: await readFile(path, { encoding: "utf8", signal }), truncated: false };
      }
      const before = await textOf(a, left.size);
      const after = await textOf(b, right.size);
      if (!before || !after) return { ...metadata, kind: "binary" };
      const diff = compareLines(before.text, after.text);
      return { ...metadata, kind: "text", ...diff, truncated: diff.truncated || before.truncated || after.truncated };
    }, "view");
  }

  function close() {
    return enqueue(async () => {
      closed = true;
      searchCache.reset();
      for (const key of [...visualCache.keys()]) await dropVisualCache(key);
      await index.close();
      const opened = domain;
      domain = undefined;
      if (opened && typeof opened.close === "function") await opened.close();
    });
  }

  return { archive, archiveMany, library, search, preview, verify, automatic, restore, compare, close };
}
