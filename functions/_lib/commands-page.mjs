// Team → Commands (/admin/team/commands/): every registry command has a form built from its input schema, without hand-made markup.
// The registry (commands.mjs) already gives the name, description, right and input JSON Schema; the MCP tool and the JSON at
// /admin/api/ are built from them, and the form is the third view of the same command (repository rule 11).
// What is drawn as a dedicated screen is marked ui.page on the command (a link there); ui.caller — only agents or machines call the
// command; ui.danger — irreversible: confirmation and a reason. tests/commands-ui.test.mjs keeps parity: a new command without an
// interface fails the build.
import { esc, page, when } from "./html.mjs";
import { pageHead, alertBox, empty, st, jsonLink, block } from "./components.mjs";
import { PAGES, SUBPAGE_NAMES, href } from "./nav.mjs";
import { commandsUsage, mcpUsage, usageBody } from "./usage.mjs";
import { COMMANDS, command, run, cached, fieldHint } from "./commands.mjs";
import { loadAccess, visible, whoOfRole } from "./access.mjs";
import { readCommands } from "./admin-usage.mjs";
import { t } from "../../shared/phrases/admin.mjs";

export const LIST_HREF = "/admin/team/commands/";
const ACCESS_HREF = "/admin/team/commands/access/";
export const commandHref = (name) => `${LIST_HREF}${encodeURIComponent(name)}/`;
/** Log of irreversible actions from Commands: KV ADMIN_KV, the last DANGER_KEEP records (a reason is required). */
export const DANGER_KEY = "commands:danger",
  DANGER_KEEP = 50;
// words of the page are phrases of the catalog commandsPage, read when the page is drawn (so these are getters)
export const SCOPE_WORDS = {
  get read() {
    return t("commandsPage.scope.read");
  },
  get write() {
    return t("commandsPage.scope.write");
  },
  get admin() {
    return t("commandsPage.scope.admin");
  },
  get public() {
    return t("commandsPage.scope.public");
  },
};
const SCOPE_TONE = { read: "info", write: "warn", admin: "bad", public: "info" };
const CALLER_WORDS = {
  get agent() {
    return t("commandsPage.caller.agent");
  },
  get machine() {
    return t("commandsPage.caller.machine");
  },
};
const AREA_NAMES = new Set(["text", "body", "caption", "question", "note", "reason", "description", "basis", "brief"]);
// a command's page is a menu item or a page inside an item (SUBPAGES): name and address come from the section map
const pageName = (id) => PAGES.find((p) => p.id === id)?.name || SUBPAGE_NAMES[id] || id;
const pageHref = (id) => href(id);

// ---------- form from the schema ----------

const typesOf = (def) => (Array.isArray(def?.type) ? def.type : def?.type ? [def.type] : []);
/** A form field from a schema property: kind — enum · bool · int · num · list · json · text · area. */
function fieldOf(name, def = {}, required) {
  const types = typesOf(def);
  const base = {
    name,
    // the hint of a field: the schema carries it in the default language (MCP), the form shows it in the language of the page
    desc: fieldHint(def.description || ""),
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
  } // an array of objects is not laid out as lines — JSON
  if (types.length === 1 && types[0] === "object") return { ...base, kind: "json" };
  return { ...base, kind: AREA_NAMES.has(name) || (def.maxLength || 0) > 200 ? "area" : "text" };
}
/** The command's form fields: all properties of the input schema in order. null — the command has no property schema (no form). */
export function fieldsOf(c) {
  const props = c?.input?.properties;
  if (!props || typeof props !== "object") return null;
  const required = new Set(c.input.required || []);
  return Object.entries(props).map(([name, def]) => fieldOf(name, def, required.has(name)));
}
/** Whether a command can be run by a form from its schema: every field has a kind this page can draw. */
export const formable = (c) => {
  const f = fieldsOf(c);
  return !!f && f.every((x) => ["enum", "bool", "int", "num", "list", "json", "text", "area"].includes(x.kind));
};

