// Grouped card layout for archive settings, fallback selector, and JSON rule transfer.

function RulesPanel({ t, workspaceId, scopeName, categories, revision, fallbackId, archiveSettings, onResult, onSettingsSaved, setBusy, busy, dirty }) {
  const [mode, setMode] = useState("skip");
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [selected, setSelected] = useState(fallbackId ?? "");
  const [backupDir, setBackupDir] = useState(archiveSettings?.backupDir ?? DEFAULT_BACKUP_DIR);
  const [indexFile, setIndexFile] = useState(archiveSettings?.indexFile ?? DEFAULT_INDEX_NAME);
  const input = useRef(null);
  const label = (key, vars) => translate(t, key, vars);
  const fallback = categories.find((item) => item.id === fallbackId)?.name;
  const locked = busy || dirty;

  useEffect(() => {
    setSelected(fallbackId ?? "");
  }, [fallbackId, workspaceId]);

  useEffect(() => {
    setBackupDir(archiveSettings?.backupDir ?? DEFAULT_BACKUP_DIR);
    setIndexFile(archiveSettings?.indexFile ?? DEFAULT_INDEX_NAME);
  }, [archiveSettings?.backupDir, archiveSettings?.indexFile, workspaceId]);

  function download() {
    const value = {
      version: 1,
      categories: categories.map(({ name, description }) => ({ name, description })),
      fallbackCategory: fallback ?? null,
    };
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.download = "archive-rules-" + (workspaceId ? "workspace" : "shared") + ".json";
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  async function saveSettings(reset = false) {
    if (locked) return;
    setBusy("settings");
    setSettingsError("");
    try {
      const body = {
        workspaceId,
        revision,
        action: "settings",
        ...(reset ? { reset: true } : { settings: { backupDir, indexFile } }),
      };
      const result = await apiPost("rules", body);
      if (result.archiveSettings) {
        setBackupDir(result.archiveSettings.backupDir);
        setIndexFile(result.archiveSettings.indexFile);
        onSettingsSaved(result);
      }
    } catch (err) {
      setSettingsError(errorText(t, err));
    } finally {
      setBusy("");
    }
  }

  async function run(type) {
    if (locked) return;
    setBusy(type);
    setError("");
    try {
      let body = { workspaceId, revision, action: type };
      if (type === "fallback") body.id = selected;
      else {
        body.mode = mode;
        if (type === "preview") {
          setPreview(null);
          if (!file || file.size > 16777216) throw new ApiError("bad_rules");
          try { body.file = JSON.parse((await file.text()).replace(/^\uFEFF/, "")); }
          catch { throw new ApiError("bad_rules"); }
        } else body.file = preview.file;
      }
      const result = await apiPost("rules", body);
      if (type === "preview") {
        if (!result.changes || !["added", "changed", "removed", "skipped"].every((key) => Array.isArray(result.changes[key]))) {
          throw new ApiError("bad_response");
        }
        setPreview({ ...result, file: body.file });
      } else {
        setPreview(null);
        if (input.current) input.current.value = "";
        setFile(null);
        setSelected(result.fallbackId ?? "");
        onResult(result);
      }
    } catch (err) {
      setError(errorText(t, err));
    } finally {
      setConfirm(false);
      setBusy("");
    }
  }

  const settingsDirty = backupDir !== (archiveSettings?.backupDir ?? DEFAULT_BACKUP_DIR)
    || indexFile !== (archiveSettings?.indexFile ?? DEFAULT_INDEX_NAME);
  const changes = preview?.changes;
  const removes = changes?.removed.length ?? 0;
  const updates = changes?.changed.length ?? 0;
  const nextFallback = preview && label("rules.next", {
    name: workspaceId && mode === "replace" && !preview.file.categories.length
      ? label("workspace.shared") : preview.nextFallback,
  });
  const modifies = updates || !changes?.added.length || (fallback && fallback !== preview?.nextFallback);
  const tone = removes ? "danger" : modifies ? "update" : "add";
  const title = { danger: "rules.removeTitle", update: "rules.mergeTitle", add: "rules.addTitle" }[tone];

  return h("section", { className: "wa-rules" },
    h("div", { className: "wa-scroll wa-rule-fields" },
      dirty ? h("div", { role: "alert", className: "wa-alert" }, h(DialogAlertIcon, { size: 16 }), h("span", null, label("rules.dirty"))) : null,

      // Card 1: Archive directory & index file
      h("div", { className: "wa-library-card wa-rule-card" },
        h("h2", null, label("rules.settings")),
        h("p", { className: "wa-path" }, label("rules.settingsHint")),
        workspaceId && archiveSettings?.inherited
          ? h("p", { className: "wa-default-hint" }, label("rules.settingsInherited"))
          : null,
        h("div", { className: "wa-settings-grid" },
          h("div", { className: "wa-field" },
            h("label", { className: "wa-label", htmlFor: "wa-backup-dir" }, label("rules.backupDir")),
            h("input", {
              id: "wa-backup-dir", className: "wa-input", type: "text", maxLength: NAME_MAX,
              value: backupDir, disabled: locked, placeholder: DEFAULT_BACKUP_DIR,
              onChange: (event) => { setBackupDir(event.target.value); setSettingsError(""); },
            })),
          h("div", { className: "wa-field" },
            h("label", { className: "wa-label", htmlFor: "wa-index-file" }, label("rules.indexFile")),
            h("input", {
              id: "wa-index-file", className: "wa-input", type: "text", maxLength: NAME_MAX,
              value: indexFile, disabled: locked, placeholder: DEFAULT_INDEX_NAME,
              onChange: (event) => { setIndexFile(event.target.value); setSettingsError(""); },
            }))),
        settingsError ? h("p", { role: "alert", className: "wa-review" }, settingsError) : null,
        h("div", { className: "wa-flex wa-rule-actions" },
          action(label("rules.saveSettings"), () => saveSettings(false), locked || !settingsDirty, true),
          workspaceId && archiveSettings && !archiveSettings.inherited
            ? action(label("rules.resetSettings"), () => saveSettings(true), locked)
            : action(label("rules.resetDefaults"), () => {
                setBackupDir(DEFAULT_BACKUP_DIR);
                setIndexFile(DEFAULT_INDEX_NAME);
                setSettingsError("");
              }, locked))),

      // Card 2: Fallback category
      h("div", { className: "wa-library-card wa-rule-card" },
        h("h2", null, label("rules.fallback")),
        h("p", { className: "wa-path" }, label(workspaceId && !categories.length ? "rules.inherit" : "rules.explain")),
        categories.length ? h("div", { className: "wa-flex" },
          h("select", {
            className: "wa-input wa-grow", "aria-label": label("rules.fallback"), value: selected, disabled: locked,
            onChange: (event) => setSelected(event.target.value),
          },
            !fallbackId ? h("option", { value: "" }, label("rules.other")) : null,
            categories.map((item) => h("option", { key: item.id, value: item.id }, item.name))),
          action(label("rules.choose"), () => run("fallback"), locked || !selected || selected === fallbackId, true)) : null),

      // Card 3: Rule migration & backup
      h("div", { className: "wa-library-card wa-rule-card" + (mode === "replace" ? " is-caution" : "") },
        h("div", { className: "wa-flex" },
          h("h2", { className: "wa-grow" }, label("rules.transfer")),
          action(label("rules.export"), download, busy || !categories.length)),
        h("p", { className: "wa-path" }, label("rules.scope")),
        h("div", { className: "wa-flex wa-rule-upload" },
          h("input", {
            type: "file", className: "wa-grow wa-file-input", accept: ".json,application/json", ref: input,
            disabled: locked, "aria-label": label("rules.transfer"),
            onChange: (event) => { setFile(event.target.files[0]); setPreview(null); setError(""); },
          }),
          h("select", {
            className: "wa-input", value: mode, disabled: locked, "aria-label": label("rules.mode"),
            onChange: (event) => { setMode(event.target.value); setPreview(null); setError(""); },
          },
            ["skip", "merge", "replace"].map((key) => h("option", { key, value: key }, label("rules." + key)))),
          action(label("rules.preview"), () => run("preview"), locked || !file, true)),
        mode === "replace" ? h("div", { className: "wa-warn-banner", role: "note" },
          h(DialogAlertIcon, { size: 15 }), h("span", null, label("ui.rulesReplaceWarn"))) : null,
        error ? h("p", { role: "alert", className: "wa-review" }, error) : null,
        preview ? h("div", { className: "wa-preview" },
          ["added", "changed", "removed", "skipped"].map((key) => {
            const items = preview.changes[key];
            const descriptions = key === "added" ? new Map(preview.file.categories.map((entry) => [entry.name.trim(), entry.description])) : null;
            return h("details", { key, open: key !== "skipped" && items.length > 0, className: "wa-group" },
              h("summary", null, label("rules." + key), " · ", items.length),
              items.map((item, i) => h("div", { key: i, className: "wa-finding" },
                key === "changed"
                  ? [item.before, item.after].map((rule) => rule.name + " · " + rule.description).join(" → ")
                  : descriptions ? item + " · " + descriptions.get(item) : item)));
          }),
        ) : null)),
    preview ? h("footer", { className: "wa-preview-actions" },
      h("span", { className: "wa-preview-summary" }, nextFallback),
      h("div", { className: "wa-flex" },
        action(label("form.cancel"), () => setPreview(null), busy),
        action(label("rules.apply"), () => setConfirm(true), locked, true))) : null,
    confirm && changes ? h(ConfirmDialog, {
      t, title: label(title),
      body: label("rules.changeInfo", {
        scope: scopeName, added: changes.added.length, changed: updates, skipped: changes.skipped.length, fallback: nextFallback,
      }) + (removes ? " " + label("rules.removeInfo", { count: removes }) : ""),
      confirmLabel: label("rules.apply"), cancelLabel: label("form.cancel"), tone, busy,
      onCancel: () => setConfirm(false), onConfirm: () => run("import"),
    }) : null);
}
