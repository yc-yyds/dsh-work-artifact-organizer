// @ts-check
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { deflateRaw, inflateRaw } from "node:zlib";

const deflateRawAsync = promisify(deflateRaw);
const inflateRawAsync = promisify(inflateRaw);

const PARTS = 128;
const MAX_PART = 8 * 1024 * 1024;
const ZLIB_CONCURRENCY = 8;
const SPEC = {
  name: "work_artifact_organizer_text_index",
  version: 1,
  tables: {
    chunks: {
      valueSchema: {
        /** @param {unknown} value */
        parse(value) {
          if (typeof value !== "string") throw new TypeError("Invalid index chunk");
          return value;
        },
      },
    },
  },
};

/** @param {string} path */
function part(path) {
  let n = 0;
  for (let i = 0; i < path.length; i++) n = (31 * n + path.charCodeAt(i)) | 0;
  return (n ^ (n >>> 16)) & (PARTS - 1);
}

/** @param {string} path */
function eligible(path) {
  return !/(^|\/)(?:\.env(?:\.|$)|\.ssh\/|\.aws\/|credentials?\.|secrets?\.)/i.test(path);
}

/** @param {string} raw */
async function decodeChunk(raw) {
  const bytes = await inflateRawAsync(Buffer.from(raw, "base64"), { maxOutputLength: MAX_PART });
  const parsed = JSON.parse(bytes.toString("utf8"));
  return Array.isArray(parsed) ? parsed : [];
}

// A separate, disposable storage domain. Files remain authoritative.
// Only changed buckets are rewritten, never the archive ledger.
export class TextIndex {
  /**
   * @param {any} storage
   * @param {import("./catalog.js").SearchCache} cache
   */
  constructor(storage, cache) {
    this.storage = storage;
    this.cache = cache;
    /** @type {Set<number>} */
    this.dirty = new Set();
    /** @type {Set<string>} */
    this.restored = new Set();
    /** @type {Map<string, string>} */
    this.stamps = new Map();
    /** @type {any} */
    this.domain = undefined;
    /** @type {any} */
    this.table = null;
    this.key = "";
    this.workspaceId = "";
    this.failed = false;
    this.hits = 0;
  }

