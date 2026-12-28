// @ts-check
import { fileType } from "./versions.js";

const PAGE_SIZE = 50;
const MAX_BYTES = 192 * 1024 * 1024;
const MAX_ITEMS = 150000;

// Keep only the current workspace's text in memory. Each lookup uses a
// new disk scan, not just a ledger revision (manual copies may change too).
export class SearchCache {
  /**
   * @param {number} [maxBytes]
   * @param {number} [maxItems]
   */
  constructor(maxBytes = MAX_BYTES, maxItems = MAX_ITEMS) {
    /** @type {Map<string, { stamp: string, bytes: number, document: any }>} */
    this.entries = new Map();
    this.bytes = 0;
    this.scope = "";
    this.evicted = false;
    this.maxBytes = maxBytes;
    this.maxItems = maxItems;
  }

  /** @param {string} [scope] */
  reset(scope = "") {
    if (scope && this.scope === scope) return;
    this.entries.clear();
    this.bytes = 0;
    this.scope = scope;
    this.evicted = false;
  }

  /** @param {string} key */
  delete(key) {
    const hit = this.entries.get(key);
    if (!hit) return false;
    this.bytes -= hit.bytes;
    this.entries.delete(key);
    return true;
  }

  /** @param {{ relFromWorkspace: string, stamp: string }} file */
  get(file) {
    const key = file.relFromWorkspace;
    const hit = this.entries.get(key);
    if (!hit) return;
    this.entries.delete(key);
    if (hit.stamp !== file.stamp) {
      this.bytes -= hit.bytes;
      return;
    }
    this.entries.set(key, hit);
    return hit.document;
  }

  /**
   * @param {{ relFromWorkspace: string, stamp: string }} file
   * @param {{ text: string, [key: string]: any }} document
   */
  put(file, document) {
    const bytes = document.text.length * 2 + 128;
    if (bytes > this.maxBytes) return;
    const key = file.relFromWorkspace;
    const existing = this.entries.get(key);
    if (existing) {
      this.bytes -= existing.bytes;
      this.entries.delete(key);
    }
    while (this.bytes + bytes > this.maxBytes || this.entries.size >= this.maxItems) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      const dropped = this.entries.get(oldest);
      if (dropped) this.bytes -= dropped.bytes;
      this.entries.delete(oldest);
      this.evicted = true;
    }
    this.entries.set(key, { stamp: file.stamp, bytes, document });
    this.bytes += bytes;
  }
}

// Page groups, not individual versions. A version pair must remain available
// together even at the boundary of two pages. No page option = legacy API.
/**
 * @param {{ archives: any[], operations: any[] }} state
 * @param {{ mode?: string, number?: number, session?: string, type?: string }} [options]
 */
export function ledgerPage(state, options) {
  if (!options) {
    return {
      records: state.archives.slice().reverse(),
      history: state.operations.slice().reverse(),
    };
  }
  /** @type {Map<string, { id: string, title: string, count: number }>} */
  const sessions = new Map();
  /** @type {Map<string, any[]>} */
  const versions = new Map();
  let count = 0;
  for (let i = state.archives.length - 1; i >= 0; i--) {
    const record = state.archives[i];
    const key = record.sessionId || "__none__";
    let session = sessions.get(key);
    if (!session) {
      session = { id: key, title: record.sessionTitle || "", count: 0 };
      sessions.set(key, session);
    }
    session.count++;
    if (options.session && key !== options.session) continue;
    if (options.type && fileType(record.fileName) !== options.type) continue;
    count++;
    let list = versions.get(record.groupId);
    if (!list) {
      list = [];
      versions.set(record.groupId, list);
    }
    list.push(record);
  }
  const operations = options.mode === "history";
  const groupCount = versions.size;
  const total = operations ? state.operations.length : groupCount;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Number.isSafeInteger(options.number) ? Math.max(1, Math.min(pages, /** @type {number} */ (options.number))) : 1;
  const offset = (page - 1) * PAGE_SIZE;
  let records = [];
  let history = [];
  if (operations) {
    const end = state.operations.length - offset;
    const start = Math.max(0, end - PAGE_SIZE);
    if (end > start) history = state.operations.slice(start, end).reverse();
  } else {
    const groups = [...versions.values()];
    groups.sort((a, b) => (b[0].createdAt || "").localeCompare(a[0].createdAt || ""));
    records = groups.slice(offset, offset + PAGE_SIZE).flat();
  }
  return {
    records,
    history,
    page: { number: page, pages, groups: groupCount, count, sessions: [...sessions.values()] },
  };
}
