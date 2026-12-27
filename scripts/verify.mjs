import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { fileURLToPath, pathToFileURL } from "node:url";
import vm from "node:vm";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const skillDir = join(pluginRoot, "skill", "work-artifact-organizer");
const p = (...parts) => parts.join(sep);
const FORBIDDEN_SVG = /<script\b|<style\b|<foreignObject\b|<text\b|<image\b|<animate|<set\b|<discard\b|\bon[a-z]+\s*=|\bhref\s*=\s*["']https?:/i;

// ---------------------------------------------------------------------------
// Manifest, display metadata, and artwork
// ---------------------------------------------------------------------------

const packageJson = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8"));
assert.equal(packageJson.name, "dsh-work-artifact-organizer");
assert.equal(packageJson.type, "module");
assert.equal(packageJson.exports?.["."], "./lib/index.js");
assert.equal(packageJson.exports?.["./client"], "./lib/client.js");
assert.equal(packageJson.exports?.["./locale/*.json"], "./locale/*.json");
assert.equal(packageJson.icon, "./icon.svg");
assert.deepEqual(packageJson.dsh?.client, { platform: "web", immediately: true });
assert.ok(
  typeof packageJson.engines?.dsh === "string" && /^\^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(packageJson.engines.dsh),
  "engines.dsh declares the supported DSH range",
);
assert.equal(packageJson.engines?.node, ">=20");
assert.equal(packageJson.dsh?.bundle?.patch, "./cordis.patch.yml");
for (const key of [".", "./client", "./package.json", "./cordis.patch.yml", "./icon"]) {
  const target = packageJson.exports?.[key];
  assert.equal(typeof target, "string", `exports["${key}"] is declared`);
  assert.ok(existsSync(join(pluginRoot, target)), `exports["${key}"] resolves: ${target}`);
}
assert.ok(Array.isArray(packageJson.files), "files is declared");
for (const entry of packageJson.files) {
  assert.ok(existsSync(join(pluginRoot, entry)), `files entry exists: ${entry}`);
}
for (const entry of [
  "lib",
  "cordis.patch.yml",
  "locale",
  "icon.svg",
  "docs/DETAIL.md",
  "docs/DETAIL.zh.md",
  "docs/preview.svg",
  "skill/work-artifact-organizer/SKILL.md",
  "skill/work-artifact-organizer/scripts/audit.py",
  "README.md",
  "LICENSE",
]) {
  assert.ok(packageJson.files.includes(entry), `files includes ${entry}`);
}
assert.ok(
  packageJson.files.every((entry) => !entry.startsWith("docs/superpowers")),
  "internal design specs are excluded from package files",
);
assert.ok(
  !existsSync(join(pluginRoot, ".dsh", "skills", "work-artifact-organizer")),
  "bundled skill is not under the .dsh/skills discovery path",
);
const patchText = readFileSync(join(pluginRoot, "cordis.patch.yml"), "utf8");
assert.match(patchText, /id:\s*work-artifact-organizer\b/);
assert.match(patchText, /name:\s*dsh-work-artifact-organizer\b/);

const iconPath = join(pluginRoot, "icon.svg");
const iconSize = statSync(iconPath).size;
assert.ok(iconSize <= 256 * 1024, "icon.svg fits the 256 KiB limit");
const icon = readFileSync(iconPath, "utf8");
assert.match(icon, /<svg\b[^>]*\bwidth="36"/, "icon.svg uses the 36px icon canvas");
assert.match(icon, /<svg\b[^>]*\bheight="36"/, "icon.svg uses the 36px icon canvas");
assert.match(icon, /<svg\b[^>]*\bviewBox="0 0 36 36"/, "icon.svg uses the 36x36 viewBox");
assert.doesNotMatch(
  icon,
  /<rect\b(?=[^>]*\bwidth="36")(?=[^>]*\bheight="36")/,
  "icon.svg draws no full-canvas tile or background",
);
assert.doesNotMatch(icon, FORBIDDEN_SVG, "icon.svg is self-contained");

const detailImages = [];
for (const lang of ["en", "zh"]) {
  const locale = JSON.parse(readFileSync(join(pluginRoot, "locale", `${lang}.json`), "utf8"));
  const meta = locale.meta;
  assert.equal(typeof meta.title, "string", `${lang} title is a string`);
  assert.ok(meta.title.trim().length > 0, `${lang} title is non-empty`);
  assert.equal(typeof meta.description, "string", `${lang} description is a string`);
  assert.ok(
    meta.description.trim().length >= (lang === "zh" ? 80 : 250),
    `${lang} description explains the capability and how to use it`,
  );
  assert.ok(meta.description.length <= 1000, `${lang} description stays concise`);
  assert.doesNotMatch(meta.description, /[`*#]|\[[^\]]+\]\(/, `${lang} description is plain text`);
  assert.equal(typeof meta.detail, "string", `${lang} meta.detail is declared`);
  assert.match(meta.detail, /^docs\/DETAIL(?:\.[a-z-]+)?\.md$/, `${lang} meta.detail stays in docs/`);
  const docPath = join(pluginRoot, ...meta.detail.split("/"));
  assert.ok(existsSync(docPath), `${lang} detail document exists: ${meta.detail}`);
  const docLines = readFileSync(docPath, "utf8").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  assert.equal(docLines.length, 1, `${lang} detail document contains exactly one image line`);
  const image = docLines[0].match(/^!\[([^\]]+)\]\(([^)]+)\)$/);
  assert.ok(image, `${lang} detail document is one Markdown image`);
  assert.ok(image[1].trim().length >= 12, `${lang} image alt text is meaningful`);
  assert.doesNotMatch(image[2], /^[a-z]+:|^\/|\\/, `${lang} image path is package-relative`);
  const imagePath = resolve(dirname(docPath), image[2]);
  assert.ok(imagePath.startsWith(pluginRoot + sep), `${lang} image stays inside the package`);
  assert.ok(existsSync(imagePath), `${lang} detail image exists: ${image[2]}`);
  detailImages.push(imagePath);
}
const previewPaths = [...new Set(detailImages)];
assert.equal(previewPaths.length, 1, "en and zh detail documents share one variant of the single feature image");
const previewPath = previewPaths[0];
const preview = readFileSync(previewPath, "utf8");
assert.match(
  preview,
  /<svg\b[^>]*\bwidth="640"[^>]*\bheight="360"[^>]*\bviewBox="0 0 640 360"/,
  "feature image is a 16:9 640x360 SVG",
);
assert.ok(statSync(previewPath).size <= 1024 * 1024, "feature image stays within the 1 MiB recommendation");
assert.doesNotMatch(preview, FORBIDDEN_SVG, "feature image is self-contained and text-free");

// ---------------------------------------------------------------------------
// Helpers for the category workbench contract
// ---------------------------------------------------------------------------

/** In-memory stand-in for the DSH storage-domain facility. */
function createFakeStorageDomain(options = {}) {
  const state = new Map();
  for (const record of options.categories ?? []) state.set(record.id, structuredClone(record));
  let globalState = options.global === undefined ? undefined : structuredClone(options.global);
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

  function open(spec) {
    openCalls += 1;
    specs.push(spec);
    if (globalState === undefined && spec.global) {
      globalState = structuredClone(spec.global.initial);
    }
    let closed = false;
    const table = {
      get size() {
        if (closed) throw new Error("storage domain is closed");
        return state.size;
      },
      get(key) {
        if (closed) throw new Error("storage domain is closed");
        return state.get(key);
      },
      entries() {
        if (closed) throw new Error("storage domain is closed");
        scans += 1;
        return state.entries();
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
        state.set(key, structuredClone(value));
      },
      async delete(key) {
        if (closed) throw new Error("storage domain is closed");
        if (failDelete) throw new Error("simulated delete failure");
        return state.delete(key);
      },
    };
    const global = spec.global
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
        return table;
      },
      global,
      close() {
        if (!closed) {
          closed = true;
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
    get scans() {
      return scans;
    },
    get openCalls() {
      return openCalls;
    },
    get closeCalls() {
      return closeCalls;
    },
    setFailPut(value) {
      failPut = value;
    },
    failPutOn(attempt) {
      failPutOnCall = attempt;
      putAttempts = 0;
    },
    setFailGlobal(value) {
      failGlobal = value;
    },
    setFailDelete(value) {
      failDelete = value;
    },
    setPutDelay(ms) {
      putDelayMs = ms;
    },
    records() {
      return [...state.values()].map((record) => structuredClone(record));
    },
    getGlobal() {
      return globalState === undefined ? undefined : structuredClone(globalState);
    },
  };
}

// ---------------------------------------------------------------------------
// Plugin module and runtime contract (mock ctx)
// ---------------------------------------------------------------------------

const plugin = await import(pathToFileURL(join(pluginRoot, "lib", "index.js")).href);
const categoryStoreModule = await import(pathToFileURL(join(pluginRoot, "lib", "category-store.js")).href);
assert.equal(plugin.name, "dsh-work-artifact-organizer");
assert.deepEqual(plugin.inject, ["skills", "tools", "workingDirectory", "storageDomain"]);
assert.equal(typeof categoryStoreModule.createCategoryStore, "function");

const fixture = mkdtempSync(join(tmpdir(), "work-artifact-organizer-"));
const cleanRoot = mkdtempSync(join(tmpdir(), "work-artifact-organizer-clean-"));
const emptyRoot = mkdtempSync(join(tmpdir(), "work-artifact-organizer-empty-"));
const extraRoot = mkdtempSync(join(tmpdir(), "work-artifact-organizer-extra-"));
const autoBackupRoot = mkdtempSync(join(tmpdir(), "work-artifact-organizer-auto-backup-"));
const autoRootRoot = mkdtempSync(join(tmpdir(), "work-artifact-organizer-auto-root-"));
const autoNoneRoot = mkdtempSync(join(tmpdir(), "work-artifact-organizer-auto-none-"));
try {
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
  let symlinkNote = "";
  try {
    symlinkSync(join(fixture, "学习与课程", "已列项目"), join(fixture, "学习与课程", "链接项目"), "junction");
    symlinkCreated = true;
  } catch (error) {
    if (process.platform === "win32") {
      throw new Error(`Windows junction setup failed; the linked-entry branch cannot be verified: ${error.message}`);
    }
    // Directory symlinks may need extra privileges on non-Windows hosts.
    symlinkNote = `skipped (symlink setup failed: ${error.code ?? error.message})`;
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
  const cleanIndexPath = join(cleanRoot, "工作区目录.md");
  writeFileSync(cleanIndexPath, cleanIndex, "utf8");

  // Read-only auto-category discovery fixtures.
  mkdirSync(join(autoBackupRoot, "备份", "重点分类", "项目"), { recursive: true });
  mkdirSync(join(autoBackupRoot, "备份", "备份专属"), { recursive: true });
  mkdirSync(join(autoBackupRoot, "根目录分类"), { recursive: true });
  writeFileSync(join(autoBackupRoot, "工作区目录.md"), "# 根目录\n[根目录分类](根目录分类/)\n", "utf8");
  writeFileSync(
    join(autoBackupRoot, "备份", "工作区目录.md"),
    [
      "# 备份目录",
      "[重点分类](重点分类/)",
      "[备份专属](备份专属/)",
      "[已列项目](重点分类/项目/)",
      "[失效目录](不存在/)",
      "[外链](https://example.com/)",
      "",
    ].join("\n"),
    "utf8",
  );
  for (const category of ["01_文档与办公", "02_教程与学习", "99_其他"]) {
    mkdirSync(join(autoRootRoot, category), { recursive: true });
  }
  writeFileSync(
    join(autoRootRoot, "工作区目录.md"),
    [
      "\uFEFF# 工作区目录",
      "## [01_文档与办公](01_文档与办公/)",
      "## [02_教程与学习](02_教程与学习/)",
      "## [99_其他](99_其他/)",
      "[未建目录](未建/)",
      "[目录内文件](01_文档与办公/说明.md)",
      "",
    ].join("\n"),
    "utf8",
  );
  mkdirSync(join(autoNoneRoot, "未索引分类"), { recursive: true });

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
  const expectedReport = expectedLines.join("\n");

  const snapshot = (base) => {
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
  };
  const before = snapshot(fixture);

  let ensureCalls = 0;
  let ensured = null;
  const disposed = { skill: false, tool: false };
  const unregisteredTools = [];
  const registered = { skills: [], tools: [], effects: [], injects: [] };
  const storage = createFakeStorageDomain();
  const scopedStorage = createFakeStorageDomain();
  const routes = new Map();
  const disposedRoutes = [];
  const connection = {
    fetch: {
      register(route) {
        assert.equal(typeof route.path, "string", "route path is a string");
        assert.deepEqual(route.methods, ["POST"], "workbench routes are POST-only");
        assert.equal(route.requestBody, "buffered", "workbench routes buffer the JSON body");
        assert.equal(typeof route.fetch, "function", "route handler is a function");
        routes.set(route.path, route);
        return () => {
          routes.delete(route.path);
          disposedRoutes.push(route.path);
        };
      },
    },
  };
  const services = { connection };
  const workspaces = ["A", "B"].map((id) => ({ id, title: "项目", defaultEnvironmentId: id }));
  services.workspaceRegistry = {
    list: () => workspaces,
    get: (id) => workspaces.find((item) => item.id === id),
    environments: { mainDirectory: (id) => id === "A" ? fixture : cleanRoot },
    resolveBySession: (id) => workspaces.find((item) => id === "session-" + item.id),
    findByMainDirectory: async (cwd) => cwd === fixture ? [workspaces[0]] : [],
  };
  const fakeCtx = {
    skills: {
      register(skill) {
        registered.skills.push(skill);
        return () => {
          disposed.skill = true;
        };
      },
    },
    tools: {
      register(tool) {
        registered.tools.push(tool);
        return () => {
          disposed.tool = true;
          unregisteredTools.push(tool.name);
        };
      },
    },
    workingDirectory: {
      async ensure(agent, signal) {
        ensureCalls += 1;
        ensured = { agent, signal };
        return fixture;
      },
    },
    storageDomain: {
      open(spec) {
        return (spec.name === "work_artifact_organizer" ? storage : scopedStorage).service.open(spec);
      },
    },
    get(name) {
      return services[name];
    },
    inject(deps, callback) {
      registered.injects.push([...deps]);
      if (deps.every((dep) => services[dep] !== undefined)) return callback(fakeCtx);
      return undefined;
    },
    effect(fn, label) {
      registered.effects.push({ label, dispose: fn() });
    },
  };

  plugin.apply(fakeCtx);

  assert.equal(registered.skills.length, 1, "one skill registered");
  const skill = registered.skills[0];
  assert.equal(skill.metadata.version, packageJson.version);
  assert.match(skill.content, /work_artifact_audit/);
  assert.equal(skill.name, "work-artifact-organizer");
  assert.ok(skill.description.length > 0, "skill description is non-empty");
  assert.ok(skill.content.length > 0 && !skill.content.startsWith("---"), "frontmatter stripped from content");
  assert.equal(skill.resourceBase.kind, "directory");
  assert.equal(skill.resourceBase.path, skillDir);
  assert.ok(existsSync(join(skillDir, "SKILL.md")));
  assert.ok(existsSync(join(skillDir, "scripts", "audit.py")));
  assert.ok(readFileSync(join(skillDir, "SKILL.md"), "utf8").startsWith("---"), "bundled SKILL.md keeps frontmatter");

  assert.equal(registered.tools.length, 2, "two tools registered");
  const tool = registered.tools.find((entry) => entry.name === "work_artifact_audit");
  const categoriesTool = registered.tools.find((entry) => entry.name === "work_artifact_categories");
  assert.ok(tool, "work_artifact_audit is registered");
  assert.ok(categoriesTool, "work_artifact_categories is registered");
  assert.equal(tool.name, "work_artifact_audit");
  assert.equal(tool.parameters.type, "object");
  assert.equal(tool.parameters.properties.root.type, "string");
  assert.equal(tool.output.schema.type, "object");
  assert.equal(tool.output.schema.additionalProperties, false);
  for (const key of tool.output.schema.required) {
    assert.ok(key in tool.output.schema.properties, `required output field ${key} is declared`);
  }
  assert.equal(typeof tool.output.render, "function");

  const fakeAgent = { id: "agent-verify" };
  const fakeSignal = new AbortController().signal;

  const result = await tool.execute({}, { agent: fakeAgent, signal: fakeSignal });
  assert.equal(ensureCalls, 1);
  assert.equal(ensured.agent, fakeAgent);
  assert.equal(ensured.signal, fakeSignal);
  assert.equal(result.root, resolve(fixture));
  assert.equal(result.index, resolve(fixture, "工作区目录.md"));
  assert.equal(result.validPaths, 4);
  assert.deepEqual(plugin.auditWorkspace(fixture), result, "sync API matches async DSH tool");
  const abort = new AbortController();
  const pendingAudit = tool.execute({ root: fixture }, { signal: abort.signal });
  abort.abort();
  await assert.rejects(pendingAudit, { name: "AbortError" });
  assert.equal(result.invalidLinks, 2);
  assert.equal(result.invalidLinkPaths.length, 2);
  assert.deepEqual(result.inPlace, ["原位目录"]);
  assert.equal(result.report, expectedReport);
  assert.deepEqual(tool.output.render({}, result), [{ type: "text", text: expectedReport }]);

  const relativeResult = await tool.execute({ root: "." }, { agent: fakeAgent, signal: fakeSignal });
  assert.equal(relativeResult.root, resolve(fixture));
  assert.equal(ensureCalls, 2);

  const absoluteResult = await tool.execute({ root: fixture }, {});
  assert.equal(absoluteResult.root, resolve(fixture));
  assert.equal(ensureCalls, 2, "absolute root does not need the session directory");

  // Clean workspace: no findings, no broken links.
  const cleanResult = await tool.execute({ root: cleanRoot }, {});
  assert.equal(cleanResult.root, resolve(cleanRoot));
  assert.equal(cleanResult.index, resolve(cleanRoot, "工作区目录.md"));
  assert.equal(cleanResult.validPaths, 0);
  assert.equal(cleanResult.invalidLinks, 0);
  assert.deepEqual(cleanResult.invalidLinkPaths, []);
  assert.deepEqual(cleanResult.manualReview, []);
  assert.deepEqual(cleanResult.skippedLinks, []);
  assert.deepEqual(cleanResult.inPlace, []);
  assert.deepEqual(cleanResult.categoryLooseFiles, []);
  assert.deepEqual(cleanResult.unlistedProjects, []);
  assert.equal(cleanResult.report, "有效路径 0，失效链接 0");

  // Error branches: bad arguments and bad roots.
  await assert.rejects(() => tool.execute({ root: 42 }, {}), /root must be a string/);
  await assert.rejects(() => tool.execute([], {}), /arguments must be an object/);
  await assert.rejects(() => tool.execute({ root: emptyRoot }, {}), /找不到工作区目录\.md/);
  await assert.rejects(
    () => tool.execute({ root: join(fixture, "不存在的工作区") }, {}),
    /工作区根目录不存在或不是目录/,
  );
  await assert.rejects(
    () => tool.execute({ root: join(fixture, "工作区目录.md") }, {}),
    /工作区根目录不存在或不是目录/,
  );
  assert.equal(ensureCalls, 2, "absolute roots and rejected arguments never resolve the session directory");

  let cleanReport = cleanResult.report;
  assert.equal(snapshot(fixture), before, "audit must not modify the workspace");
  assert.equal(readFileSync(cleanIndexPath, "utf8"), cleanIndex, "audit must not modify the clean workspace");

  const normalize = (text) => (text ?? "").replace(/\r\n/g, "\n").trimEnd();
  let pythonNote = "skipped (python not on PATH)";
  const pythonRun = spawnSync(
    "python",
    ["-X", "utf8", join(skillDir, "scripts", "audit.py")],
    { cwd: fixture, encoding: "utf8" },
  );
  if (pythonRun.error?.code === "ENOENT") {
    // Python is optional: the plugin tool itself runs on Node only.
  } else {
    assert.equal(pythonRun.error, undefined, "python audit.py ran without spawn errors");
    assert.equal(pythonRun.status, 1, "audit.py exits 1 because the fixture has intentional broken links");
    assert.equal(normalize(pythonRun.stdout), result.report, "JS audit matches audit.py output");
    const cleanPython = spawnSync(
      "python",
      ["-X", "utf8", join(skillDir, "scripts", "audit.py")],
      { cwd: cleanRoot, encoding: "utf8" },
    );
    assert.equal(cleanPython.error, undefined, "python audit.py ran on the clean workspace");
    assert.equal(cleanPython.status, 0, "audit.py exits 0 on the clean workspace");
    assert.equal(normalize(cleanPython.stdout), cleanReport, "JS audit matches audit.py on the clean workspace");
    pythonNote = "exit 1 on intentional broken links, exit 0 on clean workspace; both outputs match";
  }

  // Enhanced audit: project-level category inference + Windows case-insensitive dedupe/coverage.
  mkdirSync(join(extraRoot, "无顶链分类", "子项目A"), { recursive: true });
  mkdirSync(join(extraRoot, "无顶链分类", "子项目B"), { recursive: true });
  writeFileSync(join(extraRoot, "无顶链分类", "散件.md"), "# 散件\n");
  mkdirSync(join(extraRoot, "原位目录"), { recursive: true });
  writeFileSync(join(extraRoot, "原位目录", "文件.txt"), "原位\n");
  mkdirSync(join(extraRoot, "CaseCat", "ProjA"), { recursive: true });
  const extraIndexLines = [
    "\uFEFF# 增强审计夹具",
    "[子项目A](无顶链分类/子项目A/)",
    "[原位文件](原位目录/文件.txt)",
    ...(process.platform === "win32"
      ? ["[小写重复](casecat/proja/)", "[原始大小写](CaseCat/ProjA/)"]
      : ["[原始大小写](CaseCat/ProjA/)"]),
    "",
  ];
  writeFileSync(join(extraRoot, "工作区目录.md"), extraIndexLines.join("\n"), "utf8");
  const extraResult = await tool.execute({ root: extraRoot }, {});
  assert.equal(extraResult.validPaths, 3, "case-insensitive duplicate links count once");
  assert.equal(extraResult.invalidLinks, 0);
  assert.deepEqual(extraResult.inPlace, ["原位目录"], "two-segment file link does not turn dir into category");
  assert.deepEqual(extraResult.categoryLooseFiles, [p("无顶链分类", "散件.md")]);
  assert.deepEqual(extraResult.unlistedProjects, [p("无顶链分类", "子项目B")]);
  if (pythonRun.error?.code !== "ENOENT") {
    const extraPython = spawnSync(
      "python",
      ["-X", "utf8", join(skillDir, "scripts", "audit.py")],
      { cwd: extraRoot, encoding: "utf8" },
    );
    assert.equal(extraPython.status, 0);
    assert.equal(normalize(extraPython.stdout), extraResult.report, "enhanced audit matches audit.py");
  }

  // -------------------------------------------------------------------------
  // Category definitions: assistant tool, HTTP routes, validation, persistence
  // -------------------------------------------------------------------------

  assert.equal(categoriesTool.parameters.type, "object");
  assert.deepEqual(categoriesTool.parameters.properties, {});
  assert.equal(categoriesTool.parameters.additionalProperties, false);
  assert.match(categoriesTool.description, /Read-only/);
  assert.match(categoriesTool.description, /分类定义工作台/);
  assert.equal(categoriesTool.output.schema.type, "object");
  assert.equal(categoriesTool.output.schema.additionalProperties, false);
  assert.ok(categoriesTool.output.schema.required.includes("fallbackCategory"));
  assert.ok(!categoriesTool.output.schema.required.includes("fallbackDescription"));
  assert.equal(typeof categoriesTool.output.render, "function");

  assert.equal("DEFAULT_CATEGORIES" in categoryStoreModule, false, "no fixed default taxonomy is shipped");
  assert.equal("FALLBACK_CATEGORY_DESCRIPTION" in categoryStoreModule, false);
  assert.equal(categoryStoreModule.FALLBACK_CATEGORY_NAME, "其他");
  const DEFAULT_CATEGORY_ID = categoryStoreModule.DEFAULT_CATEGORY_ID;
  const DEFAULT_CATEGORY_DESCRIPTION = categoryStoreModule.DEFAULT_CATEGORY_DESCRIPTION;
  assert.equal(typeof DEFAULT_CATEGORY_ID, "string");
  assert.equal(DEFAULT_CATEGORY_DESCRIPTION, "暂时无法归入其他分类的成果，或不确定归属的成果。");
  const defaultCategory = { id: DEFAULT_CATEGORY_ID, name: "其他", description: DEFAULT_CATEGORY_DESCRIPTION };
  const defaultToolCategory = { name: "其他", description: DEFAULT_CATEGORY_DESCRIPTION };
  assert.equal(categoryStoreModule.validateCategoryName("99_其他"), "99_其他");
  assert.equal(categoryStoreModule.validateCategoryName("01_文档与办公"), "01_文档与办公");
  assert.equal(categoryStoreModule.validateCategoryName("其他"), "其他", "其他 is editable, not reserved");
  assert.equal(storage.openCalls, 0, "activation and audits do not touch category storage");
  const emptyToolResult = await categoriesTool.execute({}, {});
  assert.deepEqual(emptyToolResult, {
    categories: [defaultToolCategory],
    fallbackCategory: "其他",
    customized: false,
  });
  let categoryText = categoriesTool.output.render({}, emptyToolResult)[0].text;
  assert.match(categoryText, /默认分类/);
  assert.match(categoryText, /只读查看工作区/);
  assert.match(categoryText, /一级目录/);
  assert.match(categoryText, /按本次成果内容临时归类/);
  assert.match(categoryText, /不要自动把临时分类写回工作台/);
  assert.match(categoryText, /备份\\其他\\/);
  const deletedDefaultText = categoriesTool.output.render({}, {
    categories: [],
    fallbackCategory: "其他",
    customized: false,
  })[0].text;
  assert.match(deletedDefaultText, /当前没有已保存的一级分类/);
  assert.doesNotMatch(deletedDefaultText, /只有内置默认分类/);

  assert.equal(storage.openCalls, 1, "category domain opens once on first use");
  const categorySpec = storage.specs[0];
  assert.equal(categorySpec.name, "work_artifact_organizer");
  assert.equal(categorySpec.version, 1);
  assert.deepEqual(Object.keys(categorySpec.tables), ["categories"]);
  assert.equal(typeof categorySpec.tables.categories.valueSchema.parse, "function");
  assert.equal(typeof categorySpec.global?.schema?.parse, "function", "seeding marker has a strict schema");
  assert.deepEqual(categorySpec.global.initial, { seeded: false });
  assert.deepEqual(storage.getGlobal(), { seeded: true });
  assert.deepEqual(storage.records(), [{ ...defaultCategory, seq: 0 }]);
  assert.ok(storage.tableNames.every((name) => name === "categories"));
  assert.deepEqual(registered.injects, [["workspaceRegistry"], ["connection"]]);
  assert.equal(routes.size, 7, "seven workbench routes are registered");
  assert.deepEqual([...routes.keys()].sort(), [
    "/api/work-artifact-organizer/categories/archive",
    "/api/work-artifact-organizer/categories/copy-shared",
    "/api/work-artifact-organizer/categories/create",
    "/api/work-artifact-organizer/categories/delete",
    "/api/work-artifact-organizer/categories/list",
    "/api/work-artifact-organizer/categories/rules",
    "/api/work-artifact-organizer/categories/update",
  ]);

  async function callCategoryRoute(routeName, payload, rawBody = undefined) {
    const path = `/api/work-artifact-organizer/categories/${routeName}`;
    const route = routes.get(path);
    assert.ok(route, `route is registered: ${path}`);
    const init = {
      method: "POST",
      headers: { "content-type": "application/json" },
    };
    if (rawBody !== undefined) init.body = rawBody;
    else if (payload !== undefined) init.body = JSON.stringify(payload);
    const response = await route.fetch(new Request(`http://dsh.test${path}`, init));
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(typeof body.ok, "boolean");
    return { status: response.status, body };
  }

  const outdated = await callCategoryRoute("create", {
    clientVersion: "1.5.0", name: "禁止写入", description: "version mismatch",
  });
  assert.equal(outdated.status, 409);
  assert.equal(outdated.body.error.code, "version_mismatch");
  assert.equal(outdated.body.pluginVersion, packageJson.version);
  let response = await callCategoryRoute("list", { clientVersion: packageJson.version });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    pluginVersion: packageJson.version,
    ok: true,
    customized: false,
    autoCategories: [],
    fallbackId: DEFAULT_CATEGORY_ID,
    revision: categoryStoreModule.revision([defaultCategory]),
    categories: [defaultCategory],
  });
  response = await callCategoryRoute("list", undefined, "");
  assert.equal(response.status, 200, "empty POST body is treated as {} for list");
  assert.deepEqual(response.body.categories, [defaultCategory]);
  assert.deepEqual(storage.records(), [{ ...defaultCategory, seq: 0 }], "repeated listing seeds only once");

  // Reference-workspace names are ordinary user choices, not hidden built-ins.
  response = await callCategoryRoute("create", {
    name: "99_其他",
    description: "参照示例中的名称，但由用户主动保存时允许使用。",
  });
  assert.equal(response.status, 200);
  const referenceNamedCategory = response.body.category;
  assert.equal(referenceNamedCategory.name, "99_其他");
  response = await callCategoryRoute("list", {});
  assert.deepEqual(response.body.categories, [defaultCategory, referenceNamedCategory]);
  assert.equal(response.body.customized, true);
  response = await callCategoryRoute("delete", { id: referenceNamedCategory.id });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.categories, [defaultCategory]);
  assert.equal(response.body.customized, false);
  let toolResult = await categoriesTool.execute({}, {});
  assert.deepEqual(toolResult, {
    categories: [defaultToolCategory],
    fallbackCategory: "其他",
    customized: false,
  });
  categoryText = categoriesTool.output.render({}, toolResult)[0].text;
  assert.match(categoryText, /默认分类/);
  assert.ok(categoryText.includes("备份\\其他\\"), "empty-state guidance falls back to 其他");
  assert.deepEqual(storage.records(), [{ ...defaultCategory, seq: 0 }], "deleting a user category keeps the default");

  // The built-in default is an ordinary editable category and never resurrects once deleted.
  response = await callCategoryRoute("update", {
    id: DEFAULT_CATEGORY_ID,
    name: "其他",
    description: "用户修改过的兜底分类说明",
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.category.description, "用户修改过的兜底分类说明");
  assert.equal(response.body.customized, true);
  toolResult = await categoriesTool.execute({}, {});
  assert.equal(toolResult.customized, true);
  assert.equal(toolResult.categories[0].description, "用户修改过的兜底分类说明");
  response = await callCategoryRoute("update", {
    id: DEFAULT_CATEGORY_ID,
    name: "其他",
    description: DEFAULT_CATEGORY_DESCRIPTION,
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.customized, false, "restoring the built-in definition clears customized");

  response = await callCategoryRoute("create", {
    name: " 学习与课程 ",
    description: " 用于验证的分类说明 ",
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  const studyCategory = response.body.category;
  assert.equal(studyCategory.name, "学习与课程");
  assert.equal(studyCategory.description, "用于验证的分类说明");
  assert.deepEqual(Object.keys(studyCategory).sort(), ["description", "id", "name"]);
  assert.ok(typeof studyCategory.id === "string" && studyCategory.id.length > 0);
  assert.deepEqual(response.body.categories, [defaultCategory, studyCategory]);
  assert.equal(response.body.customized, true);

  response = await callCategoryRoute("create", {
    name: "Study",
    description: "English study notes",
  });
  assert.equal(response.status, 200);
  const studyEnglishCategory = response.body.category;
  assert.deepEqual(response.body.categories, [defaultCategory, studyCategory, studyEnglishCategory]);

  response = await callCategoryRoute("create", { name: "  study ", description: "重复名称" });
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, "duplicate_name");
  assert.equal(response.body.error.field, "name");

  for (const duplicateBuiltin of ["其他", " 其他 "]) {
    response = await callCategoryRoute("create", { name: duplicateBuiltin, description: "重复的默认分类名称" });
    assert.equal(response.status, 409);
    assert.equal(response.body.error.code, "duplicate_name");
    assert.equal(response.body.error.field, "name");
  }

  for (const [payload, code, field] of [
    [{ name: "   ", description: "说明" }, "empty_name", "name"],
    [{ name: "有效名称", description: "   " }, "empty_description", "description"],
    [{ name: "A".repeat(121), description: "说明" }, "name_too_long", "name"],
    [{ name: "A/B", description: "说明" }, "invalid_name", "name"],
    [{ name: "A\u007fB", description: "说明" }, "invalid_name", "name"],
    [{ name: "CON", description: "说明" }, "invalid_name", "name"],
    [{ name: ".git", description: "说明" }, "invalid_name", "name"],
    [{ name: "AGENTS.md", description: "说明" }, "invalid_name", "name"],
    [{ name: "工作区目录.md", description: "说明" }, "invalid_name", "name"],
  ]) {
    response = await callCategoryRoute("create", payload);
    assert.equal(response.status, 400, `validation status for ${code}`);
    assert.equal(response.body.error.code, code);
    assert.equal(response.body.error.field, field);
  }

  response = await callCategoryRoute("create", undefined, "{not json");
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "bad_json");
  response = await callCategoryRoute("create", undefined, "[]");
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "invalid_input");
  response = await callCategoryRoute("create", undefined, "null");
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "invalid_input");

  response = await callCategoryRoute("update", {
    id: studyCategory.id,
    name: "学习与课程",
    description: "更新后的分类说明",
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.category.id, studyCategory.id);
  assert.equal(response.body.category.description, "更新后的分类说明");
  assert.deepEqual(
    response.body.categories.map((category) => category.id),
    [DEFAULT_CATEGORY_ID, studyCategory.id, studyEnglishCategory.id],
    "updating a category preserves creation order",
  );

  response = await callCategoryRoute("update", {
    id: studyEnglishCategory.id,
    name: "学习与课程",
    description: "重复名称",
  });
  assert.equal(response.status, 409);
  assert.equal(response.body.error.code, "duplicate_name");

  response = await callCategoryRoute("update", {
    id: "missing-id",
    name: "不存在",
    description: "不会创建",
  });
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, "not_found");

  response = await callCategoryRoute("update", { name: "缺少 ID", description: "说明" });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "invalid_input");
  assert.equal(response.body.error.field, "id");

  response = await callCategoryRoute("delete", { id: "missing-id" });
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, "not_found");

  response = await callCategoryRoute("delete", {});
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, "invalid_input");
  assert.equal(response.body.error.field, "id");

  toolResult = await categoriesTool.execute({}, {});
  assert.deepEqual(toolResult, {
    categories: [
      defaultToolCategory,
      { name: "学习与课程", description: "更新后的分类说明" },
      { name: "Study", description: "English study notes" },
    ],
    fallbackCategory: "其他",
    customized: true,
  });
  categoryText = categoriesTool.output.render({}, toolResult)[0].text;
  assert.match(categoryText, /- 学习与课程：更新后的分类说明/);
  assert.match(categoryText, /- Study：English study notes/);
  assert.ok(categoryText.includes("「其他」"));

  // Serialized mutations: two concurrent same-name creates yield one 409.
  storage.setPutDelay(15);
  const [concurrentA, concurrentB] = await Promise.all([
    callCategoryRoute("create", { name: "并发分类", description: "并发写入 A" }),
    callCategoryRoute("create", { name: "并发分类", description: "并发写入 B" }),
  ]);
  storage.setPutDelay(0);
  assert.deepEqual([concurrentA.status, concurrentB.status].sort((a, b) => a - b), [200, 409]);
  const concurrentWinner = concurrentA.status === 200 ? concurrentA : concurrentB;
  const concurrentLoser = concurrentA.status === 409 ? concurrentA : concurrentB;
  assert.equal(concurrentLoser.body.error.code, "duplicate_name");
  const concurrentCategory = concurrentWinner.body.category;
  assert.equal(concurrentCategory.name, "并发分类");

  // Storage write/delete failures surface as 503 without corrupting the list.
  storage.setFailPut(true);
  response = await callCategoryRoute("create", { name: "保存失败分类", description: "不会保存" });
  storage.setFailPut(false);
  assert.equal(response.status, 503);
  assert.equal(response.body.error.code, "storage_unavailable");
  toolResult = await categoriesTool.execute({}, {});
  assert.deepEqual(
    toolResult.categories.map((category) => category.name),
    ["其他", "学习与课程", "Study", "并发分类"],
  );

  storage.setFailDelete(true);
  response = await callCategoryRoute("delete", { id: studyEnglishCategory.id });
  storage.setFailDelete(false);
  assert.equal(response.status, 503);
  assert.equal(response.body.error.code, "storage_unavailable");
  toolResult = await categoriesTool.execute({}, {});
  assert.deepEqual(
    toolResult.categories.map((category) => category.name),
    ["其他", "学习与课程", "Study", "并发分类"],
    "failed delete leaves the category intact",
  );

  response = await callCategoryRoute("delete", { id: studyEnglishCategory.id });
  assert.equal(response.status, 200);
  assert.equal(response.body.ok, true);
  assert.deepEqual(
    response.body.categories.map((category) => category.name),
    ["其他", "学习与课程", "并发分类"],
  );

  response = await callCategoryRoute("delete", { id: studyEnglishCategory.id });
  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, "not_found");

  response = await callCategoryRoute("list", {});
  assert.equal(response.status, 200);
  const finalCategories = response.body.categories;
  assert.deepEqual(finalCategories.map((category) => category.name), ["其他", "学习与课程", "并发分类"]);
  toolResult = await categoriesTool.execute({}, {});
  assert.deepEqual(
    toolResult.categories,
    finalCategories.map((category) => ({ name: category.name, description: category.description })),
  );
  assert.equal(storage.records().length, 3, "the seeded default plus the two surviving categories remain stored");

  const freshWorkspaceList = await callCategoryRoute("list", { workspaceId: "A" });
  assert.equal(freshWorkspaceList.status, 200);
  assert.deepEqual(freshWorkspaceList.body.categories, [], "a workspace without own rules saves no categories");
  assert.equal(freshWorkspaceList.body.customized, true, "customized shared rules still count when inherited");
  assert.deepEqual(
    freshWorkspaceList.body.autoCategories,
    ["学习与课程", "自定义区"],
    "the page receives existing first-level workspace folders from the root index",
  );

  const scansBeforeChoices = storage.scans;
  const choices = await callCategoryRoute("list", { includeWorkspaces: true });
  assert.equal(storage.scans, scansBeforeChoices + 1, "list with includeWorkspaces scans shared table only once");
  assert.equal(choices.body.sharedCount, finalCategories.length);
  assert.deepEqual(choices.body.workspaces.map(({ id, path, categoryCount }) => [id, path, categoryCount]), [
    ["A", fixture, 0],
    ["B", cleanRoot, 0],
  ]);
  const originalMainDirectory = services.workspaceRegistry.environments.mainDirectory;
  services.workspaceRegistry.environments.mainDirectory = () => undefined;
  const safeChoices = await callCategoryRoute("list", { includeWorkspaces: true });
  services.workspaceRegistry.environments.mainDirectory = originalMainDirectory;
  assert.equal(safeChoices.status, 200);
  assert.deepEqual(safeChoices.body.workspaces.map((item) => item.path), ["", ""]);
  const sessionRules = async (id) => (await categoriesTool.execute({}, {
    agent: { session: { header: { id: "session-" + id } } }, signal: fakeSignal,
  })).categories;
  assert.deepEqual(await sessionRules("A"), toolResult.categories, "empty workspace inherits shared rules");
  const workspaceRule = { name: "学习与课程", description: "A 专用" };
  const first = await callCategoryRoute("create", { workspaceId: "A", ...workspaceRule });
  assert.equal(first.status, 200);
  const firstId = first.body.category.id;
  assert.deepEqual(await sessionRules("A"), [workspaceRule]);
  assert.deepEqual(await sessionRules("B"), toolResult.categories);
  assert.deepEqual(await sessionRules("unbound"), [workspaceRule], "unbound session matches unique main directory");
  const second = await callCategoryRoute("create", { workspaceId: "B", ...workspaceRule, description: "B 专用" });
  assert.equal(second.status, 200);
  assert.equal((await sessionRules("B"))[0].description, "B 专用");
  assert.equal((await callCategoryRoute("create", { workspaceId: "A", ...workspaceRule })).status, 409);
  for (const action of ["update", "delete"]) {
    assert.equal((await callCategoryRoute(action, { workspaceId: "B", id: firstId, ...workspaceRule })).status, 404);
    assert.equal((await callCategoryRoute(action, { id: firstId, ...workspaceRule })).status, 404);
  }
  assert.equal((await callCategoryRoute("create", { workspaceId: "gone", ...workspaceRule })).status, 404);
  assert.equal((await callCategoryRoute("list", { workspaceId: null })).status, 400);
  workspaces[0].title = "重命名";
  assert.deepEqual(await sessionRules("A"), [workspaceRule]);
  scopedStorage.setFailPut(true);
  const edit = { workspaceId: "A", ...workspaceRule, id: firstId, description: "更新 A" };
  assert.equal((await callCategoryRoute("update", edit)).status, 503);
  assert.deepEqual(await sessionRules("A"), [workspaceRule]);
  scopedStorage.setFailPut(false);
  assert.equal((await callCategoryRoute("update", edit)).status, 200);
  assert.equal((await sessionRules("A"))[0].description, "更新 A");
  assert.equal((await callCategoryRoute("delete", { workspaceId: "A", id: firstId })).status, 200);
  assert.deepEqual(await sessionRules("A"), toolResult.categories, "last deletion returns to shared");
  assert.equal((await sessionRules("B"))[0].description, "B 专用");
  assert.deepEqual((await callCategoryRoute("list", {})).body.categories, finalCategories);

  // copy-shared route: validation, atomic copy, summary counts, and clean rollback.
  assert.equal((await callCategoryRoute("copy-shared", { workspaceId: "" })).status, 400);
  assert.equal((await callCategoryRoute("copy-shared", { workspaceId: "B" })).status, 409);
  const copied = await callCategoryRoute("copy-shared", { workspaceId: "A" });
  assert.equal(copied.status, 200);
  assert.deepEqual(
    copied.body.categories.map(({ name, description }) => ({ name, description })),
    finalCategories.map(({ name, description }) => ({ name, description })),
  );
  assert.ok(
    copied.body.categories.every((item) => !finalCategories.some((shared) => shared.id === item.id)),
    "copied workspace categories receive independent IDs",
  );
  const summaryAfterCopy = await callCategoryRoute("list", { includeWorkspaces: true });
  assert.equal(summaryAfterCopy.body.sharedCount, 3);
  assert.deepEqual(summaryAfterCopy.body.workspaces.map((item) => item.categoryCount), [3, 1]);
  for (const item of copied.body.categories) {
    assert.equal((await callCategoryRoute("delete", { workspaceId: "A", id: item.id })).status, 200);
  }
  assert.deepEqual(await sessionRules("A"), toolResult.categories);

  // Direct store failure branches (outside the live plugin instance).
  const failingOpenStore = categoryStoreModule.createCategoryStore({
    open() {
      return Promise.reject(new Error("simulated storage outage"));
    },
  });
  await assert.rejects(
    () => failingOpenStore.list(),
    (error) => error instanceof categoryStoreModule.CategoryError
      && error.code === "storage_unavailable"
      && error.status === 503,
  );
  await failingOpenStore.close();
  const missingStorageStore = categoryStoreModule.createCategoryStore(undefined);
  await assert.rejects(
    () => missingStorageStore.list(),
    (error) => error instanceof categoryStoreModule.CategoryError && error.code === "storage_unavailable",
  );
  await missingStorageStore.close();

  // Seeding is lazy, once, and survives concurrent first reads.
  const emptyStorage = createFakeStorageDomain();
  const emptyStore = categoryStoreModule.createCategoryStore(emptyStorage.service);
  const concurrentLists = await Promise.all([emptyStore.list(), emptyStore.list(), emptyStore.list()]);
  assert.deepEqual(concurrentLists, [
    [{ ...defaultCategory, seq: 0 }],
    [{ ...defaultCategory, seq: 0 }],
    [{ ...defaultCategory, seq: 0 }],
  ]);
  assert.equal(emptyStorage.records().length, 1, "concurrent first reads seed one default category");
  assert.deepEqual(emptyStorage.getGlobal(), { seeded: true }, "seeding marker is persisted");
  assert.equal(typeof emptyStorage.specs[0].global?.schema?.parse, "function");
  assert.deepEqual(emptyStorage.specs[0].global.initial, { seeded: false });
  const beforeCreate = emptyStorage.scans;
  const chosenCategory = await emptyStore.create({
    name: "按本次内容确定的主题",
    description: "用户认可后可在工作台保存，不是插件预置。",
  });
  assert.equal(emptyStorage.records().length, 2, "seed marker prevents a second default on later writes");
  assert.equal(emptyStorage.scans, beforeCreate + 1, "create reads only one snapshot");
  emptyStorage.setFailPut(true);
  const unchanged = await emptyStore.update({ ...chosenCategory.category, name: " 按本次内容确定的主题 " });
  assert.deepEqual(unchanged, chosenCategory, "normalized no-op updates avoid storage writes");
  emptyStorage.setFailPut(false);
  const beforeUpdate = emptyStorage.scans;
  await emptyStore.update({ ...chosenCategory.category, description: "更新说明" });
  assert.equal(emptyStorage.scans, beforeUpdate + 1, "update reads only one snapshot");
  await emptyStore.remove(chosenCategory.category.id);
  assert.deepEqual(await emptyStore.list(), [{ ...defaultCategory, seq: 0 }], "deleting a user category keeps the default");
  await emptyStore.remove(DEFAULT_CATEGORY_ID);
  assert.deepEqual(await emptyStore.list(), [], "deleting the default leaves the workbench empty");
  await emptyStore.close();
  const reopenedEmptyStore = categoryStoreModule.createCategoryStore(emptyStorage.service);
  assert.deepEqual(await reopenedEmptyStore.list(), [], "deleted categories are not recreated after reopening");
  assert.equal(emptyStorage.records().length, 0);
  const readded = await reopenedEmptyStore.create({ name: "其他", description: "用户主动重新添加的兜底分类" });
  assert.equal(readded.category.name, "其他", "其他 can be recreated after the user deletes it");
  assert.notEqual(readded.category.id, DEFAULT_CATEGORY_ID, "a recreated category is an ordinary user record");
  await reopenedEmptyStore.remove(readded.category.id);
  assert.deepEqual(await reopenedEmptyStore.list(), []);
  await reopenedEmptyStore.close();

  // Failed initialization writes do not leave a false seeded marker behind.
  const globalFailStorage = createFakeStorageDomain();
  const globalFailStore = categoryStoreModule.createCategoryStore(globalFailStorage.service);
  globalFailStorage.setFailGlobal(true);
  await assert.rejects(
    () => globalFailStore.list(),
    (error) => error instanceof categoryStoreModule.CategoryError && error.code === "storage_unavailable",
  );
  globalFailStorage.setFailGlobal(false);
  assert.deepEqual(await globalFailStore.list(), [{ ...defaultCategory, seq: 0 }]);
  assert.equal(globalFailStorage.records().length, 1, "retry does not duplicate the default record");
  assert.deepEqual(globalFailStorage.getGlobal(), { seeded: true });
  await globalFailStore.close();
  const seedWriteStorage = createFakeStorageDomain();
  const seedWriteStore = categoryStoreModule.createCategoryStore(seedWriteStorage.service);
  seedWriteStorage.failPutOn(1);
  await assert.rejects(
    () => seedWriteStore.list(),
    (error) => error instanceof categoryStoreModule.CategoryError && error.code === "storage_unavailable",
  );
  seedWriteStorage.failPutOn(0);
  assert.deepEqual(await seedWriteStore.list(), [{ ...defaultCategory, seq: 0 }]);
  assert.equal(seedWriteStorage.records().length, 1);
  await seedWriteStore.close();

  // Existing saved categories are preserved as-is, without mixing in any default taxonomy.
  const legacyRecord = { id: "legacy-id", name: "历史分类", description: "旧版本保存的分类", seq: 0 };
  const legacyStorage = createFakeStorageDomain({ categories: [legacyRecord] });
  const legacyStore = categoryStoreModule.createCategoryStore(legacyStorage.service);
  assert.deepEqual(await legacyStore.list(), [legacyRecord]);
  assert.equal(legacyStorage.records().length, 1, "saved categories are not mixed with defaults");
  assert.deepEqual(legacyStorage.getGlobal(), { seeded: true });
  await legacyStore.close();

  const draining = createFakeStorageDomain();
  const drainingStore = categoryStoreModule.createCategoryStore(draining.service);
  await drainingStore.list();
  draining.setPutDelay(10);
  const write = drainingStore.create({ name: "待写入", description: "关闭前保存" });
  await Promise.all([write, drainingStore.close()]);
  assert.equal(draining.records().length, 2, "close waits for pending writes");
  assert.equal(draining.closeCalls, 1);
  const opensAfterClose = draining.openCalls;
  await assert.rejects(
    () => drainingStore.list(),
    (error) => error instanceof categoryStoreModule.CategoryError && error.code === "storage_unavailable",
  );
  assert.equal(draining.openCalls, opensAfterClose, "closed store refuses to reopen domains");

  // Unsorted workspace seq ordering + copyFromShared failure branches.
  const copyStorage = createFakeStorageDomain();
  const copyStore = categoryStoreModule.createCategoryStore(copyStorage.service);
  const copyDefault = (await copyStore.list())[0];
  await copyStore.remove(copyDefault.id);
  await assert.rejects(
    () => copyStore.copyFromShared("W"),
    (error) => error instanceof categoryStoreModule.CategoryError && error.code === "shared_empty",
  );
  await copyStore.create({ name: "通用甲", description: "共享说明" });
  copyStorage.setFailPut(true);
  await assert.rejects(
    () => copyStore.copyFromShared("W"),
    (error) => error instanceof categoryStoreModule.CategoryError && error.code === "storage_unavailable",
  );
  copyStorage.setFailPut(false);
  assert.deepEqual(await copyStore.list("W"), []);
  await copyStore.close();

  const unsortedWsStorage = createFakeStorageDomain();
  const wsDomain = await unsortedWsStorage.service.open({ name: "seed", version: 1, tables: { workspaces: {} } });
  await wsDomain.table("workspaces").put("W", [
    { id: "s2", name: "第二项", description: "d2", seq: 5 },
    { id: "s1", name: "第一项", description: "d1", seq: 1 },
  ]);
  await wsDomain.close();
  const unsortedStore = categoryStoreModule.createCategoryStore(unsortedWsStorage.service);
  assert.deepEqual((await unsortedStore.list("W")).map((item) => item.id), ["s1", "s2"]);
  const appended = await unsortedStore.create({ name: "第三项", description: "d3" }, "W");
  assert.equal(appended.category.seq, 6, "new workspace item gets strictly higher seq after sorting");
  await unsortedStore.close();

  // Auto-category discovery is read-only and prefers the backup index.
  const autoBackupBefore = snapshot(autoBackupRoot);
  assert.deepEqual(plugin.discoverWorkspaceCategories(autoBackupRoot), ["重点分类", "备份专属"]);
  assert.equal(snapshot(autoBackupRoot), autoBackupBefore, "auto-category discovery never writes");
  assert.deepEqual(plugin.discoverWorkspaceCategories(autoRootRoot), ["01_文档与办公", "02_教程与学习", "99_其他"]);
  assert.deepEqual(plugin.discoverWorkspaceCategories(autoNoneRoot), []);
  assert.deepEqual(plugin.discoverWorkspaceCategories(join(autoRootRoot, "不存在")), []);
  assert.equal(typeof plugin.discoverWorkspaceCategories(""), "object");

  // -------------------------------------------------------------------------
  // 1.5 regression cases. Keep the registry and all writes isolated.
  const originalDirectory = services.workspaceRegistry.environments.mainDirectory;
  services.workspaceRegistry.environments.mainDirectory = () => autoBackupRoot;
  const archiveRoot = join(autoBackupRoot, "备份");
  const indexPath = join(archiveRoot, "工作区目录.md");
  const sharedRoot = join(archiveRoot, "科研");
  for (const folder of ["南京(一期)", "a", "Z", "项目 A", "转义(括号)"]) {
    mkdirSync(join(sharedRoot, folder), { recursive: true });
  }
  for (const folder of [".cache", "node_modules", "build", "docs"]) mkdirSync(join(archiveRoot, folder));
  writeFileSync(join(archiveRoot, "docs", "readme.txt"), "");
  writeFileSync(indexPath, [
    "[一期](科研/南京(一期))",
    '[空格](<科研/项目%20A> "测试 (标题)")',
    "[转义](科研/转义\\(括号\\)/)",
    "\x60[举例](不存在/)\x60", "~~~md", "[不检查](无目录/)", "~~~",
    "[依赖](node_modules/)", "[隐藏](.cache/)", "[构建](build/)", "[普通文件](docs/readme.txt)",
  ].join("\n"));
  const expected = plugin.auditWorkspace(archiveRoot);
  assert.equal(expected.invalidLinks, 0);
  assert.equal(expected.validPaths, 7);
  const unlistedOrder = process.platform === "win32" ? ["a", "Z"] : ["Z", "a"];
  assert.deepEqual(expected.unlistedProjects, [...unlistedOrder.map((name) => p("科研", name)), p("重点分类", "项目")]);
  assert.deepEqual(plugin.discoverWorkspaceCategories(autoBackupRoot), ["科研"]);
  assert.deepEqual(await tool.execute({ root: archiveRoot }, {}), expected);
  if (pythonRun.error?.code !== "ENOENT") {
    const py = spawnSync("python", ["-X", "utf8", join(skillDir, "scripts", "audit.py")], { cwd: archiveRoot, encoding: "utf8" });
    assert.equal(py.status, 0, py.stderr);
    assert.equal(normalize(py.stdout), expected.report);
  }
  const sampleBefore = snapshot(autoBackupRoot);
  const archiveView = await callCategoryRoute("archive", { workspaceId: "A", root: fixture });
  assert.equal(archiveView.body.archive.audit.root, archiveRoot);
  assert.deepEqual(archiveView.body.archive.audit, expected);
  const projects = archiveView.body.archive.groups.find((group) => group.name === "科研").projects;
  assert.equal(projects.length, 5);
  assert.ok(projects.find((entry) => entry.name === "南京(一期)").listed);
  assert.ok(projects.every((entry) => entry.modified && entry.path.startsWith(archiveRoot)));
  assert.equal((await callCategoryRoute("archive", {})).status, 404);
  assert.equal((await callCategoryRoute("archive", { workspaceId: "missing" })).status, 404);
  assert.equal(snapshot(autoBackupRoot), sampleBefore);
  services.workspaceRegistry.environments.mainDirectory = () => autoNoneRoot;
  assert.equal((await callCategoryRoute("archive", { workspaceId: "B" })).body.archive, null);
  mkdirSync(join(autoNoneRoot, "备份", "课程", "项目"), { recursive: true });
  const noIndex = (await callCategoryRoute("archive", { workspaceId: "B" })).body.archive;
  assert.equal(noIndex.missing, true);
  assert.equal(noIndex.groups[0].projects[0].listed, false);
  if (symlinkCreated) {
    const guard = join(autoNoneRoot, "guard");
    mkdirSync(guard);
    symlinkSync(archiveRoot, join(guard, "备份"), "junction");
    services.workspaceRegistry.environments.mainDirectory = () => guard;
    assert.deepEqual(plugin.discoverWorkspaceCategories(guard), []);
    assert.equal((await callCategoryRoute("list", { workspaceId: "A" })).body.discoveryWarning, "linked_path");
    assert.equal((await callCategoryRoute("archive", { workspaceId: "A" })).status, 409);
    await assert.rejects(tool.execute({ root: join(guard, "备份") }, {}), { code: "linked_path" });
    assert.throws(() => plugin.auditWorkspace(join(guard, "备份", "科研")), { code: "linked_path" });
    symlinkSync(archiveRoot, join(guard, "工作区目录.md"), "junction");
    assert.throws(() => plugin.auditWorkspace(guard), { code: "linked_path" });
    if (process.platform !== "win32") {
      const linkedIndex = join(guard, "linked-index");
      mkdirSync(linkedIndex);
      symlinkSync(indexPath, join(linkedIndex, "工作区目录.md"), "file");
      assert.throws(() => plugin.auditWorkspace(linkedIndex), { code: "linked_path" });
    }
  }
  services.workspaceRegistry.environments.mainDirectory = originalDirectory;
  console.log("✓ Markdown, no trailing slash, dependency filters, Node/Python parity and link boundaries");
  console.log("✓ registered workspace archive, timestamps, index coverage, no index and read-only checks");

  const workspaceList = async () => (await callCategoryRoute("list", { workspaceId: "A" })).body;
  const initial = await workspaceList();
  const file = { version: 1, fallbackCategory: "待定", categories: [
    { name: "成果", description: "结果" }, { name: "待定", description: "无法归类" },
  ] };
  const rules = (action, revision, extra = {}) => callCategoryRoute("rules",
    { workspaceId: "A", action, revision, mode: "replace", file, ...extra });
  const preview = (await rules("preview", initial.revision)).body;
  assert.deepEqual(preview.changes.added, ["成果", "待定"]);
  assert.equal(preview.nextFallback, "待定");
  assert.deepEqual((await workspaceList()).categories, []);
  for (const invalid of [null, {}, { ...file, version: 2 }, { ...file, fallbackCategory: "不存在" },
    { ...file, categories: [{ name: "CON", description: "x" }] },
    { ...file, categories: [file.categories[0], file.categories[0]] }]) {
    assert.ok((await rules("import", initial.revision, { file: invalid })).status >= 400);
  }
  scopedStorage.setFailPut(true);
  assert.equal((await rules("import", initial.revision)).status, 503);
  scopedStorage.setFailPut(false);
  assert.deepEqual((await workspaceList()).categories, []);
  const applied = (await rules("import", initial.revision)).body;
  assert.equal(applied.categories[1].id, applied.fallbackId);
  assert.equal((await rules("import", initial.revision)).status, 409);
  const worker = { agent: { session: { id: "session-A" } } };
  assert.equal((await categoriesTool.execute({}, worker)).fallbackCategory, "待定");
  const selected = (await rules("fallback", applied.revision, { id: applied.categories[0].id })).body;
  assert.equal(selected.fallbackId, applied.categories[0].id);
  const renamed = (await callCategoryRoute("update", {
    workspaceId: "A", ...selected.categories[0], name: "新成果",
  })).body;
  assert.equal((await categoriesTool.execute({}, worker)).fallbackCategory, "新成果");
  const skip = (await rules("import", renamed.revision, { mode: "skip" })).body;
  assert.equal(skip.categories.length, 3);
  assert.equal(skip.fallbackId, selected.fallbackId);
  const changedFile = { ...file, categories: [file.categories[0], { name: "待定", description: "变化" }] };
  const merged = (await rules("import", skip.revision, { mode: "merge", file: changedFile })).body;
  assert.equal(merged.categories[1].description, "变化");
  assert.equal(merged.fallbackId, applied.fallbackId);
  const plan = (await rules("preview", merged.revision)).body;
  assert.deepEqual(plan.changes.removed, ["新成果"]);
  assert.equal(plan.changes.changed.length, 1);
  const reset = await rules("import", merged.revision, { file: { version: 1, categories: [] } });
  assert.equal(reset.body.categories.length, 0);
  assert.deepEqual((await workspaceList()).categories, []);
  assert.deepEqual((await callCategoryRoute("list", {})).body.categories, finalCategories);

  const medium = createFakeStorageDomain();
  const { createCategoryStore, revision, fallbackRecord } = categoryStoreModule;
  const bulk = createCategoryStore(medium.service);
  const [builtIn] = await bulk.list();
  await bulk.update({ ...builtIn, name: "暂存" });
  assert.equal(fallbackRecord(await bulk.list()).name, "暂存");
  const batch = { action: "import", mode: "replace", file, revision: revision(await bulk.list()) };
  medium.setFailGlobal(true);
  await assert.rejects(bulk.changeRules(batch, ""), { code: "storage_unavailable" });
  assert.equal((await bulk.list())[0].name, "暂存");
  medium.setFailGlobal(false);
  const concurrent = await Promise.allSettled([bulk.changeRules(batch, ""), bulk.changeRules(batch, "")]);
  assert.deepEqual(concurrent.map((entry) => entry.status), ["fulfilled", "rejected"]);
  assert.equal(concurrent[1].reason.code, "rules_changed");
  const sharedSaved = await bulk.list();
  assert.equal(fallbackRecord(sharedSaved).name, "待定");
  const parsed = categoryStoreModule.CATEGORY_DOMAIN_SPEC.global.schema.parse(medium.getGlobal());
  assert.deepEqual(parsed.rules, sharedSaved);
  await bulk.close();
  const reopened = createCategoryStore(medium.service);
  assert.deepEqual(await reopened.list(), sharedSaved);
  await reopened.create({ name: "历史", description: "旧记录" });
  await reopened.remove(sharedSaved[1].id);
  assert.deepEqual((await reopened.list()).map((item) => item.name), ["成果", "历史"]);
  await reopened.close();
  console.log("✓ rules preview, three modes, fallback rename, isolation, stale revision and persistence");

  // Deleting the last local rule must not report a failed deletion if the
  // subsequent inherited-rule lookup is unavailable.
  const blocked = createFakeStorageDomain();
  const isolatedRoutes = new Map();
  const isolatedEffects = [];
  plugin.apply({
    skills: { register() {} }, tools: { register() {} },
    effect(fn) { isolatedEffects.push(fn()); },
    get(key) { return key === "workspaceRegistry" ? services.workspaceRegistry :
      { fetch: { register(route) { isolatedRoutes.set(route.path.split("/").pop(), route.fetch); } } }; },
    storageDomain: { open(spec) {
      if (spec.name === "work_artifact_organizer") throw new Error("simulated outage");
      return blocked.service.open(spec);
    } },
  });
  async function isolatedCall(key, body) {
    const result = await isolatedRoutes.get(key)(new Request("http://dsh.test/", {
      method: "POST", body: JSON.stringify({ workspaceId: "A", ...body }),
    }));
    return result.json();
  }
  const createdLocal = await isolatedCall("create", file.categories[0]);
  const removedLocal = await isolatedCall("delete", { id: createdLocal.category.id });
  assert.ok(removedLocal.ok && removedLocal.inheritanceUnavailable);
  assert.deepEqual(blocked.records(), []);
  for (const dispose of isolatedEffects) await dispose?.();
  console.log("✓ successful deletion survives an inherited-rule storage outage");


  // Client module contract (VM smoke test: registration, exports, slots, locale)
  // -------------------------------------------------------------------------

  const clientPath = join(pluginRoot, "lib", "client.js");
  const clientSource = readFileSync(clientPath, "utf8");
  assert.ok(clientSource.includes('const CLIENT_VERSION = "' + packageJson.version + '"'));
  console.log("✓ workbench version matches package, incompatible writes rejected before mutation");
  assert.match(
    clientSource,
    /const API_BASE = "api\/work-artifact-organizer\/categories"/,
    "client API base matches the host route prefix",
  );
  let clientModuleDefinition = null;
  vm.runInNewContext(
    clientSource,
    {
      window: {
        __ModuleLoader__: {
          load(definition) {
            clientModuleDefinition = definition;
          },
        },
      },
    },
    { filename: clientPath },
  );
  assert.ok(clientModuleDefinition, "client bundle calls window.__ModuleLoader__.load");
  assert.equal(clientModuleDefinition.id, "dsh-work-artifact-organizer");
  assert.equal(typeof clientModuleDefinition.factory, "function");

  const fakeReact = {
    useMemo(factory) {
      return factory();
    },
    createElement(type, props, ...children) {
      return { type, props, children };
    },
    useEffect() {},
    useRef(initial) {
      return { current: initial };
    },
    useState(initial) {
      return [typeof initial === "function" ? initial() : initial, () => {}];
    },
  };
  const fakeReactDOM = {
    createPortal(node, container) {
      return { type: "portal", node, container };
    },
  };
  const requiredModules = [];
  const clientExports = clientModuleDefinition.factory((specifier) => {
    requiredModules.push(specifier);
    if (specifier === "react") return fakeReact;
    if (specifier === "react-dom") return fakeReactDOM;
    throw new Error(`unexpected client require: ${specifier}`);
  });
  assert.deepEqual(requiredModules, ["react", "react-dom"]);
  assert.deepEqual([...clientExports.inject], ["slots", "locale"]);
  assert.equal(typeof clientExports.apply, "function");

  const clientEffects = [];
  const clientLocales = new Map();
  const clientSlotOwners = [];
  const clientSlots = [];
  clientExports.apply({
    effect(fn, label) {
      const dispose = fn();
      clientEffects.push({ label, dispose });
      return dispose;
    },
    locale: {
      register(ns, dictionaries) {
        clientLocales.set(ns, dictionaries);
        return () => {
          clientLocales.delete(ns);
        };
      },
      bind(ns) {
        return (key) => clientLocales.get(ns)?.zh?.[key] ?? key;
      },
    },
    slots: {
      inject(owner, callback) {
        clientSlotOwners.push(owner);
        return callback();
      },
      register(spec, component) {
        clientSlots.push({ spec, component });
        return () => {};
      },
    },
  });
  assert.deepEqual(clientSlotOwners, ["main", "sidebar.panellist"]);
  assert.equal(clientSlots.length, 2);
  const mainSlot = clientSlots.find((slot) => slot.spec.name === "main");
  const sidebarSlot = clientSlots.find((slot) => slot.spec.name === "sidebar.panellist");
  assert.equal(mainSlot?.spec.key, "work-artifact-organizer");
  assert.equal(mainSlot?.spec.locale, "dsh-work-artifact-organizer");
  assert.equal(typeof mainSlot?.component, "function");
  assert.equal(sidebarSlot?.spec.id, "work-artifact-organizer");
  assert.equal(sidebarSlot?.spec.order, 30);
  assert.equal(sidebarSlot?.spec.locale, "dsh-work-artifact-organizer");
  assert.equal(typeof sidebarSlot?.spec.label, "function");
  assert.equal(sidebarSlot.spec.label(), "工作成果归档");
  const clientDictionaries = clientLocales.get("dsh-work-artifact-organizer");
  assert.ok(clientDictionaries?.zh && clientDictionaries?.en, "zh and en dictionaries registered");
  assert.deepEqual(
    Object.keys(clientDictionaries.zh).sort(),
    Object.keys(clientDictionaries.en).sort(),
    "zh and en dictionaries expose the same keys",
  );
  assert.equal(clientDictionaries.zh["nav.title"], "工作成果归档");
  assert.equal(clientDictionaries.en["nav.title"], "Work Artifact Archive");
  assert.match(clientDictionaries.zh["list.emptyNote"], /临时归类/);
  assert.match(clientDictionaries.en["list.emptyNote"], /temporarily group/);
  assert.ok(!("fallback.badge" in clientDictionaries.zh));
  assert.ok(!("error.reserved_name" in clientDictionaries.zh), "其他 is no longer a reserved-name error");
  assert.ok(!clientDictionaries.zh["form.nameHint"].includes("不能使用内置兜底名称"), "name hint allows editing 其他");
  assert.ok("auto.heading" in clientDictionaries.zh);
  assert.ok("auto.saveRule" in clientDictionaries.zh);
  assert.ok("auto.description" in clientDictionaries.zh);
  assert.ok("workspace.defaultHint" in clientDictionaries.zh);
  assert.ok("workspace.defaultHint" in clientDictionaries.en);
  assert.match(clientSource, /autoCategories/);
  assert.match(clientSource, /wa-auto-section/);
  assert.doesNotMatch(clientSource, /99_其他/);
  assert.doesNotMatch(clientSource, /is-fallback/);
  assert.doesNotMatch(clientSource, /payload\.fallbackCategory/);
  assert.doesNotMatch(clientSource, /\.wa-list-empty\b/, "unused legacy CSS removed");
  assert.ok("workspace.copyShared" in clientDictionaries.zh);
  assert.ok("loadError.backToShared" in clientDictionaries.zh);
  assert.match(clientSource, /function requestCopyShared\(/);
  assert.match(clientSource, /type:\s*"copyShared"/);
  assert.match(clientDictionaries.zh["error.invalid_name"], /工作区保留名称/);
  assert.match(clientDictionaries.en["error.invalid_name"], /workspace name/);
  const renderedMain = mainSlot.component();
  assert.equal(typeof renderedMain?.type, "function");
  assert.equal(typeof renderedMain?.props?.t, "function");
  assert.equal(renderedMain.type(renderedMain.props).props["aria-busy"], "true");
  assert.equal(clientEffects.length, 1);
  for (const effect of clientEffects) effect.dispose();
  assert.equal(clientLocales.size, 0, "locale registration disposes cleanly");

  // -------------------------------------------------------------------------
  // Effect disposers, reload persistence, and route cleanup
  // -------------------------------------------------------------------------

  const effectLabels = registered.effects.map((effect) => effect.label);
  assert.equal(registered.effects.length, 11);
  assert.match(effectLabels[0], /register skill work-artifact-organizer/);
  assert.match(effectLabels[1], /register tool work_artifact_audit/);
  assert.ok(effectLabels.includes("dsh-work-artifact-organizer: close category store"));
  assert.ok(effectLabels.some((label) => /register tool work_artifact_categories/.test(label)));
  assert.equal(
    effectLabels.filter((label) => /route \/api\/work-artifact-organizer\/categories\//.test(label)).length,
    7,
  );
  assert.equal(routes.size, 7);
  const disposals = registered.effects.map((effect) => effect.dispose());
  await Promise.all(disposals.map((value) => Promise.resolve(value)));
  assert.equal(disposed.skill, true);
  assert.equal(disposed.tool, true);
  assert.deepEqual([...unregisteredTools].sort(), ["work_artifact_audit", "work_artifact_categories"]);
  assert.equal(routes.size, 0, "route disposers unregister every route");
  assert.equal(disposedRoutes.length, 7);
  assert.equal(storage.closeCalls, 1, "plugin disposal closes the category domain");
  assert.equal(scopedStorage.closeCalls, 1);
  const reloadedScopes = categoryStoreModule.createCategoryStore(scopedStorage.service);
  assert.equal((await reloadedScopes.list("B"))[0].description, "B 专用");
  assert.deepEqual(await reloadedScopes.list("A"), []);
  await reloadedScopes.close();
  console.log("✓ workspace selection, session and directory matching, isolation, persistence and fallback");

  // Reopening with the same medium returns the persisted definitions.
  const reloadedStore = categoryStoreModule.createCategoryStore(storage.service);
  const reloadedRecords = await reloadedStore.list();
  assert.deepEqual(
    reloadedRecords.map(categoryStoreModule.publicCategory),
    finalCategories,
    "saved categories survive plugin reload",
  );
  assert.equal(storage.openCalls, 2);
  await reloadedStore.close();
  assert.equal(storage.closeCalls, 2);

  console.log(
    `✓ manifest: engines.dsh ${packageJson.engines.dsh}; exports and ${packageJson.files.length} files entries resolve`,
  );
  console.log(
    `✓ metadata: zh + en title/description/meta.detail; single-image detail docs in the package; ` +
      `icon.svg ${iconSize} bytes; preview.svg ${statSync(previewPath).size} bytes (640×360, self-contained, text-free)`,
  );
  console.log(
    "✓ plugin module: dsh-work-artifact-organizer " +
      "(inject: skills, tools, workingDirectory, storageDomain; optional connection via inject)",
  );
  console.log("✓ skill registered: work-artifact-organizer (resourceBase → skill/work-artifact-organizer)");
  console.log("✓ tools registered: work_artifact_audit, work_artifact_categories");
  console.log(
    `✓ audit report matches expected fixture output (${result.validPaths} valid paths, ${result.invalidLinks} broken links)`,
  );
  console.log(
    `✓ linked-entry branch: ${symlinkCreated ? "linked category entry reported as skipped, not followed" : symlinkNote}`,
  );
  console.log("✓ clean workspace: empty finding lists and \"有效路径 0，失效链接 0\" report");
  console.log("✓ error branches: non-object arguments, non-string root, missing index, missing root, root-is-file");
  console.log(`✓ python audit.py parity: ${pythonNote}`);
  console.log("✓ read-only guarantee: fixture unchanged before/after audit");
  console.log(
    `✓ categories tool: default 其他, customized flag, adaptive guidance, saved definitions and creation-order output ` +
      `(${finalCategories.length} saved, fallback «其他»)`,
  );
  console.log(
    "✓ categories API: list/create/update/delete, validation branches, duplicate-name 409, " +
      "serialized concurrent creates, storage failures as 503",
  );
  console.log(
    "✓ categories persistence: default seeding, legacy preservation, deleted categories stay deleted, " +
      "retryable initialization, saved definitions preserved across reload",
  );
  console.log(
    "✓ client bundle: window.__ModuleLoader__ contract, react/react-dom requires, zh+en dictionaries, " +
      "main + sidebar.panellist slots",
  );
  console.log("✓ disposers: skill, both tools, category domain, seven routes, and locale registration clean up");

} finally {
  for (const dir of [fixture, cleanRoot, emptyRoot, extraRoot]) {
    rmSync(dir, { recursive: true, force: true });
  }
}
