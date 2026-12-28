// Archive library dashboard: stats, full-text search, index controls, versions, and operations history.

function ArchiveSearchResults({ t, search, searching, error, onPreview }) {
  const label = (key, vars) => translate(t, key, vars);
  if (error) return h("div", { className: "wa-alert", role: "alert" }, error);
  if (searching && !search) {
    return h("div", { className: "wa-path", role: "status" }, label("archive.search.searching"));
  }
  if (!search) return null;
  const results = Array.isArray(search.results) ? search.results : [];
  return h("div", { className: "wa-search-results" },
    search.scanWarning ? h("div", { className: "wa-alert", role: "alert" }, label("archive.scanIncomplete")) : null,
    h("div", { className: "wa-path" },
      label("archive.search.results", {
        count: results.length, scanned: search.scanned || 0, reads: search.readCount || 0, hits: search.cacheHits || 0, disk: search.diskHits || 0,
      })),
    search.pdfWarning ? h("p", { className: "wa-hint" },
      (search.skippedPdfs ? label("work.pdfSkipped", { n: search.skippedPdfs }) + " " : "") + label("work." + search.pdfWarning)) : null,
    results.length === 0
      ? h("p", { className: "wa-path" }, label("archive.search.none"))
      : results.map((result) => h("div", { key: result.rel, className: "wa-search-result" },
          h("div", { className: "wa-flex" },
            h("div", { className: "wa-grow" },
              h("div", { className: "wa-result-name" }, result.name,
                h("span", { className: "wa-chip" + (result.matchedContent ? " is-version" : "") },
                  label(result.matchedContent ? "archive.search.contentHit" : "archive.search.pathHit")),
                result.page ? h("span", { className: "wa-chip wa-pdf-page" }, label("work.pdfPage", { n: result.page }) + (result.recognized ? " · OCR" : "")) : null,
                result.archiveId ? null : h("span", { className: "wa-chip" }, label("archive.search.untracked")),
                result.version ? h("span", { className: "wa-chip" }, "v" + result.version) : null),
              h("div", { className: "wa-path" }, result.relFromWorkspace),
              result.sessionId
                ? h("div", { className: "wa-path" },
                    label("archive.preview.session", { session: archiveSessionName(t, result) }))
                : null),
            action(label("archive.search.view"), () => onPreview(result), false, true)),
          result.snippet ? h("div", { className: "wa-snippet" }, result.snippet) : null)),
    search.truncated
      ? h("p", { className: "wa-hint" }, label("archive.search.truncated", { count: results.length }))
      : null);
}

