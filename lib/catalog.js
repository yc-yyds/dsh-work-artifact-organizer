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
  const all = state.archives.slice().reverse();
  const history = state.operations.slice().reverse();
  if (!options) return { records: all, history };
  /** @type {Map<string, { id: string, title: string, count: number }>} */
  const sessions = new Map();
  /** @type {Map<string, any[]>} */
  const versions = new Map();
  let count = 0;
  for (const record of all) {
    const key = record.sessionId || "__none__";
    if (!sessions.has(key)) sessions.set(key, { id: key, title: record.sessionTitle || "", count: 0 });
    /** @type {{ count: number }} */ (sessions.get(key)).count++;
    if (options.session && key !== options.session) continue;
    if (options.type && fileType(record.fileName) !== options.type) continue;
    count++;
    if (!versions.has(record.groupId)) versions.set(record.groupId, []);
    /** @type {any[]} */ (versions.get(record.groupId)).push(record);
  }
  const groups = [...versions.values()];
  groups.sort((a, b) => (b[0].createdAt || "").localeCompare(a[0].createdAt || ""));
  const operations = options.mode === "history";
  const total = operations ? history.length : groups.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Number.isSafeInteger(options.number) ? Math.max(1, Math.min(pages, /** @type {number} */ (options.number))) : 1;
  const offset = (page - 1) * PAGE_SIZE;
  return {
    records: operations ? [] : groups.slice(offset, offset + PAGE_SIZE).flat(),
    history: operations ? history.slice(offset, offset + PAGE_SIZE) : [],
    page: { number: page, pages, groups: groups.length, count, sessions: [...sessions.values()] },
  };
}
