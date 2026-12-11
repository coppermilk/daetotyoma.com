// «Команда» → «Команды» (/admin/team/commands/, этап 1 плана реорганизации 08.12.2026): у каждой команды реестра есть форма,
// собранная из её схемы входа, — без ручной вёрстки. Реестр (commands.mjs) уже даёт название, описание, право и JSON Schema входа;
// из них строятся инструмент MCP и JSON на /admin/api/, форма — третье представление той же команды (правило 11 репозитория).
// Что нарисовано продуманным экраном, помечено ui.page у команды (ссылка туда); ui.caller — команду зовут только агенты или машины;
// ui.danger — необратимое: подтверждение и причина. Тест tests/commands-ui.test.mjs держит паритет: новая команда без интерфейса
// не проходит сборку.
import { esc, page, when } from "./html.mjs";
import { pageHead, alertBox, empty, st, jsonLink, block } from "./components.mjs";
import { PAGES, SUBPAGE_NAMES, href } from "./nav.mjs";
import { commandsUsage, mcpUsage, usageBody } from "./usage.mjs";
import { COMMANDS, command, run, cached } from "./commands.mjs";
import { loadAccess, visible, whoOfRole } from "./access.mjs";
import { readCommands } from "./admin-usage.mjs";

export const LIST_HREF = "/admin/team/commands/";
const ACCESS_HREF = "/admin/team/commands/access/";
export const commandHref = (name) => `${LIST_HREF}${encodeURIComponent(name)}/`;
/** Журнал необратимых действий из «Команд»: KV ADMIN_KV, последние DANGER_KEEP записей (причина — обязательная). */
export const DANGER_KEY = "commands:danger",
  DANGER_KEEP = 50;
export const SCOPE_WORDS = { read: "чтение", write: "запись", admin: "только Тёма" };
const SCOPE_TONE = { read: "info", write: "warn", admin: "bad" };
const CALLER_WORDS = {
  agent: "Эту команду вызывают только агенты — форма не нужна.",
  machine: "Эту команду вызывают только машины (NAS, Windows, хуки рутин) — форма не нужна.",
};
const AREA_NAMES = new Set(["text", "body", "caption", "question", "note", "reason", "description", "basis", "brief"]);
// страница команды — пункт меню или страница внутри пункта (SUBPAGES): имя и адрес берём из карты разделов
const pageName = (id) => PAGES.find((p) => p.id === id)?.name || SUBPAGE_NAMES[id] || id;
const pageHref = (id) => href(id);

// ---------- форма из схемы ----------

const typesOf = (def) => (Array.isArray(def?.type) ? def.type : def?.type ? [def.type] : []);
/** Поле формы из свойства схемы: kind — enum · bool · int · num · list · json · text · area. */
function fieldOf(name, def = {}, required) {
  const types = typesOf(def);
  const base = {
    name,
    desc: def.description || "",
    def: def.default,
    min: def.minimum,
    max: def.maximum,
    required,
    title: def.title || name,
  };
  if (Array.isArray(def.enum) && def.enum.length)
    return { ...base, kind: "enum", options: def.enum, numeric: types.includes("integer") || types.includes("number") };
  if (types.length === 1 && types[0] === "boolean") return { ...base, kind: "bool" };
  if (types.length === 1 && (types[0] === "integer" || types[0] === "number"))
    return { ...base, kind: types[0] === "integer" ? "int" : "num" };
  if (types.length === 1 && types[0] === "array") {
    const it = typesOf(def.items)[0];
    if (it === "object" || it === "array") return { ...base, kind: "json" };
    return { ...base, kind: "list", items: it === "integer" || it === "number" ? "num" : "text" };
  } // массив объектов в строки не раскладывается — JSON
  if (types.length === 1 && types[0] === "object") return { ...base, kind: "json" };
  return { ...base, kind: AREA_NAMES.has(name) || (def.maxLength || 0) > 200 ? "area" : "text" };
}
/** Поля формы команды: все свойства схемы входа по порядку. null — у команды нет схемы свойств (форма не строится). */
export function fieldsOf(c) {
  const props = c?.input?.properties;
  if (!props || typeof props !== "object") return null;
  const required = new Set(c.input.required || []);
  return Object.entries(props).map(([name, def]) => fieldOf(name, def, required.has(name)));
}
/** Можно ли выполнить команду формой из схемы: у каждого поля есть вид, которым умеет рисовать эта страница. */
export const formable = (c) => {
  const f = fieldsOf(c);
  return !!f && f.every((x) => ["enum", "bool", "int", "num", "list", "json", "text", "area"].includes(x.kind));
};