  /**
   * @param {string} scope
   * @param {Array<{ relFromWorkspace: string, stamp: string }>} files
   * @param {boolean} [clear]
   * @param {AbortSignal} [signal]
   * @param {string} [workspaceId]
   */
  async prepare(scope, files, clear = false, signal = undefined, workspaceId = "") {
    const changed = this.cache.scope !== scope;
    if (clear) this.cache.reset();
    else this.cache.reset(scope);
    this.failed = false;
    this.hits = 0;
    this.workspaceId = clear ? "" : workspaceId;
    const stamps = new Map(files.map(f => [f.relFromWorkspace, f.stamp]));
    this.stamps = stamps;
    if (changed || clear) {
      this.dirty.clear();
      this.restored.clear();
      this.key = createHash("sha256").update("v1/" + scope).digest("hex") + "/";
      this.table = null;
      try {
        this.domain ??= await this.storage.open(SPEC);
        this.table = this.domain.table("chunks");
        if (clear) {
          for (let i = 0; i < PARTS; i++) {
            signal?.throwIfAborted();
            if (this.table.get(this.key + i)) await this.table.delete(this.key + i);
          }
          return;
        }
        /** @type {Array<{ i: number, data: string }>} */
        const chunks = [];
        for (let i = 0; i < PARTS; i++) {
          const data = this.table.get(this.key + i);
          if (data) chunks.push({ i, data });
        }
        for (let offset = 0; offset < chunks.length; offset += ZLIB_CONCURRENCY) {
          signal?.throwIfAborted();
          const batch = chunks.slice(offset, offset + ZLIB_CONCURRENCY);
          const decoded = await Promise.all(batch.map(async ({ i, data }) => {
            try { return { i, rows: await decodeChunk(data), bad: false }; }
            catch { return { i, rows: [], bad: true }; }
          }));
          signal?.throwIfAborted();
          for (const { i, rows, bad } of decoded) {
            if (bad) { this.dirty.add(i); continue; }
            for (const [path, stamp, doc] of rows) {
              if (stamps.get(path) !== stamp || !stamp || !eligible(path) || typeof doc?.text !== "string") {
                this.dirty.add(i);
                continue;
              }
              this.cache.put({ relFromWorkspace: path, stamp }, doc);
              this.restored.add(path);
            }
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
        this.failed = true;
      }
    } else {
      for (const [path, entry] of [...this.cache.entries]) {
        if (stamps.get(path) !== entry.stamp) {
          this.cache.delete(path);
          this.restored.delete(path);
          this.dirty.add(part(path));
        }
      }
    }
  }

  /**
   * @param {string} workspaceId
   * @param {string[]} paths
   */
  invalidate(workspaceId, paths) {
    if (!workspaceId || this.workspaceId !== workspaceId) return;
    for (const path of paths) {
      if (this.cache.delete(path)) {
        this.restored.delete(path);
        this.dirty.add(part(path));
      }
    }
  }

  /** @param {{ relFromWorkspace: string, stamp: string }} file */
  get(file) {
    const doc = this.cache.get(file);
    if (doc && this.restored.delete(file.relFromWorkspace)) this.hits++;
    return doc;
  }

  /**
   * @param {{ relFromWorkspace: string, stamp: string }} file
   * @param {{ text: string, [key: string]: any }} doc
   */
  put(file, doc) {
    if (!eligible(file.relFromWorkspace)) return;
    this.cache.put(file, doc);
    this.dirty.add(part(file.relFromWorkspace));
  }

  /** @param {AbortSignal} [signal] */
  async save(signal) {
    if (!this.table || this.failed) return false;
    if (!this.dirty.size) return true;
    /** @type {Map<number, Map<string, [string, string, any]>>} */
    const buckets = new Map([...this.dirty].map(i => [i, new Map()]));
    for (const [path, entry] of this.cache.entries) {
      buckets.get(part(path))?.set(path, [path, entry.stamp, entry.document]);
    }
    const pending = [...buckets.entries()];
    for (let offset = 0; offset < pending.length; offset += ZLIB_CONCURRENCY) {
      signal?.throwIfAborted();
      const batch = pending.slice(offset, offset + ZLIB_CONCURRENCY);
      const prepared = await Promise.all(batch.map(async ([i, inMemory]) => {
        try {
          const fresh = [...inMemory.values()];
          /** @type {Array<[string, string, any]>} */
          const preserved = [];
          // When RAM LRU evicted older entries, preserve still-valid disk entries
          // in the same bucket so rewriting one dirty file never wipes them.
          if (this.cache.evicted) {
            const existing = this.table.get(this.key + i);
            if (existing) {
              try {
                for (const [path, stamp, doc] of await decodeChunk(existing)) {
                  if (inMemory.has(path) || !stamp || this.stamps.get(path) !== stamp
                    || !eligible(path) || typeof doc?.text !== "string") continue;
                  preserved.push([path, stamp, doc]);
                }
              } catch { /* Discard corrupted prior chunk. */ }
            }
          }
          let entries = preserved.length ? fresh.concat(preserved) : fresh;
          let bytes = Buffer.from(JSON.stringify(entries));
          let clipped = false;
          if (bytes.length > MAX_PART && preserved.length) {
            entries = fresh;
            bytes = Buffer.from(JSON.stringify(entries));
            clipped = true;
          }
          if (!entries.length || bytes.length > MAX_PART) {
            return { i, deleteOnly: true, overflow: entries.length > 0, clipped, payload: "" };
          }
          const compressed = await deflateRawAsync(bytes, { level: 2 });
          return { i, deleteOnly: false, overflow: false, clipped, payload: compressed.toString("base64") };
        } catch {
          return { i, error: true, deleteOnly: false, overflow: false, clipped: false, payload: "" };
        }
      }));
      for (const item of prepared) {
        signal?.throwIfAborted();
        if (item.error) { this.failed = true; continue; }
        if (item.clipped) this.failed = true;
        try {
          if (item.deleteOnly) {
            if (this.table.get(this.key + item.i)) await this.table.delete(this.key + item.i);
            if (item.overflow) this.failed = true;
          } else {
            await this.table.put(this.key + item.i, item.payload);
          }
          this.dirty.delete(item.i);
        } catch (error) {
          signal?.throwIfAborted();
          this.failed = true;
        }
      }
    }
    return !this.failed;
  }

  async close() { await this.domain?.close?.(); }
}
