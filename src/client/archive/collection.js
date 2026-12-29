// History backfill dialog and per-workspace opt-in automatic archiving controls.

function HistoryDialog({ t, workspaceId, close, refresh }) {
  const msg = (key, vars) => translate(t, "work." + key, vars);
  const [plan, setPlan] = useState(null);
  const [cursor, setCursor] = useState({});
  const [ids, setIds] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    apiArchive("history", { workspaceId, action: "scan", cursor }, controller.signal).then(payload => {
      if (!controller.signal.aborted) setPlan(payload.plan);
    }).catch(err => { if (!controller.signal.aborted) setError(errorText(t, err)); });
    return () => controller.abort();
  }, [workspaceId, cursor]);
  function nextPage() {
    setCursor(plan.next);
    setPlan(null);
    setIds([]);
    setReport(null);
  }
  async function commit() {
    setBusy(true);
    setError("");
    try {
      const payload = await apiArchive("history", { action: "commit", workspaceId, token: plan.token, ids });
      setReport(payload.report);
      refresh();
    } catch (err) { setError(errorText(t, err)); }
    finally { setBusy(false); }
  }
  return h(ArchiveDialog, { t, title: msg("history"), close, busy },
    h("p", { className: "wa-path" }, msg("historyInfo")),
    plan?.next && !error ? h("div", { className: "wa-flex" },
      h("span", { className: "wa-grow wa-path" }, msg("moreHistory")),
      action(msg("nextPage"), nextPage, busy || (!report && ids.length > 0))) : null,
    error ? h("p", { role: "alert" }, error)
      : report ? h("div", { role: "status" }, h("strong", null, msg("summary", report)),
        report.failures.map(f => h("div", { key: f.source, className: "wa-path" }, f.source + " · " + errorText(t, f))))
      : !plan ? translate(t, "common.working")
      : h("div", null,
          h("p", null, msg("scanInfo", plan)),
          !plan.items.length ? h("p", null, msg("noFiles")) :
          h("div", null,
            h("div", { className: "wa-flex wa-plan-head" },
              h("label", { className: "wa-grow" }, h("input", { type: "checkbox", disabled: busy,
                checked: ids.length === plan.items.length,
                onChange: e => setIds(e.target.checked ? plan.items.map(item => item.id) : []) }), " ", msg("all")),
              action(busy ? translate(t, "common.working") : msg("save", { n: ids.length }), commit, busy || !ids.length, true)),
            plan.items.map(item => h("label", { className: "wa-flex wa-plan-item", key: item.id },
              h("input", { type: "checkbox", disabled: busy, checked: ids.includes(item.id),
                onChange: e => setIds(e.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id)) }),
              h("div", { className: "wa-grow" }, h("strong", null, item.source),
                h("div", { className: "wa-path" }, (item.sessionTitle || item.sessionId) + " · " + formatBytes(item.size)
                  + " · " + formatDateTime(item.modified))))))));
}

function CollectionControls({ t, workspaceId, refresh, reload, policy: externalPolicy, policyError, onPolicyChange, onOpenHistory }) {
  const [localPolicy, setLocalPolicy] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [history, setHistory] = useState(false);
  const policy = externalPolicy !== undefined ? externalPolicy : localPolicy;
  const shownError = error || policyError || "";
  const msg = (key, vars) => translate(t, "work." + key, vars);

  useEffect(() => {
    if (externalPolicy !== undefined) return undefined;
    const controller = new AbortController();
    apiArchive("automatic", { workspaceId }, controller.signal).then(payload => {
      if (!controller.signal.aborted) { setLocalPolicy(payload.policy); setError(""); }
    }).catch(err => { if (!controller.signal.aborted) setError(errorText(t, err)); });
    return () => controller.abort();
  }, [workspaceId, reload, externalPolicy !== undefined]);

  async function toggle() {
    if (!policy) return;
    setBusy(true);
    setError("");
    try {
      const payload = await apiArchive("automatic", { workspaceId, revision: policy.revision, enabled: !policy.enabled });
      if (onPolicyChange) onPolicyChange(payload.policy);
      else setLocalPolicy(payload.policy);
    } catch (err) { setError(errorText(t, err)); }
    finally { setBusy(false); }
  }
  const last = policy?.lastRun;
  const openHistory = onOpenHistory || (() => setHistory(true));
  return h("div", { className: "wa-tool-section wa-collection" },
    h("div", { className: "wa-flex" },
      h("label", { className: "wa-grow wa-toggle" },
        h("input", { type: "checkbox", role: "switch", checked: !!policy?.enabled, disabled: busy || !policy,
          onChange: toggle }), msg("auto")),
      action(msg("history"), openHistory, busy)),
    h("div", { className: "wa-path" }, msg("autoHelp")),
    shownError ? h("div", { role: "alert", className: "wa-review" }, shownError) : null,
    last ? h("div", { className: "wa-path" }, msg("autoRun") + " · " + formatDateTime(last.at) + " · "
      + (last.error ? msg("autoFailed") : msg("summary", last)) + (last.truncated ? " " + msg("limit") : "")) : null,
    history ? h(HistoryDialog, { t, workspaceId, refresh, close: () => setHistory(false) }) : null);
}
