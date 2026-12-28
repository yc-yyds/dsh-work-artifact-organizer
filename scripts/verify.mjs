import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";
import { deflateRawSync } from "node:zlib";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = join(pluginRoot, "skill", "work-artifact-organizer");
const p = (...parts) => parts.join(sep);
const FORBIDDEN_SVG = /<script\b|<style\b|<foreignObject\b|<text\b|<image\b|<animate|<set\b|<discard\b|\bon[a-z]+\s*=|\bhref\s*=\s*["']https?:/i;
const normalize = (text) => (text ?? "").replace(/\r\n/g, "\n").trimEnd();

const tempDirs = [];
function makeTempDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  return c >>> 0;
});

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function makeZip(entries, { encrypted = false } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const flags = encrypted ? 0x801 : 0x800;
  for (const [name, content] of entries) {
    const nameBuffer = Buffer.from(name, "utf8");
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const checksum = crc32(data);
    const compressed = deflateRawSync(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuffer.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuffer.length, 28);
    central.writeUInt32LE(offset, 42);
    localParts.push(local, nameBuffer, compressed);
    centralParts.push(central, nameBuffer);
    offset += local.length + nameBuffer.length + compressed.length;
  }
  const centralSize = centralParts.reduce((total, part) => total + part.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function snapshot(base) {
  const out = [];
  const walk = (dir) => {
    const entries = readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      const rel = relative(base, abs);
      if (entry.isSymbolicLink()) {
        out.push(`${rel}|link`);
      } else if (entry.isDirectory()) {
        out.push(`${rel}|dir`);
        walk(abs);
      } else {
        const info = statSync(abs);
        out.push(`${rel}|file|${info.size}|${info.mtimeMs}`);
      }
    }
  };
  walk(base);
  return out.join("\n");
}

function createFakeStorageDomain(options = {}) {
  const state = new Map();
  const extraTables = new Map();
  for (const record of options.categories ?? []) state.set(record.id, structuredClone(record));
  let globalState = options.global === undefined ? undefined : structuredClone(options.global);
  const omitGlobal = options.omitGlobal === true;
  const specs = [];
  const tableNames = [];
  let openCalls = 0;
  let scans = 0;
  let closeCalls = 0;
  let failPut = false;
  let failPutOnCall = 0;
  let putAttempts = 0;
  let failDelete = false;
  let failGlobal = false;
  let putDelayMs = 0;

  function makeTable(map, trackScans) {
    let closed = false;
    return {
      get size() {
        if (closed) throw new Error("storage domain is closed");
        return map.size;
      },
      get(key) {
        if (closed) throw new Error("storage domain is closed");
        return map.get(key);
      },
      entries() {
        if (closed) throw new Error("storage domain is closed");
        if (trackScans) scans += 1;
        return map.entries();
      },
      async put(key, value) {
        if (closed) throw new Error("storage domain is closed");
        if (putDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, putDelayMs));
        if (closed) throw new Error("storage domain is closed");
        if (failPut) throw new Error("simulated put failure");
        putAttempts += 1;
        if (failPutOnCall > 0 && putAttempts === failPutOnCall) {
          throw new Error("simulated put failure");
        }
        map.set(key, structuredClone(value));
      },
      async delete(key) {
        if (closed) throw new Error("storage domain is closed");
        if (failDelete) throw new Error("simulated delete failure");
        return map.delete(key);
      },
      _close() {
        closed = true;
      },
    };
  }

  function open(spec) {
    openCalls += 1;
    specs.push(spec);
    if (!omitGlobal && globalState === undefined && spec.global) {
      globalState = structuredClone(spec.global.initial);
    }
    let closed = false;
    const openedTables = new Map();
    const global = !omitGlobal && spec.global
      ? {
          get() {
            if (closed) throw new Error("storage domain is closed");
            return structuredClone(globalState);
          },
          async set(value) {
            if (closed) throw new Error("storage domain is closed");
            if (failGlobal) throw new Error("simulated global write failure");
            globalState = structuredClone(value);
          },
        }
      : undefined;
    return Promise.resolve({
      table(name) {
        if (closed) throw new Error("storage domain is closed");
        tableNames.push(name);
        if (openedTables.has(name)) return openedTables.get(name);
        let map;
        let trackScans = false;
        if (name === "categories" || name === "workspaces") {
          map = state;
          trackScans = true;
        } else {
          if (!extraTables.has(name)) extraTables.set(name, new Map());
          map = extraTables.get(name);
        }
        const tbl = makeTable(map, trackScans);
        openedTables.set(name, tbl);
        return tbl;
      },
      global,
      close() {
        if (!closed) {
          closed = true;
          for (const tbl of openedTables.values()) tbl._close();
          closeCalls += 1;
        }
        return Promise.resolve();
      },
    });
  }

  return {
    service: { open },
    specs,
    tableNames,
    get scans() { return scans; },
    get openCalls() { return openCalls; },
    get closeCalls() { return closeCalls; },
    setFailPut(value) { failPut = value; },
    failPutOn(attempt) { failPutOnCall = attempt; putAttempts = 0; },
    setFailGlobal(value) { failGlobal = value; },
    setFailDelete(value) { failDelete = value; },
    setPutDelay(ms) { putDelayMs = ms; },
    records() { return [...state.values()].map((record) => structuredClone(record)); },
    getGlobal() { return globalState === undefined ? undefined : structuredClone(globalState); },
  };
}

function runPythonAudit(cwd, extraArgs = []) {
  return spawnSync(
    "python",
    ["-X", "utf8", join(skillDir, "scripts", "audit.py"), ...extraArgs],
    { cwd, encoding: "utf8" },
  );
}

const packageJson = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8"));
const plugin = await import(pathToFileURL(join(pluginRoot, "lib", "index.js")).href);
const categoryStoreModule = await import(pathToFileURL(join(pluginRoot, "lib", "category-store.js")).href);
const archiveModule = await import(pathToFileURL(join(pluginRoot, "lib", "archive.js")).href);

