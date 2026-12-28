// Shared UI primitives: stylesheet mount, compact buttons, and Portal modals.

function useWorkbenchStyles() {
  useEffect(() => {
    if (typeof document === "undefined" || !document.head) return undefined;
    styleMountCount += 1;
    let styleEl = document.getElementById(STYLE_ID);
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = STYLE_ID;
      styleEl.textContent = CSS;
      document.head.appendChild(styleEl);
    }
    return () => {
      styleMountCount = Math.max(0, styleMountCount - 1);
      if (styleMountCount === 0) {
        const existing = document.getElementById(STYLE_ID);
        if (existing && existing.parentNode) existing.parentNode.removeChild(existing);
      }
    };
  }, []);
}

function renderPortal(node) {
  if (typeof document !== "undefined" && document.body && typeof ReactDOM.createPortal === "function") {
    return ReactDOM.createPortal(node, document.body);
  }
  return node;
}

function action(label, onClick, disabled = false, primary = false) {
  return h("button", {
    type: "button",
    onClick,
    disabled,
    className: "wa-btn wa-btn-compact " + (primary ? "wa-btn-primary" : "wa-btn-secondary"),
  }, label);
}

function ConfirmDialog(props) {
  const { t, title, body, confirmLabel, cancelLabel, tone, busy, onConfirm, onCancel } = props;
  const cancelRef = useRef(null);
  useEffect(() => {
    const previousFocus = typeof document !== "undefined" ? document.activeElement : null;
    if (cancelRef.current && typeof cancelRef.current.focus === "function") cancelRef.current.focus();
    return () => {
      if (previousFocus && typeof previousFocus.focus === "function"
          && typeof document !== "undefined" && document.contains(previousFocus)) {
        previousFocus.focus();
      }
    };
  }, []);
  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busy) {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [busy, onCancel]);
  const symbol = { danger: TrashIcon, add: PlusIcon, update: EditIcon }[tone] || DialogAlertIcon;
  const confirmClass = tone === "danger" ? "wa-btn wa-btn-danger-solid" : "wa-btn wa-btn-primary";
  return renderPortal(
    h(
      "div",
      {
        className: "wa-modal-overlay",
        onMouseDown(event) {
          if (event.target === event.currentTarget && !busy) onCancel();
        },
      },
      h(
        "div",
        { className: "wa-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "wa-modal-title", "aria-describedby": "wa-modal-body" },
        h("div", { className: "wa-modal-icon" + (tone === "danger" ? " is-danger" : "") }, h(symbol, { size: 20 })),
        h("h2", { className: "wa-modal-title", id: "wa-modal-title" }, title),
        h("p", { className: "wa-modal-body", id: "wa-modal-body" }, body),
        h(
          "div",
          { className: "wa-modal-actions" },
          h("button", { ref: cancelRef, type: "button", className: "wa-btn wa-btn-secondary", onClick: onCancel, disabled: busy }, cancelLabel),
          h("button", { type: "button", className: confirmClass, onClick: onConfirm, disabled: busy }, busy ? translate(t, "common.working") : confirmLabel),
        ),
      ),
    ),
  );
}

function ArchiveDialog({ title, close, busy, children, t }) {
  useEffect(() => {
    const onKey = (event) => { if (!busy && event.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, close]);
  return renderPortal(
    h("div", {
      className: "wa-preview-overlay",
      role: "presentation",
      onMouseDown: (event) => { if (!busy && event.target === event.currentTarget) close(); },
    },
      h("div", { className: "wa-preview-dialog", role: "dialog", "aria-modal": "true", "aria-label": title },
        h("div", { className: "wa-preview-head" }, h("strong", null, title),
          action(translate(t, "archive.preview.close"), close, busy)),
        h("div", { className: "wa-preview-body" }, children))),
  );
}
