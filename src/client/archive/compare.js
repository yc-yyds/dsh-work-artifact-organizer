// Version comparison views: inline text diff, image wipe/diff, OOXML layout, and page render.

function DiffLines({ data }) {
  function cell(index, ranges, style) {
    const line = data.changes[index];
    if (!line) return h("div", { className: "wa-change wa-blank", "aria-hidden": true });
    const chars = Array.from(line.text);
    const pieces = [];
    let pos = 0;
    for (const [from, to] of ranges || []) {
      pieces.push(chars.slice(pos, from).join(""));
      if (to > from) pieces.push(h("mark", { key: from }, chars.slice(from, to).join("")));
      pos = to;
    }
    pieces.push(chars.slice(pos).join(""));
    return h("div", { className: "wa-change " + style },
      h("span", { className: "wa-line-no" }, (line.kind === "add" ? "+ " : "− ") + line.line),
      h("span", null, ...pieces));
  }
  return h("div", { className: "wa-side-diff" },
    data.pairs.map((row, index) => h("div", { key: index, className: "wa-comparison-row" },
      cell(row.from, row.before, "wa-remove"), cell(row.to, row.after, "wa-add"))));
}

function ImageComparison({ t, workspaceId, left, right }) {
  const [state, setState] = useState(null);
  const [percent, setPercent] = useState(50);
  const [highlight, setHighlight] = useState(false);
  const canvas = useRef(null);
  const msg = (key, vars) => translate(t, "work." + key, vars);
  useEffect(() => {
    const controller = new AbortController();
    async function loadImage(id) {
      const { preview } = await apiArchive("preview", { workspaceId, id }, controller.signal);
      if (preview.kind !== "image") throw new Error();
      const image = new Image();
      image.src = preview.dataUrl;
      await image.decode();
      return image;
    }
    async function compare() {
      const [a, b] = await Promise.all([loadImage(left), loadImage(right)]);
      if (controller.signal.aborted) return;
      const w = a.naturalWidth, height = a.naturalHeight;
      const info = { a: a.src, b: b.src, w, h: height, w2: b.naturalWidth, h2: b.naturalHeight };
      if (w !== b.naturalWidth || height !== b.naturalHeight || w * height > 4194304 || Math.max(w, height) > 8192) {
        setState({ ...info, separate: true });
        return;
      }
      const output = canvas.current;
      if (!output) return;
      output.width = w;
      output.height = height;
      const context = output.getContext("2d", { willReadFrequently: true });
      if (!context) {
        setState({ ...info, separate: true });
        return;
      }
      context.drawImage(a, 0, 0);
      const old = context.getImageData(0, 0, w, height).data;
      context.clearRect(0, 0, w, height);
      context.drawImage(b, 0, 0);
      const mask = context.getImageData(0, 0, w, height);
      const pixels = mask.data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const changed = old[i] !== pixels[i] || old[i + 1] !== pixels[i + 1]
          || old[i + 2] !== pixels[i + 2] || old[i + 3] !== pixels[i + 3];
        if (changed) count++;
        pixels[i] = changed ? 235 : 40;
        pixels[i + 1] = changed ? 75 : 51;
        pixels[i + 2] = changed ? 36 : 61;
        pixels[i + 3] = 255;
      }
      context.putImageData(mask, 0, 0);
      setState({ ...info, count });
    }
    compare().catch(() => { if (!controller.signal.aborted) setState({ failed: true }); });
    return () => controller.abort();
  }, [workspaceId, left, right]);
  return h("div", { className: "wa-image-diff" },
    !state ? translate(t, "common.working") : state.failed ? msg("binary")
      : state.separate ? h("div", null, h("p", null, msg("separate")),
          h("div", { className: "wa-image-pair" },
            h("div", null, state.w + " × " + state.h, h("img", { src: state.a, alt: msg("left") })),
            h("div", null, state.w2 + " × " + state.h2, h("img", { src: state.b, alt: msg("right") }))))
      : h("div", null,
          h("div", { className: "wa-flex" },
            h("p", { className: "wa-grow" }, msg("pixels", { n: state.count, percent: (100 * state.count / (state.w * state.h)).toFixed(2) })),
            action(msg(highlight ? "slide" : "mask"), () => setHighlight(!highlight))),
          !highlight ? h("div", null,
            h("div", { className: "wa-wipe" },
              h("img", { src: state.b, alt: msg("right") }),
              h("img", { src: state.a, alt: msg("left"), style: { clipPath: "inset(0 " + (100 - percent) + "% 0 0)" } }),
              h("div", { style: { left: percent + "%" } })),
            h("label", { className: "wa-flex" }, msg("left"),
              h("input", { type: "range", min: 0, max: 100, value: percent, "aria-label": msg("slide"),
                className: "wa-grow", onChange: event => setPercent(Number(event.target.value)) }), msg("right")))
            : h("p", { className: "wa-path" }, msg("pixelHint"))),
    h("canvas", { ref: canvas, style: { display: highlight && state?.count !== undefined ? "block" : "none" },
      "aria-label": msg("mask") }));
}

