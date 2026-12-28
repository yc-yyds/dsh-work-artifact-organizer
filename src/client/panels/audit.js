// Read-only workspace catalog audit panel.

function AuditPanel({ t, workspaceId, scan }) {
  const [notice, setNotice] = useState("");
  const label = (key, vars) => translate(t, key, vars);

  async function copy(value) {
    const ok = await copyText(value);
    setNotice(label(ok ? "archive.copied" : "archive.manual"));
  }

  const state = (text, retry) => h("div", { className: "wa-state-full", role: "status" },
    text, retry ? action(label("archive.retry"), scan.refresh) : null);
  if (!workspaceId) return state(label("archive.select"));
  if (!scan.result) return state(label("archive.loading"));
  if (scan.result.error) return state(scan.result.error, true);
  if (!scan.result.data) return state(label("archive.empty"), true);

  const { groups, audit, missing, backup, settings } = scan.result.data;
  const count = groups.reduce((sum, group) => sum + group.projects.length, 0);
  const issues = ["invalidLinkPaths", "unlistedProjects", "categoryLooseFiles", "manualReview", "skippedLinks", "inPlace"];
  const hasAnyIssue = issues.some((field) => field !== "inPlace" && Array.isArray(audit[field]) && audit[field].length > 0);
  const unlistedUnique = [...new Set(audit.unlistedProjects || [])];

  return h("section", { className: "wa-scroll" },
    h("div", { className: "wa-flex" },
      h("div", { className: "wa-grow" },
        h("strong", null, label("archive.stats", { count, groups: groups.length })),
        h("div", { className: "wa-path" }, audit.root)),
      unlistedUnique.length > 0 ? action(label("audit.copyIndexMd"), () =>
        copy(buildUnlistedIndexMarkdown(unlistedUnique))) : null,
      hasAnyIssue || missing ? action(label("audit.copyFixPrompt"), () =>
        copy(buildAuditFixPrompt(audit, missing, settings?.indexFile))) : null,
      action(label("archive.report"), () =>
        copy([audit.root, missing ? label("archive.missing") : "", audit.report].filter(Boolean).join("\n"))),
      action(label("archive.retry"), scan.refresh, false, true)),
    h("div", { role: "status", className: "wa-path" }, notice),
    missing || !backup ? h("p", { className: "wa-default-hint" }, label(missing ? "archive.missing" : "archive.root")) : null,
    h("p", { className: "wa-summary" }, label("archive.valid", { count: audit.validPaths })),
    issues.map((field) => {
      const items = [...new Set(audit[field])];
      return h("details", { key: field, className: "wa-group" },
        h("summary", null, label("audit." + field), h("span", { className: "wa-count" }, items.length)),
        h("p", { className: "wa-path" }, label("hint." + field)),
        items.map((path) => h("div", { key: path, className: "wa-finding" }, path)));
    }),
    h("details", { className: "wa-group" },
      h("summary", null, label("archive.full")),
      h("pre", { className: "wa-report" }, audit.report)));
}
