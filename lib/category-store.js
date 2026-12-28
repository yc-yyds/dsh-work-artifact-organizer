// @ts-check
/**
 * Persistent level-1 category definitions and archive folder/index settings
 * for the work-artifact organizer.
 *
 * Records are stored in the DSH storage-domain service under plugin-private
 * domains so they survive plugin reloads and DSH restarts. A category record
 * contains a stable id, the editable name/description, and a creation sequence
 * number. Archive settings store the configurable backup directory and index
 * file name per scope (shared or workspace).
 */
import { createHash, randomUUID } from "node:crypto";

/**
 * @typedef {{ id: string, name: string, description: string, seq: number, fallback?: true }} CategoryRecord
 * @typedef {{ id: string, name: string, description: string }} PublicCategory
 * @typedef {{ backupDir: string, indexFile: string }} ArchiveSettings
 * @typedef {{ backupDir: string, indexFile: string, inherited: boolean }} EffectiveArchiveSettings
 * @typedef {{ added: string[], changed: Array<{ before: PublicCategory, after: { name: string, description: string } }>, removed: string[], skipped: string[] }} ImportChanges
 */

export const CATEGORY_DOMAIN_NAME = "work_artifact_organizer";
export const CATEGORY_TABLE_NAME = "categories";
export const CATEGORY_LIMITS = Object.freeze({ name: 120, description: 2000 });
export const FALLBACK_CATEGORY_NAME = "其他";
export const DEFAULT_CATEGORY_ID = "default-other";
export const DEFAULT_CATEGORY_DESCRIPTION = "暂时无法归入其他分类的成果，或不确定归属的成果。";
export const DEFAULT_BACKUP_DIR = "备份";
export const DEFAULT_INDEX_NAME = "工作区目录.md";
export const RESERVED_CATEGORY_NAMES = Object.freeze([]);
const WORKSPACE_RESERVED_NAMES = Object.freeze([".git", "AGENTS.md", DEFAULT_INDEX_NAME]);
const INDEX_RESERVED_NAMES = Object.freeze([".git", "AGENTS.md"]);

const WINDOWS_FORBIDDEN = /[\u0000-\u001f\u007f\\/:*?"<>|]/;
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

export class CategoryError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {string | undefined} [field]
   * @param {number} [status]
   * @param {unknown} [cause]
   */
  constructor(code, message, field, status = 400, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CategoryError";
    this.code = code;
    this.field = field;
    this.status = status;
  }
}

/**
 * @param {string} code
 * @param {string} message
 * @param {string | undefined} [field]
 * @param {number} [status]
 */
function validationError(code, message, field, status = 400) {
  return new CategoryError(code, message, field, status);
}

/**
 * @param {string} value
 * @returns {string}
 */
function canonicalName(value) {
  return value.normalize("NFC").toLowerCase();
}

/**
 * Validate and normalize a folder/category name; does not check duplicates.
 * @param {unknown} value
 * @param {string} [field]
 * @param {string} [errorCode]
 * @returns {string}
 */
function validateFolderName(value, field = "name", errorCode = "invalid_name") {
  if (typeof value !== "string") {
    throw validationError("invalid_input", field === "backupDir" ? "归档目录名必须是文本。" : "分类名称必须是文本。", field);
  }
  const name = value.trim();
  if (name === "") {
    throw validationError(
      field === "backupDir" ? errorCode : "empty_name",
      field === "backupDir" ? "请填写归档目录名。" : "请填写分类名称。",
      field,
    );
  }
  if (name.length > CATEGORY_LIMITS.name) {
    throw validationError(
      field === "backupDir" ? errorCode : "name_too_long",
      `${field === "backupDir" ? "归档目录名" : "分类名称"}不能超过 ${CATEGORY_LIMITS.name} 个字符。`,
      field,
    );
  }
  if (name === "." || name === "..") {
    throw validationError(errorCode, "名称不能是 . 或 ..。", field);
  }
  if (WINDOWS_FORBIDDEN.test(name)) {
    throw validationError(errorCode, '名称不能包含 \\ / : * ? " < > | 或控制字符。', field);
  }
  if (name.endsWith(".")) {
    throw validationError(errorCode, "名称不能以点结尾。", field);
  }
  const deviceStem = name.split(".")[0].trim().toUpperCase();
  if (WINDOWS_RESERVED.test(deviceStem)) {
    throw validationError(errorCode, `「${name}」是 Windows 保留设备名，不能用作文件夹名。`, field);
  }
  if (WORKSPACE_RESERVED_NAMES.some((reserved) => canonicalName(reserved) === canonicalName(name))) {
    throw validationError(errorCode, `「${name}」是工作区保留名称，不能使用。`, field);
  }
  return name;
}