/**
 * Вход команды из значений формы или запроса: entries — FormData или URLSearchParams. Возвращает { input, errors, raw, sent }:
 * пустое поле не попадает во вход (действует default команды), флажок «не отмечен» — false только если форма была отправлена
 * (скрытое поле _form), чтобы адрес ?days=30 не сбрасывал флажки; sent — пришло ли хоть что-то из полей.
 */
export function parseInput(c, entries) {
  const fields = fieldsOf(c) || [];
  const get = (n) => entries.getAll(n).map(String);
  const submitted = entries.has("_form");
  const input = {},
    errors = {},
    raw = {};
  let sent = submitted;
  for (const f of fields) {
    const vals = get(f.name);
    raw[f.name] = f.kind === "list" ? vals.join("\n") : (vals[0] ?? "");
    if (vals.length) sent = true;
    const v = String(vals[0] ?? "").trim();
    if (f.kind === "bool") {
      if (vals.length) input[f.name] = true;
      else if (submitted) input[f.name] = false;
      continue;
    }
    if (f.kind === "list") {
      const items = vals
        .join("\n")
        .split(/[\n,]/)
        .map((x) => x.trim())
        .filter(Boolean);
      if (!items.length) {
        if (f.required) errors[f.name] = "нужен хотя бы один пункт";
        continue;
      }
      if (f.items === "num") {
        const nums = items.map(Number);
        if (nums.some((n) => !Number.isFinite(n))) {
          errors[f.name] = "только числа, по одному в строке";
          continue;
        }
        input[f.name] = nums;
      } else input[f.name] = items;
      continue;
    }
    if (!v) {
      if (f.required) errors[f.name] = "обязательное поле";
      continue;
    }
    if (f.kind === "int" || f.kind === "num" || (f.kind === "enum" && f.numeric)) {
      const n = Number(v);
      if (!Number.isFinite(n) || (f.kind === "int" && !Number.isInteger(n))) {
        errors[f.name] = f.kind === "num" ? "нужно число" : "нужно целое число";
        continue;
      }
      if (f.min != null && n < f.min) {
        errors[f.name] = `не меньше ${f.min}`;
        continue;
      }
      if (f.max != null && n > f.max) {
        errors[f.name] = `не больше ${f.max}`;
        continue;
      }
      if (f.kind === "enum" && !f.options.map(Number).includes(n)) {
        errors[f.name] = "такого значения нет в списке";
        continue;
      }
      input[f.name] = n;
      continue;
    }
    if (f.kind === "enum") {
      if (!f.options.map(String).includes(v)) {
        errors[f.name] = "такого значения нет в списке";
        continue;
      }
      input[f.name] = v;
      continue;
    }
    if (f.kind === "json") {
      try {
        input[f.name] = JSON.parse(v);
      } catch {
        errors[f.name] = "не JSON: проверьте скобки и кавычки";
      }
      continue;
    }
    input[f.name] = v;
  }
  return { input, errors, raw, sent };
}

