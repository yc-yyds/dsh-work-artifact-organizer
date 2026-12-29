// Archive library dashboard: search-first ergonomics, collapsible maintenance, and low-noise file cards.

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
      : results.map((result) => {
          const badge = fileTypeBadge(result.name);
          return h("div", { key: result.rel, className: "wa-search-result" },
            h("div", { className: "wa-flex" },
              h("div", { className: "wa-grow" },
                h("div", { className: "wa-result-name" },
                  h("span", { className: "wa-type-badge is-" + badge.tone }, badge.text),
                  h("button", {
                    type: "button", className: "wa-record-title-btn",
                    title: label("ui.openPreview"),
                    onClick: () => onPreview(result),
                  }, result.name),
                  h("span", { className: "wa-chip" + (result.matchedContent ? " is-version" : "") },
                    label(result.matchedContent ? "archive.search.contentHit" : "archive.search.pathHit")),
                  result.page ? h("span", { className: "wa-chip wa-pdf-page" }, label("work.pdfPage", { n: result.page }) + (result.recognized ? " · OCR" : "")) : null,
                  result.archiveId ? null : h("span", { className: "wa-chip" }, label("archive.search.untracked")),
                  result.version ? h("span", { className: "wa-chip" }, "v" + result.version) : null),
                h("div", { className: "wa-path" },
                  result.relFromWorkspace
                  + (result.sessionId ? " · " + archiveSessionName(t, result) : ""))),
              action(label("archive.search.view"), () => onPreview(result), false, true)),
            result.snippet ? h("div", { className: "wa-snippet" }, result.snippet) : null);
        }),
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
  return h("div", { className: "wa-tool-section wa-index" },
    h("div", { className: "wa-flex" },
      h("strong", { className: "wa-grow" }, msg("buildIndex")),
      action(msg("buildIndex"), () => run("build", type), disabled || busy),
      action(msg("batchOcr"), () => run("build", "pdf"), disabled || busy),
      action(msg("clearIndex"), () => run("clear", ""), disabled || busy),
      busy ? action(msg("cancelIndex"), () => active.current?.abort()) : null),
    h("p", { className: "wa-path" }, msg("indexTip")),
    (busy || note) ? h("div", { className: "wa-path", role: "status" }, busy ? translate(t, "common.working") : note) : null);
}

