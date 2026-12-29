// Compact two-row workspace header, category cards, list pane, and category editor form.

function CategoryCard(props) {
  const { category, selected, disabled, onSelect, badge } = props;
  return h(
    "button",
    {
      type: "button",
      className: "wa-category-card" + (selected ? " is-selected" : ""),
      onClick: onSelect,
      disabled,
      "aria-current": selected ? "true" : undefined,
      title: category.name,
    },
    h("span", { className: "wa-category-name" }, category.name,
      badge ? h("small", { className: "wa-good" }, badge) : null),
    h("span", { className: "wa-category-desc" }, category.description.replace(/\s+/g, " ").trim()),
  );
}

function WorkspaceHeader(props) {
  const { t, page, dirty, busyNow, loadState, loadErrorCode, workspaceId, workspaces, chosen, scopeName, warning, categories, customized, onSelectTab, onSelectWorkspace, onRefresh } = props;
  const editing = page === "categories" || page === "rules";
  const inherited = workspaces.filter((item) => item.categoryCount === 0);
  return h(
    "header",
    { className: "wa-page-head" },
    h("div", { className: "wa-topbar" },
      h("div", { className: "wa-brand" },
        h("span", { className: "wa-brand-icon", "aria-hidden": true }, h(WorkbenchIcon, { size: 18 })),
        h("h1", { className: "wa-page-title" }, translate(t, "nav.title"))),
      h("div", { className: "wa-scope" },
        h("label", { htmlFor: "wa-workspace" }, translate(t, editing ? "workspace.edit" : "workspace.label")),
        h("select", {
          id: "wa-workspace", className: "wa-input", value: workspaceId,
          disabled: busyNow || loadState === "loading",
          onChange: (event) => onSelectWorkspace(event.target.value),
        },
          workspaceId && !chosen ? h("option", { value: workspaceId, disabled: true },
            translate(t, loadState === "loading" ? "loading" : "workspace.gone")) : null,
          h("option", { value: "" }, translate(t, "workspace.shared")),
          workspaces.map((item) => h("option", { key: item.id, value: item.id },
            item.title + (item.categoryCount > 0 ? " (" + item.categoryCount + ")" : "") + " · " + item.path))),
        h("button", {
          type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact",
          disabled: busyNow || loadState === "loading",
          onClick: () => onRefresh(loadErrorCode === "workspace_unavailable"),
          title: translate(t, "workspace.refresh"),
        }, h(RefreshIcon, { size: 13 }), h("span", null, translate(t, "workspace.refresh"))))),
    h("div", { className: "wa-nav-row" },
      h("nav", { className: "wa-tabs", "aria-label": translate(t, "nav.title") },
        ["archive", "audit", "categories", "rules"].map((key) =>
          h("button", {
            key, type: "button", disabled: busyNow, "aria-current": page === key ? "page" : undefined,
            onClick: () => onSelectTab(key),
          },
            translate(t, "tab." + key),
            key === "categories" && dirty ? h("span", { className: "wa-dirty-dot", "aria-label": translate(t, "form.unsaved") }) : null))),
      editing && loadState === "ready" ? h("div", { className: "wa-scope-info" },
        workspaceId
          ? h("span", { className: "wa-scope-pill", title: chosen?.path }, translate(t, "workspace.only", { name: scopeName }))
          : inherited.length
            ? h("details", { key: "shared", className: "wa-scope-details" },
                h("summary", null, translate(t, "workspace.affected", { count: inherited.length })),
                h("ul", null, inherited.map((item) =>
                  h("li", { key: item.id }, [item.title, item.path].filter(Boolean).join(" · ") || item.id))))
            : h("span", { className: "wa-scope-pill" }, translate(t, "workspace.none"))) : null),
    warning && page === "categories" ? h("p", { role: "alert", className: "wa-review wa-head-note" }, warning) : null,
    loadState === "ready" && page === "categories" && !warning ? [
      workspaceId && !categories.length ? h("p", { key: "subtitle", className: "wa-page-subtitle", role: "status" },
        translate(t, "workspace.inherit")) : null,
      !customized
        ? h("p", { key: "default-hint", className: "wa-default-hint", role: "status" },
            translate(t, "workspace.defaultHint"))
        : null,
    ] : null,
  );
}

