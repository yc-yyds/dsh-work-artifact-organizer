// Top-level Workbench shell and Cordis client plugin entry point.

function Workbench(props) {
  const { t } = props;
  useWorkbenchStyles();
  const [page, setPage] = useState(() => (lastWorkspace() ? "archive" : "categories"));
  const [archiveView, setArchiveView] = useState("library");
  const [revision, setRevision] = useState("");
  const [fallbackId, setFallbackId] = useState(null);
  const [archiveSettings, setArchiveSettings] = useState({ backupDir: DEFAULT_BACKUP_DIR, indexFile: DEFAULT_INDEX_NAME, inherited: false });
  const [warning, setWarning] = useState("");
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceId, setWorkspaceId] = useState(lastWorkspace);
  const [sharedCount, setSharedCount] = useState(0);
  const [categories, setCategories] = useState([]);
  const [customized, setCustomized] = useState(false);
  const [autoCategories, setAutoCategories] = useState([]);
  const [query, setQuery] = useState("");
  const [loadState, setLoadState] = useState("loading");
  const [loadError, setLoadError] = useState("");
  const [loadErrorCode, setLoadErrorCode] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState({ kind: "empty" });
  const [draft, setDraft] = useState({ name: "", description: "" });
  const [baseline, setBaseline] = useState({ name: "", description: "" });
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState("");
  const [busy, setBusy] = useState("");
  const [pendingAction, setPendingAction] = useState(null);
  const [toast, setToast] = useState(null);
  const mountedRef = useRef(true);
  const preserveSelectionRef = useRef(null);
  const shortcutRef = useRef(null);

  const archiveScan = useArchiveScan(
    workspaceId,
    reloadKey,
    loadState === "ready" && (page === "audit" || (page === "archive" && archiveView === "browse")),
    t,
  );

  function notify(text, type = "success") {
    if (!text) return;
    setToast({ type, text });
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoadState("loading");
    setLoadError("");
    setLoadErrorCode("");
    apiPost("list", { workspaceId, includeWorkspaces: true }, controller.signal)
      .then((payload) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        if (!Array.isArray(payload.workspaces)
            || !payload.workspaces.every((item) => item && typeof item.id === "string" && item.id
              && typeof item.title === "string" && typeof item.path === "string"
              && (item.categoryCount === undefined
                || (Number.isInteger(item.categoryCount) && item.categoryCount >= 0)))
            || (payload.sharedCount !== undefined
              && (!Number.isInteger(payload.sharedCount) || payload.sharedCount < 0))
            || (payload.customized !== undefined && typeof payload.customized !== "boolean")
            || (payload.autoCategories !== undefined
              && (!Array.isArray(payload.autoCategories)
                || !payload.autoCategories.every((name) => typeof name === "string")))
            || (workspaceId && !payload.workspaces.some((item) => item.id === workspaceId))) {
          throw new ApiError("bad_response", "");
        }
        const preservedId = preserveSelectionRef.current;
        preserveSelectionRef.current = null;
        rememberWorkspace(workspaceId);
        setWorkspaces(payload.workspaces);
        setSharedCount(typeof payload.sharedCount === "number" ? payload.sharedCount : 0);
        setCategories(payload.categories);
        setRevision(payload.revision);
        setFallbackId(payload.fallbackId);
        if (payload.archiveSettings && typeof payload.archiveSettings === "object") {
          setArchiveSettings(payload.archiveSettings);
        }
        setWarning(payload.discoveryWarning ? translate(t, "error." + payload.discoveryWarning) : "");
        setCustomized(payload.customized === true);
        setAutoCategories(Array.isArray(payload.autoCategories) ? payload.autoCategories : []);
        if (preservedId) {
          const matched = payload.categories.find((item) => item.id === preservedId);
          if (matched) {
            setView({ kind: "edit", id: matched.id });
            setDraft({ name: matched.name, description: matched.description });
            setBaseline({ name: matched.name, description: matched.description });
          } else {
            setView({ kind: "empty" });
            setDraft({ name: "", description: "" });
            setBaseline({ name: "", description: "" });
          }
        }
        setLoadState("ready");
      })
      .catch((error) => {
        if (controller.signal.aborted || !mountedRef.current) return;
        preserveSelectionRef.current = null;
        setLoadErrorCode(error && typeof error.code === "string" ? error.code : "generic");
        setLoadError(errorText(t, error));
        setLoadState("error");
      });
    return () => controller.abort();
  }, [reloadKey, workspaceId]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

  const dirty = (view.kind === "edit" || view.kind === "create") && (draft.name !== baseline.name || draft.description !== baseline.description);
  const selectedCategory = useMemo(
    () => view.kind === "edit" ? categories.find((category) => category.id === view.id) : null,
    [categories, view],
  );
  const busyNow = busy !== "";

  function resetMessages() {
    setFieldErrors({});
    setFormError("");
  }

  function syncWorkspaceCount(targetWorkspaceId, nextCount) {
    if (targetWorkspaceId === "") {
      setSharedCount(nextCount);
      return;
    }
    setWorkspaces((current) => current.map((item) => (
      item.id === targetWorkspaceId ? { ...item, categoryCount: nextCount } : item
    )));
  }

  function applyCategoriesResult(payload, targetWorkspaceId) {
    const nextCategories = payload.categories;
    setCategories(nextCategories);
    setRevision(payload.revision);
    setFallbackId(payload.fallbackId);
    if (payload.inheritanceUnavailable) setWarning(translate(t, "rules.unavailable"));
    syncWorkspaceCount(targetWorkspaceId, nextCategories.length);
    if (typeof payload.customized === "boolean") setCustomized(payload.customized);
    return nextCategories;
  }

  function applyTarget(target) {
    resetMessages();
    if (target.kind === "tab") {
      setPage(target.page);
      setToast(null);
      if (view.kind === "edit" || view.kind === "create") {
        setView({ kind: "empty" });
        setDraft({ name: "", description: "" });
        setBaseline({ name: "", description: "" });
      }
      return;
    }
    if (target.kind === "workspace") {
      const isSameWorkspaceRefresh = target.preserveSelection === true && target.id === workspaceId;
      preserveSelectionRef.current = isSameWorkspaceRefresh && view.kind === "edit" ? view.id : null;
      setWorkspaceId(target.id);
      if (target.id === "" && (page === "archive" || page === "audit")) {
        setPage("categories");
      }
      setReloadKey((value) => value + 1);
      setLoadState("loading");
      setToast(null);
      if (!isSameWorkspaceRefresh) setQuery("");
      setWarning("");
      setCategories([]);
      setCustomized(false);
      setAutoCategories([]);
      setView({ kind: "empty" });
      setDraft({ name: "", description: "" });
      setBaseline({ name: "", description: "" });
      return;
    }
    if (target.kind === "create") {
      const preset = target.preset && typeof target.preset === "object" ? target.preset : null;
      setView({ kind: "create" });
      setDraft({
        name: preset && typeof preset.name === "string" ? preset.name : "",
        description: preset && typeof preset.description === "string" ? preset.description : "",
      });
      setBaseline({ name: "", description: "" });
      return;
    }
    if (target.kind === "edit") {
      const category = categories.find((item) => item.id === target.id);
      if (!category) {
        setView({ kind: "empty" });
        setDraft({ name: "", description: "" });
        setBaseline({ name: "", description: "" });
        return;
      }
      setView({ kind: "edit", id: category.id });
      setDraft({ name: category.name, description: category.description });
      setBaseline({ name: category.name, description: category.description });
      return;
    }
    setView({ kind: "empty" });
    setDraft({ name: "", description: "" });
    setBaseline({ name: "", description: "" });
  }

  function requestSelect(target) {
    if (busyNow || loadState === "loading") return;
    if (target.kind === "tab") {
      if (target.page === page) return;
      if (page === "categories" && dirty) {
        setPendingAction({ type: "switch", target });
        return;
      }
      setPage(target.page);
      setToast(null);
      return;
    }
    if (target.kind === "edit" && view.kind === "edit" && target.id === view.id) return;
    if (target.kind === "create" && view.kind === "create" && !target.preset) return;
    if (dirty) {
      setPendingAction({ type: "switch", target });
      return;
    }
    applyTarget(target);
  }

  function updateDraft(field, value) {
    setDraft((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => {
      if (!current[field]) return current;
      const next = { ...current };
      delete next[field];
      return next;
    });
    if (formError) setFormError("");
  }

  function matchesSearch(category, rawSearch) {
    const needle = rawSearch.trim().toLowerCase();
    if (!needle) return true;
    return category.name.toLowerCase().includes(needle)
      || category.description.toLowerCase().includes(needle);
  }

  async function save() {
    if (busyNow || !dirty || page !== "categories") return;
    const wasCreate = view.kind === "create";
    const currentWorkspaceId = workspaceId;
    setFormError("");
    setFieldErrors({});
    setBusy("saving");
    try {
      const payload = wasCreate
        ? await apiPost("create", { workspaceId: currentWorkspaceId, name: draft.name, description: draft.description })
        : await apiPost("update", { workspaceId: currentWorkspaceId, id: view.id, name: draft.name, description: draft.description });
      if (!mountedRef.current) return;
      const saved = payload.category;
      applyCategoriesResult(payload, currentWorkspaceId);
      if (wasCreate || (query.trim() && !matchesSearch(saved, query))) setQuery("");
      setView({ kind: "edit", id: saved.id });
      setDraft({ name: saved.name, description: saved.description });
      setBaseline({ name: saved.name, description: saved.description });
      notify(translate(t, wasCreate ? "toast.created" : "toast.saved"));
    } catch (error) {
      if (!mountedRef.current) return;
      if (error && (error.field === "name" || error.field === "description")) {
        setFieldErrors({ [error.field]: errorText(t, error) });
      } else {
        setFormError(errorText(t, error));
      }
    } finally {
      if (mountedRef.current) setBusy("");
    }
  }

  async function copyShared() {
    if (busyNow || !workspaceId || categories.length > 0 || sharedCount === 0) return;
    const currentWorkspaceId = workspaceId;
    resetMessages();
    setBusy("copying");
    try {
      const payload = await apiPost("copy-shared", { workspaceId: currentWorkspaceId });
      if (!mountedRef.current) return;
      const nextCategories = applyCategoriesResult(payload, currentWorkspaceId);
      setQuery("");
      const first = nextCategories[0] || null;
      if (first) {
        setView({ kind: "edit", id: first.id });
        setDraft({ name: first.name, description: first.description });
        setBaseline({ name: first.name, description: first.description });
      } else {
        setView({ kind: "empty" });
      }
      notify(translate(t, "toast.copiedShared"));
    } catch (error) {
      if (!mountedRef.current) return;
      setFormError(errorText(t, error));
    } finally {
      if (mountedRef.current) setBusy("");
    }
  }

  function requestCopyShared() {
    if (busyNow || loadState === "loading" || !workspaceId || categories.length > 0 || sharedCount === 0) return;
    if (dirty) {
      setPendingAction({ type: "copyShared" });
      return;
    }
    void copyShared();
  }

  function requestCancel() {
    if (busyNow) return;
    if (view.kind === "create") {
      requestSelect({ kind: "empty" });
      return;
    }
    if (view.kind === "edit" && dirty) {
      setPendingAction({ type: "revert" });
    }
  }

  function requestDelete() {
    if (busyNow || view.kind !== "edit" || !selectedCategory) return;
    setPendingAction({ type: "delete", category: selectedCategory });
  }

  async function confirmDelete() {
    if (!pendingAction || pendingAction.type !== "delete") return;
    const category = pendingAction.category;
    const currentWorkspaceId = workspaceId;
    const prevVisible = categories.filter((item) => matchesSearch(item, query));
    const oldVisibleIndex = prevVisible.findIndex((item) => item.id === category.id);
    setBusy("deleting");
    try {
      const payload = await apiPost("delete", { workspaceId: currentWorkspaceId, id: category.id });
      if (!mountedRef.current) return;
      const nextCategories = applyCategoriesResult(payload, currentWorkspaceId);
      const nextVisible = nextCategories.filter((item) => matchesSearch(item, query));
      setPendingAction(null);
      const neighbor = nextVisible.length > 0
        ? nextVisible[Math.min(Math.max(oldVisibleIndex, 0), nextVisible.length - 1)]
        : null;
      if (neighbor) {
        setView({ kind: "edit", id: neighbor.id });
        setDraft({ name: neighbor.name, description: neighbor.description });
        setBaseline({ name: neighbor.name, description: neighbor.description });
      } else {
        setView({ kind: "empty" });
        setDraft({ name: "", description: "" });
        setBaseline({ name: "", description: "" });
      }
      resetMessages();
      notify(translate(t, "toast.deleted"));
    } catch (error) {
      if (!mountedRef.current) return;
      setPendingAction(null);
      setFormError(errorText(t, error));
    } finally {
      if (mountedRef.current) setBusy("");
    }
  }

  shortcutRef.current = {
    pendingAction,
    view: page === "categories" ? view : { kind: "empty" },
    dirty,
    busyNow,
    save,
    closeCreate() { applyTarget({ kind: "empty" }); },
  };

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onKeyDown = (event) => {
      const current = shortcutRef.current;
      if (!current || current.pendingAction !== null) return;
      if (current.view.kind !== "edit" && current.view.kind !== "create") return;
      if ((event.ctrlKey || event.metaKey) && typeof event.key === "string" && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (current.dirty && !current.busyNow) void current.save();
      } else if (event.key === "Escape" && current.view.kind === "create" && !current.dirty && !current.busyNow) {
        event.preventDefault();
        current.closeCreate();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function confirmPending() {
    if (!pendingAction) return;
    if (pendingAction.type === "delete") {
      void confirmDelete();
      return;
    }
    const pending = pendingAction;
    setPendingAction(null);
    if (pending.type === "revert") {
      setDraft({ name: baseline.name, description: baseline.description });
      resetMessages();
      return;
    }
    if (pending.type === "copyShared") {
      void copyShared();
      return;
    }
    applyTarget(pending.target);
  }

  let dialog = null;
  if (pendingAction) {
    if (pendingAction.type === "delete") {
      dialog = h(ConfirmDialog, {
        t, title: translate(t, "modal.delete.title"),
        body: translate(t, workspaceId && categories.length === 1 ? "workspace.last" : "modal.delete.body",
          { name: pendingAction.category.name }),
        confirmLabel: translate(t, "modal.delete.confirm"), cancelLabel: translate(t, "modal.delete.cancel"),
        tone: "danger", busy: busy === "deleting",
        onConfirm: confirmPending,
        onCancel: () => { if (busy !== "deleting") setPendingAction(null); },
      });
    } else {
      dialog = h(ConfirmDialog, {
        t, title: translate(t, "modal.unsaved.title"),
        body: translate(t, pendingAction.type === "revert" ? "modal.revert.body" : "modal.unsaved.body"),
        confirmLabel: translate(t, "modal.unsaved.confirm"), cancelLabel: translate(t, "modal.unsaved.cancel"),
        tone: "danger", busy: false,
        onConfirm: confirmPending, onCancel: () => setPendingAction(null),
      });
    }
  }

  const chosen = workspaces.find((item) => item.id === workspaceId);
  const scopeName = workspaceId ? chosen?.title || chosen?.path || workspaceId : translate(t, "workspace.shared");
  const canCopyShared = workspaceId !== "" && categories.length === 0 && sharedCount > 0;

  let content = null;
  if (loadState === "loading") {
    content = h("div", { className: "wa-state-full", role: "status" },
      h("span", { className: "wa-spinner", "aria-hidden": true }),
      h("p", { className: "wa-state-title" }, translate(t, "loading")));
  } else if (loadState === "error") {
    const isWorkspaceGone = loadErrorCode === "workspace_unavailable";
    content = h("div", { className: "wa-state-full", role: "alert" },
      h("div", { className: "wa-state-icon" }, h(DialogAlertIcon, { size: 24 })),
      h("p", { className: "wa-state-title" }, translate(t, "loadError.title")),
      h("p", { className: "wa-state-body" }, loadError),
      h("div", { className: "wa-state-actions" },
        isWorkspaceGone
          ? h("button", { type: "button", className: "wa-btn wa-btn-primary", onClick: () => applyTarget({ kind: "workspace", id: "" }) },
              translate(t, "loadError.backToShared"))
          : h("button", { type: "button", className: "wa-btn wa-btn-primary", onClick: () => setReloadKey((value) => value + 1) },
              translate(t, "loadError.retry")),
        !isWorkspaceGone && workspaceId
          ? h("button", { type: "button", className: "wa-btn wa-btn-secondary", onClick: () => applyTarget({ kind: "workspace", id: "" }) },
              translate(t, "loadError.backToShared"))
          : null));
  } else if (page === "rules") {
    content = h(RulesPanel, {
      key: workspaceId + ":" + reloadKey, t, workspaceId, scopeName, categories, fallbackId, revision,
      archiveSettings, setBusy, busy: busyNow, dirty,
      onResult(payload) {
        applyCategoriesResult(payload, workspaceId);
        applyTarget({ kind: "empty" });
        setQuery("");
        notify(translate(t, "rules.saved"));
      },
      onSettingsSaved(payload) {
        setArchiveSettings(payload.archiveSettings);
        setReloadKey((value) => value + 1);
        notify(translate(t, "rules.settingsSaved"));
      },
    });
  } else if (page === "archive") {
    content = h(ArchivePanel, {
      t, workspaceId, scan: archiveScan, view: archiveView, onViewChange: setArchiveView, onToast: notify,
    });
  } else if (page === "audit") {
    content = h(AuditPanel, { t, workspaceId, scan: archiveScan, onToast: notify });
  } else {
    content = h("div", { className: "wa-columns" },
      h(CategoryList, {
        t, workspaceId, categories, fallbackId, autoCategories, query, setQuery, view, busy, busyNow,
        canCopyShared, sharedCount, onSelect: requestSelect, onCopyShared: requestCopyShared,
      }),
      h("div", { className: "wa-divider", "aria-hidden": true }),
      h(CategoryForm, {
        t, view, selectedCategory, draft, fieldErrors, formError, dirty, busy, busyNow,
        canCopyShared, sharedCount, onCopyShared: requestCopyShared,
        onUpdateDraft: updateDraft, onSave: save, onCancel: requestCancel, onDelete: requestDelete,
      }));
  }

  return h(
    "section",
    { className: "wa-workbench", "aria-busy": loadState === "loading" ? "true" : undefined },
    h(WorkspaceHeader, {
      t, page, dirty, busyNow, loadState, loadErrorCode, workspaceId, workspaces, chosen, scopeName, warning,
      categories, customized,
      onSelectTab: (key) => requestSelect({ kind: "tab", page: key }),
      onSelectWorkspace: (id) => requestSelect({ kind: "workspace", id }),
      onRefresh: (resetToShared) => requestSelect(
        resetToShared ? { kind: "workspace", id: "" } : { kind: "workspace", id: workspaceId, preserveSelection: true },
      ),
    }),
    h("div", { className: "wa-shell" }, content),
    toast
      ? h("div", { className: "wa-toast", role: "status" },
          h("span", { className: "wa-toast-icon", "aria-hidden": true }, h(CheckIcon, { size: 14 })),
          h("span", null, toast.text))
      : null,
    dialog,
  );
}

function apply(ctx) {
  ctx.effect(
    () => ctx.locale.register(NS, { zh: ZH, en: EN }),
    PLUGIN_ID + ": dictionaries",
  );
  const t = ctx.locale.bind(NS);
  function WorkbenchPanel() {
    return h(Workbench, { t });
  }
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      { name: "main", key: PANEL_KEY, locale: NS },
      WorkbenchPanel,
    ),
  );
  ctx.slots.inject("sidebar.panellist", () =>
    ctx.slots.register(
      {
        name: "sidebar.panellist",
        id: PANEL_KEY,
        order: 30,
        label: () => t("nav.title"),
        locale: NS,
      },
      WorkbenchIcon,
    ),
  );
}