const hint = (f) =>
  [
    f.desc,
    f.kind === "list" ? "по одному в строке" : "",
    f.kind === "json" ? "JSON" : "",
    f.min != null || f.max != null ? `от ${f.min ?? "…"} до ${f.max ?? "…"}` : "",
    f.def !== undefined && f.kind !== "bool"
      ? `по умолчанию ${typeof f.def === "object" ? JSON.stringify(f.def) : f.def}`
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
function control(f, value, invalid) {
  const id = `cf-${f.name}`,
    bad = invalid ? ' aria-invalid="true"' : "",
    req = f.required ? " required" : "",
    aria = ` aria-describedby="${id}-h"`;
  if (f.kind === "bool")
    return `<label class="chk"><input type="checkbox" id="${id}" name="${esc(f.name)}" value="1"${value === "1" || (value === undefined && f.def === true) ? " checked" : ""}> ${esc(f.title)}</label>`;
  const label = `<span>${esc(f.title)}${f.required ? ' <b aria-hidden="true">*</b>' : ""}</span>`;
  let input;
  if (f.kind === "enum")
    input = `<select id="${id}" name="${esc(f.name)}"${bad}${req}${aria}>${f.required || f.def !== undefined ? "" : '<option value="">—</option>'}${f.options.map((o) => `<option value="${esc(o)}"${String(value ?? f.def ?? "") === String(o) ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
  else if (f.kind === "int" || f.kind === "num")
    input = `<input id="${id}" type="number" inputmode="${f.kind === "int" ? "numeric" : "decimal"}" step="${f.kind === "int" ? 1 : "any"}" name="${esc(f.name)}"${f.min != null ? ` min="${f.min}"` : ""}${f.max != null ? ` max="${f.max}"` : ""} value="${esc(value ?? "")}" placeholder="${esc(f.def ?? "")}"${bad}${req}${aria}>`;
  else if (f.kind === "list" || f.kind === "json" || f.kind === "area")
    input = `<textarea id="${id}" name="${esc(f.name)}" rows="${f.kind === "area" ? 4 : 3}"${f.kind === "json" ? ' spellcheck="false"' : ""}${bad}${req}${aria}>${esc(value ?? "")}</textarea>`;
  else
    input = `<input id="${id}" type="text" name="${esc(f.name)}" value="${esc(value ?? "")}" maxlength="4000"${bad}${req}${aria}>`;
  return `<label class="fld" for="${id}">${label}${input}</label>`;
}
/** Форма команды: чтение — GET (выполняется сразу, поля уточняют), запись — POST «название действия». errors — по полям. */
export function formHtml(c, { raw = {}, errors = {}, label = "" } = {}) {
  const fields = fieldsOf(c) || [],
    read = c.scope === "read";
  const rows = fields
    .map(
      (f) =>
        `<div class="cmd-f">${control(f, raw[f.name], !!errors[f.name])}${errors[f.name] ? `<p class="err" id="cf-${esc(f.name)}-e">${esc(f.title)}: ${esc(errors[f.name])}</p>` : ""}${hint(f) ? `<small class="muted" id="cf-${esc(f.name)}-h">${esc(hint(f))}</small>` : `<small id="cf-${esc(f.name)}-h"></small>`}</div>`,
    )
    .join("");
  const action = label || (read ? "Показать" : c.ui?.danger ? "Продолжить" : "Выполнить");
  return `<form method="${read ? "get" : "post"}" action="${esc(commandHref(c.name))}" class="cmd-form"><input type="hidden" name="_form" value="1">${rows || '<p class="muted">У команды нет полей: она выполняется целиком.</p>'}<p><button type="submit"${c.ui?.danger ? ' class="danger"' : ""}>${esc(action)}</button></p></form>`;
}

// ---------- результат ----------

const scalar = (v) => v == null || ["string", "number", "boolean"].includes(typeof v);
const cell = (v) => esc(v == null ? "—" : String(v).slice(0, 160));
/** Строки для таблицы: сам ответ-список или первое свойство ответа, где список однотипных объектов (две и больше записи или одна с полями). */
export function tableRows(data) {
  const lists = Array.isArray(data) ? [["", data]] : data && typeof data === "object" ? Object.entries(data) : [];
  for (const [key, v] of lists)
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x)))
      return { key, rows: v };
  return null;
}
/** Результат команды: строка summary, таблица (если ответ — список), свёрнутый JSON. */
export function resultHtml(c, r) {
  if (!r) return "";
  if (!r.ok) return alertBox("bad", `${c.title}: не получилось`, esc(r.error || "нет ответа"));
  const t = tableRows(r.data);
  let table = "";
  if (t) {
    const cols = [...new Set(t.rows.flatMap((row) => Object.keys(row).filter((k) => scalar(row[k]))))].slice(0, 8);
    if (cols.length)
      table = `<div class="card scroll wide" tabindex="0" role="region" aria-label="Таблица ответа"><table><tr>${cols.map((k) => `<th>${esc(k)}</th>`).join("")}</tr>${t.rows
        .slice(0, 50)
        .map((row) => `<tr>${cols.map((k) => `<td>${cell(row[k])}</td>`).join("")}</tr>`)
        .join(
          "",
        )}</table></div>${t.rows.length > 50 ? `<p class="muted">Показаны первые 50 из ${t.rows.length}; все — в JSON ниже.</p>` : ""}`;
  }
  const json = JSON.stringify(r.data, null, 1) ?? "null";
  return `${alertBox("ok", "Готово", esc(r.summary || "Команда выполнена"))}${table}<details class="dev"><summary>JSON ответа</summary><div><pre>${esc(json.length > 100_000 ? `${json.slice(0, 100_000)}\n… обрезано, весь ответ — в /admin/api/${c.name}` : json)}</pre></div></details>`;
}

