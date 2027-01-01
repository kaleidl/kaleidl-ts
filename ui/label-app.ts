/**
 * The MCP App view served at `ui://kaleidl/label-manifest.html`
 * (kaleidl/kaleidl-ts#170): a self-contained page that connects to the
 * MCP host through the official `@modelcontextprotocol/ext-apps` `App`
 * client and renders the tool result the host pushes through
 * `ontoolresult`. The shapes it renders:
 *
 * - `label_document` — the element-id → `{ assignment, reference }` map;
 * - `label_report` — `{ labels, anchors, errors }` (labels with their
 *   anchors, plus the per-element rendering errors);
 * - `explain_label` — one element's manifest record (assignment,
 *   reference, hierarchical path, sequence value, position, labeller id,
 *   anchor);
 * - `lint_document` — the `{ findings }` list.
 *
 * A tool error (`isError: true`) renders as an error panel carrying the
 * `CODE: message` text. Every value is written as a DOM text node — the
 * view never interprets tool data as HTML.
 *
 * Bundled with esbuild by scripts/build-mcp-app.mjs into the committed
 * `src/mcp-app-html.ts` string module; nothing is loaded from an
 * external origin (the resource declares a default-deny CSP), and no
 * module loader is needed (the bundle is an IIFE inlined in the page).
 */
import { App, type McpUiToolResultNotification } from "@modelcontextprotocol/ext-apps";

type ToolResult = McpUiToolResultNotification["params"];
type JsonObject = Record<string, unknown>;

const output = document.getElementById("output") as HTMLElement;
const summary = document.getElementById("summary") as HTMLElement;
const toolBadge = document.getElementById("tool-badge") as HTMLElement;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  children: Array<Node | string> = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  for (const child of children) node.append(child);
  return node;
}

function card(title: string, count: string | null, body: Node): HTMLElement {
  const head = el("div", { class: "card-head" }, [
    el("span", { class: "card-title" }, [title]),
    ...(count === null ? [] : [el("span", { class: "card-count" }, [count])]),
  ]);
  return el("section", { class: "card" }, [head, body]);
}

function setSummary(text: string, badge?: string | null): void {
  summary.textContent = text;
  if (badge !== undefined) {
    if (badge === null || badge === "") {
      toolBadge.hidden = true;
      toolBadge.textContent = "";
    } else {
      toolBadge.hidden = false;
      toolBadge.textContent = badge;
    }
  }
}

