// Shared read-only archive scan and directory browse view.

function useArchiveScan(workspaceId, reloadKey, active, t) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const scanKey = workspaceId + ":" + reloadKey + ":" + attempt;
  const loadedKeyRef = useRef("");

  useEffect(() => {
    if (!active || !workspaceId) return undefined;
    if (loadedKeyRef.current === scanKey) return undefined;
    const controller = new AbortController();
    setResult(null);
    apiPost("archive", { workspaceId, view: "summary" }, controller.signal).then((payload) => {
      if (controller.signal.aborted) return;
      const data = payload.archive;
      if (data !== null && (!data?.audit || !Array.isArray(data.groups))) throw new ApiError("bad_response");
      loadedKeyRef.current = scanKey;
      setResult({ key: scanKey, data, files: new Map() });
    }).catch((error) => {
      if (!controller.signal.aborted) {
        loadedKeyRef.current = scanKey;
        setResult({ key: scanKey, error: errorText(t, error) });
      }
    });
    return () => controller.abort();
  }, [active, workspaceId, scanKey]);

  const refresh = () => {
    loadedKeyRef.current = "";
    setAttempt((value) => value + 1);
  };
  return {
    result: result && result.key === scanKey ? result : null,
    refresh,
  };
}

function ProjectFiles({ t, workspaceId, result, category, item, refresh }) {
  const [detail, setDetail] = useState(() => result.files.get(item.path));
  const [error, setError] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const label = (key, vars) => translate(t, key, vars);

  useEffect(() => {
    if (result.files.has(item.path)) return;
    const controller = new AbortController();
    apiPost("archive", {
      workspaceId, view: "project", root: result.data.audit.root, category, project: item.name,
    }, controller.signal).then(({ archive }) => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(archive?.files) || !Number.isInteger(archive.totalEntries)) {
        throw new ApiError("bad_response");
      }
      result.files.set(item.path, archive);
      setDetail(archive);
    }).catch((err) => {
      if (!controller.signal.aborted) setError(err);
    });
    return () => controller.abort();
  }, [workspaceId, result, category, item, attempt]);

  if (error) {
    const retry = () => { setError(null); setAttempt((n) => n + 1); };
    return h("div", { className: "wa-project-files wa-flex", role: "alert" },
      errorText(t, error), action(label("archive.retry"), error.code === "project_unavailable" ? refresh : retry));
  }
  if (!detail) return h("div", { className: "wa-project-files", role: "status" }, label("archive.filesLoading"));
  const { files, totalEntries } = detail;
  return h("div", { className: "wa-project-files" },
    files.length === 0
      ? h("div", { className: "wa-path" }, label("archive.filesEmpty"))
      : files.map((entry) => h("div", { key: entry.name, className: "wa-file-row" },
          h("span", { className: "wa-file-name" }, (entry.kind === "dir" ? "📁 " : "📄 ") + entry.name),
          h("span", { className: "wa-path" }, entry.kind === "dir" ? label("archive.dir") : formatBytes(entry.size)))),
    totalEntries > files.length
      ? h("div", { className: "wa-path" }, label("archive.filesTruncated", { shown: files.length, total: totalEntries }))
      : null);
}