function CategoryList(props) {
  const { t, workspaceId, categories, fallbackId, autoCategories, query, setQuery, view, busy, busyNow, canCopyShared, sharedCount, onSelect, onCopyShared } = props;
  const search = query.trim().toLowerCase();
  const cards = useMemo(() => {
    const visible = search ? categories.filter((item) =>
      item.name.toLowerCase().includes(search) || item.description.toLowerCase().includes(search)
    ) : categories;
    return visible.map((category) =>
      h(
        "div",
        { key: category.id, role: "listitem" },
        h(CategoryCard, {
          category,
          badge: category.id === fallbackId ? translate(t, "rules.fallback") : "",
          selected: view.kind === "edit" && view.id === category.id,
          disabled: busyNow,
          onSelect: () => onSelect({ kind: "edit", id: category.id }),
        }),
      ),
    );
  }, [categories, search, view, busyNow, fallbackId]);

  const savedNameSet = new Set(categories.map((item) => normalizeCategoryName(item.name)));
  const autoItems = autoCategories
    .map((name, index) => {
      const description = translate(t, "auto.description", { name });
      return { key: String(index) + ":" + name, name, description, saved: savedNameSet.has(normalizeCategoryName(name)) };
    })
    .filter((item) => !search || item.name.toLowerCase().includes(search) || item.description.toLowerCase().includes(search));

  const autoSection = workspaceId !== "" && autoCategories.length > 0
    ? h(
        "section",
        { className: "wa-auto-section", "aria-label": translate(t, "auto.heading") },
        h("div", { className: "wa-auto-head" },
          h("span", { className: "wa-auto-heading" }, translate(t, "auto.heading")),
          h("span", { className: "wa-count" }, String(autoCategories.length))),
        h("p", { className: "wa-auto-hint" }, translate(t, "auto.hint")),
        autoItems.map((item) => h(
          "div",
          { key: item.key, className: "wa-auto-card", role: "listitem" },
          h("div", { className: "wa-auto-main" },
            h("span", { className: "wa-auto-name", title: item.name }, item.name),
            h("span", { className: "wa-auto-desc" }, item.description)),
          item.saved
            ? h("span", { className: "wa-status is-saved" }, translate(t, "auto.saved"))
            : h("button", {
                type: "button",
                className: "wa-btn wa-btn-secondary wa-btn-compact wa-auto-save",
                disabled: busyNow,
                onClick: () => onSelect({ kind: "create", preset: { name: item.name, description: item.description } }),
              }, translate(t, "auto.saveRule")))),
      )
    : null;

  const displayCount = search ? cards.length + "/" + categories.length : categories.length;
  return h(
    "aside",
    { className: "wa-list-pane", "aria-label": translate(t, "list.heading") },
    h("div", { className: "wa-list-head" },
      h("div", { className: "wa-list-heading" },
        h("span", null, translate(t, "list.heading")),
        h("span", { className: "wa-count", "aria-label": String(displayCount) }, String(displayCount))),
      h("button", {
        type: "button", className: "wa-btn wa-btn-primary wa-btn-compact",
        onClick: () => onSelect({ kind: "create" }), disabled: busyNow,
      }, h(PlusIcon, { size: 15 }), h("span", null, translate(t, "list.new")))),
    categories.length > 0 ? h("div", { className: "wa-search" },
      h("input", {
        type: "search", className: "wa-input", value: query,
        placeholder: translate(t, "list.search"), "aria-label": translate(t, "list.search"),
        onChange: (event) => setQuery(event.target.value), disabled: busyNow,
      })) : null,
    h("div", { className: "wa-category-list", role: "list" },
      cards.length === 0
        ? h("p", { className: "wa-list-note", role: "status" },
            translate(t, categories.length ? "list.noMatches" : workspaceId ? "workspace.empty" : "list.emptyNote"))
        : null,
      canCopyShared
        ? h("button", {
            type: "button", className: "wa-btn wa-btn-secondary wa-btn-compact wa-copy-shared",
            onClick: onCopyShared, disabled: busyNow,
          }, translate(t, busy === "copying" ? "workspace.copying" : "workspace.copyShared", { count: sharedCount }))
        : null,
      cards,
      autoSection),
  );
}

