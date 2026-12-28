// @ts-check
import { randomUUID } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { CategoryError, fallbackRecord } from "./category-store.js";
import { inspectCandidate } from "./archive.js";

const MAX_SESSIONS = 200;
const MAX_FILES = 100;
const PLAN_LIFETIME = 10 * 60 * 1000;

// Extract only file references, never message bodies. A write intent without
// a successful matching tool result isn't evidence that a file was produced.
/**
 * @param {Array<{ type: string, data?: any }>} events
 * @param {number} [turn]
 */
export function outputPaths(events, turn) {
  /** @type {Set<string>} */
  const paths = new Set();
  /** @type {Map<string, string>} */
  const writes = new Map();
  for (const { type, data } of events) {
    if (!data || (turn !== undefined && data.turn !== turn)) continue;
    if (type === "deliverables/presented" && Array.isArray(data.files)) {
      for (const file of data.files) if (typeof file?.path === "string") paths.add(file.path);
    } else if (type === "tool/call" && data.callId && ["write", "edit"].includes(data.name)) {
      try {
        const args = typeof data.arguments === "string" ? JSON.parse(data.arguments) : data.arguments;
        const path = args?.path ?? args?.file_path ?? args?.filePath;
        if (typeof path === "string") writes.set(data.callId, path);
      } catch { /* Incomplete tool arguments. */ }
    } else if (type === "tool/result") {
      const id = data.message?.toolCallId ?? data.callId;
      const recorded = writes.get(id);
      if (recorded !== undefined && data.message && !data.error && !data.message.isError) paths.add(recorded);
      writes.delete(id);
    }
  }
  return [...paths];
}

/** @param {{ records: any[], settings: { backupDir: string } }} effective */
function targetOf(effective) {
  const category = fallbackRecord(effective.records);
  if (!category) throw new CategoryError("need_fallback", "请先在规则设置中指定兜底分类。", "category", 409);
  return { categoryId: category.id, category: category.name, expectedDir: effective.settings.backupDir };
}

/** @param {string} sessionId */
function sessionProject(sessionId) {
  return "会话-" + sessionId.replace(/[^a-z0-9_-]/gi, "_").slice(-64);
}

/**
 * @param {any} ctx
 * @param {any} workspaces
 * @param {any} categories
 * @param {any} archive
 * @param {{ bindEvents?: boolean }} [config]
 */