function ArchiveBrowseView({ t, workspaceId, scan, onToast }) {
  const [query, setQuery] = useState("");
  const [unlistedOnly, setUnlistedOnly] = useState(false);
  const [sortBy, setSortBy] = useState("modified");
  const [notice, setNotice] = useState("");
  const [expanded, setExpanded] = useState(new Set());
  const [openProjects, setOpenProjects] = useState(new Set());
  const [limits, setLimits] = useState({});
  const label = (key, vars) => translate(t, key, vars);

  useEffect(() => {
    setNotice("");
    setExpanded(new Set());
    setOpenProjects(new Set());
    setLimits({});
  }, [workspaceId]);

  async function copy(value) {
    const ok = await copyText(value);
    const msg = label(ok ? "archive.copied" : "archive.manual");
    if (onToast) onToast(msg);
    else setNotice(msg);
  }

  const groups = scan.result?.data?.groups;
  const term = normalizeCategoryName(query);
  const filtered = !!term || unlistedOnly;
  const sorted = useMemo(() => {
    const byTime = (a, b) => (b.modified || 0) - (a.modified || 0);
    const byStatus = (a, b) => Number(a.listed) - Number(b.listed) || byTime(a, b);
    const byName = (a, b) => normalizeCategoryName(a.name).localeCompare(normalizeCategoryName(b.name));
    const compare = sortBy === "name" ? byName : sortBy === "status" ? byStatus : byTime;
    return (groups || []).map(({ name, projects }) => ({
      name, projects: [...projects].sort(compare),
    }));
  }, [groups, sortBy]);

  const rows = useMemo(() => {
    if (!term && !unlistedOnly) return sorted;
    const matches = [];
    for (const group of sorted) {
      const matchGroup = !term || normalizeCategoryName(group.name).includes(term);
      const projects = group.projects.filter((item) =>
        (!unlistedOnly || !item.listed) && (matchGroup || normalizeCategoryName(item.name).includes(term)));
      if (projects.length || (matchGroup && !unlistedOnly)) matches.push({ name: group.name, projects });
    }
    return matches;
  }, [sorted, term, unlistedOnly]);

  const state = (text, retry) => h("div", { className: "wa-state-full", role: "status" },
    text, retry ? action(label("archive.retry"), scan.refresh) : null);
  if (!workspaceId) return state(label("archive.select"));
  if (!scan.result) return state(label("archive.loading"));
  if (scan.result.error) return state(scan.result.error, true);
  if (!scan.result.data) return state(label("archive.empty"), true);

  const { audit, missing, backup } = scan.result.data;
  const projectCount = (list) => list.reduce((sum, group) => sum + group.projects.length, 0);
  const count = projectCount(groups);
  const stats = filtered
    ? label("archive.filteredStats", { count: projectCount(rows), total: count })
    : label("archive.stats", { count, groups: groups.length });

  return h("div", { className: "wa-archive-browse" },
    h("div", { className: "wa-flex" },
      h("div", { className: "wa-grow" },
        h("strong", null, stats),
        h("div", { className: "wa-path" }, audit.root)),
      action(label("archive.retry"), scan.refresh, false, true)),
    h("div", { role: "status", className: "wa-path" }, notice),
    missing || !backup ? h("p", { className: "wa-default-hint" }, label(missing ? "archive.missing" : "archive.root")) : null,
    h("div", { className: "wa-flex wa-filter" },
      h("input", {
        className: "wa-input wa-grow", type: "search", value: query,
        placeholder: label("archive.search"), "aria-label": label("archive.search"),
        onChange: (event) => { setQuery(event.target.value); setLimits({}); setExpanded(new Set()); },
      }),
      h("select", {
        className: "wa-input", value: sortBy, "aria-label": label("archive.sort"),
        onChange: (event) => setSortBy(event.target.value),
      },
        ["modified", "name", "status"].map((key) => h("option", { key, value: key }, label("archive.sort." + key)))),
      h("label", { className: "wa-flex wa-unlisted-only" },
        h("input", {
          type: "checkbox", checked: unlistedOnly,
          onChange: (event) => { setUnlistedOnly(event.target.checked); setLimits({}); setExpanded(new Set()); },
        }), label("archive.unlistedOnly")),
      action(label("archive.expand"), () => setExpanded(new Set(filtered ? [] : rows.map((group) => group.name)))),
      action(label("archive.collapse"), () => setExpanded(new Set(filtered ? rows.map((group) => group.name) : [])))),
    !rows.length ? h("p", null, label(filtered ? "archive.noMatches" : "archive.none")) : null,
    rows.map(({ name, projects }) => {
      const open = filtered ? !expanded.has(name) : expanded.has(name);
      const groupLimit = Object.hasOwn(limits, name) ? limits[name] : 100;
      return h("div", { key: name, className: "wa-group" },
        h("button", {
          type: "button", className: "wa-tree", "aria-expanded": open,
          onClick: () => {
            const next = new Set(expanded);
            if (next.has(name)) next.delete(name); else next.add(name);
            setExpanded(next);
          },
        }, open ? "▾ " : "▸ ", name, h("span", { className: "wa-count" }, projects.length)),
        open ? projects.slice(0, groupLimit).map((item) => {
          const filesOpen = openProjects.has(item.path);
          return h("div", { key: item.path, className: "wa-project-wrap" },
            h("div", { className: "wa-flex wa-project" },
              h("div", { className: "wa-grow" },
                h("strong", null, item.name),
                h("div", { className: "wa-path" }, item.path),
                h("div", { className: "wa-path" }, label("archive.time") + " " + new Date(item.modified).toLocaleString())),
              h("span", { className: item.listed ? "wa-good" : "wa-review" },
                label(item.listed ? "archive.listed" : "archive.unlisted")),
              action(label(filesOpen ? "archive.hideFiles" : "archive.files"), () => {
                const next = new Set(openProjects);
                if (next.has(item.path)) next.delete(item.path); else next.add(item.path);
                setOpenProjects(next);
              }),
              action(label("archive.copy"), () => copy(item.path))),
            filesOpen ? h(ProjectFiles, {
              key: scan.result.key, t, workspaceId, result: scan.result, category: name, item, refresh: scan.refresh,
            }) : null);
        }) : null,
        open && projects.length > groupLimit
          ? action(label("archive.more"), () => setLimits((prev) => ({ ...prev, [name]: groupLimit + 100 })))
          : null);
    }));
}
