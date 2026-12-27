/**
 * Persistent level-1 category definitions for the work-artifact organizer.
 *
 * Records are stored in the DSH storage-domain service under a plugin-private
 * domain so they survive plugin reloads and DSH restarts. A record contains a
 * stable id, the editable name/description, and a creation sequence number.
 */
import { randomUUID } from "node:crypto";

export const CATEGORY_DOMAIN_NAME = "work_artifact_organizer";
export const CATEGORY_TABLE_NAME = "categories";
export const CATEGORY_LIMITS = Object.freeze({ name: 120, description: 2000 });
export const FALLBACK_CATEGORY_NAME = "其他";
export const DEFAULT_CATEGORY_ID = "default-other";
export const DEFAULT_CATEGORY_DESCRIPTION = "暂时无法归入其他分类的成果，或不确定归属的成果。";
export const RESERVED_CATEGORY_NAMES = Object.freeze([]);
const WORKSPACE_RESERVED_NAMES = Object.freeze([".git", "AGENTS.md", "工作区目录.md"]);

const WINDOWS_FORBIDDEN = /[\u0000-\u001f\u007f\\/:*?"<>|]/;
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/;

export class CategoryError extends Error {
  constructor(code, message, field, status = 400, cause) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "CategoryError";
    this.code = code;
    this.field = field;
    this.status = status;
  }
}

function validationError(code, message, field, status = 400) {
  return new CategoryError(code, message, field, status);
}

function canonicalName(value) {
  return value.normalize("NFC").toLowerCase();
}

/** Validate and normalize a category name; does not check duplicates. */
export function validateCategoryName(value) {
  if (typeof value !== "string") {
    throw validationError("invalid_input", "分类名称必须是文本。", "name");
  }
  const name = value.trim();
  if (name === "") {
    throw validationError("empty_name", "请填写分类名称。", "name");
  }
  if (name.length > CATEGORY_LIMITS.name) {
    throw validationError("name_too_long", `分类名称不能超过 ${CATEGORY_LIMITS.name} 个字符。`, "name");
  }
  if (name === "." || name === "..") {
    throw validationError("invalid_name", "分类名称不能是 . 或 ..。", "name");
  }
  if (WINDOWS_FORBIDDEN.test(name)) {
    throw validationError("invalid_name", '分类名称不能包含 \\ / : * ? " < > | 或控制字符。', "name");
  }
  if (name.endsWith(".")) {
    throw validationError("invalid_name", "分类名称不能以点结尾。", "name");
  }
  const deviceStem = name.split(".")[0].trim().toUpperCase();
  if (WINDOWS_RESERVED.test(deviceStem)) {
    throw validationError("invalid_name", `「${name}」是 Windows 保留设备名，不能用作文件夹名。`, "name");
  }
  if (WORKSPACE_RESERVED_NAMES.some((reserved) => canonicalName(reserved) === canonicalName(name))) {
    throw validationError(
      "invalid_name",
      `「${name}」是工作区保留名称，不能用作分类名。`,
      "name",
    );
  }
  return name;
}

/** Validate and normalize a category description. */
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
 * Validate a create/update payload against the current records.
 * Returns the trimmed { name, description }.
 */
export function validateCategoryInput(input, records, ignoreId = undefined) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw validationError("invalid_input", "提交的分类内容格式不正确。");
  }
  const name = validateCategoryName(input.name);
  const description = validateCategoryDescription(input.description);
  const key = canonicalName(name);
  for (const record of records) {
    if (record.id === ignoreId) continue;
    if (canonicalName(record.name) === key) {
      throw validationError("duplicate_name", `已有名为「${name}」的分类，请换一个名称。`, "name", 409);
    }
  }
  return { name, description };
}

function assertStoredRecord(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("category record must be an object");
  }
  const { id, name, description, seq } = raw;
  if (typeof id !== "string" || id.length === 0) throw new Error("category id must be a non-empty string");
  if (typeof name !== "string" || name.length === 0) throw new Error("category name must be a non-empty string");
  if (typeof description !== "string" || description.length === 0) {
    throw new Error("category description must be a non-empty string");
  }
  if (!Number.isInteger(seq) || seq < 0) throw new Error("category seq must be a non-negative integer");
  return { id, name, description, seq };
}