/**
 * Command input from form or query values: entries — FormData or URLSearchParams. Returns { input, errors, raw, sent }: an empty
 * field does not enter the input (the command's default applies), an unchecked checkbox is false only if the form was submitted
 * (hidden field _form), so the address ?days=30 does not reset checkboxes; sent — whether any field arrived at all.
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
        if (f.required) errors[f.name] = t("commandsPage.error.list");
        continue;
      }
      if (f.items === "num") {
        const nums = items.map(Number);
        if (nums.some((n) => !Number.isFinite(n))) {
          errors[f.name] = t("commandsPage.error.numbers");
          continue;
        }
        input[f.name] = nums;
      } else input[f.name] = items;
      continue;
    }
    if (!v) {
      if (f.required) errors[f.name] = t("commandsPage.error.required");
      continue;
    }
    if (f.kind === "int" || f.kind === "num" || (f.kind === "enum" && f.numeric)) {
      const n = Number(v);
      if (!Number.isFinite(n) || (f.kind === "int" && !Number.isInteger(n))) {
        errors[f.name] = f.kind === "num" ? t("commandsPage.error.number") : t("commandsPage.error.integer");
        continue;
      }
      if (f.min != null && n < f.min) {
        errors[f.name] = t("commandsPage.error.min", { min: f.min });
        continue;
      }
      if (f.max != null && n > f.max) {
        errors[f.name] = t("commandsPage.error.max", { max: f.max });
        continue;
      }
      if (f.kind === "enum" && !f.options.map(Number).includes(n)) {
        errors[f.name] = t("commandsPage.error.option");
        continue;
      }
      input[f.name] = n;
      continue;
    }
    if (f.kind === "enum") {
      if (!f.options.map(String).includes(v)) {
        errors[f.name] = t("commandsPage.error.option");
        continue;
      }
      input[f.name] = v;
      continue;
    }
    if (f.kind === "json") {
      try {
        input[f.name] = JSON.parse(v);
      } catch {
        errors[f.name] = t("commandsPage.error.json");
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
    f.kind === "list" ? t("commandsPage.hint.list") : "",
    f.kind === "json" ? "JSON" : "",
    f.min != null || f.max != null ? t("commandsPage.hint.range", { min: f.min ?? "…", max: f.max ?? "…" }) : "",
    f.def !== undefined && f.kind !== "bool"
      ? t("commandsPage.hint.default", { value: typeof f.def === "object" ? JSON.stringify(f.def) : f.def })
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
/** The command form: read — GET (runs at once, fields refine it), write — POST «action name». errors — per field. */
export function formHtml(c, { raw = {}, errors = {}, label = "" } = {}) {
  const fields = fieldsOf(c) || [],
    read = c.scope === "read";
  const rows = fields
    .map(
      (f) =>
        `<div class="cmd-f">${control(f, raw[f.name], !!errors[f.name])}${errors[f.name] ? `<p class="err" id="cf-${esc(f.name)}-e">${esc(f.title)}: ${esc(errors[f.name])}</p>` : ""}${hint(f) ? `<small class="muted" id="cf-${esc(f.name)}-h">${esc(hint(f))}</small>` : `<small id="cf-${esc(f.name)}-h"></small>`}</div>`,
    )
    .join("");
  const action =
    label ||
    (read ? t("commandsPage.form.show") : c.ui?.danger ? t("commandsPage.form.continue") : t("commandsPage.form.run"));
  return `<form method="${read ? "get" : "post"}" action="${esc(commandHref(c.name))}" class="cmd-form"><input type="hidden" name="_form" value="1">${rows || `<p class="muted">${t("commandsPage.form.noFields")}</p>`}<p><button type="submit"${c.ui?.danger ? ' class="danger"' : ""}>${esc(action)}</button></p></form>`;
}

