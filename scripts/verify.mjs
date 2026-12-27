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

describe("manifest, metadata, and artwork", () => {
  it("declares valid package metadata, exports, files, and release fields", () => {
    assert.equal(packageJson.name, "dsh-work-artifact-organizer");
    assert.equal(packageJson.version, "1.8.0");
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

describe("plugin runtime, routes, tools, and disposers", () => {
  it("registers skill, 4 tools, 7 routes, new archive contract, files list, rules, and cleans up", async () => {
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
    assert.equal(registered.tools.length, 4);
    const auditTool = registered.tools.find((t) => t.name === "work_artifact_audit");
    const catTool = registered.tools.find((t) => t.name === "work_artifact_categories");
    const saveTool = registered.tools.find((t) => t.name === "work_artifact_save_categories");
    const reorgTool = registered.tools.find((t) => t.name === "work_artifact_plan_reorg");
    assert.ok(auditTool && catTool && saveTool && reorgTool);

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

    // Rules import/fallback + revision lock
    const wsList = (await callRoute("list", { workspaceId: "A" })).body;
    const ruleFile = { version: 1, fallbackCategory: "待定", categories: [{ name: "成果", description: "d1" }, { name: "待定", description: "d2" }] };
    const prev = await callRoute("rules", { workspaceId: "A", action: "preview", mode: "replace", revision: wsList.revision, file: ruleFile });
    assert.deepEqual(prev.body.changes.added, ["成果", "待定"]);
    const imp = await callRoute("rules", { workspaceId: "A", action: "import", mode: "replace", revision: wsList.revision, file: ruleFile });
    assert.equal(imp.status, 200);
    assert.equal((await callRoute("rules", { workspaceId: "A", action: "import", mode: "replace", revision: wsList.revision, file: ruleFile })).status, 409);

    assert.equal(registered.effects.length, 13);
    assert.equal(routes.size, 7);
    assert.deepEqual(Object.keys(scopedStorage.specs[0].tables), ["workspaces"]);
    assert.deepEqual(Object.keys(settingsStorage.specs[0].tables), ["settings"]);
    await Promise.all(registered.effects.map((e) => Promise.resolve(e.dispose())));
    assert.equal(storage.closeCalls, 1);
    assert.equal(scopedStorage.closeCalls, 1);
    assert.equal(settingsStorage.closeCalls, 1);
    assert.equal(disposed.skill, true);
    assert.deepEqual(
      [...disposed.tools].sort(),
      ["work_artifact_audit", "work_artifact_categories", "work_artifact_plan_reorg", "work_artifact_save_categories"],
    );
    assert.equal(routes.size, 0);
    assert.equal(disposedRoutes.length, 7);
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
  it("loads without build, exposes decomposed components, tab dirty guard, new features, and matching dicts", () => {
    const clientPath = join(pluginRoot, "lib", "client.js");
    const clientSource = readFileSync(clientPath, "utf8");
    assert.ok(clientSource.includes(`const CLIENT_VERSION = "${packageJson.version}"`));
    assert.match(clientSource, /const API_BASE = "api\/work-artifact-organizer\/categories"/);
    for (const fnName of [
      "useArchiveScan",
      "WorkspaceHeader",
      "CategoryList",
      "CategoryForm",
      "ArchivePanel",
      "ProjectFiles",
      "AuditPanel",
      "RulesPanel",
      "buildUnlistedIndexMarkdown",
      "buildAuditFixPrompt",
      "requestCopyShared",
    ]) {
      assert.match(clientSource, new RegExp(`function ${fnName}\\(`), `client defines ${fnName}`);
    }
    assert.match(clientSource, /target\.kind === "tab"/);
    assert.match(clientSource, /page === "categories" && dirty/);
    assert.match(clientSource, /type:\s*"copyShared"/);
    assert.match(clientSource, /autoCategories/);
    assert.match(clientSource, /wa-auto-section/);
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