// ---------- страницы ----------

const where = (c) =>
  c.ui?.page
    ? `<a href="${esc(pageHref(c.ui.page))}">${esc(pageName(c.ui.page))}</a>`
    : c.ui?.caller
      ? `<span class="muted">${c.ui.caller === "agent" ? "только агенты" : "только машины"}</span>`
      : '<span class="muted">форма из схемы</span>';
/** Список всех команд: поиск ?q=, права, где нарисована, вызовы за период по MCP · админка · JSON. */
/** access — Map «команда → сколько ролей может её вызвать» и total — сколько ролей всего (права — в строке команды, матрица — по
 *  кнопке: шаг 8 плана упрощения); calls — готовая разметка блока «Вызовы MCP» (бывшее «Использование»). */
export function commandsList({
  commands,
  q = "",
  usage = null,
  days = 30,
  danger = [],
  access = null,
  total = 0,
  calls: callsHtml = "",
}) {
  const needle = q.trim().toLowerCase();
  const list = commands.filter(
    (c) => !needle || `${c.name} ${c.title} ${c.description}`.toLowerCase().includes(needle),
  );
  const calls = new Map((usage?.rows || []).map((r) => [r.name, r]));
  const rows = list
    .map((c) => {
      const u = calls.get(c.name);
      const n = u ? `${u.mcp} · ${u.admin} · ${u.api}` : "—";
      return `<tr><td class="wrap"><a href="${esc(commandHref(c.name))}"><code>${esc(c.name)}</code></a><br><span class="muted">${esc(c.title)}</span></td><td>${st(SCOPE_WORDS[c.scope], SCOPE_TONE[c.scope])}${c.ui?.danger ? ` ${st("необратимое", "bad")}` : ""}${access ? `<div class="muted">${c.scope === "admin" && !access.get(c.name) ? "ролям закрыта" : `ролей: ${access.get(c.name) || 0} из ${total}`}</div>` : ""}</td><td class="m-hide">${where(c)}</td><td class="num m-hide" title="MCP · админка · JSON за ${days} дн.">${n}</td></tr>`;
    })
    .join("");
  const form = `<div class="card"><form method="get" class="row" style="grid-template-columns:1fr auto;align-items:end"><label>Фильтр: имя, название или описание команды<input name="q" value="${esc(q)}" placeholder="telegram" type="search"></label><button type="submit">Применить</button></form></div>`;
  const journal = danger.length
    ? `<details class="card"><summary>Необратимые действия отсюда (${danger.length})</summary><ul class="us-list">${danger
        .slice(0, 10)
        .map(
          (d) =>
            `<li><code>${esc(d.name)}</code> ${d.ok ? st("выполнено", "ok") : st("не вышло", "bad")} <small class="muted">${esc(when(d.at))} · причина: ${esc(d.reason)}</small></li>`,
        )
        .join("")}</ul></details>`
    : "";
  const body = `${pageHead({ title: "Команды", lead: `Все команды реестра, ${commands.length}: то же, что умеет агент через MCP, — формой. В строке — кому команда доступна; изменить права — в матрице.`, actions: `<a class="btn ghost" href="${ACCESS_HREF}">Матрица прав</a>`, dev: `Реестр — <code>functions/_lib/commands.mjs</code> (правило 11); поле <code>ui</code> команды: <code>page</code> — где нарисована, <code>caller</code> — только агенты или машины, <code>danger</code> — необратимое. Паритет держит <code>tests/commands-ui.test.mjs</code>. ${jsonLink("usage")}.` })}${form}${rows ? `<div class="card scroll wide" tabindex="0" role="region" aria-label="Список команд"><table><tr><th>Команда</th><th>Право</th><th class="m-hide">Где в админке</th><th class="m-hide">Вызовов: MCP · админка · JSON</th></tr>${rows}</table></div>` : empty("Ничего не нашли", "Попробуйте другое слово.", [LIST_HREF, "Все команды"])}${journal}`;
  return page("Команды", `${body}${callsHtml}`, { current: LIST_HREF });
}