/**
 * Validate and normalize a category name; does not check duplicates.
 * @param {unknown} value
 * @returns {string}
 */
export function validateCategoryName(value) {
  return validateFolderName(value, "name", "invalid_name");
}

/**
 * Validate and normalize a category description.
 * @param {unknown} value
 * @returns {string}
 */
export function validateCategoryDescription(value) {
  if (typeof value !== "string") {
    throw validationError("invalid_input", "分类说明必须是文本。", "description");
  }
  const description = value.trim();
  if (description === "") {
    throw validationError("empty_description", "请填写分类说明。", "description");
  }
  if (description.length > CATEGORY_LIMITS.description) {
    throw validationError(
      "description_too_long",
      `分类说明不能超过 ${CATEGORY_LIMITS.description} 个字符。`,
      "description",
    );
  }
  return description;
}

/**
 * Validate and normalize configurable archive directory and index file name.
 * Omitted or empty fields fall back to the defaults (备份 / 工作区目录.md).
 * @param {unknown} input
 * @returns {ArchiveSettings}
 */
export function validateArchiveSettings(input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw validationError("invalid_input", "归档设置格式不正确。");
  }
  const raw = /** @type {Record<string, unknown>} */ (input);
  let backupDir = DEFAULT_BACKUP_DIR;
  if (raw.backupDir !== undefined && raw.backupDir !== null) {
    if (typeof raw.backupDir !== "string") {
      throw validationError("bad_backup_dir", "归档目录名必须是文本。", "backupDir");
    }
    const trimmed = raw.backupDir.trim();
    if (trimmed !== "") {
      backupDir = validateFolderName(trimmed, "backupDir", "bad_backup_dir");
    }
  }

  let indexFile = DEFAULT_INDEX_NAME;
  if (raw.indexFile !== undefined && raw.indexFile !== null) {
    if (typeof raw.indexFile !== "string") {
      throw validationError("bad_index_file", "索引文件名必须是文本。", "indexFile");
    }
    const trimmed = raw.indexFile.trim();
    if (trimmed !== "") {
      if (trimmed.length > CATEGORY_LIMITS.name) {
        throw validationError("bad_index_file", `索引文件名不能超过 ${CATEGORY_LIMITS.name} 个字符。`, "indexFile");
      }
      if (trimmed === "." || trimmed === "..") {
        throw validationError("bad_index_file", "索引文件名不能是 . 或 ..。", "indexFile");
      }
      if (WINDOWS_FORBIDDEN.test(trimmed)) {
        throw validationError("bad_index_file", '索引文件名不能包含 \\ / : * ? " < > | 或控制字符。', "indexFile");
      }
      if (trimmed.endsWith(".")) {
        throw validationError("bad_index_file", "索引文件名不能以点结尾。", "indexFile");
      }
      if (!/\.md$/i.test(trimmed)) {
        throw validationError("bad_index_file", "索引文件名必须以 .md 结尾。", "indexFile");
      }
      const stem = trimmed.split(".")[0].trim().toUpperCase();
      if (WINDOWS_RESERVED.test(stem)) {
        throw validationError("bad_index_file", `「${trimmed}」是 Windows 保留设备名，不能用作文件名。`, "indexFile");
      }
      if (INDEX_RESERVED_NAMES.some((reserved) => canonicalName(reserved) === canonicalName(trimmed))) {
        throw validationError("bad_index_file", `「${trimmed}」是工作区保留名称，不能用作索引文件名。`, "indexFile");
      }
      indexFile = trimmed;
    }
  }

  if (canonicalName(backupDir) === canonicalName(indexFile)) {
    throw validationError("bad_index_file", "归档目录名不能与索引文件名相同。", "indexFile");
  }
  return { backupDir, indexFile };
}

/**
 * Validate a create/update payload against the current records.
 * Returns the trimmed { name, description }.
 * @param {unknown} input
 * @param {CategoryRecord[]} records
 * @param {string | undefined} [ignoreId]
 * @returns {{ name: string, description: string }}
 */
