// Настройка окружения рутины роли: сайт — родными инструментами MCP, а не curl'ом (решение Тёмы 29.11.2026: «native mcp критически
// важен для уменьшения расхода токенов»; docs/MCP.md, «Рутины ролей»). Регистрирует сервер сайта в Claude Code на уровне пользователя
// (~/.claude.json → mcpServers.daetotyoma) и разрешает его инструменты без вопросов (~/.claude/settings.json → permissions.allow).
// Туда же — хук Stop и StopFailure счётчика токенов (scripts/usage-hook.mjs): проектный .claude/settings.json рутине не виден по той же причине.
// Проектный .mcp.json рутине не годится: её сессия стартует в /home/user, над репозиторием (опыт 28.11.2026, тред #1239), а настройки
// пользователя Claude Code читает из любой папки.
// Токена здесь нет и быть не может: Authorization: Bearer dummy — настоящий токен роли подставляет прокси окружения (сетевой секрет
// daetotyoma.com в окружении site:<id>). Права — по токену на сервере, разрешение в настройках их не расширяет.
// Запуск — строка ROUTINE_SETUP_LINE (functions/_lib/team.mjs) в скрипте настройки окружения: она скачивает выложенную на сайт сборку
// этого файла (/routine-setup.mjs, её делает scripts/routine-assets.mjs при сборке; клон репозитория рутине не нужен): одна на все роли; что именно
// настраивается, меняется здесь, без правки окружений. Повторный запуск ничего не дублирует, чужие серверы и настройки не трогает.
// node scripts/routine-setup.mjs [--home <папка>] [--print]   (--print — показать, что запишется, ничего не меняя)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SITE_URL } from "../shared/site.mjs";

/** Исходник хука токенов, вшитый в выложенную на сайт сборку (scripts/routine-assets.mjs → /routine-setup.mjs). В репозитории null:
 *  там хук лежит рядом (usage-hook.mjs). У рутины клона нет, поэтому сборка пишет хук в ~/.claude/usage-hook.mjs сама. */
const EMBEDDED_HOOK = null;

/** Имя сервера в Claude Code: инструменты роли — mcp__daetotyoma__<команда>. */
export const SERVER_NAME = "daetotyoma";
/** Правило разрешения: все инструменты этого сервера (права всё равно решает сервер по токену роли). */
export const ALLOW_RULE = `mcp__${SERVER_NAME}`;
/** Сколько Claude Code ждёт один вызов инструмента сайта, мс: вопрос на лету (ask) ждёт ответа другой роли до 540 с — с запасом. */
export const TOOL_TIMEOUT_MS = 600_000;
/** Запись сервера: HTTP, адрес MCP сайта, заглушка вместо токена — её заменяет прокси окружения; таймаут вызова — TOOL_TIMEOUT_MS. */
export const serverConfig = () => ({
  type: "http",
  url: `${SITE_URL}/mcp`,
  headers: { Authorization: "Bearer dummy" },
  timeout: TOOL_TIMEOUT_MS,
});

/** ~/.claude.json с сервером сайта; остальные ключи и серверы — как были. */
export const withServer = (cfg = {}) => ({
  ...cfg,
  mcpServers: { ...(cfg.mcpServers || {}), [SERVER_NAME]: serverConfig() },
});

/** ~/.claude/settings.json с разрешением инструментов сайта; уже есть — без изменений. */
export const withAllow = (settings = {}) => {
  const allow = Array.isArray(settings.permissions?.allow) ? settings.permissions.allow : [];
  return allow.includes(ALLOW_RULE)
    ? settings
    : { ...settings, permissions: { ...(settings.permissions || {}), allow: [...allow, ALLOW_RULE] } };
};

/**
 * Команда хука Stop: счётчики токенов сессии → сайт (scripts/usage-hook.mjs). NODE_USE_ENV_PROXY=1 обязателен: без него fetch Node
 * идёт мимо прокси окружения, тот не подставляет токен роли вместо заглушки, сайт отвечает 401, а хук молча ничего не делает.
 */
export const hookCommand = (script) => `NODE_USE_ENV_PROXY=1 node --no-warnings "${script}"`;
const isUsageHook = (h) => h && typeof h.command === "string" && h.command.includes("usage-hook.mjs");

/** События хука: Stop — ход закончен; StopFailure — ход оборвала ошибка API (Stop тогда не срабатывает; при rate_limit хук шлёт сайту сигнал). */
export const HOOK_EVENTS = ["Stop", "StopFailure"];
/** ~/.claude/settings.json с хуком на HOOK_EVENTS: прежняя запись хука токенов заменяется (путь мог смениться), чужие хуки остаются. */
export const withHook = (settings = {}, script) => {
  const command = hookCommand(script),
    hooks = { ...(settings.hooks || {}) };
  for (const event of HOOK_EVENTS) {
    const groups = Array.isArray(hooks[event]) ? hooks[event] : [];
    const kept = groups
      .map((g) => ({ ...g, hooks: (Array.isArray(g?.hooks) ? g.hooks : []).filter((h) => !isUsageHook(h)) }))
      .filter((g) => g.hooks.length);
    hooks[event] = [...kept, { hooks: [{ type: "command", command, timeout: 10 }] }];
  }
  return { ...settings, hooks };
};

// Нет файла — пустой объект; битый JSON — ошибка: чужой файл не перезаписываем вслепую.
const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return {};
    throw new Error(`${file}: ${err.message}`);
  }
};
const writeJson = (file, obj) => writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 });

/** Записывает оба файла в домашней папке home; возвращает их пути. */
export function setup({
  home = homedir(),
  hookScript = EMBEDDED_HOOK === null
    ? join(dirname(fileURLToPath(import.meta.url)), "usage-hook.mjs")
    : join(home, ".claude", "usage-hook.mjs"),
} = {}) {
  const config = join(home, ".claude.json"),
    settings = join(home, ".claude", "settings.json");
  writeJson(config, withServer(readJson(config)));
  mkdirSync(join(home, ".claude"), { recursive: true });
  if (EMBEDDED_HOOK !== null) writeFileSync(hookScript, EMBEDDED_HOOK, { mode: 0o600 });
  writeJson(settings, withHook(withAllow(readJson(settings)), hookScript));
  return { config, settings };
}

// Выложенная сборка (EMBEDDED_HOOK) запускается из stdin (curl … | node), у неё argv[1] нет: работает всегда; исходник — только как файл.
if (EMBEDDED_HOOK !== null || (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2),
    at = args.indexOf("--home");
  const home = at >= 0 && args[at + 1] ? resolve(args[at + 1]) : homedir();
  if (args.includes("--print")) {
    console.log(
      JSON.stringify(
        {
          home,
          mcpServers: { [SERVER_NAME]: serverConfig() },
          allow: ALLOW_RULE,
          stopHook: hookCommand(join(dirname(fileURLToPath(import.meta.url)), "usage-hook.mjs")),
        },
        null,
        2,
      ),
    );
  } else {
    const out = setup({ home });
    console.log(
      `MCP: сервер ${SERVER_NAME} → ${serverConfig().url} (${out.config}); разрешены ${ALLOW_RULE}, хук токенов ${HOOK_EVENTS.join(" и ")} (${out.settings})`,
    );
  }
}