// ---------- result ----------

const scalar = (v) => v == null || ["string", "number", "boolean"].includes(typeof v);
const cell = (v) => esc(v == null ? "—" : String(v).slice(0, 160));
/** Rows for a table: the answer itself if it is a list, or the first answer property holding a list of same-shaped objects (two or more records, or one with fields). */
export function tableRows(data) {
  const lists = Array.isArray(data) ? [["", data]] : data && typeof data === "object" ? Object.entries(data) : [];
  for (const [key, v] of lists)
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x)))
      return { key, rows: v };
  return null;
}
/** A command result: the summary line, a table (if the answer is a list), collapsed JSON. */
export function resultHtml(c, r) {
  if (!r) return "";
  if (!r.ok)
    return alertBox(
      "bad",
      t("commandsPage.result.failed", { title: c.title }),
      esc(r.error || t("commandsPage.result.noAnswer")),
    );
  const found = tableRows(r.data);
  let table = "";
  if (found) {
    const cols = [...new Set(found.rows.flatMap((row) => Object.keys(row).filter((k) => scalar(row[k]))))].slice(0, 8);
    if (cols.length)
      table = `<div class="card scroll wide" tabindex="0" role="region" aria-label="${t("commandsPage.result.table")}"><table><tr>${cols.map((k) => `<th>${esc(k)}</th>`).join("")}</tr>${found.rows
        .slice(0, 50)
        .map((row) => `<tr>${cols.map((k) => `<td>${cell(row[k])}</td>`).join("")}</tr>`)
        .join(
          "",
        )}</table></div>${found.rows.length > 50 ? `<p class="muted">${t("commandsPage.result.first", { total: found.rows.length })}</p>` : ""}`;
  }
  const json = JSON.stringify(r.data, null, 1) ?? "null";
  return `${alertBox("ok", t("commandsPage.result.done"), esc(r.summary || t("commandsPage.result.ran")))}${table}<details class="dev"><summary>${t("commandsPage.result.json")}</summary><div><pre>${esc(json.length > 100_000 ? `${json.slice(0, 100_000)}\n${t("commandsPage.result.cut", { name: c.name })}` : json)}</pre></div></details>`;
}

// ---------- pages ----------

const where = (c) =>
  c.ui?.page
    ? `<a href="${esc(pageHref(c.ui.page))}">${esc(pageName(c.ui.page))}</a>`
    : c.ui?.caller
      ? `<span class="muted">${c.ui.caller === "agent" ? t("commandsPage.where.agents") : t("commandsPage.where.machines")}</span>`
      : `<span class="muted">${t("commandsPage.where.form")}</span>`;