/** Описание: первые предложения сразу (до ~240 знаков), остальное — в свёрнутом «Полное описание»: у команд оно на целый абзац. */
export function descHtml(text) {
  const t = String(text || "").trim();
  if (t.length <= 260) return `<p>${esc(t)}</p>`;
  const cut = t.lastIndexOf(". ", 240),
    at = cut > 60 ? cut + 1 : 240;
  return `<p>${esc(t.slice(0, at).trim())}${cut > 60 ? "" : "…"}</p><details><summary>Полное описание</summary><p>${esc(t)}</p></details>`;
}
/** Страница команды: описание, форма из схемы, результат. confirm — { question, raw } шаг подтверждения необратимого. */
export function commandPage({ c, raw = {}, errors = {}, result = null, confirm = null, msg = "" }) {
  const read = c.scope === "read",
    fields = fieldsOf(c);
  const meta = `${st(SCOPE_WORDS[c.scope], SCOPE_TONE[c.scope])}${c.ui?.danger ? ` ${st("необратимое", "bad")}` : ""} <code>${esc(c.name)}</code> · ${where(c)}`;
  const desc = `<div class="card"><p>${meta}</p>${descHtml(c.description || c.title)}${c.ui?.page ? `<p class="muted">У команды есть своя страница: <a href="${esc(pageHref(c.ui.page))}">${esc(pageName(c.ui.page))}</a>. Форма ниже даёт то же без неё.</p>` : ""}</div>`;
  let main;
  if (c.ui?.caller) main = `<p class="muted">${CALLER_WORDS[c.ui.caller]}</p>`;
  else if (confirm)
    main = `${alertBox("warn", confirm.question, "Это нельзя отменить. Укажите причину — она останется в журнале.")}<form method="post" action="${esc(commandHref(c.name))}" class="cmd-form"><input type="hidden" name="_form" value="1"><input type="hidden" name="confirmed" value="1">${confirm.raw.map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("")}<label class="fld" for="cf-reason"><span>Причина <b aria-hidden="true">*</b></span><input id="cf-reason" type="text" name="reason" required maxlength="300" autocomplete="off"></label><p class="act"><button type="submit" class="danger">Да, выполнить</button> <a class="btn ghost" href="${esc(commandHref(c.name))}">Отмена</a></p></form>`;
  else if (fields && formable(c)) main = formHtml(c, { raw, errors });
  else main = '<p class="muted">Схему входа этой команды форма не умеет: вызовите её через MCP или JSON.</p>';
  const body = `${pageHead({ title: c.title, back: [LIST_HREF, "Все команды"], dev: `Команда <code>${esc(c.name)}</code> реестра; ${read ? `JSON — <a href="/admin/api/${esc(c.name)}">/admin/api/${esc(c.name)}</a>` : "запись — <code>POST /admin/team/commands/" + esc(c.name) + "</code> (только со своих страниц)"}.` })}${desc}<div class="card">${main}</div>${resultHtml(c, result)}`;
  return page(c.title, body, { current: LIST_HREF, msg });
}
/** Нет такой команды. */
export const unknownCommand = (name) =>
  page(
    "Команды",
    `${pageHead({ title: "Такой команды нет", back: [LIST_HREF, "Все команды"] })}<p class="muted">В реестре нет команды «${esc(name)}».</p>`,
    { current: LIST_HREF, status: 404 },
  );

// ---------- маршруты ----------