function CategoryForm(props) {
  const { t, view, selectedCategory, draft, fieldErrors, formError, dirty, busy, busyNow, canCopyShared, sharedCount, onCopyShared, onUpdateDraft, onSave, onCancel, onDelete } = props;
  if ((view.kind !== "edit" && view.kind !== "create") || (view.kind === "edit" && !selectedCategory)) {
    return h(
      "div",
      { className: "wa-placeholder" },
      h("div", { className: "wa-placeholder-icon" }, h(WorkbenchIcon, { size: 26 })),
      h("p", { className: "wa-placeholder-title" }, translate(t, "detail.placeholderTitle")),
      h("p", { className: "wa-placeholder-body" }, translate(t, "detail.placeholderBody")),
      formError ? h("div", { className: "wa-alert wa-placeholder-alert", role: "alert" }, h(DialogAlertIcon, { size: 17 }), h("span", null, formError)) : null,
      canCopyShared
        ? h("button", {
            type: "button", className: "wa-btn wa-btn-secondary wa-copy-shared-main",
            onClick: onCopyShared, disabled: busyNow,
          }, translate(t, busy === "copying" ? "workspace.copying" : "workspace.copyShared", { count: sharedCount }))
        : null,
    );
  }

  const isCreate = view.kind === "create";
  const formKey = isCreate ? "create" : "edit:" + view.id;
  const statusBadge = dirty
    ? h("span", { className: "wa-status is-dirty" }, translate(t, "form.unsaved"))
    : (!isCreate ? h("span", { className: "wa-status is-saved" }, translate(t, "form.savedState")) : null);
  const showCancel = isCreate || dirty;

  return h(
    "div",
    { className: "wa-detail-pane" },
    h("div", { className: "wa-detail-head" },
      h("div", null,
        h("h2", { className: "wa-detail-title" }, translate(t, isCreate ? "detail.createTitle" : "detail.editTitle")),
        h("p", { className: "wa-detail-subtitle" }, translate(t, isCreate ? "detail.createSubtitle" : "detail.editSubtitle"))),
      statusBadge),
    h("form", {
      key: formKey, className: "wa-form", noValidate: true,
      onSubmit(event) { event.preventDefault(); void onSave(); },
    },
      formError ? h("div", { className: "wa-alert", role: "alert" }, h(DialogAlertIcon, { size: 17 }), h("span", null, formError)) : null,
      h("div", { className: "wa-field" },
        h("div", { className: "wa-label-row" },
          h("label", { className: "wa-label", htmlFor: "wa-category-name" },
            translate(t, "form.nameLabel"), h("span", { className: "wa-required", "aria-hidden": true }, "*")),
          h("span", { className: "wa-char-count" + (draft.name.length >= Math.floor(NAME_MAX * 0.9) ? " is-near" : "") },
            draft.name.length + " / " + NAME_MAX)),
        h("input", {
          id: "wa-category-name", className: "wa-input" + (fieldErrors.name ? " is-invalid" : ""),
          type: "text", value: draft.name, onChange: (event) => onUpdateDraft("name", event.target.value),
          placeholder: translate(t, "form.namePlaceholder"), maxLength: NAME_MAX, autoComplete: "off",
          spellCheck: false, autoFocus: isCreate, disabled: busyNow,
          "aria-invalid": fieldErrors.name ? "true" : undefined,
          "aria-describedby": fieldErrors.name ? "wa-name-hint wa-name-error" : "wa-name-hint",
        }),
        fieldErrors.name ? h("p", { className: "wa-field-error", id: "wa-name-error", role: "alert" }, fieldErrors.name) : null,
        h("p", { className: "wa-hint", id: "wa-name-hint" }, translate(t, "form.nameHint"))),
      h("div", { className: "wa-field" },
        h("div", { className: "wa-label-row" },
          h("label", { className: "wa-label", htmlFor: "wa-category-description" },
            translate(t, "form.descriptionLabel"), h("span", { className: "wa-required", "aria-hidden": true }, "*")),
          h("span", { className: "wa-char-count" + (draft.description.length >= Math.floor(DESCRIPTION_MAX * 0.9) ? " is-near" : "") },
            draft.description.length + " / " + DESCRIPTION_MAX)),
        h("textarea", {
          id: "wa-category-description", className: "wa-textarea" + (fieldErrors.description ? " is-invalid" : ""),
          value: draft.description, onChange: (event) => onUpdateDraft("description", event.target.value),
          placeholder: translate(t, "form.descriptionPlaceholder"), rows: 7, maxLength: DESCRIPTION_MAX,
          spellCheck: false, disabled: busyNow,
          "aria-invalid": fieldErrors.description ? "true" : undefined,
          "aria-describedby": fieldErrors.description ? "wa-description-hint wa-description-error" : "wa-description-hint",
        }),
        fieldErrors.description ? h("p", { className: "wa-field-error", id: "wa-description-error", role: "alert" }, fieldErrors.description) : null,
        h("p", { className: "wa-hint", id: "wa-description-hint" }, translate(t, "form.descriptionHint"))),
      h("div", { className: "wa-form-actions" },
        !isCreate
          ? h("button", { type: "button", className: "wa-btn wa-btn-danger", onClick: onDelete, disabled: busyNow },
              h(TrashIcon, { size: 15 }), h("span", null, translate(t, busy === "deleting" ? "form.deleting" : "form.delete")))
          : h("span", { className: "wa-form-actions-spacer", "aria-hidden": true }),
        h("div", { className: "wa-form-actions-right" },
          showCancel
            ? h("button", { type: "button", className: "wa-btn wa-btn-secondary", onClick: onCancel, disabled: busyNow },
                translate(t, isCreate ? "form.cancel" : "form.revert"))
            : null,
          h("button", { type: "submit", className: "wa-btn wa-btn-primary", disabled: busyNow || !dirty },
            translate(t, busy === "saving" ? "form.saving" : "form.save"))))),
  );
}
