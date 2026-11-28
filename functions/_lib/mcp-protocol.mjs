// Две эпохи протокола MCP на одном адресе /mcp (решение Тёмы 28.11.2026: «сразу на последнюю версию» — как сервер обеих эпох).
// Новая эпоха (2026-07-28): у каждого запроса в params._meta версия и возможности клиента, рукопожатия initialize нет, сервер
// обязан отвечать на server/discover, у результатов resultType и подсказки кэша, заголовки MCP-Protocol-Version / Mcp-Method /
// Mcp-Name сверяются с телом. Старая эпоха (2025-11-25 и раньше): initialize, ответы как прежде. Эпоху задаёт сам запрос: есть
// _meta.io.modelcontextprotocol/protocolVersion — новая, нет — старая (спецификация 2026-07-28, «Versioning and Compatibility»).
// Сессий, GET-потока и SSE нет ни в одной эпохе. Подробно — docs/MCP.md («Транспорт»).

export const MODERN = ["2026-07-28"];
export const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SUPPORTED = [...MODERN, ...LEGACY];
export const SERVER = { name: "daetotyoma", title: "Да это Тёма: аналитика сайта и соцсетей", version: "1.1.0" };
/** Коды ошибок спецификации 2026-07-28 (диапазон -32020…-32099 закреплён за MCP). */
export const CODES = { HEADER_MISMATCH: -32020, UNSUPPORTED_VERSION: -32022, INVALID_PARAMS: -32602, METHOD_NOT_FOUND: -32601, INVALID_REQUEST: -32600 };

const KEY = "io.modelcontextprotocol/";
const NAMED = { "tools/call": "name", "prompts/get": "name", "resources/read": "uri" }; // какие методы зеркалят params.name / params.uri в Mcp-Name

export const rpcError = (id, code, message, data) => ({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data }) } });
const fail = (status, id, code, message, data) => ({ error: { status, body: rpcError(id ?? null, code, message, data) } });
const unsupported = (id, requested) => fail(400, id, CODES.UNSUPPORTED_VERSION, `Версия протокола ${requested} не поддерживается: ${SUPPORTED.join(", ")}`, { supported: SUPPORTED, requested: String(requested) });

const versionOf = (msg) => msg?.params?._meta?.[`${KEY}protocolVersion`];
/** Значение заголовка: «=?base64?…?=» раскодируется (так клиент шлёт не-ASCII имена и адреса); битая base64 — undefined. */
export function headerValue(v) {
  if (v == null) return null;
  const m = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(v);
  if (!m) return v;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(m[1]), (c) => c.charCodeAt(0))); } catch { return undefined; }
}

/**
 * Эпоха запроса и его проверка до вызова метода. Ответ: { era: "modern", version } | { era: "legacy" } | { error: { status, body } }.
 * Новая эпоха: версия из списка, заголовки совпадают с телом, clientCapabilities на месте, тело — один запрос. Старая: заголовок
 * MCP-Protocol-Version, если есть, — известная старая версия; 2026-07-28 в заголовке без _meta — новый клиент без обязательных полей.
 */