function LayoutChanges({ msg, layout }) {
  if (layout.reason) return h("p", { className: "wa-hint" }, msg(layout.reason));
  const zh = msg("layoutField") === "位置与属性";
  const properties = {
    ascii: "西文", hAnsi: "西文扩展", eastAsia: "中文", top: "上", bottom: "下", left: "左", right: "右",
    header: "页眉", footer: "页脚", gutter: "装订线", width: "宽度", ht: "行高", w: "宽", h: "高", x: "横向", y: "纵向",
    cx: "宽", cy: "高", horizontal: "水平", vertical: "垂直", wrapText: "自动换行", hidden: "隐藏",
  };
  const formats = {
    left: "左对齐", center: "居中", right: "右对齐", both: "两端对齐", barChart: "柱形或条形图（barChart）",
    lineChart: "折线图（lineChart）", pieChart: "饼图（pieChart）", scatterChart: "散点图（scatterChart）",
    col: "纵向柱形", bar: "横向条形", clustered: "簇状", standard: "标准", stacked: "堆积",
  };
  function position(path) {
    if (!zh) return path;
    const names = { document: "正文", styles: "样式表", p: "段落", r: "文字段", sectPr: "节", slide: "幻灯片",
      chart: "图表", plotArea: "绘图区", grouping: "分组", barDir: "方向", sheet: "工作表", col: "列", row: "行",
      fill: "填充", font: "字体", pt: "数据点", val: "数值", ser: "系列", sp: "形状", graphicFrame: "图框" };
    return path.split(" / ").filter((part, i, list) => !i || part !== list[i - 1]).map(part =>
      part.replace(/^([a-zA-Z]+)(\d*)$/, (full, key, n) => Object.hasOwn(names, key)
        ? names[key] + (key === "pt" && n ? String(Number(n) + 1) : n) : full)).join(" / ");
  }
  function formatValue(value, other, field) {
    if (!value) return msg("layoutMissing");
    if (["b", "i", "strike"].includes(field) && ["0", "1"].includes(value))
      return msg(value === "1" ? "enabledValue" : "disabledValue");
    if (zh && ["chart", "align"].includes(field) && Object.hasOwn(formats, value)) return formats[value];
    const parts = value.split(/  (?=[a-zA-Z]+=)/);
    const prior = other.split(/  (?=[a-zA-Z]+=)/);
    const changed = parts.filter(item => !prior.includes(item));
    return (changed.length ? changed : parts).map(item => item.replace(/^([a-zA-Z]+)=/, (key, name) => {
      if (name === "val" || name === "sz") return "";
      return zh && Object.hasOwn(properties, name) ? properties[name] + " " : key;
    })).join(" · ");
  }
  function cell(value, other, field) {
    const hex = field === "color" && /^(?:[0-9a-f]{2})?[0-9a-f]{6}$/i.test(value) ? "#" + value.slice(-6) : "";
    const text = formatValue(value, other, field);
    return h("td", null, hex ? h("span", { className: "wa-swatch", style: { backgroundColor: hex } }) : null,
      text);
  }
  return h("div", { className: "wa-layout" },
    h("strong", null, layout.count ? msg("layoutChanges", { n: layout.count }) : msg("layoutNone")),
    layout.count ? h("table", null, h("thead", null, h("tr", null,
      h("th", null, msg("layoutField")), h("th", null, msg("left")), h("th", null, msg("right")))),
      h("tbody", null, layout.changes.map((change, i) => h("tr", { key: i },
        h("td", null, h("b", null, msg("field_" + change.field) || change.field),
          h("div", { className: "wa-path", title: change.location }, position(change.location))),
        cell(change.before, change.after, change.field), cell(change.after, change.before, change.field))))) : null,
    h("p", { className: "wa-path" }, msg("layoutTip")),
    layout.partial ? h("p", { className: "wa-hint" }, msg("layoutPartial")) : null);
}