function IndexTools({ workspaceId, t, type, disabled }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const active = useRef(null);
  const msg = (key, vars) => translate(t, "work." + key, vars);
  useEffect(() => () => active.current?.abort(), []);
  async function run(indexAction, filter) {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setBusy(true);
    setNote("");
    try {
      const { search } = await apiArchive("search", { workspaceId, query: "", type: filter, indexAction }, controller.signal);
      if (controller.signal.aborted) return;
      if (indexAction === "clear") setNote(msg(search.cleared ? "indexClear" : "indexOff"));
      else setNote(msg("indexDone", { n: search.indexed, r: search.readCount, h: search.cacheHits })
        + (search.persisted ? "" : " " + msg("indexOff"))
        + (search.truncated || search.skippedPdfs ? " " + msg("indexMore") : "")
        + (search.pdfWarning ? " " + msg(search.pdfWarning) : ""));
    } catch (error) {
      if (!controller.signal.aborted) setNote(errorText(t, error));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  return h("details", { className: "wa-index" },
    h("summary", null, msg("buildIndex")),
    h("p", { className: "wa-path" }, msg("indexTip")),
    h("div", { className: "wa-flex" },
      action(msg("buildIndex"), () => run("build", type), disabled || busy),
      action(msg("batchOcr"), () => run("build", "pdf"), disabled || busy),
      action(msg("clearIndex"), () => run("clear", ""), disabled || busy),
      busy ? action(msg("cancelIndex"), () => active.current?.abort()) : null),
    h("div", { className: "wa-path", role: "status" }, busy ? translate(t, "common.working") : note));
}

function ArchiveLibrary({ t, workspaceId }) {
  const [library, setLibrary] = useState(null);
  const [number, setNumber] = useState(1);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState("files");
  const [session, setSession] = useState("");
  const [query, setQuery] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [searchNonce, setSearchNonce] = useState(0);
  const [searchData, setSearchData] = useState(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState("");
  const [preview, setPreview] = useState(null);
  const previewCounter = useRef(0);
  const [integrity, setIntegrity] = useState(null);
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState("");
  const [notice, setNotice] = useState("");
  const [expandedGroups, setExpandedGroups] = useState(new Set());
  const [type, setType] = useState("");
  const [versions, setVersions] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState("");
  const verifyAbort = useRef(null);
  const restoreAbort = useRef(null);
  const label = (key, vars) => translate(t, key, vars);

  useEffect(() => () => {
    verifyAbort.current?.abort();
    restoreAbort.current?.abort();
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    apiArchive("library", { workspaceId, page: { number, session, type, mode } }, controller.signal).then((payload) => {
      if (controller.signal.aborted) return;
      const data = payload.library;
      if (!data || !Array.isArray(data.archives) || !Array.isArray(data.operations)
        || !data.stats || typeof data.stats !== "object") {
        throw new ApiError("bad_response");
      }
      setLibrary(data);
      setLoading(false);
    }).catch((err) => {
      if (!controller.signal.aborted) {
        setError(err);
        setLoading(false);
      }
    });
    return () => controller.abort();
  }, [workspaceId, reload, number, session, type, mode]);

  useEffect(() => {
    if (!searchTerm && !type) {
      setSearchData(null);
      setSearching(false);
      setSearchError("");
      return undefined;
    }
    const controller = new AbortController();
    setSearching(true);
    setSearchError("");
    setSearchData(null);
    apiArchive("search", { workspaceId, query: searchTerm, type }, controller.signal).then((payload) => {
      if (controller.signal.aborted) return;
      const data = payload.search;
      if (!data || !Array.isArray(data.results)) throw new ApiError("bad_response");
      setSearchData(data);
      setSearching(false);
    }).catch((err) => {
      if (!controller.signal.aborted) {
        setSearchError(errorText(t, err));
        setSearching(false);
      }
    });
    return () => controller.abort();
  }, [workspaceId, searchTerm, searchNonce, type]);

  const archives = useMemo(() => (library && Array.isArray(library.archives) ? library.archives : []),
    [library]);
  const page = library?.page;
  const sessionOptions = useMemo(() => (page?.sessions || []).map(item => ({
    ...item, label: item.id === "__none__" ? label("archive.library.noSession") : item.title || item.id,
  })), [page, t]);
  const grouped = useMemo(() => groupArchiveVersions(archives), [archives]);

  function openPreview(ref, title) {
    previewCounter.current += 1;
    setPreview({ key: previewCounter.current, ref, title });
  }

  async function copy(text) {
    const ok = await copyText(text);
    setNotice(label(ok ? "archive.library.copied" : "archive.library.manual"));
  }

  function refresh() {
    setReload((value) => value + 1);
    if (searchTerm || type) setSearchNonce((value) => value + 1);
    setIntegrity(null);
    setVerifyError("");
  }

  async function verifyAll() {
    const controller = new AbortController();
    verifyAbort.current?.abort();
    verifyAbort.current = controller;
    setVerifying(true);
    setVerifyError("");
    setIntegrity(null);
    try {
      const payload = await apiArchive("verify", { workspaceId, findingsOnly: true }, controller.signal);
      if (controller.signal.aborted) return;
      if (!payload.integrity || !payload.integrity.summary
        || !Array.isArray(payload.integrity.records)) {
        throw new ApiError("bad_response");
      }
      setIntegrity(payload.integrity);
    } catch (err) {
      if (!controller.signal.aborted) setVerifyError(errorText(t, err));
    } finally {
      if (verifyAbort.current === controller) {
        verifyAbort.current = null;
        setVerifying(false);
      }
    }
  }

  function submitSearch(event) {
    event.preventDefault();
    const next = query.trim();
    if (!next) {
      setSearchTerm("");
      setSearchData(null);
      setSearchError("");
      return;
    }
    if (next === searchTerm) setSearchNonce((value) => value + 1);
    else setSearchTerm(next);
  }

  function clearSearch() {
    setQuery("");
    setSearchTerm("");
    setSearchData(null);
    setSearchError("");
  }

  async function restoreCopy(record) {
    const controller = new AbortController();
    restoreAbort.current?.abort();
    restoreAbort.current = controller;
    setRestoring(true);
    setRestored("");
    try {
      const { restored: result } = await apiArchive("restore", { workspaceId, id: record.id }, controller.signal);
      if (controller.signal.aborted) return;
      setRestored(label("work.restored", { path: result.rel }) + (result.logged ? "" : " " + label("work.logFailed")));
      refresh();
    } catch (err) {
      if (!controller.signal.aborted) setRestored(errorText(t, err));
    } finally {
      if (restoreAbort.current === controller) {
        restoreAbort.current = null;
        setRestoring(false);
      }
    }
  }

  function toggleHistory(groupId) {
    setExpandedGroups((previous) => {
      const next = new Set(previous);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  if (!workspaceId) {
    return h("div", { className: "wa-state-full", role: "status" }, label("archive.library.select"));
  }
  if (loading && !library) {
    return h("div", { className: "wa-state-full", role: "status" },
      h("span", { className: "wa-spinner", "aria-hidden": true }),
      h("p", { className: "wa-state-title" }, label("archive.library.loading")));
  }
  if (error && !library) {
    return h("div", { className: "wa-state-full", role: "alert" },
      h("p", { className: "wa-state-title" }, label("archive.library.error")),
      h("p", { className: "wa-state-body" }, errorText(t, error)),
      h("div", { className: "wa-state-actions" },
        action(label("archive.library.retry"), refresh, false, true)));
  }

  const stats = library?.stats || {};
  const operations = library?.operations || [];
  const byCategory = library?.byCategory || [];
  const statCards = [
    { key: "tracked", value: stats.tracked || 0 },
    { key: "files", value: stats.files || 0 },
    { key: "bytes", value: formatBytes(stats.bytes || 0) },
    { key: "categories", value: stats.categories || 0 },
    { key: "projects", value: stats.projects || 0 },
    { key: "sessions", value: stats.sessions || 0 },
    { key: "versionGroups", value: stats.versionGroups || 0 },
    { key: "operations", value: stats.operations || operations.length },
    { key: "untracked", value: stats.untracked || 0, warn: (stats.untracked || 0) > 0 },
  ];
  const summary = integrity?.summary;

  return h("div", { className: "wa-archive-library" },
    h("div", { className: "wa-library-toolbar" },
      h("span", { className: "wa-path", role: "status" }, notice
        || (stats.tracked === 0
          ? label("archive.library.empty")
          : label("archive.library.count", { count: stats.tracked, groups: stats.versionGroups || 0 }))),
      loading
        ? h("span", { className: "wa-path", role: "status" }, label("archive.library.loading"))
        : action(label("archive.library.refresh"), refresh)),
    error ? h("div", { className: "wa-alert", role: "alert" }, errorText(t, error)) : null,
    h(CollectionControls, { t, workspaceId, refresh, reload }),
    h("div", { className: "wa-stats-grid" },
      statCards.map((card) => h("div", {
        key: card.key, className: "wa-stat-card" + (card.warn ? " is-warn" : ""),
      },
        h("div", { className: "wa-stat-value" }, String(card.value)),
        h("div", { className: "wa-stat-label" }, label("archive.stats." + card.key))))),
    library?.scanWarning ? h("div", { className: "wa-alert", role: "alert" }, label("archive.scanIncomplete")) : null,
    library?.scanTruncated
      ? h("p", { className: "wa-hint" }, label("archive.library.scanTruncated", { count: stats.files || 0 }))
      : null,
    h("div", { className: "wa-verify-bar" },
      h("div", { className: "wa-grow" },
        h("strong", null, label("archive.view.browse")),
        h("div", { className: "wa-path" },
          label("archive.library.path") + "：" + (library?.settings?.backupDir || DEFAULT_BACKUP_DIR)
          + " / " + (library?.settings?.indexFile || DEFAULT_INDEX_NAME))),
      action(verifying ? label("archive.stats.verifying") : label("archive.stats.verify"),
        () => { void verifyAll(); }, verifying || !(stats.tracked > 0), true)),
    integrity ? h("div", {
      className: "wa-verify-result " + (summary.allOk ? "is-ok" : "is-bad"), role: "status",
    },
      h("div", null, summary.allOk
        ? label("archive.stats.verifyOk", { total: summary.total })
        : label("archive.stats.verifyIssues", {
            total: summary.total, count: summary.total - summary.copiesOk,
            modified: summary.copiesModified, missing: summary.copiesMissing, error: summary.copiesError,
          })),
      h("div", { className: "wa-path" },
        label("archive.stats.verifyDetail", {
          same: summary.sourcesSame, changed: summary.sourcesChanged, missing: summary.sourcesMissing,
        })),
      !summary.allOk
        ? h("div", { className: "wa-verify-findings" },
            h("strong", null, label("archive.stats.verifyList")),
            (integrity.records || []).filter((record) => !record.ok).map((record) =>
              h("div", { key: record.id || record.archivedRel, className: "wa-finding" }, record.archivedRel)))
        : null) : null,
    verifyError ? h("div", { className: "wa-alert", role: "alert" }, verifyError) : null,
    h("div", { className: "wa-library-card wa-search-card" },
      h("div", { className: "wa-flex" },
        h("strong", { className: "wa-section-title" }, label("archive.search.title")),
        h("span", { className: "wa-path" }, label("archive.search.hint"))),
      h("form", { className: "wa-search-box", role: "search", onSubmit: submitSearch },
        h("select", { className: "wa-input wa-type", value: type, "aria-label": label("work.type"),
          onChange: e => { setNumber(1); setType(e.target.value); } },
          ["", "word", "pdf", "sheet", "slides", "image", "text", "media", "other"].map(value =>
            h("option", { key: value, value }, label("work." + (value || "any"))))),
        h("input", {
          className: "wa-input wa-grow", type: "search", value: query, maxLength: 200,
          placeholder: label("archive.search.placeholder"), "aria-label": label("archive.search.placeholder"),
          onChange: (event) => setQuery(event.target.value),
        }),
        h("button", {
          type: "submit", className: "wa-btn wa-btn-primary wa-btn-compact",
          disabled: searching,
        }, searching ? label("archive.search.searching") : label("archive.search.button")),
        searchTerm || type ? action(label("archive.search.clear"), () => { setNumber(1); setType(""); clearSearch(); }) : null),
      h(IndexTools, { key: workspaceId, workspaceId, t, type, disabled: searching }),
      h(ArchiveSearchResults, {
        t, search: searchData, searching, error: searchError,
        onPreview: (result) => openPreview(
          result.archiveId ? { id: result.archiveId } : { rel: result.rel },
          result.name,
        ),
      })),
    byCategory.length > 0 ? h("div", { className: "wa-library-card" },
      h("strong", { className: "wa-section-title" }, label("archive.stats.byCategory")),
      h("div", { className: "wa-category-bars" },
        byCategory.map((category) => {
          const percent = stats.bytes > 0
            ? Math.max(2, Math.round((category.bytes / stats.bytes) * 100)) : 0;
          return h("div", { key: category.name, className: "wa-category-bar" },
            h("div", { className: "wa-flex" },
              h("span", { className: "wa-grow wa-category-bar-name" }, category.name),
              h("span", { className: "wa-path" }, label("archive.stats.categoryLine", {
                files: category.files, size: formatBytes(category.bytes),
              }))),
            h("div", { className: "wa-bar-track", "aria-hidden": true },
              h("span", { className: "wa-bar-fill", style: { width: percent + "%" } })));
        }))) : null,
    h("div", { className: "wa-library-tabs" },
      h("div", { className: "wa-view-switch", role: "tablist", "aria-label": label("archive.library.title") },
        h("button", {
          type: "button", role: "tab", "aria-selected": mode === "files",
          onClick: () => { setNumber(1); setMode("files"); },
        }, label("archive.library.tab.files") + " (" + stats.tracked + ")"),
        h("button", {
          type: "button", role: "tab", "aria-selected": mode === "history",
          onClick: () => { setNumber(1); setMode("history"); },
        }, label("archive.library.tab.history") + " (" + stats.operations + ")")),
      mode === "files" ? h("div", { className: "wa-flex wa-library-tools" },
        h("label", { className: "wa-flex wa-session-filter" },
          h("span", { className: "wa-path" }, label("archive.library.filterSession")),
          h("select", {
            className: "wa-input", value: session, "aria-label": label("archive.library.filterSession"),
            onChange: (event) => { setNumber(1); setSession(event.target.value); },
          },
            h("option", { value: "" },
              label("archive.library.allSessions", { count: stats.tracked })),
            sessionOptions.map((option) => h("option", { key: option.id, value: option.id },
              option.label + " (" + option.count + ")")))),
        h("span", { className: "wa-path" },
          label("archive.library.count", { count: page?.count || 0, groups: page?.groups || 0 })))
        : null),
    page?.pages > 1 ? h("div", { className: "wa-flex wa-page-bar" },
      action(label("work.prev"), () => setNumber(page.number - 1), loading || page.number <= 1),
      h("select", { className: "wa-input", "aria-label": label("work.page", { n: page.number, total: page.pages }),
        value: page.number, disabled: loading, onChange: event => setNumber(Number(event.target.value)) },
        Array.from({ length: page.pages }, (_, i) => h("option", { key: i, value: i + 1 },
          label("work.page", { n: i + 1, total: page.pages })))),
      action(label("work.next"), () => setNumber(page.number + 1), loading || page.number >= page.pages)) : null,
    mode === "files" && archives.length ? h("div", { className: "wa-path" }, label("work.restoreHint")) : null,
    restored ? h(ArchiveDialog, { t, title: label("work.restoredTitle"), close: () => setRestored("") },
      h("div", { role: "status", className: "wa-restored" }, restored)) : null,
    versions ? h(CompareDialog, { t, workspaceId, versions, close: () => setVersions(null) }) : null,
    mode === "history"
      ? h("div", { className: "wa-library-card wa-history" },
          h("div", { className: "wa-flex" },
            h("strong", { className: "wa-section-title" }, label("archive.history.title")),
            h("span", { className: "wa-path" },
              label("archive.history.count", { count: stats.operations }))),
          operations.length === 0
            ? h("p", { className: "wa-path" }, label("archive.history.empty"))
            : operations.map((operation, index) => {
                const statusLabel = label("archive.history.status." + operation.status) || operation.status || "";
                const actionLabel = operation.action === "restore" ? label("work.restore") : operation.status === "duplicate"
                  ? label("archive.history.action.dedupe") : label("archive.history.action.archive");
                return h("div", { key: operation.id || String(index), className: "wa-history-item" },
                  h("span", {
                    className: "wa-chip" + (operation.status === "success" ? " is-ok"
                      : operation.status === "duplicate" ? " is-version" : " is-bad"),
                  }, actionLabel),
                  h("div", { className: "wa-grow" },
                    h("div", { className: "wa-flex" },
                      h("strong", { className: "wa-grow" },
                        [operation.categoryName, operation.project, operation.group]
                          .filter(Boolean).join(" / ")
                          + (operation.version ? " · " + label("archive.history.version", { version: operation.version }) : "")
                          + (statusLabel && operation.status !== "success" ? " · " + statusLabel : "")),
                      h("span", { className: "wa-path" },
                        operation.at ? formatDateTime(operation.at) : "")),
                    h("div", { className: "wa-path" },
                      label("archive.history.source") + "：" + (operation.sourceRel || label("archive.history.unknown"))),
                    h("div", { className: "wa-path" },
                      label("archive.history.target") + "：" + (operation.archivedRel || label("archive.history.unknown"))),
                    h("div", { className: "wa-path" },
                      label("archive.history.session") + "："
                      + (operation.sessionTitle || operation.sessionId || label("archive.history.unknown")))));
              }))
      : grouped.length === 0
        ? h("div", { className: "wa-library-card wa-library-empty" },
            h("p", { className: "wa-path" },
              label(stats.tracked === 0 ? "archive.library.empty" : "work.emptyFilter")))
        : grouped.map((group) => {
            const record = group.latest;
            const versionCount = group.versions.length;
            const expanded = expandedGroups.has(group.groupId);
            return h("article", { key: group.groupId, className: "wa-record" },
              h("div", { className: "wa-record-head" },
                h("div", { className: "wa-grow" },
                  h("h3", { className: "wa-record-name" }, record.fileName,
                    record.origin === "automatic" || record.origin === "history" ? h("span", { className: "wa-chip" },
                      label(record.origin === "automatic" ? "work.fromAuto" : "work.fromHistory")) : null,
                    h("span", { className: "wa-chip is-version" },
                      label("archive.library.latest", { version: record.version })),
                    versionCount > 1
                      ? h("span", { className: "wa-chip" },
                          label("archive.library.versionCount", { count: versionCount }))
                      : null,
                    record.exists === false
                      ? h("span", { className: "wa-chip is-bad" }, label("archive.library.missingCopy"))
                      : null),
                  h("div", { className: "wa-path" }, record.archivedRel),
                  h("div", { className: "wa-record-meta" },
                    h("span", null, label("archive.library.size") + "：" + formatBytes(record.size)),
                    h("span", null, label("archive.library.created") + "：" + formatDateTime(record.createdAt)),
                    h("span", null, label("archive.library.session") + "：" + archiveSessionName(t, record))),
                  record.sha256 ? h("div", { className: "wa-path wa-mono" }, "SHA-256 " + record.sha256) : null),
                record.exists === false
                  ? h("div", { className: "wa-path wa-review" }, label("archive.library.missingCopyHint"))
                  : null),
              h("div", { className: "wa-record-actions" },
                action(label("archive.library.preview"), () => openPreview({ id: record.id }, record.fileName),
                  record.exists === false, true),
                action(label("archive.library.copyPath"), () => { void copy(record.archivedRel); }),
                action(label("archive.library.copyHash"), () => { void copy(record.sha256); }),
                action(label("work.restore"), () => restoreCopy(record), restoring || !record.exists),
                versionCount > 1 ? action(label("work.compare"), () => setVersions(group.versions),
                  group.versions.filter(item => item.exists).length < 2) : null,
                versionCount > 1
                  ? action(label(expanded ? "archive.library.hideHistory" : "archive.library.showHistory"),
                      () => toggleHistory(group.groupId))
                  : null),
              expanded && versionCount > 1
                ? h("div", { className: "wa-version-list" },
                    group.versions.filter((version) => version.id !== record.id)
                      .map((version) => h("div", { key: version.id, className: "wa-version-row" },
                      h("div", { className: "wa-grow" },
                        h("strong", null, label("archive.library.olderVersion", { version: version.version }),
                          version.exists === false
                            ? h("span", { className: "wa-chip is-bad" }, label("archive.library.missingCopy"))
                            : null),
                        h("div", { className: "wa-path" }, version.archivedRel),
                        h("div", { className: "wa-record-meta" },
                          h("span", null, label("archive.library.size") + "：" + formatBytes(version.size)),
                          h("span", null, label("archive.library.created") + "：" + formatDateTime(version.createdAt)),
                          h("span", null, label("archive.library.session") + "：" + archiveSessionName(t, version)))),
                      action(label("archive.library.preview"), () => openPreview({ id: version.id }, version.fileName),
                        version.exists === false),
                      action(label("work.restore"), () => restoreCopy(version), restoring || !version.exists),
                      action(label("archive.library.copyPath"), () => { void copy(version.archivedRel); }))))
                : null);
          }),
    h("p", { className: "wa-path wa-readonly-note" }, label("archive.library.readonly")),
    preview
      ? h(ArchivePreviewModal, {
          key: preview.key, t, workspaceId, request: preview, onClose: () => setPreview(null),
        })
      : null);
}

function ArchivePanel({ t, workspaceId, scan, view, onViewChange }) {
  const [localView, setLocalView] = useState("library");
  const currentView = view || localView;
  const setView = onViewChange || setLocalView;
  const label = (key, vars) => translate(t, key, vars);
  return h("section", { className: "wa-scroll wa-archive-page" },
    h("div", { className: "wa-archive-top" },
      h("div", { className: "wa-grow" },
        h("h2", { className: "wa-archive-title" }, label("archive.library.title")),
        h("p", { className: "wa-default-hint" }, label("archive.library.hint"))),
      h("div", { className: "wa-view-switch", role: "group", "aria-label": label("archive.view.library") },
        h("button", {
          type: "button", "aria-pressed": currentView === "library",
          onClick: () => setView("library"),
        }, label("archive.view.library")),
        h("button", {
          type: "button", "aria-pressed": currentView === "browse",
          onClick: () => setView("browse"),
        }, label("archive.view.browse")))),
    currentView === "browse"
      ? h(ArchiveBrowseView, { t, workspaceId, scan })
      : h(ArchiveLibrary, { key: workspaceId, t, workspaceId }));
}