/** GET /admin/team/commands/ и /admin/team/commands/<имя>/: список с вызовами за 30 дней или страница команды (чтение выполняется сразу). */
export async function commandsGet({ ctx, url, name }) {
  if (!name) {
    const days = 30;
    const [calls, surfaces, danger] = await Promise.all([
      ctx.callGo(`/api/mcp-calls?days=${days}`).catch(() => null),
      readCommands(ctx.env, days).catch(() => null),
      readDanger(ctx.env),
    ]);
    const mcp =
      calls?.ok && calls.data && !calls.data.error
        ? mcpUsage(
            calls.data,
            COMMANDS.map((c) => c.name),
          )
        : null;
    const usage =
      mcp || surfaces
        ? commandsUsage(
            mcp,
            surfaces,
            COMMANDS.map((c) => ({ name: c.name, scope: c.scope })),
          )
        : null;
    // кому команда доступна — та же проверка, что у сервера MCP (access.mjs, visible); штат и правки прав — короткой копией
    const [team, rules] = await Promise.all([
      cached("team", ctx, {}, { ttl: 60 }),
      loadAccess(ctx.env).catch(() => null),
    ]);
    const roles = team.ok ? (team.data.roles || []).filter((r) => r.kind !== "owner" && r.state !== "fired") : [];
    const access = team.ok ? new Map() : null;
    for (const r of roles)
      for (const c of visible(whoOfRole(r, rules))) access.set(c.name, (access.get(c.name) || 0) + 1);
    // вызовы MCP (бывшее «Использование»): свёрнутый блок под списком, период — тот же, что у счётчика в строках
    const us = url.searchParams.get("calls") === "1" ? await cached("usage", ctx, { days }, { ttl: 300 }) : null;
    const callsBlock = block(
      "calls",
      `Вызовы MCP за ${days} дн.`,
      us
        ? us.ok
          ? usageBody({ d: us.data, roles: team.ok ? team.data.roles || [] : [], part: "mcp" })
          : `<p class="msg">Вызовы не получены: ${esc(us.error)}</p>`
        : `<p><a class="btn ghost" href="${LIST_HREF}?calls=1#calls">Показать вызовы</a> <span class="muted">какие инструменты вызывали роли и какие не вызывал никто</span></p>`,
      { open: !!us },
    ).html;
    return commandsList({
      commands: COMMANDS,
      q: url.searchParams.get("q") || "",
      usage,
      days,
      danger,
      access,
      total: roles.length,
      calls: callsBlock,
    });
  }
  const c = command(name);
  if (!c) return unknownCommand(name);
  if (c.scope !== "read" || c.ui?.caller) return commandPage({ c });
  const p = parseInput(c, url.searchParams);
  if (Object.keys(p.errors).length) return commandPage({ c, raw: p.raw, errors: p.sent ? p.errors : {} });
  return commandPage({ c, raw: p.raw, result: await run(c.name, ctx, p.input) });
}

/** Записи журнала необратимых действий (новые сверху); без KV или при сбое — пусто. */
export async function readDanger(env) {
  try {
    return (await env?.ADMIN_KV?.get(DANGER_KEY, "json")) || [];
  } catch {
    return [];
  }
}
async function logDanger(env, entry) {
  try {
    if (env?.ADMIN_KV)
      await env.ADMIN_KV.put(DANGER_KEY, JSON.stringify([entry, ...(await readDanger(env))].slice(0, DANGER_KEEP)));
  } catch {
    /* журнал не мешает действию */
  }
}

/**
 * POST /admin/team/commands/<имя>: команда с формы. Необратимая (ui.danger) сперва спрашивает словами команды (confirm) и причину,
 * потом выполняется; причина идёт в журнал и — в поле note или reason команды, если оно есть и пусто.
 */
export async function commandsPost({ ctx, form, name, now = Date.now() }) {
  const c = command(name);
  if (!c) return unknownCommand(name);
  if (c.ui?.caller) return commandPage({ c, msg: CALLER_WORDS[c.ui.caller] });
  const p = parseInput(c, form || new URLSearchParams());
  if (Object.keys(p.errors).length) return commandPage({ c, raw: p.raw, errors: p.errors });
  let input = p.input;
  if (c.ui?.danger) {
    const question = c.confirm ? c.confirm(input) : `Выполнить «${c.title}»? Отменить это нельзя.`;
    if (question) {
      const reason = String(form?.get("confirmed") === "1" ? form.get("reason") || "" : "").trim();
      if (!reason) {
        const raw = [...(form?.entries() || [])]
          .filter(([k]) => !["_form", "confirmed", "reason"].includes(k))
          .map(([k, v]) => [k, String(v)]);
        return commandPage({
          c,
          raw: p.raw,
          confirm: { question, raw },
          msg: form?.get("confirmed") === "1" ? "Причина обязательна" : "",
        });
      }
      const props = c.input?.properties || {};
      for (const key of ["note", "reason"])
        if (key in props && input[key] == null) {
          input = { ...input, [key]: reason };
          break;
        }
      const result = await run(c.name, ctx, input);
      await logDanger(ctx.env, {
        at: new Date(now).toISOString(),
        name: c.name,
        reason: reason.slice(0, 300),
        ok: !!result.ok,
      });
      return commandPage({ c, raw: p.raw, result });
    }
  }
  return commandPage({ c, raw: p.raw, result: await run(c.name, ctx, input) });
}