export function validateCategoryInput(input, records, ignoreId = undefined) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw validationError("invalid_input", "提交的分类内容格式不正确。");
  }
  const raw = /** @type {Record<string, unknown>} */ (input);
  const name = validateCategoryName(raw.name);
  const description = validateCategoryDescription(raw.description);
  const key = canonicalName(name);
  for (const record of records) {
    if (record.id === ignoreId) continue;
    if (canonicalName(record.name) === key) {
      throw validationError("duplicate_name", `已有名为「${name}」的分类，请换一个名称。`, "name", 409);
    }
  }
  return { name, description };
}

/**
 * @param {unknown} raw
 * @returns {CategoryRecord}
 */
function assertStoredRecord(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("category record must be an object");
  }
  const { id, name, description, seq, fallback } = /** @type {Record<string, unknown>} */ (raw);
  if (typeof id !== "string" || id.length === 0) throw new Error("category id must be a non-empty string");
  if (typeof name !== "string" || name.length === 0) throw new Error("category name must be a non-empty string");
  if (typeof description !== "string" || description.length === 0) {
    throw new Error("category description must be a non-empty string");
  }
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) {
    throw new Error("category seq must be a non-negative integer");
  }
  return { id, name, description, seq, ...(fallback === true ? { fallback: true } : {}) };
}

/**
 * @param {unknown} raw
 * @returns {ArchiveSettings}
 */
function assertStoredSettings(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("archive settings must be an object");
  }
  const { backupDir, indexFile } = /** @type {Record<string, unknown>} */ (raw);
  if (typeof backupDir !== "string" || backupDir.trim().length === 0) {
    throw new Error("archive backupDir must be a non-empty string");
  }
  if (typeof indexFile !== "string" || indexFile.trim().length === 0) {
    throw new Error("archive indexFile must be a non-empty string");
  }
  return { backupDir, indexFile };
}

/** @returns {ArchiveSettings} */
function defaultArchiveSettings() {
  return { backupDir: DEFAULT_BACKUP_DIR, indexFile: DEFAULT_INDEX_NAME };
}

/** Domain spec handed to `ctx.storageDomain.open()`. */
export const CATEGORY_DOMAIN_SPEC = Object.freeze({
  name: CATEGORY_DOMAIN_NAME,
  version: 1,
  global: Object.freeze({
    initial: Object.freeze({ seeded: false }),
    schema: Object.freeze({
      /** @param {unknown} value */
      parse(value) {
        if (value === null || typeof value !== "object" || Array.isArray(value)) {
          throw new Error("category seeding state must be { seeded: boolean }");
        }
        const raw = /** @type {Record<string, unknown>} */ (value);
        if (typeof raw.seeded !== "boolean") {
          throw new Error("category seeding state must be { seeded: boolean }");
        }
        /** @type {{ seeded: boolean, rules?: CategoryRecord[], settings?: ArchiveSettings }} */
        const parsed = { seeded: raw.seeded };
        if (raw.rules !== undefined) {
          if (!Array.isArray(raw.rules)) throw new Error("invalid shared rules");
          parsed.rules = raw.rules.map(assertStoredRecord);
        }
        if (raw.settings !== undefined) {
          parsed.settings = assertStoredSettings(raw.settings);
        }
        return parsed;
      },
    }),
  }),
  tables: Object.freeze({
    [CATEGORY_TABLE_NAME]: Object.freeze({
      valueSchema: Object.freeze({ parse: assertStoredRecord }),
    }),
  }),
});

// Keep the v1.2 table intact. Each workspace owns one ordered list keyed by
// the registry id, so neither renaming it nor changing its folder loses rules.
const WORKSPACE_DOMAIN_SPEC = {
  name: "work_artifact_organizer_workspaces",
  version: 1,
  tables: {
    workspaces: {
      valueSchema: {
        /** @param {unknown} value */
        parse(value) {
          if (!Array.isArray(value)) throw new Error("workspace categories must be an array");
          return value.map(assertStoredRecord);
        },
      },
    },
  },
};

// Keep per-workspace archive folder/index settings in a separate domain so the
// existing v1.3-v1.5 `work_artifact_organizer_workspaces` schema stays intact.
const WORKSPACE_SETTINGS_DOMAIN_SPEC = {
  name: "work_artifact_organizer_settings",
  version: 1,
  tables: {
    settings: {
      valueSchema: {
        parse: assertStoredSettings,
      },
    },
  },
};

/**
 * @param {CategoryRecord[]} records
 * @returns {CategoryRecord[]}
 */
export function sortCategories(records) {
  return [...records].sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id));
}

/**
 * Public shape returned by HTTP APIs (creation sequence stays internal).
 * @param {CategoryRecord} record
 * @returns {PublicCategory}
 */
