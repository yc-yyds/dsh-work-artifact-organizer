// Inline SVG icons matching DSH sidebar and toolbar stroke aesthetics.

function iconProps(size, extra) {
  return {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round",
    strokeLinejoin: "round",
    "aria-hidden": true,
    focusable: false,
    ...extra,
  };
}

function WorkbenchIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 18;
  return h(
    "svg",
    iconProps(size),
    h("path", { d: "M3.5 7.5a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" }),
    h("path", { d: "M7.5 11.8h9" }),
    h("path", { d: "M7.5 15.3h5.5" }),
  );
}

function PlusIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 16;
  return h("svg", iconProps(size), h("path", { d: "M12 5v14" }), h("path", { d: "M5 12h14" }));
}

function EditIcon({ size }) {
  return h("svg", iconProps(size),
    h("path", { d: "M14 5l5 5M4 15l12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1z" }));
}

function TrashIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 16;
  return h(
    "svg",
    iconProps(size),
    h("path", { d: "M4 7h16" }),
    h("path", { d: "M9.5 7V4.8a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7" }),
    h("path", { d: "M6.3 7l.8 11.2a1.8 1.8 0 0 0 1.8 1.6h6.2a1.8 1.8 0 0 0 1.8-1.6L17.7 7" }),
    h("path", { d: "M10 11v5.5" }),
    h("path", { d: "M14 11v5.5" }),
  );
}

function CheckIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 16;
  return h("svg", iconProps(size), h("path", { d: "M5 12.5l4.2 4.2L19 7" }));
}

function DialogAlertIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 20;
  return h(
    "svg",
    iconProps(size),
    h("path", { d: "M12 4.5l8.2 14.2H3.8z" }),
    h("path", { d: "M12 9.5v4.2" }),
    h("path", { d: "M12 16.7h.01" }),
  );
}

function SearchIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 15;
  return h(
    "svg",
    iconProps(size),
    h("circle", { cx: "11", cy: "11", r: "6.5" }),
    h("path", { d: "M16 16l4.2 4.2" }),
  );
}

function RefreshIcon(props) {
  const size = props && typeof props.size === "number" ? props.size : 14;
  return h(
    "svg",
    iconProps(size),
    h("path", { d: "M20 11a8 8 0 1 0 2 5.3" }),
    h("path", { d: "M20 4v7h-7" }),
  );
}