/** The list of all commands: search ?q=, rights, where it is drawn, calls over the period by MCP · admin · JSON. */
/** access — a Map «command → how many roles may call it» and total — how many roles in all (rights are in the command row, the
 *  matrix behind a button); calls — the ready markup of the «MCP calls» block. */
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
      return `<tr><td class="wrap"><a href="${esc(commandHref(c.name))}"><code>${esc(c.name)}</code></a><br><span class="muted">${esc(c.title)}</span></td><td>${st(SCOPE_WORDS[c.scope], SCOPE_TONE[c.scope])}${c.ui?.danger ? ` ${st(t("commandsPage.danger"), "bad")}` : ""}${access ? `<div class="muted">${c.scope === "admin" && !access.get(c.name) ? t("commandsPage.list.closed") : t("commandsPage.list.roles", { count: access.get(c.name) || 0, total })}</div>` : ""}</td><td class="m-hide">${where(c)}</td><td class="num m-hide" title="${t("commandsPage.list.callsTitle", { days })}">${n}</td></tr>`;
    })
    .join("");
  const form = `<div class="card"><form method="get" class="row" style="grid-template-columns:1fr auto;align-items:end"><label>${t("commandsPage.list.filter")}<input name="q" value="${esc(q)}" placeholder="telegram" type="search"></label><button type="submit">${t("commandsPage.list.apply")}</button></form></div>`;
  const journal = danger.length
    ? `<details class="card"><summary>${t("commandsPage.journal.title", { count: danger.length })}</summary><ul class="us-list">${danger
        .slice(0, 10)
        .map(
          (d) =>
            `<li><code>${esc(d.name)}</code> ${d.ok ? st(t("commandsPage.journal.ok"), "ok") : st(t("commandsPage.journal.failed"), "bad")} <small class="muted">${esc(when(d.at))} · ${t("commandsPage.journal.reason", { reason: esc(d.reason) })}</small></li>`,
        )
        .join("")}</ul></details>`
    : "";
  const body = `${pageHead({ title: t("commandsPage.title"), lead: t("commandsPage.list.lead", { count: commands.length }), actions: `<a class="btn ghost" href="${ACCESS_HREF}">${t("commandsPage.list.matrix")}</a>`, dev: t("commandsPage.list.devHtml", { json: jsonLink("usage") }) })}${form}${rows ? `<div class="card scroll wide" tabindex="0" role="region" aria-label="${t("commandsPage.list.table")}"><table><tr><th>${t("commandsPage.list.command")}</th><th>${t("commandsPage.list.scope")}</th><th class="m-hide">${t("commandsPage.list.where")}</th><th class="m-hide">${t("commandsPage.list.calls")}</th></tr>${rows}</table></div>` : empty(t("commandsPage.list.nothing"), t("commandsPage.list.otherWord"), [LIST_HREF, t("commandsPage.all")])}${journal}`;
  return page(t("commandsPage.title"), `${body}${callsHtml}`, { current: LIST_HREF });
}