export function publicCategory(record) {
  return { id: record.id, name: record.name, description: record.description };
}

/**
 * True when the saved list is empty or contains only the untouched built-in default.
 * @param {Array<{ name: string, description: string }>} records
 * @returns {boolean}
 */
export function isDefaultOnly(records) {
  if (!Array.isArray(records) || records.length === 0) return true;
  return records.length === 1
    && records[0].name === FALLBACK_CATEGORY_NAME
    && records[0].description === DEFAULT_CATEGORY_DESCRIPTION;
}

/**
 * Explicit selection wins. Keep the original default id across a rename.
 * @param {CategoryRecord[]} records
 * @returns {CategoryRecord | undefined}
 */
export function fallbackRecord(records) {
  return records.find((item) => item.fallback)
    ?? records.find((item) => item.id === DEFAULT_CATEGORY_ID)
    ?? records.find((item) => item.name === FALLBACK_CATEGORY_NAME);
}

/**
 * @param {Array<{ id: string, name: string, description: string, fallback?: boolean }>} records
 * @returns {string}
 */
export function revision(records) {
  return createHash("sha256").update(JSON.stringify(records.map((item) =>
    [item.id, item.name, item.description, !!item.fallback]))).digest("hex");
}

/**
 * @param {CategoryRecord[]} current
 * @param {any} file
 * @param {unknown} mode
 * @returns {{ records: CategoryRecord[], changes: ImportChanges }}
 */
function importPlan(current, file, mode) {
  if (!["merge", "skip", "replace"].includes(String(mode)) || file?.version !== 1 ||
      !Array.isArray(file.categories) || file.categories.length > 2000) {
    throw validationError("bad_rules", "请选择有效的版本 1 分类文件，最多 2000 条。");
  }
  /** @type {Map<string, { name: string, description: string }>} */
  const incoming = new Map();
  for (const entry of file.categories) {
    const rule = validateCategoryInput(entry, []);
    const key = canonicalName(rule.name);
    if (incoming.has(key)) throw validationError("duplicate_name", "文件内有重复分类。");
    incoming.set(key, rule);
  }
  const old = new Map(current.map((item) => [canonicalName(item.name), item]));
  /** @type {Map<string, { id: string, name: string, description: string }>} */
  const next = mode === "replace" ? new Map() : new Map(old);
  /** @type {ImportChanges} */
  const changes = { added: [], changed: [], removed: [], skipped: [] };
  for (const [key, rule] of incoming) {
    const previous = old.get(key);
    if (previous && mode === "skip") {
      changes.skipped.push(previous.name);
      continue;
    }
    if (!previous) changes.added.push(rule.name);
    else if (previous.description !== rule.description || previous.name !== rule.name) {
      changes.changed.push({ before: publicCategory(previous), after: rule });
    }
    next.set(key, { ...rule, id: previous?.id ?? randomUUID() });
  }
  for (const [key, item] of old) if (!next.has(key)) changes.removed.push(item.name);
  const oldFallback = fallbackRecord(current);
  let selected = mode === "replace" ? undefined : oldFallback?.name;
  if (file.fallbackCategory != null) {
    const key = canonicalName(validateCategoryName(file.fallbackCategory));
    if (!incoming.has(key)) throw validationError("bad_rules", "兜底分类必须在文件中。");
    if (mode !== "skip" || !selected) selected = next.get(key)?.name;
  }
  /** @type {CategoryRecord[]} */
  const records = [...next.values()].map(({ id, name, description }, seq) => ({
    id, name, description, seq,
    ...(selected && canonicalName(selected) === canonicalName(name) ? { fallback: true } : {}),
  }));
  return { records, changes };
}

/**
 * @param {CategoryRecord[]} records
 * @returns {CategoryRecord[]}
 */
function cloneRecords(records) {
  return records.map((item) => ({ ...item }));
}

/**
 * Create a store backed by the DSH storage-domain facility.
 * Mutations are serialized so duplicate checks and sequence allocation cannot race.
 * @param {any} storageDomain
 */