export function classify(body, headers) {
  const hv = headers.get("mcp-protocol-version");
  if (Array.isArray(body)) {
    if (MODERN.includes(hv) || body.some((m) => versionOf(m) !== undefined)) return fail(400, null, CODES.INVALID_REQUEST, "Пакет сообщений — только в старых версиях протокола; в 2026-07-28 тело — один запрос");
    if (hv && !LEGACY.includes(hv)) return unsupported(null, hv);
    return { era: "legacy" };
  }
  const id = body?.id ?? null;
  const v = versionOf(body);
  if (v === undefined) {
    if (MODERN.includes(hv)) return fail(400, id, CODES.HEADER_MISMATCH, `Заголовок MCP-Protocol-Version: ${hv}, а в теле нет params._meta["${KEY}protocolVersion"]`);
    if (hv && !LEGACY.includes(hv)) return unsupported(id, hv);
    return { era: "legacy" };
  }
  if (!MODERN.includes(v)) return unsupported(id, v);
  if (!("id" in (body || {})) || body.id === null) return { era: "modern", version: v }; // уведомление: заголовки для него спецификация не задаёт
  if (hv == null) return fail(400, id, CODES.HEADER_MISMATCH, "Нет заголовка MCP-Protocol-Version");
  if (hv !== v) return fail(400, id, CODES.HEADER_MISMATCH, `MCP-Protocol-Version: ${hv}, а в теле ${v}`);
  const method = headers.get("mcp-method");
  if (method == null) return fail(400, id, CODES.HEADER_MISMATCH, "Нет заголовка Mcp-Method");
  if (method !== body.method) return fail(400, id, CODES.HEADER_MISMATCH, `Mcp-Method: ${method}, а в теле ${body.method}`);
  const field = NAMED[body.method];
  if (field) {
    const raw = headers.get("mcp-name");
    if (raw == null) return fail(400, id, CODES.HEADER_MISMATCH, `Нет заголовка Mcp-Name (для ${body.method} — params.${field})`);
    const name = headerValue(raw);
    if (name !== String(body.params?.[field] ?? "")) return fail(400, id, CODES.HEADER_MISMATCH, `Mcp-Name не совпадает с params.${field}`);
  }
  const caps = body.params._meta[`${KEY}clientCapabilities`];
  if (!caps || typeof caps !== "object" || Array.isArray(caps)) return fail(400, id, CODES.INVALID_PARAMS, `Нет params._meta["${KEY}clientCapabilities"] (пустой объект — «ничего необязательного»)`);
  return { era: "modern", version: v };
}

/** Подсказки кэша (CacheableResult): ответы под токеном — private; список инструментов зависит от права и паузы роли — минута. */
const TTL = { "server/discover": 60_000, "tools/list": 60_000, "resources/list": 3_600_000, "resources/templates/list": 3_600_000, "prompts/list": 3_600_000, "resources/read": 3_600_000, "skills/list": 3_600_000, "skills/get": 3_600_000 };
export const cacheHints = (method) => (method in TTL ? { ttlMs: TTL[method], cacheScope: "private" } : {});

/** Результат новой эпохи: resultType, кто ответил (serverInfo в _meta) и подсказки кэша. */
export function stamp(result, method) {
  return { ...result, resultType: "complete", _meta: { ...(result._meta || {}), [`${KEY}serverInfo`]: SERVER }, ...cacheHints(method) };
}

/** Расширения сервера: скиллы (functions/_lib/skills.mjs) без resources/directory/read — файлы скилла перечислены в его записи. */
export const EXTENSIONS = { "io.modelcontextprotocol/skills": {} };

/** server/discover: версии, возможности (списки не меняются на лету — без listChanged и subscribe), расширения и инструкция для модели. */
export const discoverResult = (instructions) => ({ supportedVersions: SUPPORTED, capabilities: { tools: {}, resources: {}, prompts: {}, extensions: EXTENSIONS }, instructions });

/** Методы, которых в 2026-07-28 нет: ответ называет, что вместо них. */
export const GONE = {
  initialize: `В протоколе ${MODERN[0]} рукопожатия initialize нет: версия идёт в _meta каждого запроса, сведения о сервере — server/discover. Версии сервера: ${SUPPORTED.join(", ")}`,
  ping: `В протоколе ${MODERN[0]} метода ping нет`,
  "logging/setLevel": `В протоколе ${MODERN[0]} уровень логов задаётся в _meta запроса; сервер логов не шлёт`,
};

/** Origin браузерного клиента: пустой (серверные клиенты), https и loopback — можно; null и прочее — 403 (спецификация: проверять Origin). */
export function badOrigin(origin) {
  if (!origin) return false;
  try {
    const u = new URL(origin);
    if (u.protocol === "https:") return false;
    if (u.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) return false;
  } catch { /* «null» и прочее — не адрес */ }
  return true;
}
