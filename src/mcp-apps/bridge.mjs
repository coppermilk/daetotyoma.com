// Мост окна MCP Apps к хосту (claude.ai, Claude Desktop и др.; расширение io.modelcontextprotocol/ui, спецификация ext-apps 2026-01-26):
// JSON-RPC 2.0 через postMessage с родительским окном. Своя реализация в пару десятков строк вместо клиента SDK (@modelcontextprotocol/
// ext-apps/app-with-deps — 540 КБ на каждое окно): нужны только рукопожатие ui/initialize, итог инструмента, тема хоста, высота окна,
// вызов инструмента для «обновить» и открытие ссылки. Окно живёт в песочнице хоста без сети: данные приходят только от хоста.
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
    // ответ на наш запрос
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

/** Тема и стиль хоста: светлая или тёмная, переменные цветов хоста — поверх своих. */
function applyContext(ctx = {}) {
  if (ctx.theme === "light" || ctx.theme === "dark") document.documentElement.dataset.theme = ctx.theme;
}

/** Высота окна для хоста: по содержимому, только когда изменилась (как в SDK: max-content, измерить, вернуть). */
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
 * Запустить окно: onResult(result) — итог инструмента (тот же CallToolResult, что видит модель), onInput(args) — аргументы вызова.
 * Обработчики ставятся до рукопожатия: итог может прийти сразу после ui/notifications/initialized.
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

/** Вызвать инструмент того же сервера (кнопка «обновить»): хост пропускает только инструменты, видимые окну. */
export const callTool = (name, args) => request("tools/call", { name, arguments: args || {} });

/** Открыть ссылку через хост (в песочнице окна свои переходы запрещены). */
export const openLink = (url) => request("ui/open-link", { url }).catch(() => {});