function PageComparison({ workspaceId, left, right, msg, t }) {
  const [image, setImage] = useState(null);
  const [busy, setBusy] = useState(false);
  const [mask, setMask] = useState(false);
  const [error, setError] = useState("");
  const active = useRef(null);
  useEffect(() => () => active.current?.abort(), []);
  async function show(visualPage) {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setBusy(true);
    setError("");
    try {
      const { diff } = await apiArchive("compare", { workspaceId, left, right, visualPage }, controller.signal);
      if (controller.signal.aborted) return;
      if (!diff.visual || diff.visual.reason) setError(msg(diff.visual?.reason || "visual_failed"));
      else setImage(diff.visual);
    } catch {
      if (!controller.signal.aborted) setError(msg("visual_failed"));
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  }
  const img = (src, label) => h("img", { src, alt: msg(label), style: { maxWidth: "100%", height: "auto" } });
  return h("div", { className: "wa-visual" },
    !image ? h("div", { className: "wa-flex" }, action(msg("renderPages"), () => show(0), busy),
      h("span", { className: "wa-path" }, msg("renderTrust"))) : null,
    busy ? h("p", { role: "status" }, translate(t, "common.working")) : null,
    error ? h("p", { role: "alert" }, error) : null,
    image ? h("div", null,
      h("div", { className: "wa-flex" }, h("strong", null, msg("visualCount", image)),
        action(msg("prev"), () => show(image.page - 2), busy || image.page <= 1),
        action(msg("next"), () => show(image.page), busy || image.page >= image.total),
        action(msg(mask ? "renderPages" : "mask"), () => setMask(!mask), busy)),
      h("p", null, msg("pixels", { n: image.changed, percent: (100 * image.changed / image.width / image.height).toFixed(2) })),
      mask ? h("div", null, h("p", { className: "wa-path" }, msg("pixelTip")), img(image.mask, "mask"))
        : h("div", { className: "wa-image-pair" }, img(image.before, "left"), img(image.after, "right"))) : null);
}

function CompareDialog({ t, workspaceId, versions, close }) {
  const available = useMemo(() => (versions || []).filter(item => item.exists), [versions]);
  const [left, setLeft] = useState(() => available[1]?.id || "");
  const [right, setRight] = useState(() => available[0]?.id || "");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const msg = (key, vars) => translate(t, "work." + key, vars);
  const ready = available.length >= 2 && left && right && left !== right;
  useEffect(() => {
    if (!ready) return undefined;
    const controller = new AbortController();
    setError("");
    setData(null);
    apiArchive("compare", { workspaceId, left, right }, controller.signal).then(payload => {
      if (!controller.signal.aborted) setData(payload.diff);
    }).catch(err => { if (!controller.signal.aborted) setError(errorText(t, err)); });
    return () => controller.abort();
  }, [workspaceId, left, right, ready]);
  function picker(label, value, change, other) {
    const record = available.find(v => v.id === value);
    return h("div", { className: "wa-grow" },
      h("label", null, msg(label), h("select", { className: "wa-input", value, "aria-label": msg(label),
        onChange: e => change(e.target.value) },
        available.map(v => h("option", { key: v.id, value: v.id, disabled: v.id === other },
          "v" + v.version + " · " + v.fileName)))),
      record ? h("div", { className: "wa-path" }, formatBytes(record.size) + " · " + formatDateTime(record.createdAt)) : null,
      record ? h("div", { className: "wa-path wa-mono" }, "SHA-256 " + record.sha256) : null);
  }
  const leftRecord = available.find(v => v.id === left);
  const rightRecord = available.find(v => v.id === right);
  const pairNames = [leftRecord?.fileName || "", rightRecord?.fileName || ""];
  return h(ArchiveDialog, { t, title: msg("compare"), close },
    !ready ? h("p", { role: "alert" }, translate(t, "error.invalid_pair")) : h("div", null,
      h("div", { className: "wa-compare-pickers" }, picker("left", left, setLeft, right), picker("right", right, setRight, left)),
      error ? h("p", { role: "alert" }, error) : !data ? translate(t, "common.working") :
      h("div", { className: "wa-diff" },
        h("strong", null, msg(data.same ? "same" : "different") + " · " + msg("sizeDelta") + " " + (data.sizeDelta > 0 ? "+" : "") + data.sizeDelta + " B"),
        data.layout ? h(PageComparison, { key: left + right, workspaceId, left, right, msg, t }) : null,
        data.layout ? h(LayoutChanges, { msg, layout: data.layout }) : null,
        data.ocr ? h("p", { className: "wa-hint" }, msg("ocr")) : null,
        data.pdfWarning ? h("p", { className: "wa-hint" }, msg(data.pdfWarning)) : null,
        data.kind === "binary"
          ? pairNames.every(name => /\.(png|jpe?g|webp|bmp)$/i.test(name))
            ? h(ImageComparison, { key: left + right, t, workspaceId, left, right })
            : h("p", null, msg("binary"))
          : h("div", null, h("p", null, msg("lines", data)),
            pairNames.some(name => /\.(docx|xlsx|pptx|pdf)$/i.test(name))
              ? h("p", { className: "wa-path" }, msg("office")) : null,
            data.simplified || data.truncated ? h("p", { className: "wa-hint" }, msg("partial")) : null,
            h(DiffLines, { data })))));
}
