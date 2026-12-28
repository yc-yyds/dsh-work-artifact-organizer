// @ts-check
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { deflateRaw, inflateRaw } from "node:zlib";

const deflateRawAsync = promisify(deflateRaw);
const inflateRawAsync = promisify(inflateRaw);

const PARTS = 128;
const MAX_PART = 8 * 1024 * 1024;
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
    this.failed = false;
    this.hits = 0;
  }

  /**
   * @param {string} scope
   * @param {Array<{ relFromWorkspace: string, stamp: string }>} files
   * @param {boolean} [clear]
   * @param {AbortSignal} [signal]
   */
  async prepare(scope, files, clear = false, signal = undefined) {
    const changed = this.cache.scope !== scope;
    this.cache.reset(scope);
    this.failed = false;
    this.hits = 0;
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
        if (clear) this.cache.reset();
        for (let i = 0; i < PARTS; i++) {
          signal?.throwIfAborted();
          const data = this.table.get(this.key + i);
          if (!data) continue;
          if (clear) { await this.table.delete(this.key + i); continue; }
          try {
            for (const [path, stamp, doc] of await decodeChunk(data)) {
              if (stamps.get(path) !== stamp || !stamp || !eligible(path) || typeof doc?.text !== "string") {
                this.dirty.add(i);
                continue;
              }
              this.cache.put({ relFromWorkspace: path, stamp }, doc);
              this.restored.add(path);
            }
          } catch { this.dirty.add(i); }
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

  /** @param {string[]} paths */
  invalidate(paths) {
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
    for (const [i, inMemory] of buckets) {
      signal?.throwIfAborted();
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
        if (bytes.length > MAX_PART && preserved.length) {
          entries = fresh;
          bytes = Buffer.from(JSON.stringify(entries));
          this.failed = true;
        }
        if (!entries.length || bytes.length > MAX_PART) {
          if (this.table.get(this.key + i)) await this.table.delete(this.key + i);
          if (entries.length) this.failed = true;
        } else {
          const compressed = await deflateRawAsync(bytes, { level: 2 });
          await this.table.put(this.key + i, compressed.toString("base64"));
        }
        this.dirty.delete(i);
      } catch (error) {
        signal?.throwIfAborted();
        this.failed = true;
      }
    }
    return !this.failed;
  }

  async close() { await this.domain?.close?.(); }
}
