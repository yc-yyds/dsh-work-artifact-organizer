// Read-only workspace catalog audit panel with instant health verdict.

function AuditPanel({ t, workspaceId, scan, onToast }) {
  const [notice, setNotice] = useState("");
  const label = (key, vars) => translate(t, key, vars);

  async function copy(value) {
    const ok = await copyText(value);
    const msg = label(ok ? "archive.copied" : "archive.manual");
    if (onToast) onToast(msg);
    else setNotice(msg);
  }

  const state = (text, retry) => h("div", { className: "wa-state-full", role: "status" },
    text, retry ? action(label("archive.retry"), scan.refresh) : null);
  if (!workspaceId) {
    return h("div", { className: "wa-state-full", role: "status" },
      h("div", { className: "wa-state-icon" }, h(WorkbenchIcon, { size: 24 })),
      h("p", { className: "wa-state-title" }, label("archive.select")),
      h("p", { className: "wa-state-body" }, label("ui.noWorkspaceHint")));
  }
  if (!scan.result) return state(label("archive.loading"));
  if (scan.result.error) return state(scan.result.error, true);
  if (!scan.result.data) return state(label("archive.empty"), true);

  const { groups, audit, missing, backup, settings } = scan.result.data;
  const count = groups.reduce((sum, group) => sum + group.projects.length, 0);
  const issueFields = ["invalidLinkPaths", "unlistedProjects", "categoryLooseFiles", "manualReview", "skippedLinks", "inPlace"];
  const issueRows = issueFields.map((field) => ({
    field,
    actionable: field !== "inPlace",
    items: [...new Set(audit[field] || [])],
  }));
  const actionableCount = issueRows
    .filter((row) => row.actionable)
    .reduce((sum, row) => sum + row.items.length, 0);
  const hasAnyIssue = actionableCount > 0 || missing;
  const unlistedUnique = [...new Set(audit.unlistedProjects || [])];

  // Put non-empty actionable findings first so problems are seen immediately.
  const orderedRows = [...issueRows].sort((a, b) => {
    const aHot = a.actionable && a.items.length > 0 ? 1 : 0;
    const bHot = b.actionable && b.items.length > 0 ? 1 : 0;
    if (aHot !== bHot) return bHot - aHot;
    if (a.actionable !== b.actionable) return a.actionable ? -1 : 1;
    return 0;
  });

  return h("section", { className: "wa-scroll wa-audit-page" },
    h("div", { className: "wa-audit-banner " + (hasAnyIssue ? "is-warn" : "is-ok") },
      h("div", { className: "wa-audit-banner-main" },
        h("span", { className: "wa-audit-icon", "aria-hidden": true },
          hasAnyIssue ? h(DialogAlertIcon, { size: 20 }) : h(CheckIcon, { size: 20 })),
        h("div", { className: "wa-grow" },
          h("strong", { className: "wa-audit-title" },
            hasAnyIssue
              ? label("ui.auditIssuesTitle", { count: actionableCount + (missing ? 1 : 0) })
              : label("ui.auditHealthyTitle")),
          h("p", { className: "wa-audit-desc" },
            label(hasAnyIssue ? "ui.auditIssuesDesc" : "ui.auditHealthyDesc")),
          h("div", { className: "wa-audit-meta" },
            h("span", null, label("archive.valid", { count: audit.validPaths })),
            h("span", null, "·"),
            h("span", null, label("archive.stats", { count, groups: groups.length })),
            h("span", null, "·"),
            h("span", { className: "wa-audit-root" }, audit.root)))),
      h("div", { className: "wa-audit-actions" },
        hasAnyIssue ? action(label("audit.copyFixPrompt"), () =>
          copy(buildAuditFixPrompt(audit, missing, settings?.indexFile)), false, true) : null,
        unlistedUnique.length > 0 ? action(label("audit.copyIndexMd"), () =>
          copy(buildUnlistedIndexMarkdown(unlistedUnique))) : null,
        action(label("archive.report"), () =>
          copy([audit.root, missing ? label("archive.missing") : "", audit.report].filter(Boolean).join("\n"))),
        action(label("archive.retry"), scan.refresh, false, !hasAnyIssue))),
    notice ? h("div", { role: "status", className: "wa-path" }, notice) : null,
    missing || !backup ? h("p", { className: "wa-default-hint" }, label(missing ? "archive.missing" : "archive.root")) : null,
    h("div", { className: "wa-library-card wa-audit-list" },
      orderedRows.map(({ field, actionable, items }) => {
        const hot = actionable && items.length > 0;
        return h("details", {
          key: field,
          open: hot,
          className: "wa-group" + (hot ? " is-hot" : " is-clean"),
        },
          h("summary", null,
            label("audit." + field),
            h("span", { className: "wa-count" + (hot ? " is-hot" : "") }, items.length)),
          h("p", { className: "wa-path" }, label("hint." + field)),
          items.map((path) => h("div", { key: path, className: "wa-finding" }, path)));
      }),
      h("details", { className: "wa-group is-clean" },
        h("summary", null, label("archive.full")),
        h("pre", { className: "wa-report" }, audit.report))));
}