/** Description: the first sentences at once (up to ~240 characters), the rest in a collapsed «Full description»: some commands have a whole paragraph. */
export function descHtml(text) {
  const s = String(text || "").trim();
  if (s.length <= 260) return `<p>${esc(s)}</p>`;
  const cut = s.lastIndexOf(". ", 240),
    at = cut > 60 ? cut + 1 : 240;
  return `<p>${esc(s.slice(0, at).trim())}${cut > 60 ? "" : "…"}</p><details><summary>${t("commandsPage.fullDescription")}</summary><p>${esc(s)}</p></details>`;
}
/** A command page: description, form from the schema, result. confirm — { question, raw } the confirmation step of an irreversible one. */
export function commandPage({ c, raw = {}, errors = {}, result = null, confirm = null, msg = "" }) {
  const read = c.scope === "read",
    fields = fieldsOf(c);
  const meta = `${st(SCOPE_WORDS[c.scope], SCOPE_TONE[c.scope])}${c.ui?.danger ? ` ${st(t("commandsPage.danger"), "bad")}` : ""} <code>${esc(c.name)}</code> · ${where(c)}`;
  const desc = `<div class="card"><p>${meta}</p>${descHtml(c.description || c.title)}${c.ui?.page ? `<p class="muted">${t("commandsPage.command.ownPage", { link: `<a href="${esc(pageHref(c.ui.page))}">${esc(pageName(c.ui.page))}</a>` })}</p>` : ""}</div>`;
  let main;
  if (c.ui?.caller) main = `<p class="muted">${CALLER_WORDS[c.ui.caller]}</p>`;
  else if (confirm)
    main = `${alertBox("warn", confirm.question, t("commandsPage.confirm.lead"))}<form method="post" action="${esc(commandHref(c.name))}" class="cmd-form"><input type="hidden" name="_form" value="1"><input type="hidden" name="confirmed" value="1">${confirm.raw.map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`).join("")}<label class="fld" for="cf-reason"><span>${t("commandsPage.confirm.reason")} <b aria-hidden="true">*</b></span><input id="cf-reason" type="text" name="reason" required maxlength="300" autocomplete="off"></label><p class="act"><button type="submit" class="danger">${t("commandsPage.confirm.yes")}</button> <a class="btn ghost" href="${esc(commandHref(c.name))}">${t("commandsPage.confirm.cancel")}</a></p></form>`;
  else if (fields && formable(c)) main = formHtml(c, { raw, errors });
  else main = `<p class="muted">${t("commandsPage.command.noForm")}</p>`;
  const body = `${pageHead({ title: c.title, back: [LIST_HREF, t("commandsPage.all")], dev: t("commandsPage.command.devHtml", { name: esc(c.name), how: read ? `JSON — <a href="/admin/api/${esc(c.name)}">/admin/api/${esc(c.name)}</a>` : t("commandsPage.command.writeHtml", { name: esc(c.name) }) }) })}${desc}<div class="card">${main}</div>${resultHtml(c, result)}`;
  return page(c.title, body, { current: LIST_HREF, msg });
}
/** No such command. */
export const unknownCommand = (name) =>
  page(
    t("commandsPage.title"),
    `${pageHead({ title: t("commandsPage.unknown.title"), back: [LIST_HREF, t("commandsPage.all")] })}<p class="muted">${t("commandsPage.unknown.text", { name: esc(name) })}</p>`,
    { current: LIST_HREF, status: 404 },
  );

// ---------- routes ----------

/** GET /admin/team/commands/ and /admin/team/commands/<name>/: the list with calls over 30 days or a command page (a read runs at once). */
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
    // who may use the command — the same check as the MCP server (access.mjs, visible); staff and rights edits as a short copy
    const [team, rules] = await Promise.all([
      cached("team", ctx, {}, { ttl: 60 }),
      loadAccess(ctx.env).catch(() => null),
    ]);
    const roles = team.ok ? (team.data.roles || []).filter((r) => r.kind !== "owner" && r.state !== "fired") : [];
    const access = team.ok ? new Map() : null;
    for (const r of roles)
      for (const c of visible(whoOfRole(r, rules))) access.set(c.name, (access.get(c.name) || 0) + 1);
    // MCP calls: a collapsed block under the list, the period is the same as the counter in the rows
    const us = url.searchParams.get("calls") === "1" ? await cached("usage", ctx, { days }, { ttl: 300 }) : null;
    const callsBlock = block(
      "calls",
      t("commandsPage.calls.title", { days }),
      us
        ? us.ok
          ? usageBody({ d: us.data, roles: team.ok ? team.data.roles || [] : [], part: "mcp" })
          : `<p class="msg">${t("commandsPage.calls.failed", { error: esc(us.error) })}</p>`
        : `<p><a class="btn ghost" href="${LIST_HREF}?calls=1#calls">${t("commandsPage.calls.show")}</a> <span class="muted">${t("commandsPage.calls.lead")}</span></p>`,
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

/** Records of the irreversible actions log (newest first); without KV or on failure — empty. */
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
    /* the log does not get in the way of the action */
  }
}

/**
 * POST /admin/team/commands/<name>: a command from the form. An irreversible one (ui.danger) first asks in the command's words
 * (confirm) and for a reason, then runs; the reason goes to the log and into the command's note or reason field if it exists and is empty.
 */
export async function commandsPost({ ctx, form, name, now = Date.now() }) {
  const c = command(name);
  if (!c) return unknownCommand(name);
  if (c.ui?.caller) return commandPage({ c, msg: CALLER_WORDS[c.ui.caller] });
  const p = parseInput(c, form || new URLSearchParams());
  if (Object.keys(p.errors).length) return commandPage({ c, raw: p.raw, errors: p.errors });
  let input = p.input;
  if (c.ui?.danger) {
    const question = c.confirm ? c.confirm(input) : t("commandsPage.confirm.question", { title: c.title });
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
          msg: form?.get("confirmed") === "1" ? t("commandsPage.confirm.noReason") : "",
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