export function createCollection(ctx, workspaces, categories, archive, config = {}) {
  /** @type {Map<string, any>} */
  const plans = new Map();
  /** @type {WeakMap<object, any>} */
  const turns = new WeakMap();
  /** @type {Map<string, any>} */
  const status = new Map();
  /** @param {string} id @param {string} workspaceId */
  const owns = (id, workspaceId) => workspaces.ownerOf(id) === workspaceId;
  /** @param {string} id */
  const target = async id => targetOf(await categories.forSessionWithSettings(id));

  /**
   * @param {string} root
   * @param {{ categoryId: string, category: string, expectedDir: string }} destination
   * @param {Array<{ id: string, title: string, cwd?: string, paths: string[] }>} sessions
   * @param {AbortSignal} [signal]
   * @param {number} [offset]
   */
  async function candidates(root, destination, sessions, signal, offset = 0) {
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {Array<any>} */
    const items = [];
    let skipped = 0;
    for (const session of sessions) {
      for (const path of session.paths) {
        signal?.throwIfAborted();
        const abs = resolve(session.cwd && isAbsolute(session.cwd) ? session.cwd : root, path);
        if (seen.has(abs)) continue;
        if (items.length >= MAX_FILES || seen.size >= offset + 2000) {
          return { items, skipped, truncated: true, nextPath: seen.size };
        }
        seen.add(abs);
        if (seen.size <= offset) continue;
        try {
          const candidate = await inspectCandidate(root, abs, destination.expectedDir);
          if (candidate) {
            items.push({ ...candidate, sessionId: session.id, sessionTitle: session.title,
              project: sessionProject(session.id), id: randomUUID() });
          } else skipped++;
        } catch { skipped++; }
      }
    }
    return { items, skipped, truncated: false };
  }

  /**
   * @param {{ workspaceId: string, root: string, destination: any }} plan
   * @param {any[]} items
   * @param {string} origin
   * @param {number} [policyRevision]
   */
  async function collect(plan, items, origin, policyRevision) {
    const { workspaceId, root, destination } = plan;
    /** @type {{ archived: number, duplicate: number, failed: number, failures: Array<{ source: string, code: string }> }} */
    const report = { archived: 0, duplicate: 0, failed: 0, failures: [] };
    /** @type {any[]} */
    const requests = [];
    for (const item of items) {
      if (!owns(item.sessionId, workspaceId) || workspaces.pathOf(workspaceId) !== root) {
        report.failed++;
        report.failures.push({ source: item.source, code: "workspace_unavailable" });
        continue;
      }
      requests.push({
        workspaceId, workspacePath: root, ...destination, origin, policyRevision,
        project: item.project, source: item.source, candidate: item,
        sessionId: item.sessionId, sessionTitle: item.sessionTitle,
      });
    }
    if (requests.length) {
      const results = await archive.archiveMany(requests);
      results.forEach((/** @type {any} */ result, /** @type {number} */ i) => {
        if (result.status === "archived") report.archived++;
        else if (result.status === "duplicate") report.duplicate++;
        else {
          report.failed++;
          report.failures.push({ source: requests[i].source, code: result.code });
        }
      });
    }
    return report;
  }

  /**
   * @param {string} workspaceId
   * @param {string} root
   * @param {AbortSignal} [signal]
   * @param {{ session?: number, path?: number }} [cursor]
   */
  async function scan(workspaceId, root, signal, cursor = {}) {
    const { session = 0, path = 0 } = cursor;
    if (![session, path].every(value => Number.isSafeInteger(value) && value >= 0)) {
      throw new CategoryError("invalid_input", "无效的扫描起点。");
    }
    const query = ctx.get?.("sessionQuery", false);
    if (!query?.listSessions || !query?.readSession) {
      throw new CategoryError("history_unavailable", "当前宿主不支持会话历史读取。", undefined, 503);
    }
    const destination = await target(workspaceId);
    const records = (await query.listSessions(signal)).filter((/** @type {any} */ record) => owns(record.header?.id, workspaceId));
    const sessions = [];
    let errors = 0;
    for (const { header } of records.slice(session, session + MAX_SESSIONS)) {
      signal?.throwIfAborted();
      try {
        const log = await query.readSession(header.id);
        const events = log.events.slice(log.inheritedEventCount || 0);
        const title = events.findLast((/** @type {any} */ event) => event.type === "session/title")?.data?.title;
        sessions.push({ id: header.id, title: String(title ?? header.title ?? "").slice(0, 300),
          cwd: header.cwd, paths: outputPaths(events) });
      } catch { errors++; }
    }
    const results = await candidates(root, destination, sessions, signal, path);
    const next = results.truncated ? { session, path: results.nextPath }
      : records.length > session + MAX_SESSIONS ? { session: session + MAX_SESSIONS, path: 0 } : null;
    const token = randomUUID();
    const plan = { workspaceId, root, destination, ...results, token,
      expires: Date.now() + PLAN_LIFETIME };
    for (const [key, entry] of plans) if (entry.expires < Date.now() || entry.workspaceId === workspaceId) plans.delete(key);
    if (plans.size >= 16) {
      const oldest = plans.keys().next().value;
      if (oldest !== undefined) plans.delete(oldest);
    }
    plans.set(token, plan);
    return { token, ...results, sessions: sessions.length, errors, category: destination.category,
      truncated: !!next, next };
  }

  /**
   * @param {string} workspaceId
   * @param {string} root
   * @param {Record<string, any>} body
   */
  async function commit(workspaceId, root, body) {
    const plan = plans.get(body.token);
    const selected = new Set(Array.isArray(body.ids) ? body.ids : []);
    if (!plan || plan.workspaceId !== workspaceId || plan.root !== root || plan.expires < Date.now()) {
      throw new CategoryError("stale_plan", "清单已过期，请重新扫描。", undefined, 409);
    }
    const items = plan.items.filter((/** @type {any} */ item) => selected.has(item.id));
    if (!items.length || items.length !== selected.size) throw new CategoryError("invalid_input", "需要选择候选文件。");
    plans.delete(body.token);
    const destination = await target(workspaceId);
    if (destination.categoryId !== plan.destination.categoryId || destination.expectedDir !== plan.destination.expectedDir
      || destination.category !== plan.destination.category) {
      throw new CategoryError("stale_plan", "归档设置已变，请重新扫描。", undefined, 409);
    }
    return collect(plan, items, "history");
  }

  /**
   * @param {string} workspaceId
   * @param {string} root
   * @param {{ enabled: boolean, revision: number }} [update]
   */
  async function options(workspaceId, root, update) {
    if (update?.enabled) await target(workspaceId);
    const policy = await archive.automatic(workspaceId, root, update);
    return { ...policy, lastRun: status.get(workspaceId) };
  }

  // Only run for a completed turn that started with this same policy.
  // A late enable must not retroactively collect an in-progress conversation.
  /** @param {any} session @param {any} state */
  async function finish(session, state) {
    const { workspaceId, root, turn, id } = state;
    try {
      const policy = await state.policy;
      if (!policy?.enabled || !owns(id, workspaceId)) return;
      const destination = await target(workspaceId);
      const events = session.snapshotEvents(state.start ?? 0);
      const title = events.findLast((/** @type {any} */ event) => event.type === "session/title")?.data?.title;
      const found = await candidates(root, destination, [{
        id, title: String(title ?? session.header?.title ?? "").slice(0, 300), cwd: session.header?.cwd,
        paths: outputPaths(events, turn),
      }]);
      const result = await collect({ workspaceId, root, destination }, found.items, "automatic", policy.revision);
      status.set(workspaceId, { archived: result.archived, duplicate: result.duplicate, failed: result.failed,
        skipped: found.skipped, truncated: found.truncated, at: Date.now() });
    } catch { status.set(workspaceId, { error: true, at: Date.now() }); }
  }

  /** @param {any} session @param {any} event */
  function handleSessionEvent(session, event) {
    if (event.type === "turn/start") {
      const id = session.header?.id ?? session.id;
      const workspaceId = workspaces.ownerOf(id);
      const root = workspaceId && workspaces.pathOf(workspaceId);
      if (!root || !isAbsolute(root) || !Number.isInteger(event.data?.turn)) return;
      turns.set(session, { id, workspaceId, root, turn: event.data.turn, start: event.seq,
        policy: archive.automatic(workspaceId, root).catch(() => null) });
    } else if (event.type === "turn/end") {
      const state = turns.get(session);
      turns.delete(session);
      if (state && state.turn === event.data?.turn && event.data.reason?.kind === "completed") {
        void finish(session, state);
      }
    }
  }

  if (config.bindEvents !== false) {
    ctx.on?.("session/event", handleSessionEvent);
  }

  return { options, scan, commit, handleSessionEvent };
}
