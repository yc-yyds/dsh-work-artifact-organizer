// @ts-check
import { execFile } from "node:child_process";
import { realpath, stat } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Never let a workspace file shadow an installed converter. The executable
// receives a byte stream, never a workspace path. Office uses temporary copies.
/**
 * @param {string} root
 * @param {string} tool
 * @returns {Promise<string | null>}
 */
export async function executable(root, tool) {
  const name = process.platform === "win32" ? tool + ".exe" : tool;
  const dirs = (process.env.PATH || "").split(delimiter);
  if (process.platform === "win32") {
    if (tool === "pwsh" && process.env.ProgramFiles) {
      dirs.push(join(process.env.ProgramFiles, "PowerShell/7"));
    }
    if (tool === "python" && process.env.LOCALAPPDATA) {
      for (const version of ["313", "312", "311", "310", "314"]) {
        dirs.push(join(process.env.LOCALAPPDATA, "Programs/Python/Python" + version));
      }
    }
    if (process.env.LOCALAPPDATA && tool === "pdftotext") dirs.push(join(process.env.LOCALAPPDATA, "Programs/MiKTeX/miktex/bin/x64"));
    if (process.env.ProgramFiles && tool === "pdftotext") dirs.push(join(process.env.ProgramFiles, "MiKTeX/miktex/bin/x64"));
  } else {
    dirs.push("/usr/bin", "/usr/local/bin", "/opt/homebrew/bin");
  }
  const actualRoot = await realpath(root);
  /** @param {string} base @param {string} path */
  function outsideWorkspace(base, path) {
    const rel = relative(base, path);
    return isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep);
  }
  for (const dir of new Set(dirs)) {
    if (!isAbsolute(dir) || /[\\/]Microsoft[\\/]WindowsApps[\\/]?$/i.test(dir)) continue;
    const exe = resolve(dir, name);
    if (!outsideWorkspace(root, exe)) continue;
    try {
      const actualExe = await realpath(exe);
      if (outsideWorkspace(actualRoot, actualExe) && (await stat(actualExe)).isFile()) return actualExe;
    } catch { /* Check next installation. */ }
  }
  // Windows Store execution aliases can be started by CreateProcess but
  // may reject stat/realpath. Use only the Microsoft PowerShell package.
  if (tool === "pwsh" && process.platform === "win32" && process.env.LOCALAPPDATA) {
    const dir = join(process.env.LOCALAPPDATA, "Microsoft/WindowsApps/Microsoft.PowerShell_8wekyb3d8bbwe");
    try {
      const actual = await realpath(dir);
      if (outsideWorkspace(root, dir) && outsideWorkspace(actualRoot, actual)) return join(actual, "pwsh.exe");
    } catch { /* Fall back to Windows PowerShell. */ }
  }
  return null;
}

// Only fixed, shipped helpers may run. Isolated mode omits the current
// directory, user site and PYTHONPATH. No paths or user text in arguments.
/**
 * @param {string} root
 * @param {"ocr" | "office" | "visual"} task
 * @param {Buffer} bytes
 * @param {AbortSignal} [signal]
 * @param {number} [page]
 * @param {string} [cacheDir]
 * @returns {Promise<Record<string, any>>}
 */
export async function analyze(root, task, bytes, signal, page = 0, cacheDir = "") {
  const ocr = task === "ocr";
  const visual = task === "visual";
  const failure = visual ? "visual_failed" : ocr ? "pdf_ocr_failed" : "layout_failed";
  const missing = visual ? "visual_missing" : ocr ? "pdf_ocr_tool" : "layout_tool";
  const exe = await executable(root, process.platform === "win32" ? "python" : "python3");
  if (!exe) return { reason: missing };
  const script = fileURLToPath(new URL(visual ? "./render.py" : ocr ? "./ocr.py" : "./office.py", import.meta.url));
  const pwsh = visual && bytes.length > 0 ? (await executable(root, "pwsh")) || "" : "";
  const args = ["-I", "-B", "-X", "utf8", script, ...(visual ? [String(page), pwsh, cacheDir] : ocr ? ["200"] : [])];
  signal?.throwIfAborted();
  const result = await new Promise(done => {
    const child = execFile(exe, args, {
      encoding: "utf8", windowsHide: true, cwd: dirname(exe), timeout: visual ? 105000 : ocr ? 600000 : 15000,
      maxBuffer: (visual ? 28 : 4) * 1024 * 1024, signal,
      env: { ...process.env, OMP_NUM_THREADS: "2", OPENBLAS_NUM_THREADS: "1" },
    }, (err, stdout) => {
      if (!err) {
        try { return done(JSON.parse(stdout.trim().split("\n").at(-1) || "")); } catch { /* fail closed */ }
      }
      done({ reason: /** @type {any} */ (err)?.code === "ENOENT" ? missing : failure });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(bytes);
  });
  signal?.throwIfAborted();
  return /** @type {Record<string, any>} */ (result);
}