function ArchiveLibrary({ t, workspaceId, onToast }) {
  const [library, setLibrary] = useState(null);
  const [policy, setPolicy] = useState(null);
  const [policyError, setPolicyError] = useState("");
  const [number, setNumber] = useState(1);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState("files");
  const [session, setSession] = useState("");
  const [category, setCategory] = useState("");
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
  const [expandedGroups, setExpandedGroups] = useState(new Set());
  const [type, setType] = useState("");
  const [versions, setVersions] = useState(null);
  const [restoring, setRestoring] = useState(false);
  const [restored, setRestored] = useState("");
  const [showOverview, setShowOverview] = useState(false);
  const [showTools, setShowTools] = useState(false);
  const [showHistoryDialog, setShowHistoryDialog] = useState(false);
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
    apiArchive("automatic", { workspaceId }, controller.signal).then((payload) => {
      if (!controller.signal.aborted) {
        setPolicy(payload.policy);
        setPolicyError("");
      }
    }).catch((err) => {
      if (!controller.signal.aborted) setPolicyError(errorText(t, err));
    });
    return () => controller.abort();
  }, [workspaceId, reload]);

  useEffect(() => {
    if (!workspaceId) return undefined;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    apiArchive("library", { workspaceId, page: { number, session, type, category, mode } }, controller.signal).then((payload) => {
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
  }, [workspaceId, reload, number, session, type, category, mode]);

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
  const categoryOptions = Array.isArray(page?.categories) ? page.categories : [];
  const grouped = useMemo(() => groupArchiveVersions(archives), [archives]);

  function openPreview(ref, title) {
    previewCounter.current += 1;
    setPreview({ key: previewCounter.current, ref, title });
  }

  async function copy(text) {
    const ok = await copyText(text);
    onToast?.(label(ok ? "archive.library.copied" : "archive.library.manual"));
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
    return h("div", { className: "wa-state-full", role: "status" },
      h("div", { className: "wa-state-icon" }, h(WorkbenchIcon, { size: 24 })),
      h("p", { className: "wa-state-title" }, label("archive.library.select")),
      h("p", { className: "wa-state-body" }, label("ui.noWorkspaceHint")));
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
  const typeChoices = ["", "word", "pdf", "sheet", "slides", "image", "text", "media", "other"];

  const pager = page?.pages > 1 ? h("div", { className: "wa-flex wa-page-bar" },
    action(label("work.prev"), () => setNumber(page.number - 1), loading || page.number <= 1),
    h("select", { className: "wa-input", "aria-label": label("work.page", { n: page.number, total: page.pages }),
      value: page.number, disabled: loading, onChange: event => setNumber(Number(event.target.value)) },
      Array.from({ length: page.pages }, (_, i) => h("option", { key: i, value: i + 1 },
        label("work.page", { n: i + 1, total: page.pages })))),
    action(label("work.next"), () => setNumber(page.number + 1), loading || page.number >= page.pages)) : null;

  return h("div", { className: "wa-archive-library" },
    error ? h("div", { className: "wa-alert", role: "alert" }, errorText(t, error)) : null,
    library?.scanWarning ? h("div", { className: "wa-alert", role: "alert" }, label("archive.scanIncomplete")) : null,

    // Layer 1: Search-first hero bar + one-click file type pills
    h("div", { className: "wa-library-card wa-search-card" },
      h("form", { className: "wa-search-box", role: "search", onSubmit: submitSearch },
        h("div", { className: "wa-search-input-wrap wa-grow" },
          h("span", { className: "wa-search-icon", "aria-hidden": true }, h(SearchIcon, { size: 15 })),
          h("input", {
            className: "wa-input wa-search-input", type: "search", value: query, maxLength: 200,
            placeholder: label("archive.search.placeholder"), "aria-label": label("archive.search.placeholder"),
            onChange: (event) => setQuery(event.target.value),
          })),
        h("button", {
          type: "submit", className: "wa-btn wa-btn-primary wa-btn-compact",
          disabled: searching,
        }, searching ? label("archive.search.searching") : label("archive.search.button")),
        searchTerm || type ? action(label("archive.search.clear"), () => { setNumber(1); setType(""); clearSearch(); }) : null,
        h("button", {
          type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact",
          disabled: loading, onClick: refresh, title: label("archive.library.refresh"),
        }, h(RefreshIcon, { size: 13 }), h("span", null, label("archive.library.refresh")))),
      h("div", { className: "wa-type-pills", role: "group", "aria-label": label("work.type") },
        typeChoices.map((value) => h("button", {
          key: value || "all",
          type: "button",
          className: "wa-pill" + (type === value ? " is-active" : ""),
          "aria-pressed": type === value,
          onClick: () => { setNumber(1); setType(value); },
        }, label("work." + (value || "any"))))),
      h(ArchiveSearchResults, {
        t, search: searchData, searching, error: searchError,
        onPreview: (result) => openPreview(
          result.archiveId ? { id: result.archiveId } : { rel: result.rel },
          result.name,
        ),
      })),

    // Layer 2: Compact summary strip + collapsible Overview & Maintenance drawers
    h("div", { className: "wa-summary-strip" },
      h("div", { className: "wa-summary-metrics" },
        h("span", { className: "wa-metric" }, h("strong", null, String(stats.tracked || 0)), " ", label("archive.stats.tracked")),
        h("span", { className: "wa-metric-sep", "aria-hidden": true }, "·"),
        h("span", { className: "wa-metric" }, h("strong", null, formatBytes(stats.bytes || 0))),
        h("span", { className: "wa-metric-sep", "aria-hidden": true }, "·"),
        h("span", { className: "wa-metric" }, h("strong", null, String(stats.categories || 0)), " ", label("archive.stats.categories")),
        stats.versionGroups > 0 ? [
          h("span", { key: "sep-v", className: "wa-metric-sep", "aria-hidden": true }, "·"),
          h("span", { key: "val-v", className: "wa-metric" }, h("strong", null, String(stats.versionGroups)), " ", label("archive.stats.versionGroups")),
        ] : null,
        stats.untracked > 0 ? h("span", { className: "wa-chip is-warn" }, label("ui.untrackedBadge", { count: stats.untracked })) : null,
        policy?.enabled ? h("span", { className: "wa-chip is-ok" }, label("ui.autoOn")) : null),
      h("div", { className: "wa-summary-actions" },
        h("button", {
          type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact" + (showOverview ? " is-open" : ""),
          "aria-expanded": showOverview, onClick: () => setShowOverview((v) => !v),
        }, label("ui.overviewToggle") + (showOverview ? " ▴" : " ▾")),
        h("button", {
          type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact" + (showTools ? " is-open" : ""),
          "aria-expanded": showTools, onClick: () => setShowTools((v) => !v),
        }, label("ui.toolsToggle") + (showTools ? " ▴" : " ▾")))),

    showOverview ? h("div", { className: "wa-library-card wa-drawer-panel" },
      h("div", { className: "wa-stats-grid" },
        statCards.map((card) => h("div", {
          key: card.key, className: "wa-stat-card" + (card.warn ? " is-warn" : ""),
        },
          h("div", { className: "wa-stat-value" }, String(card.value)),
          h("div", { className: "wa-stat-label" }, label("archive.stats." + card.key))))),
      library?.scanTruncated
        ? h("p", { className: "wa-hint" }, label("archive.library.scanTruncated", { count: stats.files || 0 }))
        : null,
      byCategory.length > 0 ? h("div", { className: "wa-drawer-sub" },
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
          }))) : null) : null,

    showTools ? h("div", { className: "wa-library-card wa-drawer-panel wa-tools-drawer" },
      h(CollectionControls, {
        t, workspaceId, refresh, reload, policy, policyError,
        onPolicyChange: (next) => { setPolicy(next); setPolicyError(""); },
        onOpenHistory: () => setShowHistoryDialog(true),
      }),
      h("div", { className: "wa-tool-section wa-verify-inline" },
        h("div", { className: "wa-flex" },
          h("div", { className: "wa-grow" },
            h("strong", null, label("archive.stats.verify")),
            h("div", { className: "wa-path" },
              label("archive.library.path") + "：" + (library?.settings?.backupDir || DEFAULT_BACKUP_DIR)
              + " / " + (library?.settings?.indexFile || DEFAULT_INDEX_NAME))),
          action(verifying ? label("archive.stats.verifying") : label("archive.stats.verify"),
            () => { void verifyAll(); }, verifying || !(stats.tracked > 0), true))),
      h(IndexTools, { key: workspaceId, workspaceId, t, type, disabled: searching })) : null,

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

    // Layer 3: File list / Operation history immediately visible above the fold
    h("div", { className: "wa-library-tabs" },
      h("div", { className: "wa-view-switch", role: "tablist", "aria-label": label("archive.library.title") },
        h("button", {
          type: "button", role: "tab", "aria-selected": mode === "files",
          onClick: () => { setNumber(1); setMode("files"); },
        }, label("archive.library.tab.files") + " (" + (stats.tracked || 0) + ")"),
        h("button", {
          type: "button", role: "tab", "aria-selected": mode === "history",
          onClick: () => { setNumber(1); setMode("history"); },
        }, label("archive.library.tab.history") + " (" + (stats.operations || 0) + ")")),
      mode === "files" ? h("div", { className: "wa-flex wa-library-tools" },
        categoryOptions.length > 0 ? h("label", { className: "wa-flex wa-session-filter" },
          h("span", { className: "wa-path" }, label("ui.filterCategory")),
          h("select", {
            className: "wa-input", value: category, "aria-label": label("ui.filterCategory"),
            onChange: (event) => { setNumber(1); setCategory(event.target.value); },
          },
            h("option", { value: "" },
              label("ui.allCategories", { count: stats.tracked || 0 })),
            categoryOptions.map((option) => h("option", { key: option.name, value: option.name },
              option.name + " (" + option.count + ")")))) : null,
        h("label", { className: "wa-flex wa-session-filter" },
          h("span", { className: "wa-path" }, label("archive.library.filterSession")),
          h("select", {
            className: "wa-input", value: session, "aria-label": label("archive.library.filterSession"),
            onChange: (event) => { setNumber(1); setSession(event.target.value); },
          },
            h("option", { value: "" },
              label("archive.library.allSessions", { count: stats.tracked || 0 })),
            sessionOptions.map((option) => h("option", { key: option.id, value: option.id },
              option.label + " (" + option.count + ")")))),
        h("span", { className: "wa-path" },
          label("archive.library.count", { count: page?.count || 0, groups: page?.groups || 0 })))
        : null),
    pager,
    restored ? h(ArchiveDialog, { t, title: label("work.restoredTitle"), close: () => setRestored("") },
      h("div", { role: "status", className: "wa-restored" }, restored)) : null,
    versions ? h(CompareDialog, { t, workspaceId, versions, close: () => setVersions(null) }) : null,
    showHistoryDialog ? h(HistoryDialog, { t, workspaceId, refresh, close: () => setShowHistoryDialog(false) }) : null,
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
                      label("archive.history.target") + "：" + (operation.archivedRel || label("archive.history.unknown"))),
                    h("div", { className: "wa-path" },
                      label("archive.history.source") + "：" + (operation.sourceRel || label("archive.history.unknown"))
                      + " · " + (operation.sessionTitle || operation.sessionId || label("archive.history.unknown")))));
              }))
      : grouped.length === 0
        ? h("div", { className: "wa-library-card wa-library-empty" },
            h("p", { className: "wa-path" },
              label(stats.tracked === 0 ? "archive.library.empty" : "work.emptyFilter")),
            stats.tracked === 0
              ? h("div", { className: "wa-state-actions" },
                  action(label("work.history"), () => setShowHistoryDialog(true), false, true))
              : null)
        : h("div", { className: "wa-record-list" }, grouped.map((group) => {
            const record = group.latest;
            const versionCount = group.versions.length;
            const expanded = expandedGroups.has(group.groupId);
            const badge = fileTypeBadge(record.type || record.fileName);
            const canPreview = record.exists !== false;
            return h("article", { key: group.groupId, className: "wa-record" },
              h("div", { className: "wa-record-row" },
                h("div", { className: "wa-record-main" },
                  h("h3", { className: "wa-record-name" },
                    h("span", { className: "wa-type-badge is-" + badge.tone }, badge.text),
                    h("button", {
                      type: "button",
                      className: "wa-record-title-btn",
                      disabled: !canPreview,
                      title: canPreview ? label("ui.openPreview") : label("archive.library.missingCopyHint"),
                      onClick: () => openPreview({ id: record.id }, record.fileName),
                    }, record.fileName),
                    h("span", { className: "wa-chip is-version" },
                      label("archive.library.latest", { version: record.version })),
                    versionCount > 1
                      ? h("span", { className: "wa-chip" },
                          label("archive.library.versionCount", { count: versionCount }))
                      : null,
                    record.origin === "automatic" || record.origin === "history" ? h("span", { className: "wa-chip" },
                      label(record.origin === "automatic" ? "work.fromAuto" : "work.fromHistory")) : null,
                    record.exists === false
                      ? h("span", { className: "wa-chip is-bad" }, label("archive.library.missingCopy"))
                      : null),
                  h("div", { className: "wa-record-path" }, record.archivedRel),
                  h("div", { className: "wa-record-meta" },
                    h("span", null, formatBytes(record.size)),
                    h("span", null, formatDateTime(record.createdAt)),
                    h("span", null, archiveSessionName(t, record)),
                    record.sha256 ? h("button", {
                      type: "button", className: "wa-hash-btn",
                      title: label("ui.shaShort") + "\nSHA-256: " + record.sha256,
                      onClick: () => { void copy(record.sha256); },
                    }, "SHA " + record.sha256.slice(0, 8)) : null)),
                h("div", { className: "wa-record-actions" },
                  action(label("archive.library.preview"), () => openPreview({ id: record.id }, record.fileName),
                    !canPreview, true),
                  versionCount > 1 ? action(label("work.compare"), () => setVersions(group.versions),
                    group.versions.filter(item => item.exists).length < 2) : null,
                  action(label("work.restore"), () => restoreCopy(record), restoring || !canPreview),
                  action(label("archive.library.copyPath"), () => { void copy(record.archivedRel); }),
                  versionCount > 1
                    ? action(label(expanded ? "archive.library.hideHistory" : "archive.library.showHistory"),
                        () => toggleHistory(group.groupId))
                    : null)),
              expanded && versionCount > 1
                ? h("div", { className: "wa-version-list" },
                    group.versions.filter((version) => version.id !== record.id)
                      .map((version) => h("div", { key: version.id, className: "wa-version-row" },
                      h("div", { className: "wa-grow" },
                        h("strong", null, label("archive.library.olderVersion", { version: version.version }),
                          version.exists === false
                            ? h("span", { className: "wa-chip is-bad" }, label("archive.library.missingCopy"))
                            : null),
                        h("div", { className: "wa-path" },
                          version.archivedRel + " · " + formatBytes(version.size) + " · " + formatDateTime(version.createdAt))),
                      action(label("archive.library.preview"), () => openPreview({ id: version.id }, version.fileName),
                        version.exists === false),
                      action(label("work.restore"), () => restoreCopy(version), restoring || !version.exists),
                      action(label("archive.library.copyPath"), () => { void copy(version.archivedRel); }))))
                : null);
          })),
    pager,
    mode === "files" && archives.length ? h("p", { className: "wa-path wa-readonly-note" }, label("work.restoreHint") + " " + label("archive.library.readonly")) : null,
    preview
      ? h(ArchivePreviewModal, {
          key: preview.key, t, workspaceId, request: preview, onClose: () => setPreview(null),
        })
      : null);
}

function ArchivePanel({ t, workspaceId, scan, view, onViewChange, onToast }) {
  const [localView, setLocalView] = useState("library");
  const currentView = view || localView;
  const setView = onViewChange || setLocalView;
  const label = (key, vars) => translate(t, key, vars);
  return h("section", { className: "wa-scroll wa-archive-page" },
    h("div", { className: "wa-archive-top" },
      h("div", { className: "wa-view-switch", role: "group", "aria-label": label("archive.library.title") },
        h("button", {
          type: "button", "aria-pressed": currentView === "library",
          onClick: () => setView("library"),
        }, label("archive.view.library")),
        h("button", {
          type: "button", "aria-pressed": currentView === "browse",
          onClick: () => setView("browse"),
        }, label("archive.view.browse"))),
      h("span", { className: "wa-path wa-archive-subhint" }, label("archive.library.hint"))),
    currentView === "browse"
      ? h(ArchiveBrowseView, { t, workspaceId, scan, onToast })
      : h(ArchiveLibrary, { key: workspaceId, t, workspaceId, onToast }));
}
