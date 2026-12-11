// Вкладка «Права» карточки роли (эпик №496, часть 3, дизайн №2367): выданные разрешения, форма «выдать», «снять» с причиной и журнал.
// Единственное место, где разрешения пишутся: страница под паролем Тёмы шлёт POST /api/grants воркера go с actor_id admin. Команды
// реестра для выдачи нет нарочно (AGENTS.md, правило 11): роль не должна уметь выдать права себе. Правила — shared/grants.mjs.
import { esc, when, call, goUrl, workerProblem, GO_NAME } from "./html.mjs";
import { st, alertBox, empty } from "./components.mjs";
import { fld, select } from "./org.mjs";
import { ACTIONS, SCOPES } from "../../shared/grants.mjs";

const SCOPE_WORDS = { own: "свои", dept: "своего отдела", all: "любые" };
const gmt = (iso) => (iso ? when(iso) : "—");

/** Выданное сейчас и журнал роли из воркера go: { grants, log } или { error }. Истёкшие остаются в списке с пометкой, пока их не сняли. */
export async function loadGrants(env, roleId) {
  const [now, log] = await Promise.all([
    call(env, `${goUrl(env)}/api/grants?role=${encodeURIComponent(roleId)}`),
    call(env, `${goUrl(env)}/api/grants?log=1&limit=300`),
  ]);
  if (!now.ok) return { error: workerProblem(now, GO_NAME) };
  return {
    grants: now.data?.grants || [],
    log: log.ok ? (log.data?.log || []).filter((l) => l.role_id === roleId) : null,
  };
}

/** Записать выдачу или снятие: только со страницы под паролем. Возвращает { ok, text }. */
export async function writeGrant(env, roleId, op, f) {
  const body = {
    op,
    actor_id: "admin",
    role_id: roleId,
    action: String(f.action ?? ""),
    reason: String(f.reason ?? ""),
  };
  if (op === "grant") {
    body.scope = String(f.scope ?? "");
    const until = String(f.expires_at ?? "").trim();
    if (until) body.expires_at = /^\d{4}-\d{2}-\d{2}$/.test(until) ? `${until}T23:59:59+01:00` : until; // дата без времени — до конца этого дня по Вене
    body.note = String(f.note ?? "");
  }
  const r = await call(env, `${goUrl(env)}/api/grants`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (r.ok) return { ok: true, text: op === "grant" ? `Выдано: ${body.action}` : `Снято: ${body.action}` };
  return { ok: false, text: r.data?.error || workerProblem(r, GO_NAME) };
}

const live = (g, now) => !g.expires_at || Date.parse(g.expires_at) > now;
const stamp = (g, now) =>
  live(g, now) ? (g.expires_at ? `до ${esc(gmt(g.expires_at))}` : "без срока") : st("истёк", "warn");

function grantRow(g, roleId, base, now) {
  const revoke = `<form method="post" action="${esc(base)}/team/${esc(roleId)}/grants/revoke" class="gr-revoke"><input type="hidden" name="action" value="${esc(g.action)}"><input name="reason" required maxlength="300" placeholder="Причина" aria-label="Причина снятия ${esc(g.action)}"><button type="submit" class="danger">Снять</button></form>`;
  return `<tr><td><b class="mono">${esc(g.action)}</b><br><span class="muted">${esc(ACTIONS[g.action]?.title || "")}</span></td><td>${esc(SCOPE_WORDS[g.scope] || g.scope)}</td><td>${stamp(g, now)}</td><td class="m-hide">${esc(g.granted_by)} · ${esc(gmt(g.granted_at))}${g.note ? `<br><span class="muted">${esc(g.note)}</span>` : ""}</td><td>${revoke}</td></tr>`;
}

function grantForm(roleId, base) {
  const actions = Object.entries(ACTIONS).map(([id, a]) => [id, `${id} — ${a.title}`]);
  return `<form method="post" action="${esc(base)}/team/${esc(roleId)}/grants/grant" class="gr-form">
${fld("Действие", select("action", actions, actions[0][0]))}
${fld("Область", select("scope", [["", "самая узкая допустимая"], ...SCOPES.map((s) => [s, SCOPE_WORDS[s]])], ""), "у поста нет автора-роли: для post_text и post_approve годится только «любые»")}
${fld("До какой даты", '<input type="date" name="expires_at">', "пусто — без срока; право перестаёт действовать само")}
${fld("Зачем <b>*</b>", '<input name="reason" required minlength="3" maxlength="300" placeholder="одной строкой — идёт в журнал">')}
${fld("Заметка к выдаче", '<input name="note" maxlength="200">')}
<button type="submit">Выдать</button></form>`;
}

/** Содержимое вкладки «Права». data — результат loadGrants (null — не загружалось). Выдача поверх прав по умолчанию; запретное и пауза сильнее. */
export function rightsTab({ r, base, data, now = Date.now() }) {
  if (!data) return "";
  if (data.error) return alertBox("bad", "Права не получены", esc(data.error));
  const list = data.grants.length
    ? `<div class="scroll"><table class="md"><thead><tr><th>Действие</th><th>Область</th><th>Срок</th><th class="m-hide">Кто и когда</th><th></th></tr></thead><tbody>${data.grants.map((g) => grantRow(g, r.id, base, now)).join("")}</tbody></table></div>`
    : empty(
        "Ничего не выдано",
        "Роль работает только с правами своего вида и правками из матрицы прав («Команды» → «Матрица прав»).",
      );
  const log =
    data.log === null
      ? alertBox(
          "warn",
          "Журнал не получен",
          "Список выданного выше верный; журнал откроется после обновления страницы.",
        )
      : data.log.length
        ? `<div class="scroll"><table class="md"><thead><tr><th>Когда</th><th>Что</th><th>Действие</th><th>Причина</th></tr></thead><tbody>${data.log.map((l) => `<tr><td>${esc(gmt(l.ts))}</td><td>${l.op === "grant" ? "выдано" : "снято"} · ${esc(SCOPE_WORDS[l.scope] || l.scope)}</td><td class="mono">${esc(l.action)}</td><td>${esc(l.reason)}</td></tr>`).join("")}</tbody></table></div>`
        : '<p class="muted">Выдач и снятий не было.</p>';
  const paused =
    r.state === "paused"
      ? alertBox("warn", "Роль на паузе", "Пока пауза, выданное не действует: пауза закрывает и разрешения.")
      : "";
  return `${paused}<section><h2>Выдано сейчас</h2>${list}<p class="muted">Всё, чего здесь нет, закрыто. Отзыв действует сразу для публикации постов; список инструментов у роли обновится в течение минуты.</p></section>
<section><h2>Выдать</h2>${grantForm(r.id, base)}<p class="muted">Нельзя выдать никому: права и ключи, найм, бриф, доступы, приёмку и всё, что есть только у Тёмы. Повторная выдача того же действия заменяет прежнюю.</p></section>
<section><h2>Журнал</h2>${log}</section>`;
}