/** Domain spec handed to `ctx.storageDomain.open()`. */
export const CATEGORY_DOMAIN_SPEC = Object.freeze({
  name: CATEGORY_DOMAIN_NAME,
  version: 1,
  global: Object.freeze({
    initial: Object.freeze({ seeded: false }),
    schema: Object.freeze({
      parse(value) {
        if (value === null || typeof value !== "object" || Array.isArray(value) || typeof value.seeded !== "boolean") {
          throw new Error("category seeding state must be { seeded: boolean }");
        }
        return { seeded: value.seeded };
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
        parse(value) {
          if (!Array.isArray(value)) throw new Error("workspace categories must be an array");
          return value.map(assertStoredRecord);
        },
      },
    },
  },
};

export function sortCategories(records) {
  return [...records].sort((left, right) => left.seq - right.seq || left.id.localeCompare(right.id));
}

/** Public shape returned by HTTP APIs (creation sequence stays internal). */
export function publicCategory(record) {
  return { id: record.id, name: record.name, description: record.description };
}

/** True when the saved list is empty or contains only the untouched built-in default. */
export function isDefaultOnly(records) {
  if (!Array.isArray(records) || records.length === 0) return true;
  return records.length === 1
    && records[0].name === FALLBACK_CATEGORY_NAME
    && records[0].description === DEFAULT_CATEGORY_DESCRIPTION;
}

/**
 * Create a store backed by the DSH storage-domain facility.
 * Mutations are serialized so duplicate checks and sequence allocation cannot race.
 */
function cloneRecords(records) {
  return records.map((item) => ({ ...item }));
}

export function createCategoryStore(storageDomain) {
  const domains = new Map();
  let queue = Promise.resolve();
  let closed = false;

  // All reads, writes and disposal use the same queue, including the first open.
  async function ensureDomain(spec) {
    if (closed) {
      throw new CategoryError("storage_unavailable", "插件存储已关闭。", undefined, 503);
    }
    if (domains.has(spec.name)) return domains.get(spec.name);
    try {
      const domain = await storageDomain.open(spec);
      domains.set(spec.name, domain);
      return domain;
    } catch (error) {
      if (error instanceof CategoryError) throw error;
      throw new CategoryError("storage_unavailable", "插件存储暂时不可用，请稍后重试。", undefined, 503, error);
    }
  }

  async function ensureSharedSeeded(domain) {
    const global = domain.global;
    if (global) {
      const state = global.get();
      if (state && state.seeded === true) return;
    }
    const table = domain.table(CATEGORY_TABLE_NAME);
    const existing = Array.from(table.entries(), ([, value]) => value);
    if (existing.length === 0) {
      await table.put(DEFAULT_CATEGORY_ID, {
        id: DEFAULT_CATEGORY_ID,
        name: FALLBACK_CATEGORY_NAME,
        description: DEFAULT_CATEGORY_DESCRIPTION,
        seq: 0,
      });
    }
    if (global) await global.set({ seeded: true });
  }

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
      return {
        records: cloneRecords(sortCategories(Array.from(table.entries(), ([, value]) => value))),
        put: (record) => table.put(record.id, { ...record }),
        remove: (id) => table.delete(id),
      };
    }
    const domain = await ensureDomain(WORKSPACE_DOMAIN_SPEC);
    const table = domain.table("workspaces");
    // Sort by seq and clone so callers or failed writes never corrupt stored state.
    const records = cloneRecords(sortCategories(table.get(workspaceId) ?? []));
    return {
      records,
      put: () => table.put(workspaceId, cloneRecords(records)),
      remove: () => records.length ? table.put(workspaceId, cloneRecords(records)) : table.delete(workspaceId),
    };
  }

  function enqueue(task) {
    const result = queue.then(task, task);
    queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function list(workspaceId = "") {
    return enqueue(async () => cloneRecords((await scope(workspaceId)).records));
  }

  function forSession(workspaceId) {
    return enqueue(async () => {
      if (workspaceId) {
        const { records } = await scope(workspaceId);
        if (records.length) return cloneRecords(records);
      }
      return cloneRecords((await scope("")).records);
    });
  }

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
        throw new CategoryError("storage_unavailable", "保存失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { category: { ...record }, categories: cloneRecords(records) };
    });
  }

  async function update(rawInput, workspaceId = "") {
    return enqueue(async () => {
      if (rawInput === null || typeof rawInput !== "object" || Array.isArray(rawInput)) {
        throw validationError("invalid_input", "提交的分类内容格式不正确。");
      }
      const id = rawInput.id;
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
      const record = { id: current.id, name, description, seq: current.seq };
      records[position] = record;
      try {
        await put(record);
      } catch (error) {
        throw new CategoryError("storage_unavailable", "保存失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { category: { ...record }, categories: cloneRecords(records) };
    });
  }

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
        throw new CategoryError("storage_unavailable", "删除失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { categories: cloneRecords(records) };
    });
  }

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
      const cloned = shared.records.map((item, index) => ({
        id: randomUUID(),
        name: item.name,
        description: item.description,
        seq: index,
      }));
      target.records.push(...cloned);
      try {
        await target.put(cloned[0]);
      } catch (error) {
        throw new CategoryError("storage_unavailable", "复制失败：插件存储暂时不可用。", undefined, 503, error);
      }
      return { categories: cloneRecords(cloned) };
    });
  }

  function listWithSummary(workspaceId = "", workspaceIds = []) {
    return enqueue(async () => {
      const target = await scope(workspaceId);
      const sharedRecords = workspaceId === "" ? target.records : (await scope("")).records;
      const counts = {};
      if (Array.isArray(workspaceIds) && workspaceIds.length > 0) {
        const domain = await ensureDomain(WORKSPACE_DOMAIN_SPEC);
        const table = domain.table("workspaces");
        for (const id of workspaceIds) {
          counts[id] = (table.get(id) ?? []).length;
        }
      }
      return {
        records: cloneRecords(target.records),
        sharedCount: sharedRecords.length,
        counts,
      };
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

  return { list, listWithSummary, forSession, create, update, remove, copyFromShared, close };
}
