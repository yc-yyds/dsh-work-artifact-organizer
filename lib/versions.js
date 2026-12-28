// @ts-check
import { extname } from "node:path";

/** @type {Record<string, string[]>} */
const TYPES = {
  word: [".docx", ".doc", ".odt", ".rtf"],
  pdf: [".pdf"],
  sheet: [".xlsx", ".xls", ".ods", ".csv", ".tsv"],
  slides: [".pptx", ".ppt", ".odp"],
  image: [".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg", ".tif", ".tiff", ".avif"],
  text: [".md", ".markdown", ".txt", ".html", ".htm", ".tex", ".rst"],
  media: [".mp3", ".wav", ".m4a", ".aac", ".ogg", ".mp4", ".webm", ".mov", ".mkv"],
};
const byExtension = new Map(Object.entries(TYPES).flatMap(([type, extensions]) => extensions.map(ext => [ext, type])));
/** @param {string} name */
export function fileType(name) {
  return byExtension.get(extname(name).toLowerCase()) || "other";
}
/** @param {string} type */
export function validType(type) {
  return type === "other" || Object.hasOwn(TYPES, type);
}

// Keep the common prefix/suffix out of the LCS matrix. For very large
// replacements, fall back to a bounded block diff instead of quadratic work.
/**
 * @param {string} left
 * @param {string} right
 */
export function compareLines(left, right) {
  /** @param {string} text */
  const lines = text => text ? text.replace(/\r\n?/g, "\n").split("\n") : [];
  const a = lines(left), b = lines(right);
  let start = 0, endA = a.length, endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const n = endA - start, m = endB - start, width = m + 1;
  const simplified = n * m > 1000000;
  const grid = !simplified && n && m ? new Uint16Array((n + 1) * width) : null;
  if (grid) {
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const k = i * width + j;
        grid[k] = a[start + i] === b[start + j] ? grid[k + width + 1] + 1
          : Math.max(grid[k + width], grid[k + 1]);
      }
    }
  }
  /** @type {Array<{ kind: "add" | "remove", line: number, text: string }>} */
  const changes = [];
  /** @type {Array<{ add: number[], remove: number[] }>} */
  const blocks = [];
  /** @type {{ add: number[], remove: number[] } | undefined} */
  let current;
  let i = 0, j = 0, removed = 0, added = 0, truncated = false;
  /**
   * @param {"add" | "remove"} kind
   * @param {number} line
   * @param {string} text
   */
  function emit(kind, line, text) {
    if (changes.length >= 400) { truncated = true; return; }
    if (text.length > 800) truncated = true;
    if (!current) {
      current = { add: [], remove: [] };
      blocks.push(current);
    }
    current[kind].push(changes.length);
    changes.push({ kind, line, text: text.length > 800 ? Array.from(text).slice(0, 800).join("") + "…" : text });
  }
  while (i < n || j < m) {
    const k = i * width + j;
    if (grid && i < n && j < m && a[start + i] === b[start + j]) { i++; j++; current = undefined; }
    else if (i < n && (j === m || !grid || grid[k + width] >= grid[k + 1])) {
      emit("remove", start + i + 1, a[start + i]);
      i++;
      removed++;
    } else {
      emit("add", start + j + 1, b[start + j]);
      j++;
      added++;
    }
  }
  const pairs = [];
  const budget = { left: 2000000 };
  for (const block of blocks) {
    for (let row = 0; row < Math.max(block.remove.length, block.add.length); row++) {
      const from = block.remove[row], to = block.add[row];
      const marks = from == null || to == null ? {} : changedRanges(changes[from].text, changes[to].text, budget);
      pairs.push({ from, to, ...marks });
    }
  }
  return { changes, pairs, added, removed, simplified: simplified || budget.left < 0, truncated };
}

// Match Unicode code points, so Chinese and surrogate pairs stay intact.
// Highlight all edits within one paired line, not just the first mismatch.
/**
 * @param {string} left
 * @param {string} right
 * @param {{ left: number }} budget
 */
function changedRanges(left, right, budget) {
  const a = Array.from(left), b = Array.from(right);
  let start = 0, n = a.length, m = b.length;
  while (start < n && start < m && a[start] === b[start]) start++;
  while (n > start && m > start && a[n - 1] === b[m - 1]) { n--; m--; }
  budget.left -= (n - start) * (m - start);
  if (budget.left < 0) return { before: [[start, n]], after: [[start, m]] };
  const width = m - start + 1;
  const table = new Uint16Array((n - start + 1) * width);
  for (let i = n - 1; i >= start; i--) {
    for (let j = m - 1; j >= start; j--) {
      const k = (i - start) * width + j - start;
      table[k] = a[i] === b[j] ? 1 + table[k + width + 1] : Math.max(table[k + 1], table[k + width]);
    }
  }
  /** @type {Array<[number, number]>} */
  const before = [];
  /** @type {Array<[number, number]>} */
  const after = [];
  /** @param {Array<[number, number]>} ranges @param {number} index */
  function mark(ranges, index) {
    const last = ranges.at(-1);
    if (last && last[1] === index) last[1]++;
    else ranges.push([index, index + 1]);
  }
  let i = start, j = start;
  while (i < n || j < m) {
    const k = (i - start) * width + j - start;
    if (i < n && j < m && a[i] === b[j]) { i++; j++; }
    else if (i < n && (j === m || table[k + width] >= table[k + 1])) mark(before, i++);
    else mark(after, j++);
  }
  return { before, after };
}