describe("manifest, metadata, and artwork", () => {
  it("declares valid package metadata, exports, files, and release fields", () => {
    assert.equal(packageJson.name, "dsh-work-artifact-organizer");
    assert.equal(packageJson.version, "1.13.0");
    assert.equal(packageJson.type, "module");
    assert.equal(packageJson.author, "yc-yyds");
    assert.equal(packageJson.repository?.type, "git");
    assert.match(packageJson.repository?.url ?? "", /yc-yyds\/dsh-work-artifact-organizer/);
    assert.match(packageJson.homepage ?? "", /github\.com\/yc-yyds\/dsh-work-artifact-organizer/);
    assert.match(packageJson.bugs?.url ?? "", /github\.com\/yc-yyds\/dsh-work-artifact-organizer\/issues/);
    assert.ok(Array.isArray(packageJson.keywords) && packageJson.keywords.includes("dsh-plugin"));
    assert.equal(packageJson.exports?.["."], "./lib/index.js");
    assert.equal(packageJson.exports?.["./client"], "./lib/client.js");
    assert.equal(packageJson.exports?.["./locale/*.json"], "./locale/*.json");
    assert.equal(packageJson.icon, "./icon.svg");
    assert.deepEqual(packageJson.dsh?.client, { platform: "web", immediately: true });
    assert.equal(packageJson.engines?.node, ">=20");
    assert.match(packageJson.engines?.dsh ?? "", /^\^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    assert.equal(packageJson.dsh?.bundle?.patch, "./cordis.patch.yml");
    for (const key of [".", "./client", "./package.json", "./cordis.patch.yml", "./icon"]) {
      const target = packageJson.exports?.[key];
      assert.equal(typeof target, "string");
      assert.ok(existsSync(join(pluginRoot, target)), `exports["${key}"] resolves: ${target}`);
    }
    for (const entry of packageJson.files) {
      assert.ok(existsSync(join(pluginRoot, entry)), `files entry exists: ${entry}`);
      assert.ok(!entry.startsWith("docs/notes"), `internal notes excluded: ${entry}`);
      assert.ok(!entry.startsWith("docs/superpowers"), `internal specs excluded: ${entry}`);
    }
    for (const file of readdirSync(join(pluginRoot, "lib"))) {
      if (!file.endsWith(".js") || file === "client.js") continue;
      assert.match(readFileSync(join(pluginRoot, "lib", file), "utf8"), /^\/\/ @ts-check\b/, `lib/${file} enables @ts-check`);
    }
    assert.ok(!existsSync(join(pluginRoot, ".dsh", "skills", "work-artifact-organizer")));
    const patchText = readFileSync(join(pluginRoot, "cordis.patch.yml"), "utf8");
    assert.match(patchText, /id:\s*work-artifact-organizer\b/);
    assert.match(patchText, /name:\s*dsh-work-artifact-organizer\b/);
  });

  it("validates icon, preview SVG, and zh/en locale metadata", () => {
    const iconPath = join(pluginRoot, "icon.svg");
    assert.ok(statSync(iconPath).size <= 256 * 1024);
    const icon = readFileSync(iconPath, "utf8");
    assert.match(icon, /<svg\b[^>]*\bwidth="36"/);
    assert.match(icon, /<svg\b[^>]*\bheight="36"/);
    assert.match(icon, /<svg\b[^>]*\bviewBox="0 0 36 36"/);
    assert.doesNotMatch(icon, /<rect\b(?=[^>]*\bwidth="36")(?=[^>]*\bheight="36")/);
    assert.doesNotMatch(icon, FORBIDDEN_SVG);

    const detailImages = [];
    for (const lang of ["en", "zh"]) {
      const locale = JSON.parse(readFileSync(join(pluginRoot, "locale", `${lang}.json`), "utf8"));
      const meta = locale.meta;
      assert.ok(typeof meta.title === "string" && meta.title.trim().length > 0);
      assert.ok(meta.description.trim().length >= (lang === "zh" ? 80 : 250));
      assert.ok(meta.description.length <= 1000);
      assert.doesNotMatch(meta.description, /[`*#]|\[[^\]]+\]\(/);
      assert.match(meta.detail, /^docs\/DETAIL(?:\.[a-z-]+)?\.md$/);
      const docPath = join(pluginRoot, ...meta.detail.split("/"));
      const docLines = readFileSync(docPath, "utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      assert.equal(docLines.length, 1);
      const image = docLines[0].match(/^!\[([^\]]+)\]\(([^)]+)\)$/);
      assert.ok(image && image[1].trim().length >= 12);
      const imagePath = resolve(dirname(docPath), image[2]);
      assert.ok(imagePath.startsWith(pluginRoot + sep) && existsSync(imagePath));
      detailImages.push(imagePath);
    }
    assert.equal(new Set(detailImages).size, 1);
    const preview = readFileSync(detailImages[0], "utf8");
    assert.match(preview, /<svg\b[^>]*\bwidth="640"[^>]*\bheight="360"[^>]*\bviewBox="0 0 640 360"/);
    assert.doesNotMatch(preview, FORBIDDEN_SVG);
  });
});

describe("audit engine, parity, and edge-case fixes", () => {
  it("handles links, junctions, clean workspace, errors, and read-only guarantees", () => {
    const fixture = makeTempDir("wao-audit-");
    const cleanRoot = makeTempDir("wao-clean-");
    const emptyRoot = makeTempDir("wao-empty-");
    mkdirSync(join(fixture, ".git"));
    mkdirSync(join(fixture, "原位目录"));
    writeFileSync(join(fixture, "原位目录", "文件.txt"), "原位文件\n");
    mkdirSync(join(fixture, "学习与课程", "已列项目"), { recursive: true });
    mkdirSync(join(fixture, "学习与课程", "未列项目"), { recursive: true });
    writeFileSync(join(fixture, "学习与课程", "散件.md"), "# 散件\n");
    mkdirSync(join(fixture, "自定义区", "子项"), { recursive: true });
    mkdirSync(join(fixture, "自定义区", "已收录"), { recursive: true });
    writeFileSync(join(fixture, "自定义区", "已收录", "说明.md"), "# 内容");
    writeFileSync(join(fixture, "AGENTS.md"), "# AGENTS\n");

    let symlinkCreated = false;
    try {
      symlinkSync(join(fixture, "学习与课程", "已列项目"), join(fixture, "学习与课程", "链接项目"), "junction");
      symlinkCreated = true;
    } catch (error) {
      if (process.platform === "win32") throw error;
    }

    const indexLines = [
      "# 工作区目录（验证夹具）",
      "",
      "[学习与课程](学习与课程/)",
      "[已列项目](学习与课程/已列项目/)",
      "[缺失报告](学习与课程/已列项目/报告.docx)",
      "[缺失目录](学习与课程/不存在/)",
      ...(symlinkCreated ? ["[链接项目](学习与课程/链接项目)"] : []),
      ...(symlinkCreated ? ["[链接内文件](学习与课程/链接项目/不存在.txt)"] : []),
      "[项目内文件](自定义区/已收录/说明.md)",
      "[自定义区](自定义区/)",
      "[外链](https://example.com/x/)",
      "[锚点](#说明)",
      "[上级](../外面/)",
      "[编码路径](学习与课程/%E5%B7%B2%E5%88%97%E9%A1%B9%E7%9B%AE/)",
      "",
    ];
    writeFileSync(join(fixture, "工作区目录.md"), indexLines.join("\n"), "utf8");
    const cleanIndex = "\uFEFF# 干净目录\n";
    writeFileSync(join(cleanRoot, "工作区目录.md"), cleanIndex, "utf8");

    const before = snapshot(fixture);
    const result = plugin.auditWorkspace(fixture);
    assert.equal(result.validPaths, 4);
    assert.equal(result.invalidLinks, 2);
    assert.deepEqual(result.inPlace, ["原位目录"]);
    const expectedLines = [
      `失效 ${p("学习与课程", "已列项目", "报告.docx")}`,
      `失效 ${p("学习与课程", "不存在")}`,
      ...(symlinkCreated ? [`跳过链接 ${p("学习与课程", "链接项目")}`] : []),
      ...(symlinkCreated ? [`跳过链接 ${p("学习与课程", "链接项目", "不存在.txt")}`] : []),
      "需人工核对 ../外面/",
      "原位保留，核对用途 原位目录",
      `分类散件 ${p("学习与课程", "散件.md")}`,
      `未列项目 ${p("学习与课程", "未列项目")}`,
      ...(symlinkCreated ? [`跳过链接 ${p("学习与课程", "链接项目")}`] : []),
      `未列项目 ${p("自定义区", "子项")}`,
      "有效路径 4，失效链接 2",
    ];
    assert.equal(result.report, expectedLines.join("\n"));
    assert.equal(snapshot(fixture), before);

    const cleanResult = plugin.auditWorkspace(cleanRoot);
    assert.equal(cleanResult.report, "有效路径 0，失效链接 0");
    assert.equal(readFileSync(join(cleanRoot, "工作区目录.md"), "utf8"), cleanIndex);

    assert.throws(() => plugin.auditWorkspace(emptyRoot), /找不到工作区目录\.md/);
    assert.throws(() => plugin.auditWorkspace(join(fixture, "不存在")), /工作区根目录不存在或不是目录/);
    assert.throws(() => plugin.auditWorkspace(join(fixture, "工作区目录.md")), /工作区根目录不存在或不是目录/);

    const py = runPythonAudit(fixture);
    if (py.error?.code !== "ENOENT") {
      assert.equal(py.status, 1);
      assert.equal(normalize(py.stdout), result.report);
      const pyClean = runPythonAudit(cleanRoot);
      assert.equal(pyClean.status, 0);
      assert.equal(normalize(pyClean.stdout), cleanResult.report);
    }
  });

  it("supports indented ordered lists, non-HTTP URIs, case-insensitive skip names, and removes hardcoded BASE_CATEGORIES", () => {
    const dir = makeTempDir("wao-edge-");
    mkdirSync(join(dir, "分类甲", "项目1"), { recursive: true });
    mkdirSync(join(dir, "分类甲", "项目2"), { recursive: true });
    mkdirSync(join(dir, "校园事务", "旧目录"), { recursive: true });
    mkdirSync(join(dir, "together work"), { recursive: true });
    if (process.platform === "win32") {
      mkdirSync(join(dir, ".GIT"));
      writeFileSync(join(dir, "agents.md"), "# lower case\n");
    }
    writeFileSync(join(dir, "工作区目录.md"), [
      "# 边界测试",
      "    1. [项目1](分类甲/项目1/)",
      "\t2) [项目2](分类甲/项目2/)",
      "[邮件](mailto:user@example.com)",
      "[电话](tel:+8613800000000)",
      "[FTP](ftp://example.com/file)",
      "[内联](data:text/plain;base64,SGVsbG8=)",
      "",
    ].join("\n"), "utf8");

    const res = plugin.auditWorkspace(dir);
    assert.equal(res.invalidLinks, 0);
    assert.equal(res.validPaths, 2);
    assert.deepEqual(res.unlistedProjects, []);
    // Without BASE_CATEGORIES, unindexed folders in a non-backup root stay inPlace.
    assert.ok(res.inPlace.includes("校园事务"));
    assert.ok(res.inPlace.includes("together work"));
    if (process.platform === "win32") {
      assert.ok(!res.inPlace.includes("agents.md"));
      assert.ok(!res.inPlace.includes(".GIT"));
    }

    const py = runPythonAudit(dir);
    if (py.error?.code !== "ENOENT") {
      assert.equal(py.status, 0, py.stderr);
      assert.equal(normalize(py.stdout), res.report);
    }
  });

  it("supports custom backupDir/indexFile and matches audit.py --index/--backup-dir", () => {
    const dir = makeTempDir("wao-custom-");
    mkdirSync(join(dir, "Archive", "Research", "PaperA"), { recursive: true });
    writeFileSync(join(dir, "Archive", "INDEX.md"), "[PaperA](Research/PaperA/)\n", "utf8");
    const opts = { backupDir: "Archive", indexFile: "INDEX.md" };
    assert.deepEqual(plugin.discoverWorkspaceCategories(dir, opts), ["Research"]);
    const res = plugin.auditWorkspace(join(dir, "Archive"), opts);
    assert.equal(res.validPaths, 1);
    assert.equal(res.invalidLinks, 0);
    assert.equal(res.index, join(dir, "Archive", "INDEX.md"));

    const py = runPythonAudit(join(dir, "Archive"), ["--index", "INDEX.md", "--backup-dir", "Archive"]);
    if (py.error?.code !== "ENOENT") {
      assert.equal(py.status, 0, py.stderr);
      assert.equal(normalize(py.stdout), res.report);
    }
  });
});

describe("read-only reorganization planner", () => {
  it("computes SHA-256 hashes, detects conflicts/missing/invalid/links, and leaves disk untouched", async () => {
    const dir = makeTempDir("wao-reorg-");
    mkdirSync(join(dir, "src"), { recursive: true });
    mkdirSync(join(dir, "dest"), { recursive: true });
    const fileContent = "hello world\n";
    const expectedHash = createHash("sha256").update(fileContent).digest("hex");
    writeFileSync(join(dir, "src", "a.txt"), fileContent);
    writeFileSync(join(dir, "src", "b.txt"), "b");
    writeFileSync(join(dir, "dest", "exists.txt"), "keep");
    let linkCreated = false;
    try {
      symlinkSync(join(dir, "src"), join(dir, "linkdir"), "junction");
      linkCreated = true;
    } catch (error) {
      if (process.platform === "win32") throw error;
    }

    const before = snapshot(dir);
    const plan = await plugin.planReorganization(dir, [
      { from: "src/a.txt", to: "dest/a.txt" },
      { from: "src/b.txt", to: "dest/exists.txt" },
      { from: "src/a.txt", to: "dest/dup.txt" },
      { from: "src/b.txt", to: "dest/dup.txt" },
      { from: "src/missing.txt", to: "dest/missing.txt" },
      { from: "../outside.txt", to: "dest/out.txt" },
      ...(linkCreated ? [{ from: "linkdir/a.txt", to: "dest/fromlink.txt" }] : []),
    ]);

    assert.equal(plan.readyCount, 1);
    assert.equal(plan.conflictCount, 3);
    assert.equal(plan.errorCount, linkCreated ? 3 : 2);
    assert.equal(plan.totalFiles, 1);
    assert.equal(plan.items[0].status, "ready");
    assert.equal(plan.items[0].files[0].sha256, expectedHash);
    assert.equal(plan.items[1].status, "conflict");
    assert.equal(plan.items[2].status, "conflict");
    assert.equal(plan.items[3].status, "conflict");
    assert.equal(plan.items[4].status, "missing");
    assert.equal(plan.items[5].status, "invalid");
    if (linkCreated) assert.equal(plan.items[6].status, "linked");
    assert.match(plan.report, /只读干跑整理计划/);
    assert.equal(snapshot(dir), before);
  });
});

describe("category store, settings, and global defense", () => {
  it("validates archive settings and handles missing domain.global safely as 503", async () => {
    const { validateArchiveSettings, createCategoryStore, CategoryError, revision } = categoryStoreModule;
    assert.deepEqual(validateArchiveSettings({}), { backupDir: "备份", indexFile: "工作区目录.md" });
    assert.deepEqual(validateArchiveSettings({ backupDir: " Archive ", indexFile: " INDEX.md " }), {
      backupDir: "Archive", indexFile: "INDEX.md",
    });
    assert.throws(() => validateArchiveSettings({ backupDir: "a/b" }), { code: "bad_backup_dir" });
    assert.throws(() => validateArchiveSettings({ indexFile: "readme.txt" }), { code: "bad_index_file" });
    assert.throws(() => validateArchiveSettings({ backupDir: "same.md", indexFile: "same.md" }), { code: "bad_index_file" });

    const noGlobalStorage = createFakeStorageDomain({ omitGlobal: true });
    const store = createCategoryStore(noGlobalStorage.service);
    const list = await store.list();
    await assert.rejects(
      () => store.changeRules({ action: "settings", revision: revision(list), settings: { backupDir: "Archive", indexFile: "INDEX.md" } }, ""),
      (err) => err instanceof CategoryError && err.code === "storage_unavailable" && err.status === 503,
    );
    await store.close();
  });

  it("handles seeding, legacy preservation, persistence, settings inheritance, and resets", async () => {
    const { createCategoryStore, DEFAULT_CATEGORY_ID, DEFAULT_CATEGORY_DESCRIPTION, CategoryError, revision } = categoryStoreModule;
    const defaultCategory = { id: DEFAULT_CATEGORY_ID, name: "其他", description: DEFAULT_CATEGORY_DESCRIPTION, seq: 0 };

    const emptyShared = createFakeStorageDomain();
    const emptyWs = createFakeStorageDomain();
    const emptySettings = createFakeStorageDomain();
    const emptyRouter = {
      open(spec) {
        if (spec.name === "work_artifact_organizer") return emptyShared.service.open(spec);
        if (spec.name === "work_artifact_organizer_settings") return emptySettings.service.open(spec);
        return emptyWs.service.open(spec);
      },
    };
    const emptyStore = createCategoryStore(emptyRouter);
    const concurrent = await Promise.all([emptyStore.list(), emptyStore.list(), emptyStore.list()]);
    assert.deepEqual(concurrent, [[defaultCategory], [defaultCategory], [defaultCategory]]);
    assert.equal(emptyShared.records().length, 1);

    const rev0 = revision(await emptyStore.list());
    const savedGlobal = await emptyStore.changeRules(
      { action: "settings", revision: rev0, settings: { backupDir: "Exports", indexFile: "INDEX.md" } },
      "",
    );
    assert.deepEqual(savedGlobal.archiveSettings, { backupDir: "Exports", indexFile: "INDEX.md", inherited: false });
    assert.deepEqual(await emptyStore.getSettings("ws-1"), { backupDir: "Exports", indexFile: "INDEX.md", inherited: true });
    assert.deepEqual(Object.keys(emptyWs.specs[0].tables), ["workspaces"], "legacy workspaces domain keeps single table");
    assert.deepEqual(Object.keys(emptySettings.specs[0].tables), ["settings"], "settings use dedicated domain");

    const wsRev = revision(await emptyStore.list("ws-1"));
    const savedWs = await emptyStore.changeRules(
      { action: "settings", revision: wsRev, settings: { backupDir: "Local", indexFile: "CATALOG.md" } },
      "ws-1",
    );
    assert.deepEqual(savedWs.archiveSettings, { backupDir: "Local", indexFile: "CATALOG.md", inherited: false });
    const resetWs = await emptyStore.changeRules({ action: "settings", revision: wsRev, reset: true }, "ws-1");
    assert.deepEqual(resetWs.archiveSettings, { backupDir: "Exports", indexFile: "INDEX.md", inherited: true });

    const chosen = await emptyStore.create({ name: "研究", description: "研究文档" });
    emptyShared.setFailPut(true);
    const unchanged = await emptyStore.update({ ...chosen.category, name: " 研究 " });
    assert.deepEqual(unchanged, chosen);
    emptyShared.setFailPut(false);
    await emptyStore.remove(DEFAULT_CATEGORY_ID);
    await emptyStore.changeRules(
      { action: "settings", revision: wsRev, settings: { backupDir: "Persisted", indexFile: "WS.md" } },
      "ws-1",
    );
    await emptyStore.close();
    assert.equal(emptySettings.closeCalls, 1, "store close also closes settings domain");

    const reopened = createCategoryStore(emptyRouter);
    assert.deepEqual((await reopened.list()).map((c) => c.name), ["研究"]);
    assert.deepEqual(await reopened.getSettings(""), { backupDir: "Exports", indexFile: "INDEX.md", inherited: false });
    assert.deepEqual(await reopened.getSettings("ws-1"), { backupDir: "Persisted", indexFile: "WS.md", inherited: false });
    await reopened.close();

    const legacyRecord = { id: "legacy-id", name: "历史分类", description: "旧版本保存的分类", seq: 0 };
    const legacyStorage = createFakeStorageDomain({ categories: [legacyRecord] });
    const legacyStore = createCategoryStore(legacyStorage.service);
    assert.deepEqual(await legacyStore.list(), [legacyRecord]);
    await legacyStore.close();

    const failingStore = createCategoryStore({ open: () => Promise.reject(new Error("outage")) });
    await assert.rejects(() => failingStore.list(), (e) => e instanceof CategoryError && e.status === 503);
    await failingStore.close();
  });

  it("adopts assistant categories only when rules are uncustomized and preserves the fallback", async () => {
    const {
      createCategoryStore,
      CategoryError,
      isDefaultOnly,
    } = categoryStoreModule;
    const shared = createFakeStorageDomain();
    const ws = createFakeStorageDomain();
    const settings = createFakeStorageDomain();
    const router = {
      open(spec) {
        if (spec.name === "work_artifact_organizer") return shared.service.open(spec);
        if (spec.name === "work_artifact_organizer_settings") return settings.service.open(spec);
        return ws.service.open(spec);
      },
    };
    const store = createCategoryStore(router);

    // Workspace without own rules inherits the default-only shared rules, then saves locally.
    const wsSaved = await store.adoptCategories(
      [{ name: "研究", description: "研究文档" }, { name: "汇报", description: "汇报材料" }],
      "ws-1",
    );
    assert.deepEqual(wsSaved.added, ["研究", "汇报"]);
    assert.deepEqual(
      wsSaved.categories.map((c) => [c.name, Boolean(c.fallback)]),
      [["其他", true], ["研究", false], ["汇报", false]],
    );
    assert.equal(isDefaultOnly(wsSaved.categories), false);
    assert.equal((await store.list("ws-1")).length, 3);
    assert.deepEqual((await store.list()).map((c) => c.name), ["其他"], "shared rules stay default-only");
    const effective = await store.forSessionWithSettings("ws-1");
    assert.deepEqual(effective.records.map((c) => c.name), ["其他", "研究", "汇报"]);

    // Customized rules are never overwritten or appended to.
    await assert.rejects(
      () => store.adoptCategories([{ name: "新分类", description: "不应写入" }], "ws-1"),
      (e) => e instanceof CategoryError && e.code === "rules_customized" && e.status === 409,
    );
    assert.deepEqual((await store.list("ws-1")).map((c) => c.name), ["其他", "研究", "汇报"]);

    // Validation failures write nothing.
    await assert.rejects(() => store.adoptCategories([], "ws-2"), { code: "invalid_input" });
    await assert.rejects(
      () => store.adoptCategories([{ name: "A", description: "a" }, { name: "a", description: "b" }], "ws-2"),
      { code: "duplicate_name" },
    );
    await assert.rejects(
      () => store.adoptCategories([{ name: "其他", description: "x" }], "ws-2"),
      { code: "duplicate_name" },
    );
    await assert.rejects(
      () => store.adoptCategories([{ name: "a/b", description: "x" }], "ws-2"),
      { code: "invalid_name" },
    );
    await assert.rejects(
      () => store.adoptCategories([{ name: "研究", description: "" }], "ws-2"),
      { code: "empty_description" },
    );
    assert.equal((await store.list("ws-2")).length, 0, "failed validation writes nothing");

    // Shared rules can be adopted only while they are still default-only.
    const sharedSaved = await store.adoptCategories([{ name: "通用", description: "通用分类" }], "");
    assert.deepEqual(sharedSaved.added, ["通用"]);
    assert.deepEqual((await store.list()).map((c) => c.name), ["其他", "通用"]);
    await assert.rejects(
      () => store.adoptCategories([{ name: "新", description: "x" }], "ws-3"),
      { code: "rules_customized" },
      "workspace without own rules inherits customized shared rules",
    );

    // User-saved rules in a workspace are never overwritten either.
    await store.create({ name: "自定义", description: "用户自定义" }, "ws-4");
    await assert.rejects(
      () => store.adoptCategories([{ name: "新", description: "x" }], "ws-4"),
      { code: "rules_customized" },
    );
    assert.deepEqual((await store.list("ws-4")).map((c) => c.name), ["自定义"]);
    await store.close();

    // Storage failure surfaces as a 503 and keeps existing values.
    const failing = createFakeStorageDomain();
    const failStore = createCategoryStore(failing.service);
    await failStore.list();
    failing.setFailGlobal(true);
    await assert.rejects(
      () => failStore.adoptCategories([{ name: "新", description: "x" }], ""),
      (e) => e instanceof CategoryError && e.code === "storage_unavailable" && e.status === 503,
    );
    assert.equal((await failStore.list()).length, 1);
    await failStore.close();
  });
});

async function makeArchiveFixture(prefix) {
  const root = makeTempDir(prefix);
  const storage = createFakeStorageDomain();
  const store = categoryStoreModule.createCategoryStore(storage.service);
  await store.adoptCategories([
    { name: "研究", description: "研究文档" },
    { name: "汇报", description: "汇报材料" },
  ], "ws-a");
  const service = archiveModule.createArchiveService({ storageDomain: storage.service, categories: store });
  return { root, storage, store, service };
}

const sha256 = (content) => createHash("sha256").update(content).digest("hex");

describe("verified archive service", () => {
  it("lets foreground reads pass a pending search while holding later writes", async () => {
    const root = makeTempDir("wao-search-lanes-");
    const storage = createFakeStorageDomain();
    const settings = { backupDir: "备份", indexFile: "工作区目录.md" };
    let unblock, entered;
    const pending = new Promise(resolve => { unblock = resolve; });
    const started = new Promise(resolve => { entered = resolve; });
    let first = true;
    let wrote = false;
    const service = archiveModule.createArchiveService({
      storageDomain: storage.service,
      categories: {
        getSettings: async () => {
          if (first) { first = false; entered(); await pending; }
          return settings;
        },
        forSessionWithSettings: async () => {
          wrote = true;
          return { settings, records: [{ name: "研究", id: "r" }] };
        },
      },
    });
    let timer;
    try {
      writeFileSync(join(root, "数据.md"), "样本");
      const search = service.search("ws-a", root, "样本");
      await started;
      const list = service.library("ws-a", root);
      const writing = service.archive({ workspaceId: "ws-a", workspacePath: root, category: "研究", project: "集合", source: "数据.md" });
      const view = await Promise.race([list, new Promise(resolve => { timer = setTimeout(() => resolve(null), 3000); })]);
      assert.equal(view?.stats.tracked, 0);
      assert.equal(wrote, false);
      unblock();
      assert.equal((await search).scanned, 0);
      assert.equal((await writing).status, "archived");
    } finally {
      clearTimeout(timer);
      unblock();
      await service.close();
    }
  });

  it("keeps a v1 ledger readable if publishing a segment fails, then reopens the committed segments", async () => {
    const root = makeTempDir("wao-segments-");
    const settings = { backupDir: "备份", indexFile: "工作区目录.md" };
    const categories = {
      getSettings: async () => settings,
      forSessionWithSettings: async () => ({ settings, records: [{ id: "r", name: "研究" }] }),
    };
    const head = "workspace:big";
    const rows = new Map();
    let interrupt = false;
    const table = {
      get: key => rows.get(key),
      put: async (key, value) => {
        if (interrupt && key === head) throw new Error("head write failed");
        rows.set(key, archiveModule.parseLedger(value));
      },
      delete: async key => rows.delete(key),
    };
    const open = () => archiveModule.createArchiveService({
      storageDomain: { open: async () => ({ table: () => table }) }, categories,
    });
    const args = { workspaceId: "big", workspacePath: root, category: "研究", project: "校验" };
    let service = open();
    try {
      writeFileSync(join(root, "旧.md"), "原有内容");
      const first = await service.archive({ ...args, source: "旧.md" });
      const old = rows.get(head);
      old.archives = Array.from({ length: 10000 }, (_, i) =>
        ({ ...first.archive, id: "id" + i, groupId: "group" + i }));
      writeFileSync(join(root, "新.md"), "不同内容");
      const batch = [{ ...args, source: "新.md" }];
      interrupt = true;
      await assert.rejects(() => service.archiveMany(batch), { code: "archive_store_failed" });
      assert.equal(rows.size, 1);
      assert.equal(rows.get(head).version, 1);
      assert.equal(rows.get(head).archives.length, 10000);
      assert.equal(existsSync(join(root, "备份", "研究", "校验", "新.md")), false);
      interrupt = false;
      await service.archiveMany(batch);
      assert.equal(rows.get(head).segments.length, 5);
      assert.equal(rows.get(head).archives.length, 1);
      await service.close();
      service = open();
      const reopened = await service.library("big", root, undefined, { number: 201 });
      assert.equal(reopened.stats.tracked, 10001);
      assert.equal(reopened.archives.length, 1);
      const result = await service.archiveMany(batch);
      assert.equal(result[0].status, "duplicate");
      assert.equal(rows.size, 6);
      rows.delete([...rows.keys()].find(key => key.startsWith("segment:")));
      await assert.rejects(() => service.library("big", root), /ledger/);
    } finally { await service.close(); }
  });

  it("commits one batch, rolls back failed writes and keeps versions on one page", async () => {
    const { root, store, service, storage } = await makeArchiveFixture("wao-batch-");
    try {
      const base = { workspaceId: "ws-a", workspacePath: root, category: "研究", project: "项目", sessionId: "s" };
      const items = Array.from({ length: 52 }, (_, i) => {
        const source = "样本" + i + ".md";
        writeFileSync(join(root, source), "测试内容" + i);
        return { ...base, source, name: i === 1 ? "样本0.md" : source };
      });
      const index = join(root, "备份", "工作区目录.md");
      mkdirSync(join(root, "备份"));
      writeFileSync(index, "原目录\n");
      storage.setFailPut(true);
      await assert.rejects(() => service.archiveMany(items.slice(0, 2)), { code: "archive_store_failed" });
      assert.equal(readFileSync(index, "utf8"), "原目录\n");
      assert.equal((await service.library("ws-a", root)).stats.files, 0);
      storage.setFailPut(false);
      const result = await service.archiveMany([...items, items[0], { ...base, source: "不存在.md" }]);
      assert.equal(result[1].version, 2);
      assert.equal(result[52].status, "duplicate");
      assert.equal(result[53].status, "failed");
      const page = options => service.library("ws-a", root, undefined, options);
      const first = await page({ number: 1 });
      assert.equal(first.revision, 1);
      assert.equal(first.archives.length, 50);
      assert.equal(first.page.groups, 51);
      const last = await page({ number: 500, type: "text", session: "s" });
      assert.equal(last.page.number, 2);
      assert.deepEqual(last.archives.map(r => r.version), [2, 1]);
      assert.equal((await page({ session: "other" })).archives.length, 0);
      assert.equal((await page({ mode: "history", number: 2 })).operations.length, 3);
      assert.equal((await service.library("ws-a", root)).archives.length, 52);
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("invalidates changed text, isolates cached workspaces and reports unreadable PDFs", async () => {
    const { root, store, service } = await makeArchiveFixture("wao-cached-");
    try {
      const other = makeTempDir("wao-other-");
      for (const dir of [root, other]) mkdirSync(join(dir, "备份"));
      const file = join(root, "备份", "测试.md");
      writeFileSync(file, "原文");
      writeFileSync(join(other, "备份", "测试.md"), "外部");
      const find = (word, path = root) => service.search("ws-a", path, word);
      assert.equal((await find("原文")).readCount, 1);
      assert.equal((await find("原文")).cacheHits, 1);
      writeFileSync(file, "已改写");
      assert.equal((await find("原文")).results.length, 0);
      assert.equal((await find("已改写", other)).cacheHits, 0);
      writeFileSync(join(root, "备份", "破损.pdf"), "invalid");
      assert.equal((await find("正文")).skippedPdfs, 1);
      assert.equal((await find("破损")).results.length, 1);
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("highlights two inline changes after a Unicode character and keeps separate blocks", async () => {
    const { compareLines } = await import("../lib/versions.js");
    const diff = compareLines("📍甲18区9号\n保留\n删除", "📍甲27区5号\n保留");
    assert.deepEqual(diff.pairs[0], { from: 0, to: 1, before: [[2, 4], [5, 6]], after: [[2, 4], [5, 6]] });
    assert.equal(diff.pairs[1].from, 2);
    assert.equal(diff.pairs[1].to, undefined);
  });

  it("archives with verification, version chains, dedupe, index entries, search, preview, operations and stats", async () => {
    const { root, store, service } = await makeArchiveFixture("wao-archive-core-");
    try {
      const draft = join(root, "草稿");
      mkdirSync(draft, { recursive: true });
      const report = join(draft, "报告.md");
      const reportV1 = "# 报告\n销售额 增长 12%，独有苹果。\n";
      const reportV2 = "# 报告\n销售额 增长 20%，独有香蕉。\n";
      writeFileSync(report, reportV1, "utf8");
      writeFileSync(join(root, "工作区目录.md"), "# 工作区目录\n", "utf8");
      const base = {
        workspaceId: "ws-a", workspacePath: root, category: "研究", project: "项目甲",
        sessionId: "session-42", sessionTitle: "季度复盘",
      };

      const first = await service.archive({ ...base, source: "草稿/报告.md" });
      assert.equal(first.status, "archived");
      assert.equal(first.version, 1);
      assert.equal(first.verified, true);
      assert.equal(first.archive.sha256, sha256(reportV1));
      assert.equal(first.archive.sessionId, "session-42");
      assert.equal(first.archive.sessionTitle, "季度复盘");
      assert.equal(first.archive.archivedRel, "备份/研究/项目甲/报告.md");
      const archivedV1 = join(root, "备份", "研究", "项目甲", "报告.md");
      assert.equal(readFileSync(archivedV1, "utf8"), reportV1);
      const indexPath = join(root, "备份", "工作区目录.md");
      const indexAfterFirst = readFileSync(indexPath, "utf8");
      assert.match(decodeURIComponent(indexAfterFirst), /\[研究 \/ 项目甲 \/ 报告\.md\]\(研究\/项目甲\/报告\.md\) — 第 1 版/);

      // The identical intact source is not copied twice and the index is untouched.
      const duplicate = await service.archive({ ...base, source: "草稿/报告.md" });
      assert.equal(duplicate.status, "duplicate");
      assert.equal(duplicate.indexUpdated, false);
      assert.equal(duplicate.archive.id, first.archive.id);
      assert.equal(readFileSync(indexPath, "utf8"), indexAfterFirst);
      assert.equal(readdirSync(join(root, "备份", "研究", "项目甲")).filter((name) => name.startsWith("报告")).length, 1);

      // New content under the same logical name becomes the next version.
      writeFileSync(report, reportV2, "utf8");
      const second = await service.archive({ ...base, source: "草稿/报告.md" });
      assert.equal(second.status, "archived");
      assert.equal(second.version, 2);
      assert.equal(second.groupId, first.groupId);
      assert.equal(second.archive.archivedRel, "备份/研究/项目甲/报告 (v2).md");
      assert.equal(readFileSync(join(root, second.archive.archivedRel), "utf8"), reportV2);
      assert.equal(readFileSync(archivedV1, "utf8"), reportV1, "v1 stays immutable");
      const indexAfterSecond = readFileSync(indexPath, "utf8");
      assert.match(decodeURIComponent(indexAfterSecond), /报告\.md\).*第 1 版/);
      assert.match(decodeURIComponent(indexAfterSecond), /报告 \(v2\)\.md\).*第 2 版/);

      // Explicit continuation keeps the same group even when the filename differs.
      writeFileSync(join(draft, "附注.txt"), "附注 内容\n", "utf8");
      const third = await service.archive({
        ...base, source: "草稿/附注.txt", name: "附注.txt", previousArchiveId: second.archive.id,
      });
      assert.equal(third.status, "archived");
      assert.equal(third.version, 3);
      assert.equal(third.groupId, first.groupId);
      assert.equal(third.archive.fileName, "附注.txt");
      assert.equal(third.archive.archivedRel, "备份/研究/项目甲/附注 (v3).txt");
      assert.ok(existsSync(join(root, third.archive.archivedRel)));

      // Text preview by record id, with the old version kept readable.
      const preview = await service.preview("ws-a", root, { id: first.archive.id });
      assert.equal(preview.kind, "text");
      assert.equal(preview.version, 1);
      assert.equal(preview.truncated, false);
      assert.match(preview.text, /独有苹果/);
      assert.doesNotMatch(preview.text, /独有香蕉/);

      // Full-text search: content-only term, filename+content term, no match.
      const contentHit = await service.search("ws-a", root, "苹果");
      assert.equal(contentHit.results.length, 1);
      assert.equal(contentHit.results[0].archiveId, first.archive.id);
      assert.equal(contentHit.results[0].matchedContent, true);
      assert.match(contentHit.results[0].snippet, /苹果/);
      const combinedHit = await service.search("ws-a", root, "报告 香蕉");
      assert.ok(combinedHit.results.some((hit) => hit.archiveId === second.archive.id && hit.matchedContent));
      const noHit = await service.search("ws-a", root, "绝对不存在的关键词xyz");
      assert.equal(noHit.results.length, 0);
      await assert.rejects(() => service.search("ws-a", root, "   "), { code: "invalid_query" });

      // Image preview and unsupported binary preview.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nQAAAABJRU5ErkJggg==", "base64");
      writeFileSync(join(draft, "图片.png"), png);
      const image = await service.archive({ ...base, source: "草稿/图片.png", category: "汇报", project: "方案" });
      const imagePreview = await service.preview("ws-a", root, { rel: image.archive.relFromBackup });
      assert.equal(imagePreview.kind, "image");
      assert.equal(imagePreview.mime, "image/png");
      assert.match(imagePreview.dataUrl, /^data:image\/png;base64,/);
      writeFileSync(join(draft, "数据.bin"), Buffer.from([0, 1, 2, 3]));
      const binary = await service.archive({ ...base, source: "草稿/数据.bin", category: "汇报", project: "方案" });
      const binaryPreview = await service.preview("ws-a", root, { id: binary.archive.id });
      assert.equal(binaryPreview.kind, "unsupported");
      assert.equal(binaryPreview.reason, "unsupported_format");

      const library = await service.library("ws-a", root);
      assert.equal(library.stats.tracked, 5);
      assert.equal(library.stats.files, 5);
      assert.equal(library.stats.categories, 2);
      assert.equal(library.stats.projects, 2);
      assert.equal(library.stats.sessions, 1);
      assert.equal(library.stats.versionGroups, 1);
      assert.equal(library.stats.untracked, 0);
      assert.equal(library.stats.bytes, Buffer.byteLength(reportV1) + Buffer.byteLength(reportV2)
        + Buffer.byteLength("附注 内容\n") + png.length + 4);
      assert.equal(library.stats.operations, 6);
      assert.deepEqual(library.archives.map((item) => item.version), [1, 1, 3, 2, 1]);
      assert.ok(library.archives.every((item) => item.exists === true));
      assert.equal(library.operations[0].status, "success");
      assert.ok(library.operations.some((item) => item.status === "duplicate"));
      assert.deepEqual(library.byCategory.map((item) => item.name).sort(), ["汇报", "研究"].sort());
      assert.equal(library.byCategory.find((item) => item.name === "汇报").files, 2);

      // Input and path boundaries.
      await assert.rejects(() => service.preview("ws-a", root, { rel: "../工作区目录.md" }), { code: "invalid_path" });
      await assert.rejects(() => service.preview("ws-a", root, { rel: "研究/项目甲/不存在.md" }), { code: "not_found" });
      await assert.rejects(() => service.archive({ ...base, source: "../outside.txt" }), { code: "source_outside_workspace" });
      await assert.rejects(() => service.archive({ ...base, source: "备份/研究/项目甲/报告.md" }), { code: "source_in_archive" });
      await assert.rejects(
        () => service.archive({ ...base, source: "草稿/报告.md", project: "../逃逸" }),
        (e) => e instanceof categoryStoreModule.CategoryError && e.field === "project",
      );
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("previews the recorded copy after changing the archive folder, even with a name collision", async () => {
    const { root, store, service } = await makeArchiveFixture("wao-history-");
    try {
      writeFileSync(join(root, "报告.md"), "原先的归档");
      const { archive } = await service.archive({
        workspaceId: "ws-a", workspacePath: root, source: "报告.md", category: "研究", project: "项目甲",
      });
      await store.changeRules({
        action: "settings", revision: categoryStoreModule.revision(await store.list("ws-a")),
        settings: { backupDir: "新目录", indexFile: "目录.md" },
      }, "ws-a");
      mkdirSync(join(root, "新目录", "研究", "项目甲"), { recursive: true });
      writeFileSync(join(root, "新目录", archive.relFromBackup), "同名的另一份文件");
      const historical = await service.preview("ws-a", root, { id: archive.id });
      assert.equal(historical.text, "原先的归档");
      assert.equal(historical.relFromWorkspace, archive.archivedRel);
      const current = await service.preview("ws-a", root, { rel: archive.relFromBackup });
      assert.equal(current.text, "同名的另一份文件");
      assert.equal(current.archiveId, undefined);
      assert.equal((await service.library("ws-a", root)).archives[0].exists, true);
      rmSync(join(root, archive.archivedRel));
      assert.equal((await service.library("ws-a", root)).archives[0].exists, false);
      await assert.rejects(() => service.preview("ws-a", root, { id: archive.id }), { code: "not_found" });
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("ranks late path matches above earlier body hits and skips unnecessary content reads", async () => {
    const { root, store, service } = await makeArchiveFixture("wao-ranking-");
    try {
      const dir = join(root, "备份", "研究", "项目甲");
      mkdirSync(dir, { recursive: true });
      for (let i = 0; i < 105; i++) writeFileSync(join(dir, "a-" + i + ".txt"), "needle");
      writeFileSync(join(dir, "z-needle.txt"), "other");
      const ranked = await service.search("ws-a", root, "项目甲 needle");
      assert.equal(ranked.results.length, 50);
      assert.equal(ranked.results[0].name, "z-needle.txt");
      assert.equal(ranked.results[0].matchedContent, false);
      assert.equal(ranked.results[1].matchedContent, true);
      assert.equal(ranked.truncated, true);
      for (let i = 0; i < 55; i++) writeFileSync(join(dir, "z-needle-" + i + ".txt"), "other");
      const paths = await service.search("ws-a", root, "needle");
      assert.equal(paths.readCount, 0);
      assert.equal(paths.results.length, 50);
      assert.ok(paths.results.every((hit) => hit.name.includes("needle")));
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("restores without overwriting, validates hashes, compares arbitrary versions and filters before ranking", async () => {
    const { root, store, service } = await makeArchiveFixture("wao-versions-");
    try {
      const base = { workspaceId: "ws-a", workspacePath: root, category: "研究", project: "项目", source: "资料.md" };
      const file = join(root, base.source);
      const ids = [];
      for (const n of [1, 2, 3]) {
        writeFileSync(file, "相同开头\n内容 " + n + "\n共同结尾");
        ids.push((await service.archive(base)).archive);
      }
      const diff = await service.compare("ws-a", root, ids[0].id, ids[2].id);
      assert.deepEqual(diff.changes, [
        { kind: "remove", line: 2, text: "内容 1" }, { kind: "add", line: 2, text: "内容 3" },
      ]);
      const copies = await Promise.all([1, 2].map(() => service.restore("ws-a", root, ids[0].id)));
      assert.notEqual(copies[0].rel, copies[1].rel);
      for (const { rel } of copies) assert.match(readFileSync(join(root, rel), "utf8"), /内容 1/);
      assert.match(readFileSync(file, "utf8"), /内容 3/);
      assert.equal((await service.library("ws-a", root)).operations[0].action, "restore");
      const dir = join(root, "备份", "研究", "项目");
      for (let i = 0; i < 55; i++) writeFileSync(join(dir, "match" + i + ".txt"), "");
      writeFileSync(join(dir, "match.PDF"), "pdf fixture");
      const hit = await service.search("ws-a", root, "match", undefined, "pdf");
      assert.deepEqual(hit.results.map(f => f.name), ["match.PDF"]);
      assert.equal((await service.search("ws-a", root, "", undefined, "pdf")).results.length, 1);
      await assert.rejects(service.search("ws-a", root, "", undefined, "bogus"), { code: "invalid_input" });
      writeFileSync(join(root, ids[0].archivedRel), "tampered");
      await assert.rejects(service.restore("ws-a", root, ids[0].id), { code: "integrity_mismatch" });
      await assert.rejects(service.compare("ws-a", root, ids[0].id, ids[1].id), { code: "integrity_mismatch" });
      assert.equal(readdirSync(join(root, "已恢复成果")).length, 2);

      const office = [];
      for (const text of ["初稿", "定稿"]) {
        writeFileSync(join(root, "报告.docx"), makeZip([["word/document.xml",
          "<w:document><w:p><w:r><w:t>" + text + "</w:t></w:r></w:p></w:document>"]]));
        office.push((await service.archive({ ...base, source: "报告.docx" })).archive.id);
      }
      const wordDiff = await service.compare("ws-a", root, ...office);
      assert.equal(wordDiff.kind, "text");
      assert.deepEqual(wordDiff.changes.map(change => change.text), ["初稿","定稿"]);
      await assert.rejects(service.compare("ws-a", root, ids[1].id, office[0]), { code: "invalid_pair" });
      const binary = [];
      for (const body of ["example","example-pdf"]) {
        writeFileSync(join(root, "其他.pdf"), body);
        binary.push((await service.archive({ ...base, source: "其他.pdf" })).archive.id);
      }
      assert.deepEqual(await service.compare("ws-a", root, ...binary), { kind: "binary", same: false, sizeDelta: 4 });
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("allows only selected workspace outputs, rejects stale plans, and persists the opt-in per workspace", async () => {
    const { createCollection, outputPaths } = await import("../lib/collection.js");
    const { root, service, store, storage } = await makeArchiveFixture("wao-pick-");
    try {
      const presented = ["one.md","two.txt","keys.env","secret.txt","../outside.md","备份/x.md",".git/info.md"];
      for (const file of presented.slice(0,4)) writeFileSync(join(root, file), file);
      const events = [
        { type: "tool/call", data: { turn: 1, callId: "c", name: "write", arguments: '{"path":"good.docx"}' } },
        { type: "tool/result", data: { turn: 1, message: { toolCallId: "c" } } },
        { type: "tool/call", data: { turn: 1, callId: "d", name: "edit", arguments: '{"path":"fail.md"}' } },
        { type: "tool/result", data: { turn: 1, message: { toolCallId: "d", isError: true } } },
        { type: "deliverables/presented", data: { turn: 2, files: presented.map(path => ({path})) } },
      ];
      assert.deepEqual(outputPaths(events, 1), ["good.docx"]);
      const query = {
        listSessions: async () => ["s1","s2"].map(id => ({header:{id}})),
        readSession: async id => { assert.equal(id, "s1"); return {events}; },
      };
      const access = { ownerOf: id => id === "s1" ? "ws-a" : "ws-b", pathOf: () => root };
      const c = createCollection({ get: () => query }, access, store, service);
      const plan = await c.scan("ws-a", root);
      assert.deepEqual(plan.items.map(x => x.source),["one.md","two.txt"]);
      assert.ok(!existsSync(join(root, "备份")));
      const request = { token: plan.token, ids: [plan.items[0].id] };
      await assert.rejects(c.commit("ws-b", root, request), {code:"stale_plan"});
      assert.equal((await c.commit("ws-a", root, request)).archived, 1);
      await assert.rejects(c.commit("ws-a", root, request), {code:"stale_plan"});
      assert.equal((await service.library("ws-a", root)).stats.tracked, 1);
      const updated = await c.scan("ws-a", root);
      writeFileSync(join(root,"two.txt"),"changed after preview");
      const result = await c.commit("ws-a", root, {token: updated.token, ids:[updated.items[1].id]});
      assert.equal(result.failures[0].code,"candidate_changed");
      const paths = Array.from({ length: 103 }, (_, i) => "output-" + i + ".md");
      for (const path of paths) writeFileSync(join(root, path), path);
      events.splice(0, events.length, { type: "deliverables/presented", data: { files: paths.map(path => ({path})) } });
      const firstPage = await c.scan("ws-a", root);
      const secondPage = await c.scan("ws-a", root, undefined, firstPage.next);
      assert.equal(firstPage.items.length, 100);
      assert.equal(secondPage.next, null);
      assert.deepEqual([...firstPage.items, ...secondPage.items].map(item => item.source), paths);
      assert.equal((await c.options("ws-a", root)).enabled,false);
      await c.options("ws-a",root,{enabled:true,revision:0});
      await assert.rejects(c.options("ws-a",root,{enabled:false,revision:0}), {code:"rules_changed"});
      const second = archiveModule.createArchiveService({storageDomain:storage.service,categories:store});
      assert.equal((await second.automatic("ws-a",root)).enabled,true);
      assert.equal((await second.automatic("ws-b",root)).enabled,false);
      assert.equal((await second.automatic("ws-a",join(root,"other"))).enabled,false);
      await second.close();
    } finally {
      await service.close();
      await store.close();
    }
  });

  it("verifies copies, reverts failed transactions, detects tampering, and blocks links", async () => {
    const { root, store, service, storage } = await makeArchiveFixture("wao-archive-tx-");
    try {
      const draft = join(root, "资料");
      mkdirSync(draft, { recursive: true });
      const source = join(draft, "易碎.txt");
      writeFileSync(source, "第一版内容", "utf8");
      const base = { workspaceId: "ws-a", workspacePath: root, category: "研究", project: "项目甲" };
      const first = await service.archive({ ...base, source: "资料/易碎.txt" });

      const clean = await service.verify("ws-a", root);
      const compact = await service.verify("ws-a", root, undefined, true);
      assert.deepEqual(compact.summary, clean.summary);
      assert.deepEqual(compact.records, []);
      assert.equal(clean.summary.allOk, true);
      assert.equal(clean.summary.total, 1);
      assert.equal(clean.records[0].status, "ok");
      assert.equal(clean.records[0].sourceStatus, "same");

      // Tampering with the archived copy is reported, not silently accepted.
      const archivedV1 = join(root, first.archive.archivedRel);
      writeFileSync(archivedV1, "被篡改的副本", "utf8");
      const tampered = await service.verify("ws-a", root);
      const findings = await service.verify("ws-a", root, undefined, true);
      assert.deepEqual(findings.records, tampered.records.filter(record => !record.ok));
      assert.equal(tampered.summary.allOk, false);
      assert.equal(tampered.summary.copiesModified, 1);
      assert.equal(tampered.records[0].status, "modified");
      assert.equal(tampered.records[0].actualSha256, sha256("被篡改的副本"));

      // A damaged duplicate must not block creating a fresh verified version.
      const second = await service.archive({ ...base, source: "资料/易碎.txt" });
      assert.equal(second.status, "archived");
      assert.equal(second.version, 2);
      assert.equal(second.archive.archivedRel, "备份/研究/项目甲/易碎 (v2).txt");
      rmSync(join(root, second.archive.archivedRel));
      const missingCopy = await service.verify("ws-a", root);
      assert.equal(missingCopy.summary.copiesMissing, 1);
      assert.equal(missingCopy.summary.copiesModified, 1);
      assert.equal(missingCopy.summary.copiesOk, 0);

      // Failed ledger persistence rolls back both the copied file and index.
      writeFileSync(join(draft, "回滚.txt"), "事务文件", "utf8");
      const indexPath = join(root, "备份", "工作区目录.md");
      const beforeIndex = readFileSync(indexPath, "utf8");
      const beforeFiles = readdirSync(join(root, "备份", "研究", "项目甲")).sort();
      storage.setFailPut(true);
      await assert.rejects(
        () => service.archive({ ...base, source: "资料/回滚.txt" }),
        (e) => e instanceof categoryStoreModule.CategoryError && e.code === "archive_store_failed" && e.status === 503,
      );
      assert.equal(readFileSync(indexPath, "utf8"), beforeIndex);
      assert.deepEqual(readdirSync(join(root, "备份", "研究", "项目甲")).sort(), beforeFiles);
      storage.setFailPut(false);
      const libraryAfterFailure = await service.library("ws-a", root);
      assert.equal(libraryAfterFailure.stats.tracked, 2);
      assert.deepEqual(readdirSync(join(root, "备份", "研究", "项目甲")).sort(), beforeFiles);

      // After storage recovers, the same operation succeeds cleanly.
      const recovered = await service.archive({ ...base, source: "资料/回滚.txt" });
      assert.equal(recovered.status, "archived");
      assert.equal(recovered.version, 1);
      assert.ok(existsSync(join(root, recovered.archive.archivedRel)));

      // An index that is a directory is rejected before creating a copy.
      const brokenRoot = makeTempDir("wao-archive-broken-");
      mkdirSync(join(brokenRoot, "资料"), { recursive: true });
      writeFileSync(join(brokenRoot, "资料", "新.txt"), "不会归档", "utf8");
      mkdirSync(join(brokenRoot, "备份", "工作区目录.md"), { recursive: true });
      await assert.rejects(
        () => service.archive({
          workspaceId: "ws-a", workspacePath: brokenRoot, category: "研究", project: "项目甲", source: "资料/新.txt",
        }),
        { code: "linked_path" },
      );
      assert.equal(readdirSync(join(brokenRoot, "备份")).includes("研究"), false);

      // A link component inside the workspace is never followed for reading.
      const outside = makeTempDir("wao-archive-outside-");
      writeFileSync(join(outside, "outside.txt"), "外部文件", "utf8");
      symlinkSync(outside, join(root, "链接目录"), "junction");
      await assert.rejects(
        () => service.archive({ ...base, source: "链接目录/outside.txt" }),
        { code: "linked_path" },
      );
    } finally {
      await service.close();
      await store.close();
    }
  });
});

describe("persistent text index, local helpers, and visual compare security", () => {
  const pyCmd = process.platform === "win32" ? "python" : "python3";
  function probePython() {
    const probe = spawnSync(
      pyCmd,
      ["-I", "-B", "-c", "import importlib.util as u, json; print(json.dumps({m: bool(u.find_spec(m)) for m in ['defusedxml','pymupdf','PIL','rapidocr_onnxruntime']}))"],
      { encoding: "utf8" },
    );
    if (probe.status !== 0) return null;
    try { return JSON.parse(probe.stdout.trim()); } catch { return null; }
  }

  function packPair(left, right) {
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32BE(left.length);
    return Buffer.concat([prefix, left, right]);
  }

  it("persists text index across restarts, preserves LRU-evicted disk entries, clears cleanly, and keeps cache warm after archive writes", async () => {
    const { SearchCache } = await import(pathToFileURL(join(pluginRoot, "lib", "catalog.js")).href);
    const { TextIndex } = await import(pathToFileURL(join(pluginRoot, "lib", "index-cache.js")).href);

    // 1) LRU eviction must not drop valid disk entries sharing the same bucket.
    const bucketOf = (value) => {
      let n = 0;
      for (let i = 0; i < value.length; i++) n = (31 * n + value.charCodeAt(i)) | 0;
      return (n ^ (n >>> 16)) & 127;
    };
    const byBucket = new Map();
    let sameBucket = [];
    for (let i = 0; i < 600; i++) {
      const rel = `备份/研究/项目/文档-${i}.md`;
      const b = bucketOf(rel);
      const list = byBucket.get(b) ?? [];
      list.push(rel);
      byBucket.set(b, list);
      if (list.length === 3) { sameBucket = list; break; }
    }
    assert.equal(sameBucket.length, 3);
    const [relA, relB, relC] = sameBucket;
    const disk = createFakeStorageDomain();
    const tinyCache = new SearchCache(4096, 1);
    const idx1 = new TextIndex(disk.service, tinyCache);
    const scope = JSON.stringify(["ws-lru", "/tmp/ws", "备份"]);
    const fileA = { relFromWorkspace: relA, stamp: "1/1/10/100/100" };
    const fileB = { relFromWorkspace: relB, stamp: "1/2/10/100/100" };
    const fileC = { relFromWorkspace: relC, stamp: "1/3/10/100/100" };
    await idx1.prepare(scope, [fileA, fileB]);
    idx1.put(fileA, { text: "文档甲内容" });
    assert.equal(await idx1.save(), true);
    idx1.put(fileB, { text: "文档乙内容" });
    assert.equal(tinyCache.evicted, true);
    assert.equal(tinyCache.entries.has(relA), false);
    assert.equal(await idx1.save(), true);

    const reopenedCache = new SearchCache();
    const idx2 = new TextIndex(disk.service, reopenedCache);
    await idx2.prepare(scope, [fileA, fileB]);
    assert.equal(idx2.get(fileA)?.text, "文档甲内容");
    assert.equal(idx2.get(fileB)?.text, "文档乙内容");
    assert.equal(idx2.hits, 2);
    await idx2.close();

    // Modified/removed disk entries are still pruned when merging a dirty bucket.
    const fileAChanged = { relFromWorkspace: relA, stamp: "1/1/12/200/200" };
    await idx1.prepare(scope, [fileAChanged, fileB, fileC]);
    idx1.put(fileC, { text: "文档丙内容" });
    assert.equal(await idx1.save(), true);
    const idx3 = new TextIndex(disk.service, new SearchCache());
    await idx3.prepare(scope, [fileA, fileB, fileC], false, undefined, "ws-lru");
    assert.equal(idx3.get(fileA), undefined);
    assert.equal(idx3.get(fileB)?.text, "文档乙内容");
    assert.equal(idx3.get(fileC)?.text, "文档丙内容");
    // Cross-workspace invalidation must not evict another workspace's same relative path.
    idx3.invalidate("ws-other", [relB]);
    assert.equal(idx3.get(fileB)?.text, "文档乙内容");
    idx3.invalidate("ws-lru", [relB]);
    assert.equal(idx3.get(fileB), undefined);
    // Clearing with an unavailable storage domain must still flush RAM cache.
    const failingIdx = new TextIndex({ open: async () => { throw new Error("storage down"); } }, new SearchCache());
    await failingIdx.prepare(scope, [fileC], false, undefined, "ws-lru");
    failingIdx.put(fileC, { text: "临时内存" });
    assert.equal(failingIdx.cache.entries.size, 1);
    await failingIdx.prepare(scope, [fileC], true, undefined, "ws-lru");
    assert.equal(failingIdx.failed, true);
    assert.equal(failingIdx.cache.entries.size, 0);
    await idx3.close();
    await idx1.close();

    // 2) Full service restart reuse, build/clear actions, .env exclusion, and warm cache across writeState().
    const root = makeTempDir("wao-index-persist-");
    const storage = createFakeStorageDomain();
    const settings = { backupDir: "备份", indexFile: "工作区目录.md" };
    const categories = {
      getSettings: async () => settings,
      forSessionWithSettings: async () => ({ settings, records: [{ id: "r", name: "研究" }] }),
    };
    mkdirSync(join(root, "备份", "研究", "甲"), { recursive: true });
    writeFileSync(join(root, "备份", "研究", "甲", "说明.md"), "持久化检索关键词苹果", "utf8");
    writeFileSync(join(root, "备份", "研究", "甲", "secrets.md"), "SECRET_TOKEN=不可持久化", "utf8");
    writeFileSync(join(root, "新增草稿.md"), "第二份归档内容香蕉", "utf8");

    let service = archiveModule.createArchiveService({ storageDomain: storage.service, categories });
    try {
      const built = await service.search("ws-p", root, "", undefined, "", "build");
      assert.equal(built.persisted, true);
      assert.equal(built.indexed, 1);

      // Archiving a new file must not wipe unchanged RAM cache entries.
      const archived = await service.archive({
        workspaceId: "ws-p", workspacePath: root, category: "研究", project: "甲", source: "新增草稿.md",
      });
      assert.equal(archived.status, "archived");
      const warmHit = await service.search("ws-p", root, "苹果");
      assert.equal(warmHit.results.length, 1);
      assert.equal(warmHit.cacheHits, 1);
      assert.equal(warmHit.diskHits, 0);
      await service.close();

      // Restart simulation: persisted files reuse disk chunks; secrets.md is never persisted.
      service = archiveModule.createArchiveService({ storageDomain: storage.service, categories });
      const afterRestart = await service.search("ws-p", root, "苹果");
      assert.equal(afterRestart.results.length, 1);
      assert.equal(afterRestart.diskHits, 2);
      assert.equal(afterRestart.readCount, 1);

      // Clearing the index drops persisted chunks; next restart reads all 3 text files from disk.
      const cleared = await service.search("ws-p", root, "", undefined, "", "clear");
      assert.equal(cleared.cleared, true);
      await service.close();

      service = archiveModule.createArchiveService({ storageDomain: storage.service, categories });
      const afterClear = await service.search("ws-p", root, "苹果");
      assert.equal(afterClear.results.length, 1);
      assert.equal(afterClear.diskHits, 0);
      assert.equal(afterClear.readCount, 3);
    } finally {
      await service.close();
    }
  });

  it("refuses workspace-shadowed executables in local-tools", async () => {
    const { executable } = await import(pathToFileURL(join(pluginRoot, "lib", "local-tools.js")).href);
    const root = makeTempDir("wao-shadow-");
    const fakeTool = process.platform === "win32" ? "pdftotext.exe" : "pdftotext";
    const fakePath = join(root, fakeTool);
    writeFileSync(fakePath, "not-an-executable", { mode: 0o755 });
    const prevPath = process.env.PATH;
    process.env.PATH = `${root}${process.platform === "win32" ? ";" : ":"}${prevPath || ""}`;
    try {
      const resolved = await executable(root, "pdftotext");
      if (resolved !== null) {
        const rel = relative(root, resolved);
        assert.ok(rel.startsWith("..") || rel.includes(":"), `must resolve outside workspace: ${resolved}`);
      }
    } finally {
      process.env.PATH = prevPath;
    }
  });

  it("compares OOXML layout/chart properties via office.py or falls back cleanly when defusedxml is absent", async () => {
    const { analyze } = await import(pathToFileURL(join(pluginRoot, "lib", "local-tools.js")).href);
    const root = makeTempDir("wao-office-py-");
    const py = probePython();
    const docA = makeZip([
      ["word/document.xml",
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri"/><w:sz w:val="22"/><w:color w:val="111111"/></w:rPr><w:t>Hello</w:t></w:r></w:p></w:body></w:document>`],
      ["word/charts/chart1.xml",
        `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Sheet1!$B$2</c:f><c:numCache><c:pt idx="0"><c:v>10</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`],
    ]);
    const docB = makeZip([
      ["word/document.xml",
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Georgia"/><w:sz w:val="28"/><w:color w:val="CC0000"/></w:rPr><w:t>Hello</w:t></w:r></w:p></w:body></w:document>`],
      ["word/charts/chart1.xml",
        `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart><c:ser><c:val><c:numRef><c:f>Sheet1!$B$2</c:f><c:numCache><c:pt idx="0"><c:v>25</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`],
    ]);

    const res = await analyze(root, "office", packPair(docA, docB));
    if (!py || !py.defusedxml) {
      assert.equal(res.reason, "layout_tool");
      return;
    }
    assert.ok(Array.isArray(res.changes) && res.changes.length >= 4);
    const fields = new Set(res.changes.map((c) => c.field));
    assert.ok(fields.has("font"));
    assert.ok(fields.has("size"));
    assert.ok(fields.has("color"));
    assert.ok(fields.has("align"));
    assert.ok(fields.has("point"));
    const malformed = await analyze(root, "office", Buffer.from("bad"));
    assert.equal(malformed.reason, "layout_failed");
  });

  it("blocks dangerous Office packages in render.py and renders cached PDF visual diffs", async () => {
    const { analyze } = await import(pathToFileURL(join(pluginRoot, "lib", "local-tools.js")).href);
    const root = makeTempDir("wao-render-py-");
    const py = probePython();
    const cleanDocx = makeZip([
      ["word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ok</w:t></w:r></w:p></w:body></w:document>`],
    ]);
    const maliciousVariants = [
      makeZip([
        ["word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`],
        ["word/vbaProject.bin", "macro-payload"],
      ]),
      makeZip([
        ["word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`],
        ["word/_rels/document.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x" Target="https://evil.example/a" TargetMode="External"/></Relationships>`],
      ]),
      makeZip([
        ["word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:instrText>DDEAUTO cmd /c calc</w:instrText></w:body></w:document>`],
      ]),
      makeZip([
        ["word/document.xml", `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`],
        ["word/activeX/activeX1.xml", `<ax/>`],
      ]),
      makeZip([["word/document.xml", `<w:document/>`]], { encrypted: true }),
    ];

    if (!py || !py.defusedxml) {
      const res = await analyze(root, "visual", packPair(cleanDocx, maliciousVariants[0]), undefined, 0);
      assert.equal(res.reason, "visual_missing");
      return;
    }

    // Positive check: cleanDocx passes inspect_package() while every malicious variant raises.
    const positiveCheck = spawnSync(
      pyCmd,
      ["-I", "-B", "-c", "import sys, importlib.util; spec=importlib.util.spec_from_file_location('r', sys.argv[1]); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); print(m.inspect_package(sys.stdin.buffer.read()))", join(pluginRoot, "lib", "render.py")],
      { input: cleanDocx },
    );
    assert.equal(positiveCheck.status, 0);
    assert.equal(positiveCheck.stdout.toString("utf8").trim(), "docx");

    for (const bad of maliciousVariants) {
      const res = await analyze(root, "visual", packPair(cleanDocx, bad), undefined, 0);
      assert.equal(res.reason, "visual_blocked");
    }

    // Verify archive.compare(..., visualPage) surfaces visual_blocked and cleans up temp cache dirs.
    const { store, service } = await makeArchiveFixture("wao-visual-block-");
    const wsRoot = makeTempDir("wao-visual-ws-");
    try {
      mkdirSync(join(wsRoot, "稿件"), { recursive: true });
      writeFileSync(join(wsRoot, "稿件", "方案.docx"), cleanDocx);
      const v1 = await service.archive({
        workspaceId: "ws-a", workspacePath: wsRoot, category: "研究", project: "视觉", source: "稿件/方案.docx",
      });
      writeFileSync(join(wsRoot, "稿件", "方案.docx"), maliciousVariants[0]);
      const v2 = await service.archive({
        workspaceId: "ws-a", workspacePath: wsRoot, category: "研究", project: "视觉", source: "稿件/方案.docx",
      });
      const compared = await service.compare("ws-a", wsRoot, v1.archive.id, v2.archive.id, undefined, 0);
      assert.equal(compared.kind, "visual");
      assert.equal(compared.visual.reason, "visual_blocked");
    } finally {
      await service.close();
      await store.close();
    }

    // Verify cached-PDF fast path renders identical page 1 and changed page 2 without launching Office.
    if (py.pymupdf && py.PIL) {
      const cacheDir = makeTempDir("wao-pdf-cache-");
      const gen = spawnSync(
        pyCmd,
        ["-I", "-B", "-c", [
          "import sys, pymupdf",
          "d1 = pymupdf.open()",
          "p1 = d1.new_page(width=200, height=200); p1.draw_rect(pymupdf.Rect(10,10,80,80), fill=(0,0,0))",
          "p2 = d1.new_page(width=200, height=200); p2.draw_rect(pymupdf.Rect(10,10,80,80), fill=(0,0,0))",
          "d1.save(sys.argv[1])",
          "d2 = pymupdf.open()",
          "q1 = d2.new_page(width=200, height=200); q1.draw_rect(pymupdf.Rect(10,10,80,80), fill=(0,0,0))",
          "q2 = d2.new_page(width=200, height=200); q2.draw_rect(pymupdf.Rect(10,10,160,160), fill=(1,0,0))",
          "d2.save(sys.argv[2])",
        ].join("\n"), join(cacheDir, "a.pdf"), join(cacheDir, "b.pdf")],
        { encoding: "utf8" },
      );
      assert.equal(gen.status, 0);
      const page1 = await analyze(root, "visual", Buffer.alloc(0), undefined, 0, cacheDir);
      assert.equal(page1.page, 1);
      assert.equal(page1.total, 2);
      assert.equal(page1.changed, 0);
      assert.match(page1.before, /^data:image\/png;base64,/);
      const page2 = await analyze(root, "visual", Buffer.alloc(0), undefined, 1, cacheDir);
      assert.equal(page2.page, 2);
      assert.equal(page2.total, 2);
      assert.ok(page2.changed > 0);
      assert.match(page2.mask, /^data:image\/png;base64,/);
    }
  });

  it("handles ocr.py text-layer extraction and malformed PDF fail-closed behavior", async () => {
    const { analyze } = await import(pathToFileURL(join(pluginRoot, "lib", "local-tools.js")).href);
    const root = makeTempDir("wao-ocr-py-");
    const py = probePython();
    const broken = await analyze(root, "ocr", Buffer.from("not-a-pdf"));
    if (!py || !py.pymupdf) {
      assert.equal(broken.reason, "pdf_ocr_tool");
      return;
    }
    assert.equal(broken.reason, "pdf_ocr_failed");
    const gen = spawnSync(
      pyCmd,
      ["-I", "-B", "-c", "import sys, pymupdf; d=pymupdf.open(); p=d.new_page(); p.insert_text((50,50),'Embedded PDF text layer 2026'); sys.stdout.buffer.write(d.tobytes())"],
    );
    assert.equal(gen.status, 0);
    const parsed = await analyze(root, "ocr", gen.stdout);
    assert.ok(Array.isArray(parsed.pages) && parsed.pages.length === 1);
    assert.match(parsed.pages[0], /Embedded PDF text layer 2026/);
    assert.deepEqual(parsed.ocrPages, []);
  });
});

describe("plugin runtime, routes, tools, and disposers", () => {
  it("registers skill, 5 tools, 15 routes, archive library APIs, new archive contract, files list, rules, and cleans up", async () => {
    const fixture = makeTempDir("wao-rt-fix-");
    const cleanRoot = makeTempDir("wao-rt-clean-");
    const backupDir = join(fixture, "备份");
    mkdirSync(join(backupDir, "科研", "项目甲", "子目录"), { recursive: true });
    writeFileSync(join(backupDir, "科研", "项目甲", "报告.md"), "# 报告\n");
    writeFileSync(join(backupDir, "科研", "项目甲", "子目录", "深层.txt"), "deep");
    writeFileSync(join(backupDir, "工作区目录.md"), "[项目甲](科研/项目甲/)\n", "utf8");
    writeFileSync(join(cleanRoot, "工作区目录.md"), "# empty\n", "utf8");

    let ensureCalls = 0;
    const disposed = { skill: false, tools: [] };
    const registered = { skills: [], tools: [], effects: [], injects: [] };
    const storage = createFakeStorageDomain();
    const scopedStorage = createFakeStorageDomain();
    const settingsStorage = createFakeStorageDomain();
    const routes = new Map();
    const disposedRoutes = [];
    const workspaces = [
      { id: "A", title: "项目A", defaultEnvironmentId: "A" },
      { id: "B", title: "项目B", defaultEnvironmentId: "B" },
    ];
    let titledSession = null;
    let failingTitleSession = null;
    const services = {
      connection: {
        fetch: {
          register(route) {
            routes.set(route.path, route);
            return () => {
              routes.delete(route.path);
              disposedRoutes.push(route.path);
            };
          },
        },
      },
      workspaceRegistry: {
        list: () => workspaces,
        get: (id) => workspaces.find((item) => item.id === id),
        environments: { mainDirectory: (id) => (id === "A" ? fixture : cleanRoot) },
        resolveBySession: (id) => workspaces.find((item) => id === "session-" + item.id),
        findByMainDirectory: async (cwd) => (cwd === fixture ? [workspaces[0]] : []),
      },
      sessionTitle: {
        get(session) {
          if (session === failingTitleSession) throw new Error("simulated title outage");
          return { title: "自动读取的会话标题" };
        },
      },
    };

    const fakeCtx = {
      skills: { register(skill) { registered.skills.push(skill); return () => { disposed.skill = true; }; } },
      tools: { register(tool) { registered.tools.push(tool); return () => { disposed.tools.push(tool.name); }; } },
      workingDirectory: { async ensure() { ensureCalls += 1; return fixture; } },
      storageDomain: {
        open(spec) {
          if (spec.name === "work_artifact_organizer") return storage.service.open(spec);
          if (spec.name === "work_artifact_organizer_settings") return settingsStorage.service.open(spec);
          return scopedStorage.service.open(spec);
        },
      },
      get(key) { return services[key]; },
      inject(deps, cb) { registered.injects.push([...deps]); return cb(fakeCtx); },
      effect(fn, label) { registered.effects.push({ label, dispose: fn() }); },
    };

    plugin.apply(fakeCtx);

    assert.equal(registered.skills.length, 1);
    assert.equal(registered.skills[0].metadata.version, packageJson.version);
    assert.equal(registered.skills[0].metadata.origin, "bundled");
    assert.equal(registered.tools.length, 5);
    const auditTool = registered.tools.find((t) => t.name === "work_artifact_audit");
    const catTool = registered.tools.find((t) => t.name === "work_artifact_categories");
    const saveTool = registered.tools.find((t) => t.name === "work_artifact_save_categories");
    const reorgTool = registered.tools.find((t) => t.name === "work_artifact_plan_reorg");
    const archiveTool = registered.tools.find((t) => t.name === "work_artifact_archive");
    assert.ok(auditTool && catTool && saveTool && reorgTool && archiveTool);

    const catRes = await catTool.execute({}, {});
    assert.equal(catRes.backupDir, "备份");
    assert.equal(catRes.indexFile, "工作区目录.md");
    assert.equal(catRes.fallbackCategory, "其他");
    assert.equal(catRes.customized, false);
    const renderedCat = catTool.output.render({}, catRes)[0].text;
    assert.match(renderedCat, /\[Summary\] backupDir="备份"/);
    assert.match(renderedCat, /work_artifact_save_categories/);

    // Assistant-chosen categories become formal workbench rules when uncustomized.
    const sessionExec = { agent: { session: { header: { id: "session-A" } } } };
    const savedWs = await saveTool.execute({
      categories: [{ name: "研究", description: "研究文档" }, { name: "汇报", description: "汇报材料" }],
    }, sessionExec);
    assert.equal(savedWs.saved, true);
    assert.equal(savedWs.savedTo, "workspace");
    assert.deepEqual(savedWs.added, ["研究", "汇报"]);
    assert.deepEqual(savedWs.categories.map((c) => c.name), ["其他", "研究", "汇报"]);
    assert.ok(savedWs.categories.every((c) => typeof c.name === "string" && typeof c.description === "string" && !("id" in c)));
    assert.equal(savedWs.fallbackCategory, "其他");
    assert.equal(savedWs.customized, true);
    assert.equal(savedWs.backupDir, "备份");
    assert.equal(savedWs.indexFile, "工作区目录.md");
    const renderedSaved = saveTool.output.render({}, savedWs)[0].text;
    assert.match(renderedSaved, /保存为工作台的正式分类规则/);
    assert.match(renderedSaved, /研究/);

    // A second save must not overwrite user-visible rules.
    await assert.rejects(
      () => saveTool.execute({ categories: [{ name: "新分类", description: "不应写入" }] }, sessionExec),
      (e) => e.code === "rules_customized" && e.status === 409,
    );
    const afterReject = await catTool.execute({}, sessionExec);
    assert.equal(afterReject.customized, true);
    assert.deepEqual(afterReject.categories.map((c) => c.name), ["其他", "研究", "汇报"]);
    assert.match(catTool.output.render({}, afterReject)[0].text, /The work_artifact_save_categories tool refuses to overwrite rules/);
    assert.equal((await catTool.execute({}, {})).customized, false, "workspace save does not change shared rules");

    // The workbench list route immediately shows the saved rules.
    const visible = await callRoute("list", { workspaceId: "A", clientVersion: packageJson.version });
    assert.equal(visible.status, 200);
    assert.equal(visible.body.customized, true);
    assert.deepEqual(visible.body.categories.map((c) => c.name), ["其他", "研究", "汇报"]);

    // Without a workspace the same tool saves to the shared rules.
    const savedShared = await saveTool.execute({ categories: [{ name: "通用", description: "通用分类" }] }, {});
    assert.equal(savedShared.savedTo, "shared");
    assert.deepEqual(savedShared.added, ["通用"]);
    assert.equal(savedShared.customized, true);
    assert.deepEqual((await catTool.execute({}, {})).categories.map((c) => c.name), ["其他", "通用"]);
    assert.deepEqual((await catTool.execute({}, sessionExec)).categories.map((c) => c.name), ["其他", "研究", "汇报"]);
    await assert.rejects(
      () => saveTool.execute({ categories: [{ name: "另一个", description: "x" }] }, {}),
      (e) => e.code === "rules_customized" && e.status === 409,
    );
    assert.deepEqual((await catTool.execute({}, {})).categories.map((c) => c.name), ["其他", "通用"]);
    // A workspace without own rules inherits the now-customized shared rules, so saving is refused there too.
    const inherited = await callRoute("list", { workspaceId: "B", includeWorkspaces: true });
    assert.equal(inherited.body.customized, true);
    assert.deepEqual(inherited.body.categories, []);
    await assert.rejects(
      () => saveTool.execute({ categories: [{ name: "新分类", description: "x" }] }, { agent: { session: { header: { id: "session-B" } } } }),
      (e) => e.code === "rules_customized" && e.status === 409,
    );

    const abort = new AbortController();
    const pendingAudit = auditTool.execute({ root: backupDir }, { signal: abort.signal });
    abort.abort();
    await assert.rejects(pendingAudit, { name: "AbortError" });
    await auditTool.execute({ root: backupDir }, {});
    assert.equal(ensureCalls, 0);

    const reorgRes = await reorgTool.execute({ root: backupDir, operations: [{ from: "科研/项目甲/报告.md", to: "科研/项目甲/报告2.md" }] }, {});
    assert.equal(reorgRes.readyCount, 1);
    assert.equal(reorgRes.items[0].files.length, 1);

    async function callRoute(routeName, payload) {
      const path = `/api/work-artifact-organizer/categories/${routeName}`;
      const res = await routes.get(path).fetch(new Request(`http://dsh.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }));
      assert.equal(res.headers.get("cache-control"), "no-store");
      return { status: res.status, body: await res.json() };
    }
    async function callArchive(routeName, payload) {
      const path = `/api/work-artifact-organizer/archive/${routeName}`;
      const res = await routes.get(path).fetch(new Request(`http://dsh.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      }));
      assert.equal(res.headers.get("cache-control"), "no-store");
      return { status: res.status, body: await res.json() };
    }

    const mismatch = await callRoute("create", { clientVersion: "1.5.1", name: "X", description: "Y" });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.error.code, "version_mismatch");

    const listRes = await callRoute("list", { includeWorkspaces: true, clientVersion: packageJson.version });
    assert.equal(listRes.status, 200);
    assert.deepEqual(listRes.body.archiveSettings, { backupDir: "备份", indexFile: "工作区目录.md", inherited: false });

    // /archive clean contract: no fake categories/revision/fallbackId
    const archRes = await callRoute("archive", { workspaceId: "A", clientVersion: packageJson.version });
    assert.equal(archRes.status, 200);
    assert.equal(archRes.body.ok, true);
    assert.equal("categories" in archRes.body, false);
    assert.equal("revision" in archRes.body, false);
    assert.equal("fallbackId" in archRes.body, false);
    assert.deepEqual(archRes.body.archive.settings, { backupDir: "备份", indexFile: "工作区目录.md" });
    const proj = archRes.body.archive.groups[0].projects[0];
    assert.equal(proj.name, "项目甲");
    assert.equal(proj.totalEntries, 2);
    assert.deepEqual(proj.files.map((f) => [f.name, f.kind]), [["子目录", "dir"], ["报告.md", "file"]]);
    assert.ok(typeof proj.files[1].size === "number" && proj.files[1].size > 0);

    // The workbench can fetch just the cards and then one project's direct
    // entries. No file details should be returned for a collapsed project.
    const summary = await callRoute("archive", { workspaceId: "A", view: "summary" });
    const { files, totalEntries, ...card } = proj;
    assert.deepEqual(summary.body.archive.audit, archRes.body.archive.audit);
    assert.deepEqual(summary.body.archive.groups, [{ name: "科研", projects: [card] }]);
    const detail = { workspaceId: "A", view: "project", root: backupDir, category: "科研", project: "项目甲" };
    assert.deepEqual((await callRoute("archive", detail)).body.archive, { files, totalEntries });
    for (const change of [
      { category: ".." }, { project: "../项目甲" }, { project: "子目录" },
      { project: proj.path }, { root: cleanRoot }, { workspaceId: "B" },
    ]) {
      assert.equal((await callRoute("archive", { ...detail, ...change })).body.error.code, "project_unavailable");
    }
    mkdirSync(join(cleanRoot, "未索引", "其他项目"), { recursive: true });
    const other = { ...detail, workspaceId: "B", root: cleanRoot, category: "未索引", project: "其他项目" };
    assert.equal((await callRoute("archive", other)).body.error.code, "project_unavailable");
    writeFileSync(join(cleanRoot, "工作区目录.md"), "[项目](未索引/其他项目)\n", "utf8");
    assert.deepEqual((await callRoute("archive", other)).body.archive, { files: [], totalEntries: 0 });
    symlinkSync(cleanRoot, join(backupDir, "科研", "联接"), "junction");
    assert.equal((await callRoute("archive", { ...detail, project: "联接" })).body.error.code, "linked_path");

    for (let i = 0; i < 50; i++) writeFileSync(join(proj.path, i + ".txt"), "direct");
    const updated = (await callRoute("archive", detail)).body.archive;
    assert.equal(updated.totalEntries, 52);
    assert.equal(updated.files.length, 50);

    // The assistant archives through the verified transaction tool; session
    // attribution comes from the DSH execution context. This runs after the
    // legacy browse assertions so the new archive copy does not shift their
    // expected group ordering.
    writeFileSync(join(fixture, "待归档.md"), "# 待归档\n全文搜索关键词：星辰大海\n", "utf8");
    const archived = await archiveTool.execute({
      source: "待归档.md", category: "研究", project: "项目乙", sessionTitle: "测试会话",
    }, sessionExec);
    assert.match(archived.report, /已归档并完成复制后完整性校验：备份\/研究\/项目乙\/待归档\.md/);
    assert.match(archived.report, /第 1 版/);
    assert.match(archived.report, /session-A/);
    assert.ok(existsSync(join(fixture, "备份", "研究", "项目乙", "待归档.md")));
    assert.ok(existsSync(join(fixture, "待归档.md")), "the source stays in place");

    // Archive workbench endpoints: library, full-text search, preview, verify.
    const lib = await callArchive("library", { workspaceId: "A", clientVersion: packageJson.version });
    assert.equal(lib.status, 200);
    assert.equal(lib.body.ok, true);
    assert.equal(lib.body.library.stats.tracked, 1);
    assert.equal(lib.body.library.stats.files, 53);
    assert.equal(lib.body.library.stats.untracked, 52);
    assert.equal(lib.body.library.archives[0].sessionId, "session-A");
    assert.equal(lib.body.library.archives[0].sessionTitle, "测试会话");
    assert.equal(lib.body.library.operations[0].action, "archive");
    assert.equal(lib.body.library.operations[0].status, "success");
    const recordedId = lib.body.library.archives[0].id;
    const contentSearch = await callArchive("search", { workspaceId: "A", query: "星辰大海" });
    assert.equal(contentSearch.status, 200);
    assert.equal(contentSearch.body.search.results.length, 1);
    assert.equal(contentSearch.body.search.results[0].archiveId, recordedId);
    assert.equal(contentSearch.body.search.results[0].matchedContent, true);
    const textPreview = await callArchive("preview", { workspaceId: "A", id: recordedId });
    assert.equal(textPreview.status, 200);
    assert.equal(textPreview.body.preview.kind, "text");
    assert.match(textPreview.body.preview.text, /星辰大海/);
    const integrity = await callArchive("verify", { workspaceId: "A" });
    assert.equal(integrity.status, 200);
    assert.equal(integrity.body.integrity.summary.allOk, true);
    assert.equal(integrity.body.integrity.summary.total, 1);

    // The DSH sessionTitle service supplies live generated/renamed titles.
    // Explicit tool input still wins, and a title-service failure never blocks
    // archiving or loses the session id.
    titledSession = { header: { id: "session-live-title" } };
    writeFileSync(join(fixture, "自动标题.md"), "# 自动读取会话标题\n", "utf8");
    const titledArchive = await archiveTool.execute({
      source: "自动标题.md", category: "研究", project: "项目乙",
    }, { agent: { session: titledSession } });
    assert.match(titledArchive.report, /自动读取的会话标题/);
    assert.match(titledArchive.report, /session-live-title/);
    failingTitleSession = { header: { id: "session-title-outage" } };
    writeFileSync(join(fixture, "标题服务异常.md"), "# 标题服务不可用\n", "utf8");
    const outageArchive = await archiveTool.execute({
      source: "标题服务异常.md", category: "研究", project: "项目乙",
    }, { agent: { session: failingTitleSession } });
    assert.match(outageArchive.report, /session-title-outage/);
    const titledLibrary = await callArchive("library", { workspaceId: "A" });
    const byName = (name) => titledLibrary.body.library.archives.find((record) => record.fileName === name);
    assert.equal(byName("待归档.md").sessionTitle, "测试会话");
    assert.equal(byName("自动标题.md").sessionTitle, "自动读取的会话标题");
    assert.equal(byName("自动标题.md").sessionId, "session-live-title");
    assert.equal(byName("标题服务异常.md").sessionTitle, "");
    assert.equal(byName("标题服务异常.md").sessionId, "session-title-outage");

    // Office Open XML documents are searchable and previewable as extracted
    // plain text without any third-party dependency or disk extraction.
    const officeDir = join(backupDir, "研究", "项目丙");
    mkdirSync(officeDir, { recursive: true });
    writeFileSync(join(officeDir, "成果报告.docx"), makeZip([
      ["word/document.xml", "<w:document><w:body>"
        + "<w:p><w:r><w:t>Word正文</w:t></w:r><w:r><w:t xml:space=\"preserve\"> 关键词：麒麟文档</w:t></w:r></w:p>"
        + "<w:p><w:r><w:t>第二段 &amp; 转义</w:t></w:r></w:p>"
        + "</w:body></w:document>"],
    ]));
    writeFileSync(join(officeDir, "数据表.xlsx"), makeZip([
      ["xl/sharedStrings.xml", "<sst><si><t>季度</t></si><si><t>麒麟表格</t></si></sst>"],
      ["xl/worksheets/sheet1.xml", "<worksheet><sheetData>"
        + "<row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"C1\" t=\"s\"><v>1</v></c></row>"
        + "<row r=\"2\"><c r=\"A2\"><v>42</v></c></row>"
        + "</sheetData></worksheet>"],
    ]));
    writeFileSync(join(officeDir, "演示稿.pptx"), makeZip([
      ["ppt/slides/slide1.xml", "<p:sld><p:cSld><p:spTree><p:sp><p:txBody>"
        + "<a:p><a:r><a:t>麒麟演示</a:t></a:r></a:p>"
        + "<a:p><a:r><a:t>第二页标题</a:t></a:r></a:p>"
        + "</p:txBody></p:sp></p:spTree></p:cSld></p:sld>"],
    ]));
    writeFileSync(join(officeDir, "损坏.docx"), Buffer.from("not a zip document"));

    const officeSearch = await callArchive("search", { workspaceId: "A", query: "麒麟" });
    assert.equal(officeSearch.status, 200);
    assert.equal(officeSearch.body.search.results.length, 3);
    const officeHit = (name) => officeSearch.body.search.results.find((result) => result.name === name);
    assert.equal(officeHit("成果报告.docx").matchedContent, true);
    assert.match(officeHit("成果报告.docx").snippet, /麒麟文档/);
    assert.equal(officeHit("数据表.xlsx").matchedContent, true);
    assert.match(officeHit("数据表.xlsx").snippet, /麒麟表格/);
    assert.equal(officeHit("演示稿.pptx").matchedContent, true);
    assert.match(officeHit("演示稿.pptx").snippet, /麒麟演示/);
    const wordPreview = await callArchive("preview", { workspaceId: "A", rel: "研究/项目丙/成果报告.docx" });
    assert.equal(wordPreview.body.preview.kind, "text");
    assert.equal(wordPreview.body.preview.extracted, "office");
    assert.match(wordPreview.body.preview.text, /第二段 & 转义/);
    assert.match(wordPreview.body.preview.text, /Word正文/);
    const excelPreview = await callArchive("preview", { workspaceId: "A", rel: "研究/项目丙/数据表.xlsx" });
    assert.equal(excelPreview.body.preview.kind, "text");
    assert.equal(excelPreview.body.preview.extracted, "office");
    assert.match(excelPreview.body.preview.text, /季度\t\t麒麟表格/);
    assert.match(excelPreview.body.preview.text, /42/);
    const slidePreview = await callArchive("preview", { workspaceId: "A", rel: "研究/项目丙/演示稿.pptx" });
    assert.equal(slidePreview.body.preview.kind, "text");
    assert.equal(slidePreview.body.preview.extracted, "office");
    assert.match(slidePreview.body.preview.text, /麒麟演示/);
    assert.match(slidePreview.body.preview.text, /第二页标题/);
    const brokenPreview = await callArchive("preview", { workspaceId: "A", rel: "研究/项目丙/损坏.docx" });
    assert.equal(brokenPreview.body.preview.kind, "unsupported");
    assert.equal(brokenPreview.body.preview.reason, "unsupported_format");
    const noWorkspace = await callArchive("library", { workspaceId: "missing" });
    assert.equal(noWorkspace.status, 404);
    assert.equal(noWorkspace.body.error.code, "workspace_unavailable");

    // Rules import/fallback + revision lock
    const wsList = (await callRoute("list", { workspaceId: "A" })).body;
    const ruleFile = { version: 1, fallbackCategory: "待定", categories: [{ name: "成果", description: "d1" }, { name: "待定", description: "d2" }] };
    const prev = await callRoute("rules", { workspaceId: "A", action: "preview", mode: "replace", revision: wsList.revision, file: ruleFile });
    assert.deepEqual(prev.body.changes.added, ["成果", "待定"]);
    const imp = await callRoute("rules", { workspaceId: "A", action: "import", mode: "replace", revision: wsList.revision, file: ruleFile });
    assert.equal(imp.status, 200);
    assert.equal((await callRoute("rules", { workspaceId: "A", action: "import", mode: "replace", revision: wsList.revision, file: ruleFile })).status, 409);

    assert.equal(registered.effects.length, 23);
    assert.equal(routes.size, 15);
    assert.deepEqual(Object.keys(scopedStorage.specs[0].tables), ["workspaces"]);
    assert.ok(scopedStorage.specs.some((spec) => spec.name === "work_artifact_organizer_archive" && spec.tables.ledger));
    assert.deepEqual(Object.keys(settingsStorage.specs[0].tables), ["settings"]);
    await Promise.all(registered.effects.map((e) => Promise.resolve(e.dispose())));
    assert.equal(storage.closeCalls, 1);
    assert.ok(scopedStorage.specs.some((spec) => spec.name === "work_artifact_organizer_text_index" && spec.tables.chunks));
    assert.equal(scopedStorage.closeCalls, 3);
    assert.equal(settingsStorage.closeCalls, 1);
    assert.equal(disposed.skill, true);
    assert.deepEqual(
      [...disposed.tools].sort(),
      [
        "work_artifact_archive", "work_artifact_audit", "work_artifact_categories",
        "work_artifact_plan_reorg", "work_artifact_save_categories",
      ],
    );
    assert.equal(routes.size, 0);
    assert.equal(disposedRoutes.length, 15);
  });

  it("survives inherited-rule storage outage after deleting last local rule", async () => {
    const blocked = createFakeStorageDomain();
    const isolatedRoutes = new Map();
    const isolatedEffects = [];
    const workspaces = [{ id: "A", title: "A", defaultEnvironmentId: "A" }];
    plugin.apply({
      skills: { register() {} },
      tools: { register() {} },
      effect(fn) { isolatedEffects.push(fn()); },
      get(key) {
        return key === "workspaceRegistry"
          ? { list: () => workspaces, get: (id) => workspaces.find((w) => w.id === id) }
          : { fetch: { register(r) { isolatedRoutes.set(r.path.split("/").pop(), r.fetch); } } };
      },
      storageDomain: {
        open(spec) {
          if (spec.name === "work_artifact_organizer") throw new Error("simulated outage");
          return blocked.service.open(spec);
        },
      },
    });
    const call = async (key, body) => (await isolatedRoutes.get(key)(new Request("http://dsh.test/", {
      method: "POST", body: JSON.stringify({ workspaceId: "A", ...body }),
    }))).json();
    const created = await call("create", { name: "本地", description: "说明" });
    const removed = await call("delete", { id: created.category.id });
    assert.ok(removed.ok && removed.inheritanceUnavailable);
    await Promise.all(isolatedEffects.map((d) => Promise.resolve(d)));
  });
});

describe("client workbench bundle contract", () => {
  it("loads without build, exposes decomposed components, tab dirty guard, new features, and matching dicts", async () => {
    const clientPath = join(pluginRoot, "lib", "client.js");
    const clientSource = readFileSync(clientPath, "utf8");
    const builderPath = join(pluginRoot, "scripts", "build-client.mjs");
    if (existsSync(join(pluginRoot, "src", "client")) && existsSync(builderPath)) {
      const { buildClientBundle } = await import(pathToFileURL(builderPath).href);
      assert.equal(normalize(clientSource), normalize(buildClientBundle(pluginRoot)), "lib/client.js matches src/client/");
    }
    assert.ok(clientSource.includes(`const CLIENT_VERSION = "${packageJson.version}"`));
    assert.match(clientSource, /const API_BASE = "api\/work-artifact-organizer\/categories"/);
    for (const fnName of [
      "requestJson",
      "copyText",
      "renderPortal",
      "useArchiveScan",
      "WorkspaceHeader",
      "CategoryList",
      "CategoryForm",
      "ArchivePanel",
      "ArchiveBrowseView",
      "ArchiveLibrary",
      "ArchivePreviewModal",
      "ArchiveSearchResults",
      "groupArchiveVersions",
      "ProjectFiles",
      "AuditPanel",
      "RulesPanel",
      "buildUnlistedIndexMarkdown",
      "buildAuditFixPrompt",
      "requestCopyShared",
    ]) {
      assert.match(clientSource, new RegExp(`function ${fnName}\\(`), `client defines ${fnName}`);
    }
    assert.doesNotMatch(clientSource, /background:#ddd|background:white;/, "dark-mode hardcoded CSS removed");
    assert.match(clientSource, /target\.kind === "tab"/);
    assert.match(clientSource, /page === "categories" && dirty/);
    assert.match(clientSource, /type:\s*"copyShared"/);
    assert.match(clientSource, /autoCategories/);
    assert.match(clientSource, /wa-auto-section/);
    assert.match(clientSource, /ArchiveLibrary/);
    assert.match(clientSource, /apiArchive\("library"/);
    assert.match(clientSource, /apiArchive\("preview"/);
    assert.match(clientSource, /apiArchive\("search"/);
    assert.match(clientSource, /apiArchive\("verify"/);
    assert.match(clientSource, /\.wa-library-card/);
    assert.match(clientSource, /\.wa-library-tabs/);
    assert.doesNotMatch(clientSource, /99_其他|is-fallback|payload\.fallbackCategory|\.wa-list-empty\b/);

    let def = null;
    vm.runInNewContext(
      clientSource,
      { window: { __ModuleLoader__: { load(d) { def = d; } } } },
      { filename: clientPath },
    );
    assert.equal(def?.id, "dsh-work-artifact-organizer");

    const fakeReact = {
      useMemo: (f) => f(),
      createElement: (type, props, ...children) => ({ type, props, children }),
      useEffect: () => {},
      useRef: (v) => ({ current: v }),
      useState: (v) => [typeof v === "function" ? v() : v, () => {}],
    };
    const fakeReactDOM = { createPortal: (node, container) => ({ type: "portal", node, container }) };
    const reqs = [];
    const clientExports = def.factory((spec) => {
      reqs.push(spec);
      if (spec === "react") return fakeReact;
      if (spec === "react-dom") return fakeReactDOM;
      throw new Error(`unexpected require: ${spec}`);
    });
    assert.deepEqual(reqs, ["react", "react-dom"]);
    assert.deepEqual([...clientExports.inject], ["slots", "locale"]);

    const effects = [];
    const locales = new Map();
    const owners = [];
    const slots = [];
    clientExports.apply({
      effect(fn, label) { const dispose = fn(); effects.push({ label, dispose }); return dispose; },
      locale: {
        register(ns, dicts) { locales.set(ns, dicts); return () => locales.delete(ns); },
        bind(ns) { return (key) => locales.get(ns)?.zh?.[key] ?? key; },
      },
      slots: {
        inject(owner, cb) { owners.push(owner); return cb(); },
        register(spec, component) { slots.push({ spec, component }); return () => {}; },
      },
    });
    assert.deepEqual(owners, ["main", "sidebar.panellist"]);
    const dicts = locales.get("dsh-work-artifact-organizer");
    assert.deepEqual(Object.keys(dicts.zh).sort(), Object.keys(dicts.en).sort());
    for (const key of [
      "archive.sort", "archive.files", "archive.unlistedOnly", "audit.copyIndexMd", "audit.copyFixPrompt",
      "rules.settings", "rules.backupDir", "rules.indexFile", "rules.resetSettings",
      "auto.heading", "workspace.copyShared", "loadError.backToShared", "workspace.defaultHint",
      "archive.library.title", "archive.library.latest", "archive.library.showHistory",
      "archive.library.preview", "archive.stats.verify", "archive.search.button",
      "archive.stats.byCategory", "archive.stats.verifyOk",
      "archive.library.tab.files", "archive.library.tab.history",
    ]) {
      assert.ok(key in dicts.zh, `zh dict has ${key}`);
    }
    const mainSlot = slots.find((s) => s.spec.name === "main");
    const rendered = mainSlot.component();
    assert.equal(rendered.type(rendered.props).props["aria-busy"], "true");
    for (const e of effects) e.dispose();
    assert.equal(locales.size, 0);
  });
});
