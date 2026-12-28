// @ts-check
import { execFile } from "node:child_process";
import { dirname } from "node:path";
import { analyze, executable } from "./local-tools.js";

export const PDF_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 200;

/**
 * @param {string | null} exe
 * @param {Buffer} buffer
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ pages?: string[], truncated?: boolean, reason?: string }>}
 */
async function textLayer(exe, buffer, signal) {
  if (!exe) return { reason: "pdf_tool" };
  signal?.throwIfAborted();
  /** @type {{ stdout?: string, reason?: string }} */
  const result = await new Promise(resolveText => {
    const child = execFile(exe, ["-q", "-enc", "UTF-8", "-l", String(MAX_PAGES + 1), "-", "-"], {
      encoding: "utf8", windowsHide: true, cwd: dirname(exe), timeout: 12000,
      maxBuffer: 4 * 1024 * 1024, signal,
    }, (err, stdout) => resolveText(err ? { reason: /** @type {any} */ (err).code === "ENOENT" ? "pdf_tool" : "pdf_unreadable" } : { stdout }));
    child.stdin?.on("error", () => {}); // Bad documents may close the pipe early.
    child.stdin?.end(buffer);
  });
  signal?.throwIfAborted();
  if (result.reason) return result;
  const pages = (result.stdout || "").replace(/\r\n?/g, "\n").split("\f");
  if (!pages.at(-1)?.trim()) pages.pop();
  return { pages: pages.slice(0, MAX_PAGES).map(p => p.trim()), truncated: pages.length > MAX_PAGES };
}

/**
 * @param {Buffer} buffer
 * @param {string} root
 * @param {AbortSignal} [signal]
 * @param {{ remaining: number }} [budget]
 * @returns {Promise<Record<string, any>>}
 */
export async function extractPdf(buffer, root, signal, budget) {
  if (buffer.length > PDF_BYTES || !buffer.subarray(0, 1024).includes("%PDF-")) return { reason: "pdf_unreadable" };
  const layer = await textLayer(await executable(root, "pdftotext"), buffer, signal);
  const pages = layer.pages || [];
  const hasText = pages.some(Boolean);
  const needsOcr = !hasText || pages.some(p => !p || (p.length < 16 && buffer.includes("/Image")));
  /** @type {Record<string, any>} */
  let result = layer;
  if (needsOcr) {
    const scan = budget && budget.remaining <= 0 ? { reason: "pdf_ocr_limit" }
      : await analyze(root, "ocr", buffer, signal);
    if (budget && scan.reason !== "pdf_ocr_limit") budget.remaining--;
    if (scan.pages) {
      // Keep original page breaks and extracted text wherever possible.
      const recognized = new Set(scan.ocrPages);
      result = {
        ...scan,
        pages: scan.pages.map((/** @type {string} */ text, /** @type {number} */ i) =>
          recognized.has(i + 1) ? text : pages[i] || text),
      };
    } else if (!hasText) {
      return { reason: scan.reason || layer.reason || "pdf_empty" };
    } else {
      result = { ...layer, truncated: true, ocrWarning: scan.reason };
    }
  }
  const text = (result.pages || []).join("\f");
  return {
    text: text.slice(0, 512 * 1024),
    truncated: !!result.truncated || text.length > 512 * 1024,
    ocrPages: result.ocrPages || [],
    ocrWarning: result.ocrWarning,
  };
}
