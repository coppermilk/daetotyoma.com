// The bridge from an MCP Apps window to the host (claude.ai, Claude Desktop etc.; extension io.modelcontextprotocol/ui, ext-apps spec 2026-01-26):
// JSON-RPC 2.0 over postMessage with the parent window. Our own couple dozen lines instead of the SDK client (@modelcontextprotocol/
// ext-apps/app-with-deps — 540 KB per window): only the ui/initialize handshake, the tool result, the host theme, the window height,
// a tool call for "refresh" and opening a link are needed. The window lives in the host's sandbox without network: data comes only from the host.
const host = window.parent;
let seq = 0;
const pending = new Map();
const handlers = {};
const send = (msg) => host.postMessage({ jsonrpc: "2.0", ...msg }, "*");
const request = (method, params) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    send({ id, method, params });
  });

window.addEventListener("message", (e) => {
  if (e.source !== host) return;
  const m = e.data;
  if (!m || m.jsonrpc !== "2.0") return;
  if (m.id != null && !m.method) {
    // an answer to our request
    const p = pending.get(m.id);
    if (p) {
      pending.delete(m.id);
      m.error ? p.reject(m.error) : p.resolve(m.result);
    }
    return;
  }
  if (m.method === "ui/resource-teardown" || m.method === "ping") {
    send({ id: m.id, result: {} });
    return;
  }
  const h = handlers[m.method];
  if (h) h(m.params || {});
  else if (m.id != null) send({ id: m.id, error: { code: -32601, message: "Method not found" } });
});

/** The host's theme and style: light or dark, the host's color variables over our own. */
function applyContext(ctx = {}) {
  if (ctx.theme === "light" || ctx.theme === "dark") document.documentElement.dataset.theme = ctx.theme;
}

/** The window height for the host: by content, only when it changed (as in the SDK: max-content, measure, restore). */
function watchSize() {
  let w = 0,
    h = 0;
  const report = () => {
    const el = document.documentElement,
      was = el.style.height;
    el.style.height = "max-content";
    const height = Math.ceil(el.getBoundingClientRect().height);
    el.style.height = was;
    const width = Math.ceil(window.innerWidth);
    if (width !== w || height !== h) {
      w = width;
      h = height;
      send({ method: "ui/notifications/size-changed", params: { width, height } });
    }
  };
  const ro = new ResizeObserver(() => requestAnimationFrame(report));
  ro.observe(document.documentElement);
  ro.observe(document.body);
  report();
}

/**
 * Start the window: onResult(result) — the tool result (the same CallToolResult the model sees), onInput(args) — the call arguments.
 * Handlers are set before the handshake: the result may come right after ui/notifications/initialized.
 */
export async function start({ name, onResult, onInput }) {
  handlers["ui/notifications/tool-result"] = onResult;
  handlers["ui/notifications/tool-input"] = (p) => onInput?.(p.arguments || {});
  handlers["ui/notifications/host-context-changed"] = applyContext;
  handlers["ui/notifications/tool-cancelled"] = () => {};
  handlers["ui/notifications/tool-input-partial"] = () => {};
  const init = await request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: `daetotyoma-${name}`, version: "1.0.0" },
    appCapabilities: { availableDisplayModes: ["inline"] },
  });
  applyContext(init?.hostContext);
  send({ method: "ui/notifications/initialized", params: {} });
  watchSize();
  return init;
}

/** Call a tool of the same server (the "refresh" button): the host lets through only tools visible to the window. */
export const callTool = (name, args) => request("tools/call", { name, arguments: args || {} });

/** Open a link through the host (the window's sandbox forbids its own navigation). */
export const openLink = (url) => request("ui/open-link", { url }).catch(() => {});
