// Read-only modal preview for text, images, Office text, and PDF pages.

function ArchivePreviewModal({ t, workspaceId, request, onClose }) {
  const [state, setState] = useState({ loading: true, data: null, error: null });
  const [note, setNote] = useState("");
  const mounted = useRef(true);
  const label = (key, vars) => translate(t, key, vars);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setState({ loading: true, data: null, error: null });
    apiArchive("preview", { workspaceId, ...request.ref }, controller.signal).then((payload) => {
      if (controller.signal.aborted) return;
      const preview = payload.preview;
      if (!preview || typeof preview !== "object" || typeof preview.kind !== "string") {
        throw new ApiError("bad_response");
      }
      setState({ loading: false, data: preview, error: null });
    }).catch((error) => {
      if (!controller.signal.aborted) setState({ loading: false, data: null, error });
    });
    return () => controller.abort();
  }, [workspaceId, request.key]);

  useEffect(() => {
    const onKeyDown = (event) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function copyPath() {
    if (!state.data) return;
    const ok = await copyText(state.data.relFromWorkspace || state.data.rel || "");
    if (mounted.current) setNote(label(ok ? "archive.library.copied" : "archive.library.manual"));
  }

  const data = state.data;
  let body;
  if (state.loading) {
    body = h("div", { className: "wa-preview-status", role: "status" },
      h("span", { className: "wa-spinner", "aria-hidden": true }),
      h("p", null, label("archive.preview.loading")));
  } else if (state.error) {
    body = h("div", { className: "wa-alert", role: "alert" }, errorText(t, state.error));
  } else if (data.kind === "text") {
    body = h("div", null,
      data.extracted === "office"
        ? h("p", { className: "wa-hint" }, label("archive.preview.officeHint")) : null,
      data.text === ""
        ? h("p", { className: "wa-path" }, label("archive.preview.empty"))
        : data.extracted === "pdf"
          ? h("div", null, h("p", { className: "wa-hint" }, label("work.pdfInfo")),
              data.ocrPages?.length ? h("p", { className: "wa-hint" }, label("work.ocr")) : null,
              data.ocrWarning ? h("p", { className: "wa-hint" }, label("work." + data.ocrWarning)) : null,
              data.text.split("\f").map((text, index) => h("div", { key: index },
                h("p", { className: "wa-path" }, label("work.pdfPage", { n: index + 1 }) + (data.ocrPages?.includes(index + 1) ? " · OCR" : "")),
                h("pre", { className: "wa-preview-text" }, text))))
          : h("pre", { className: "wa-preview-text" }, data.text),
      data.truncated ? h("p", { className: "wa-hint" }, label("archive.preview.truncated")) : null);
  } else if (data.kind === "image") {
    body = h("img", {
      className: "wa-preview-image", src: data.dataUrl,
      alt: label("archive.preview.imageAlt", { name: data.name || request.title || "" }),
    });
  } else if (data.reason?.startsWith("pdf_")) {
    body = h("p", { className: "wa-path" }, label("work." + data.reason));
  } else if (data.reason === "too_large") {
    body = h("p", { className: "wa-path" }, label("archive.preview.tooLarge"));
  } else {
    body = h("p", { className: "wa-path" }, label("archive.preview.unsupported"));
  }

  const meta = data
    ? [formatBytes(data.size), data.version ? "v" + data.version : "", formatDateTime(data.modified)]
      .filter(Boolean).join(" · ")
    : "";
  return renderPortal(
    h("div", {
      className: "wa-preview-overlay", role: "presentation",
      onMouseDown: (event) => { if (event.target === event.currentTarget) onClose(); },
    }, h("div", {
      className: "wa-preview-dialog", role: "dialog", "aria-modal": "true",
      "aria-label": data && data.name ? data.name : label("archive.preview.title"),
    },
      h("div", { className: "wa-preview-head" },
        h("div", { className: "wa-grow" },
          h("h3", { className: "wa-preview-title" }, data?.name || request.title || label("archive.preview.title")),
          data?.relFromWorkspace ? h("div", { className: "wa-path" }, data.relFromWorkspace) : null,
          meta ? h("div", { className: "wa-record-meta" }, h("span", null, meta)) : null,
          data?.sessionId
            ? h("div", { className: "wa-path" }, label("archive.preview.session", { session: archiveSessionName(t, data) }))
            : null),
        action(label("archive.preview.close"), onClose)),
      h("div", { className: "wa-preview-body" }, body),
      h("div", { className: "wa-preview-foot" },
        h("span", { className: "wa-path", role: "status" }, note),
        action(label("archive.library.copyPath"), copyPath, !data)))),
  );
}