/** Concatenates the text content items of a tool result. */
function resultText(result: ToolResult): string {
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (isObject(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/** The structured payload of a tool result: `structuredContent`, or the
 * first text content item parsed as JSON when the host omitted it. */
function structuredPayload(result: ToolResult): unknown {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = resultText(result).trim();
  if (text === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

interface LabelRow {
  element: string;
  assignment: string | null;
  reference: string | null;
  hierarchical: string | null;
  anchor: string | null;
}

function labelRow(element: string, record: unknown, anchor?: string | null): LabelRow {
  const obj = isObject(record) ? record : {};
  return {
    element,
    assignment: textOf(obj.assignment),
    reference: textOf(obj.reference),
    hierarchical: textOf(obj.hierarchical),
    anchor: anchor !== undefined ? anchor : textOf(obj.anchor),
  };
}

function labelTable(rows: LabelRow[]): HTMLElement {
  const show = (key: "hierarchical" | "anchor") => rows.some((row) => row[key] !== null);
  const columns: Array<{ title: string; cell: (row: LabelRow) => Node | string; className?: string }> = [
    { title: "Element", cell: (row) => row.element, className: "mono" },
    { title: "Assignment", cell: (row) => row.assignment ?? "—", className: "num" },
    { title: "Reference", cell: (row) => row.reference ?? "—", className: "num" },
  ];
  if (show("hierarchical")) {
    columns.push({
      title: "Hierarchical path",
      cell: (row) => row.hierarchical ?? "—",
      className: "mono",
    });
  }
  if (show("anchor")) {
    columns.push({ title: "Anchor", cell: (row) => row.anchor ?? "—", className: "mono" });
  }
  const head = el("tr", {}, columns.map((column) => el("th", { scope: "col" }, [column.title])));
  const body = rows.map((row) =>
    el(
      "tr",
      {},
      columns.map((column) =>
        el("td", column.className === undefined ? {} : { class: column.className }, [column.cell(row)]),
      ),
    ),
  );
  return el("div", { class: "table-wrap" }, [el("table", {}, [el("thead", {}, [head]), el("tbody", {}, body)])]);
}

function findingsTable(findings: unknown[]): HTMLElement {
  const rows = findings.filter(isObject);
  const hasElement = rows.some((row) => "element" in row);
  const hasInstance = rows.some((row) => "instance" in row);
  const columns: Array<{ title: string; className?: string; cell: (row: JsonObject) => Node | string }> = [
    {
      title: "Severity",
      cell: (row) => {
        const severity = textOf(row.severity) ?? "error";
        return el("span", { class: `severity ${severity === "warning" ? "warning" : "error"}` }, [severity]);
      },
    },
    { title: "Code", cell: (row) => textOf(row.code) ?? "—", className: "mono" },
  ];
  if (hasElement) {
    columns.push({ title: "Element", cell: (row) => textOf(row.element) ?? "—", className: "mono" });
  }
  if (hasInstance) {
    columns.push({ title: "Instance", cell: (row) => textOf(row.instance) ?? "—", className: "mono" });
  }
  columns.push({ title: "Message", cell: (row) => textOf(row.message) ?? "—" });
  const head = el("tr", {}, columns.map((column) => el("th", { scope: "col" }, [column.title])));
  const body = rows.map((row) =>
    el(
      "tr",
      {},
      columns.map((column) =>
        el("td", column.className === undefined ? {} : { class: column.className }, [column.cell(row)]),
      ),
    ),
  );
  return el("div", { class: "table-wrap" }, [el("table", {}, [el("thead", {}, [head]), el("tbody", {}, body)])]);
}

interface RenderState {
  toolArguments: JsonObject;
  hostToolName: string | null;
}

function hostToolName(app: App): string | null {
  try {
    const context = app.getHostContext();
    const name = context?.toolInfo?.tool?.name;
    return typeof name === "string" && name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

function renderRaw(payload: unknown, fallbackText: string, state: RenderState): void {
  const body =
    payload !== undefined
      ? JSON.stringify(payload, null, 2)
      : fallbackText !== ""
        ? fallbackText
        : "The tool result carried no content.";
  setSummary("Tool result", state.hostToolName);
  output.replaceChildren(card("Result", null, el("pre", {}, [body])));
}

function renderLabels(rows: LabelRow[], state: RenderState, tool: string): void {
  if (rows.length === 0) {
    setSummary("No labelled elements", state.hostToolName ?? tool);
    output.replaceChildren(
      el("div", { class: "note" }, ["No labels — the profile produced no labels for this document."]),
    );
    return;
  }
  const count = `${rows.length} ${rows.length === 1 ? "element" : "elements"}`;
  setSummary(`${rows.length} labelled ${rows.length === 1 ? "element" : "elements"}`, state.hostToolName ?? tool);
  output.replaceChildren(card("Labels", count, labelTable(rows)));
}

function renderReport(payload: JsonObject, state: RenderState): void {
  const labels = isObject(payload.labels) ? payload.labels : {};
  const anchors = isObject(payload.anchors) ? payload.anchors : {};
  const errors = Array.isArray(payload.errors) ? payload.errors : [];
  const rows = Object.entries(labels).map(([id, record]) => {
    const anchor = textOf(anchors[id]);
    return labelRow(id, record, anchor);
  });
  const parts: HTMLElement[] = [];
  if (rows.length === 0) {
    parts.push(el("div", { class: "note" }, ["No labels — the profile produced no labels for this document."]));
  } else {
    const count = `${rows.length} ${rows.length === 1 ? "element" : "elements"}`;
    parts.push(card("Labels", count, labelTable(rows)));
  }
  if (errors.length === 0) {
    parts.push(card("Rendering errors", "0", el("p", { class: "empty" }, ["No rendering errors."])));
  } else {
    const head = el("tr", {}, ["Element", "Code", "Message"].map((title) => el("th", { scope: "col" }, [title])));
    const body = errors.filter(isObject).map((row) =>
      el("tr", {}, [
        el("td", { class: "mono" }, [textOf(row.element) ?? "—"]),
        el("td", { class: "mono" }, [textOf(row.code) ?? "—"]),
        el("td", {}, [textOf(row.message) ?? "—"]),
      ]),
    );
    const table = el("div", { class: "table-wrap" }, [
      el("table", {}, [el("thead", {}, [head]), el("tbody", {}, body)]),
    ]);
    parts.push(card("Rendering errors", `${errors.length}`, table));
  }
  const errorCount = errors.length;
  setSummary(
    `${rows.length} labelled ${rows.length === 1 ? "element" : "elements"}, ` +
      `${errorCount} rendering ${errorCount === 1 ? "error" : "errors"}`,
    state.hostToolName ?? "label_report",
  );
  output.replaceChildren(...parts);
}

function renderManifest(payload: JsonObject, state: RenderState): void {
  const elementId = textOf(state.toolArguments.element_id);
  const fields: Array<[string, string | null]> = [
    ["Assignment", textOf(payload.assignment)],
    ["Reference", textOf(payload.reference)],
    ["Hierarchical path", textOf(payload.hierarchical)],
    ["Sequence value", textOf(payload.sequence_value)],
    ["Position", textOf(payload.position)],
    ["Labeller id", textOf(payload.labeller_id)],
    ["Anchor", textOf(payload.anchor)],
  ];
  const list = el(
    "dl",
    { class: "kv" },
    fields.flatMap(([label, value]) => [
      el("dt", {}, [label]),
      el("dd", value === null ? { class: "muted" } : {}, [value ?? "—"]),
    ]),
  );
  const badge = state.hostToolName ?? "explain_label";
  setSummary(elementId === null ? "Manifest record" : `Manifest record for ${elementId}`, badge);
  output.replaceChildren(card("Manifest record", null, list));
}

function renderFindings(payload: JsonObject, state: RenderState): void {
  const findings = Array.isArray(payload.findings) ? payload.findings : [];
  const badge = state.hostToolName ?? (findings.some((row) => isObject(row) && "instance" in row) ? "lint_profile" : "lint_document");
  if (findings.length === 0) {
    setSummary("No findings", badge);
    output.replaceChildren(el("div", { class: "note" }, ["No findings — nothing to report."]));
    return;
  }
  setSummary(
    `${findings.length} ${findings.length === 1 ? "finding" : "findings"}`,
    badge,
  );
  output.replaceChildren(card("Findings", `${findings.length}`, findingsTable(findings)));
}

function renderError(result: ToolResult, state: RenderState): void {
  const text = resultText(result).trim();
  const structured = result.structuredContent;
  const body = text !== "" ? text : structured !== undefined ? JSON.stringify(structured, null, 2) : "The tool reported an error.";
  setSummary("The tool reported an error", state.hostToolName);
  output.replaceChildren(
    el("div", { class: "note notice-error", role: "alert" }, [
      el("p", { class: "notice-title" }, ["Tool error"]),
      el("pre", {}, [body]),
    ]),
  );
}

function isLabelMap(payload: JsonObject): boolean {
  const entries = Object.values(payload);
  return entries.every((value) => isObject(value) && "assignment" in value && "reference" in value);
}

function renderPayload(payload: unknown, fallbackText: string, state: RenderState): void {
  if (!isObject(payload)) {
    renderRaw(payload, fallbackText, state);
    return;
  }
  if (Array.isArray(payload.findings)) {
    renderFindings(payload, state);
    return;
  }
  if (isObject(payload.labels)) {
    renderReport(payload, state);
    return;
  }
  if (typeof payload.assignment === "string" && typeof payload.reference === "string") {
    renderManifest(payload, state);
    return;
  }
  if (isLabelMap(payload)) {
    const rows = Object.entries(payload).map(([id, record]) => labelRow(id, record));
    renderLabels(rows, state, "label_document");
    return;
  }
  renderRaw(payload, fallbackText, state);
}

const app = new App({ name: "kaleidl-label-manifest", version: "1.0.0" });

const state: RenderState = { toolArguments: {}, hostToolName: null };
let latestResult: ToolResult | null = null;

function renderResult(result: ToolResult): void {
  state.toolArguments = isObject(state.toolArguments) ? state.toolArguments : {};
  state.hostToolName = hostToolName(app);
  if (result.isError === true) {
    renderError(result, state);
    return;
  }
  renderPayload(structuredPayload(result), resultText(result), state);
}

// Register the handlers before connecting so no notification is missed
// (the host sends ui/notifications/tool-input, then tool-result).
app.ontoolinput = (params) => {
  const args = (params as { arguments?: unknown }).arguments;
  if (isObject(args)) state.toolArguments = args;
  if (latestResult !== null) renderResult(latestResult);
};

app.ontoolresult = (params) => {
  latestResult = params;
  renderResult(params);
};

output.replaceChildren(
  el("div", { class: "note" }, [
    "This view renders the labels, manifest record, report or lint findings a Kaleidl labeling tool returns.",
  ]),
);

app.connect().catch((error: unknown) => {
  if (latestResult !== null) return;
  const detail = error instanceof Error ? error.message : String(error);
  setSummary("Not connected to an MCP host", null);
  output.replaceChildren(
    el("div", { class: "note notice-warn", role: "status" }, [
      el("p", { class: "notice-title" }, ["Could not connect to the MCP host"]),
      el("pre", {}, [detail === "" ? "The App handshake failed." : detail]),
    ]),
  );
});