export function createCategoryStore(storageDomain) {
  /** @type {Map<string, any>} */
  const domains = new Map();
  /** @type {Map<string, Promise<any>>} */
  const opening = new Map();
  let queue = Promise.resolve();
  let closed = false;

  // All reads, writes and disposal use the same queue, including the first open.
  /** @param {any} spec */
  async function ensureDomain(spec) {
    if (closed) {
      throw new CategoryError("storage_unavailable", "插件存储已关闭。", undefined, 503);
    }
    if (domains.has(spec.name)) return domains.get(spec.name);
    const inflight = opening.get(spec.name);
    if (inflight) return inflight;
    const promise = (async () => {
      try {
        const domain = await storageDomain.open(spec);
        domains.set(spec.name, domain);
        return domain;
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "插件存储暂时不可用，请稍后重试。", undefined, 503, error);
      } finally {
        opening.delete(spec.name);
      }
    })();
    opening.set(spec.name, promise);
    return promise;
  }

  /** @param {any} domain */
  async function ensureSharedSeeded(domain) {
    const global = domain.global;
    if (global) {
      const state = global.get();
      if (state && state.seeded === true) return;
    }
    const table = domain.table(CATEGORY_TABLE_NAME);
    const existing = Array.from(table.entries(), (/** @type {[string, CategoryRecord]} */ [, value]) => value);
    if (existing.length === 0) {
      await table.put(DEFAULT_CATEGORY_ID, {
        id: DEFAULT_CATEGORY_ID,
        name: FALLBACK_CATEGORY_NAME,
        description: DEFAULT_CATEGORY_DESCRIPTION,
        seq: 0,
      });
    }
    if (global) {
      const previous = global.get();
      await global.set({
        ...(previous && typeof previous === "object" ? previous : {}),
        seeded: true,
      });
    }
  }

  /** @param {any} domain */
  function readSharedSettings(domain) {
    const saved = domain.global?.get()?.settings;
    if (!saved) return defaultArchiveSettings();
    try {
      return assertStoredSettings(saved);
    } catch {
      return defaultArchiveSettings();
    }
  }

  /**
   * @param {string} workspaceId
   * @returns {Promise<{
   *   records: CategoryRecord[],
   *   settings: EffectiveArchiveSettings,
   *   hasOwnSettings: boolean,
   *   replace: (items: CategoryRecord[]) => Promise<unknown>,
   *   put: (record: CategoryRecord) => Promise<unknown>,
   *   remove: (id: string) => Promise<unknown>,
   *   saveSettings: (next: ArchiveSettings) => Promise<unknown>,
   *   clearSettings: () => Promise<unknown>,
   * }>}
   */
  async function scope(workspaceId) {
    if (workspaceId === "") {
      const domain = await ensureDomain(CATEGORY_DOMAIN_SPEC);
      try {
        await ensureSharedSeeded(domain);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "初始化默认分类失败：插件存储暂时不可用。", undefined, 503, error);
      }
      const table = domain.table(CATEGORY_TABLE_NAME);
      // Original single-row operations remain compatible with 1.4. On the
      // first bulk change switch to a single atomic snapshot. Never expose
      // partially imported rows if storage fails partway through a batch.
      const globalState = domain.global?.get();
      const snapshot = globalState?.rules;
      const savedSettings = globalState?.settings ? readSharedSettings(domain) : undefined;
      const records = cloneRecords(sortCategories(snapshot ?? Array.from(table.entries(), (/** @type {[string, CategoryRecord]} */ [, value]) => value)));
      const requireGlobal = () => {
        if (!domain.global) {
          throw new CategoryError("storage_unavailable", "插件存储不支持全局规则快照写入。", undefined, 503);
        }
        return domain.global;
      };
      /** @param {CategoryRecord[]} items */
      const replace = (items) => {
        const global = requireGlobal();
        const latest = global.get();
        return global.set({
          seeded: true,
          rules: cloneRecords(items),
          ...(latest?.settings ? { settings: { ...latest.settings } } : {}),
        });
      };
      /** @param {ArchiveSettings} next */
      const saveSettings = (next) => {
        const global = requireGlobal();
        const latest = global.get();
        return global.set({
          seeded: true,
          ...(latest?.rules !== undefined ? { rules: cloneRecords(latest.rules) } : {}),
          settings: { backupDir: next.backupDir, indexFile: next.indexFile },
        });
      };
      return {
        records,
        settings: {
          ...(savedSettings ?? defaultArchiveSettings()),
          inherited: false,
        },
        hasOwnSettings: !!savedSettings,
        replace,
        put: (record) => snapshot ? replace(records) : table.put(record.id, { ...record }),
        remove: (id) => snapshot ? replace(records) : table.delete(id),
        saveSettings,
        clearSettings: async () => {
          const global = requireGlobal();
          const latest = global.get();
          /** @type {{ seeded: boolean, rules?: CategoryRecord[] }} */
          const payload = {
            seeded: true,
            ...(latest?.rules !== undefined ? { rules: cloneRecords(latest.rules) } : {}),
          };
          await global.set(payload);
        },
      };
    }
    const [domain, settingsDomain] = await Promise.all([
      ensureDomain(WORKSPACE_DOMAIN_SPEC),
      // Gracefully fall back to shared/default settings if the settings domain is unavailable.
      ensureDomain(WORKSPACE_SETTINGS_DOMAIN_SPEC).catch(() => null),
    ]);
    const table = domain.table("workspaces");
    const settingsTable = settingsDomain ? settingsDomain.table("settings") : undefined;
    const rawSettings = settingsTable ? settingsTable.get(workspaceId) : undefined;
    let ownSettings;
    if (rawSettings) {
      try {
        ownSettings = assertStoredSettings(rawSettings);
      } catch {
        ownSettings = undefined;
      }
    }
    let effective = ownSettings ? { ...ownSettings, inherited: false } : { ...defaultArchiveSettings(), inherited: true };
    if (!ownSettings) {
      try {
        const sharedDomain = await ensureDomain(CATEGORY_DOMAIN_SPEC);
        await ensureSharedSeeded(sharedDomain);
        effective = { ...readSharedSettings(sharedDomain), inherited: true };
      } catch {
        // Keep default settings if shared storage is temporarily unavailable.
      }
    }
    // Sort by seq and clone so callers or failed writes never corrupt stored state.
    const records = cloneRecords(sortCategories(table.get(workspaceId) ?? []));
    return {
      records,
      settings: effective,
      hasOwnSettings: !!ownSettings,
      replace: (items) => items.length ? table.put(workspaceId, cloneRecords(items)) : table.delete(workspaceId),
      put: () => table.put(workspaceId, cloneRecords(records)),
      remove: () => records.length ? table.put(workspaceId, cloneRecords(records)) : table.delete(workspaceId),
      saveSettings: async (next) => {
        const settingsDomain = settingsTable ? null : await ensureDomain(WORKSPACE_SETTINGS_DOMAIN_SPEC);
        const targetTable = settingsTable ?? settingsDomain.table("settings");
        return targetTable.put(workspaceId, { backupDir: next.backupDir, indexFile: next.indexFile });
      },
      clearSettings: async () => {
        const settingsDomain = settingsTable ? null : await ensureDomain(WORKSPACE_SETTINGS_DOMAIN_SPEC);
        const targetTable = settingsTable ?? settingsDomain.table("settings");
        return targetTable.delete(workspaceId);
      },
    };
  }

  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  function enqueue(task) {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  /** @param {string} [workspaceId] */
  function list(workspaceId = "") {
    return enqueue(async () => cloneRecords((await scope(workspaceId)).records));
  }

  /** @param {string} [workspaceId] */
  function getSettings(workspaceId = "") {
    return enqueue(async () => ({ ...(await scope(workspaceId)).settings }));
  }

  /** @param {string} [workspaceId] */
  function forSession(workspaceId = "") {
    return enqueue(async () => {
      if (workspaceId) {
        const { records } = await scope(workspaceId);
        if (records.length) return cloneRecords(records);
      }
      return cloneRecords((await scope("")).records);
    });
  }

  /** @param {string} [workspaceId] */
  function forSessionWithSettings(workspaceId = "") {
    return enqueue(async () => {
      if (workspaceId) {
        const local = await scope(workspaceId);
        if (local.records.length) {
          return { records: cloneRecords(local.records), settings: { ...local.settings } };
        }
        const shared = await scope("");
        return { records: cloneRecords(shared.records), settings: { ...local.settings } };
      }
      const shared = await scope("");
      return { records: cloneRecords(shared.records), settings: { ...shared.settings } };
    });
  }

  /**
   * @param {unknown} rawInput
   * @param {string} [workspaceId]
   */
  async function create(rawInput, workspaceId = "") {
    return enqueue(async () => {
      const { records, put } = await scope(workspaceId);
      const { name, description } = validateCategoryInput(rawInput, records);
      const seq = (records.at(-1)?.seq ?? -1) + 1;
      const record = { id: randomUUID(), name, description, seq };
      records.push(record);
      try {
        await put(record);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "保存失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { category: { ...record }, categories: cloneRecords(records) };
    });
  }

  /**
   * @param {unknown} rawInput
   * @param {string} [workspaceId]
   */
  async function update(rawInput, workspaceId = "") {
    return enqueue(async () => {
      if (rawInput === null || typeof rawInput !== "object" || Array.isArray(rawInput)) {
        throw validationError("invalid_input", "提交的分类内容格式不正确。");
      }
      const id = /** @type {Record<string, unknown>} */ (rawInput).id;
      if (typeof id !== "string" || id.length === 0) {
        throw validationError("invalid_input", "缺少分类 ID。", "id");
      }
      const { records, put } = await scope(workspaceId);
      const position = records.findIndex((item) => item.id === id);
      if (position === -1) {
        throw validationError("not_found", "分类不存在，可能已被删除。", undefined, 404);
      }
      const current = records[position];
      const { name, description } = validateCategoryInput(rawInput, records, id);
      if (name === current.name && description === current.description) {
        return { category: { ...current }, categories: cloneRecords(records) };
      }
      const record = { ...current, name, description };
      records[position] = record;
      try {
        await put(record);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "保存失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { category: { ...record }, categories: cloneRecords(records) };
    });
  }

  /**
   * @param {unknown} id
   * @param {string} [workspaceId]
   */
  async function remove(id, workspaceId = "") {
    return enqueue(async () => {
      if (typeof id !== "string" || id.length === 0) {
        throw validationError("invalid_input", "缺少分类 ID。", "id");
      }
      const { records, remove: commitRemoval } = await scope(workspaceId);
      const position = records.findIndex((record) => record.id === id);
      if (position === -1) {
        throw validationError("not_found", "分类不存在，可能已被删除。", undefined, 404);
      }
      records.splice(position, 1);
      try {
        await commitRemoval(id);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "删除失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { categories: cloneRecords(records) };
    });
  }

  /**
   * Save assistant-chosen level-1 categories as formal rules.
   * Refuses (rules_customized, 409) whenever the effective rules already
   * contain a user customization, so saved preferences are never overwritten
   * or silently appended to. When the target still has only the untouched
   * default (or nothing at all), the fallback category is kept and the new
   * categories are appended after it.
   * @param {unknown} rawCategories
   * @param {string} [workspaceId]
   */
  function adoptCategories(rawCategories, workspaceId = "") {
    return enqueue(async () => {
      if (!Array.isArray(rawCategories) || rawCategories.length === 0) {
        throw validationError("invalid_input", "请提供至少一个要保存的分类。", "categories");
      }
      if (rawCategories.length > 2000) {
        throw validationError("invalid_input", "一次最多保存 2000 个分类。", "categories");
      }
      const target = await scope(workspaceId);
      const effective = workspaceId && target.records.length === 0 ? (await scope("")).records : target.records;
      if (!isDefaultOnly(effective)) {
        throw validationError(
          "rules_customized",
          "工作台已有自定义分类规则，不会自动覆盖或追加。请重新调用 work_artifact_categories 读取并遵循已有规则归档。",
          "categories",
          409,
        );
      }
      /** @type {CategoryRecord[]} */
      const records = cloneRecords(effective);
      if (records.length === 0) {
        records.push({
          id: DEFAULT_CATEGORY_ID,
          name: FALLBACK_CATEGORY_NAME,
          description: DEFAULT_CATEGORY_DESCRIPTION,
          seq: 0,
        });
      }
      const fallback = fallbackRecord(records);
      if (fallback && fallback.fallback !== true) fallback.fallback = true;
      let nextSeq = records.reduce((max, item) => Math.max(max, item.seq), -1) + 1;
      /** @type {string[]} */
      const added = [];
      for (const raw of rawCategories) {
        const { name, description } = validateCategoryInput(raw, records);
        records.push({ id: randomUUID(), name, description, seq: nextSeq });
        nextSeq += 1;
        added.push(name);
      }
      try {
        await target.replace(records);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "保存分类规则失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { categories: cloneRecords(records), added };
    });
  }

  /** @param {string} workspaceId */
  function copyFromShared(workspaceId) {
    return enqueue(async () => {
      if (typeof workspaceId !== "string" || workspaceId === "") {
        throw validationError("invalid_input", "请先选择要复制到的工作区。", "workspaceId");
      }
      const target = await scope(workspaceId);
      if (target.records.length > 0) {
        throw validationError("workspace_not_empty", "当前工作区已有专属分类，无需从通用分类复制。", "workspaceId", 409);
      }
      const shared = await scope("");
      if (shared.records.length === 0) {
        throw validationError("shared_empty", "通用分类为空，没有可复制的规则。", undefined, 400);
      }
      const selected = fallbackRecord(shared.records);
      const cloned = shared.records.map((item, index) => ({
        id: randomUUID(),
        name: item.name,
        description: item.description,
        seq: index,
        ...(item === selected ? { fallback: true } : {}),
      }));
      target.records.push(...cloned);
      try {
        await target.put(cloned[0]);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "复制失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { categories: cloneRecords(cloned) };
    });
  }

  /**
   * @param {string} [workspaceId]
   * @param {string[]} [workspaceIds]
   */
  function listWithSummary(workspaceId = "", workspaceIds = []) {
    return enqueue(async () => {
      const needWorkspaces = Array.isArray(workspaceIds) && workspaceIds.length > 0;
      const [target, wsDomain] = await Promise.all([
        scope(workspaceId),
        needWorkspaces ? ensureDomain(WORKSPACE_DOMAIN_SPEC) : Promise.resolve(null),
      ]);
      const sharedRecords = workspaceId === "" ? target.records : (await scope("")).records;
      /** @type {Record<string, number>} */
      const counts = {};
      if (wsDomain) {
        const table = wsDomain.table("workspaces");
        for (const id of workspaceIds) {
          counts[id] = (table.get(id) ?? []).length;
        }
      }
      return {
        records: cloneRecords(target.records),
        settings: { ...target.settings },
        customized: !isDefaultOnly(target.records.length ? target.records : sharedRecords),
        sharedCount: sharedRecords.length,
        counts,
      };
    });
  }

  /**
   * @param {any} body
   * @param {string} workspaceId
   */
  function changeRules(body, workspaceId) {
    return enqueue(async () => {
      const target = await scope(workspaceId);
      const current = target.records;
      const token = revision(current);
      if (body.revision !== token) throw validationError("rules_changed", "分类已变化，请刷新后重新预览。", undefined, 409);
      if (body.action === "settings") {
        if (body.reset === true) {
          if (workspaceId === "") {
            const defaults = defaultArchiveSettings();
            try {
              await target.clearSettings();
            } catch (error) {
              if (error instanceof CategoryError) throw error;
              throw new CategoryError("storage_unavailable", "归档设置保存失败。", undefined, 503, error);
            }
            return { categories: current, archiveSettings: { ...defaults, inherited: false } };
          }
          try {
            await target.clearSettings();
          } catch (error) {
            if (error instanceof CategoryError) throw error;
            throw new CategoryError("storage_unavailable", "归档设置重置失败。", undefined, 503, error);
          }
          let sharedSettings = defaultArchiveSettings();
          try {
            const sharedDomain = await ensureDomain(CATEGORY_DOMAIN_SPEC);
            await ensureSharedSeeded(sharedDomain);
            sharedSettings = readSharedSettings(sharedDomain);
          } catch {
            // Fall back to defaults when shared storage is unavailable.
          }
          return { categories: current, archiveSettings: { ...sharedSettings, inherited: true } };
        }
        const validated = validateArchiveSettings(body.settings ?? body);
        try {
          await target.saveSettings(validated);
        } catch (error) {
          if (error instanceof CategoryError) throw error;
          throw new CategoryError("storage_unavailable", "归档设置保存失败。", undefined, 503, error);
        }
        return { categories: current, archiveSettings: { ...validated, inherited: false } };
      }
      /** @type {CategoryRecord[]} */
      let records;
      if (body.action === "fallback") {
        if (!current.some((item) => item.id === body.id)) throw validationError("not_found", "找不到分类。", "id", 404);
        records = current.map(({ fallback, ...item }) => item.id === body.id ? { ...item, fallback: true } : item);
      } else if (body.action === "preview" || body.action === "import") {
        const plan = importPlan(current, body.file, body.mode);
        records = plan.records;
        if (body.action === "preview") {
          return { categories: current, changes: plan.changes,
            nextFallback: fallbackRecord(records)?.name ?? FALLBACK_CATEGORY_NAME };
        }
      } else throw validationError("invalid_input", "无效的规则操作。");
      try {
        await target.replace(records);
      } catch (error) {
        if (error instanceof CategoryError) throw error;
        throw new CategoryError("storage_unavailable", "规则保存失败。", undefined, 503, error);
      }
      return { categories: records };
    });
  }

  function close() {
    return enqueue(async () => {
      closed = true;
      const opened = [...domains.values()];
      domains.clear();
      await Promise.all(opened.map((domain) => domain.close()));
    });
  }

  return {
    list,
    listWithSummary,
    getSettings,
    changeRules,
    forSession,
    forSessionWithSettings,
    create,
    update,
    remove,
    adoptCategories,
    copyFromShared,
    close,
  };
}
