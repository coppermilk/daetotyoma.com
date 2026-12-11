// Команда (решение Тёмы 23.11.2026): доска — не базар, а система управления. Здесь роли и цепочка: кто кому ставит задачи, кто
// принимает работу, кого можно поставить на паузу. Роль = запись в D1 (team_roles) со своим токеном: найм — одно действие в
// админке (создаётся роль, выдаётся токен один раз), увольнение гасит токен сразу; секреты Cloudflare для этого не трогаются
// (запасного входа по MCP_TOKENS больше нет, решение Тёмы 23.11.2026). Люди и агенты изолированы: подпись на доске ставит сервер по роли, человек
// (Тёма под паролем; старые письма роли «почта») помечен human=1, агент не может писать от имени человека или другой роли.
// Регламент словами — docs/TEAM.md (ресурс MCP team://rules).

import { estimateParts, cleanText, createNote } from "./board.mjs";
// Правила графа штата (начальник живой, не человек, без круга) — те же, что у страницы «Штат»: shared/org.mjs
import { parseRoutine, parseWakeCron, parseModel, routineFor, routinePage, mentionsOf } from "../../../shared/wake.mjs";
import {
  isFull,
  mayTuneWake,
  TUNE_DENIED,
  bossProblem,
  headProblem,
  buildTree,
  defaultBoss,
  MODES,
  PHASES,
  kindFor,
  rankRoles,
  MOVED_RE,
  isService,
  SERVICE_DENIED,
} from "../../../shared/org.mjs";
import { teamTime } from "./timesheet.mjs";
import { grantsForRole } from "./grants.mjs";
import { isAgentHirer, agentHireProblem, ownerHireTask, HIRE_RULES } from "./hiring.mjs";

export const TEAM_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS team_roles (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, reports_to TEXT,
    zone TEXT NOT NULL DEFAULT '', metric TEXT NOT NULL DEFAULT '', schedule TEXT NOT NULL DEFAULT '', token_hash TEXT,
    state TEXT NOT NULL DEFAULT 'active', paused_at TEXT, paused_by TEXT, pause_note TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  "CREATE INDEX IF NOT EXISTS team_roles_token ON team_roles (token_hash)",
  // Отделы — только данные (решения Тёмы 24.11.2026: «выноси отделы в базу», «департаменты полностью настраиваемые и конструируемые
  // с админки»): заводятся, правятся и убираются в «Штате»; списка отделов в коде нет, новая база начинается без отделов
  "CREATE TABLE IF NOT EXISTS team_depts (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, note TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)",
  // Прежние версии брифа роли (решение Тёмы 28.11.2026: «одинаковая инструкция всем ролям, дальше они специализируются по роли»):
  // каждая правка кладёт сюда то, что было до неё; на роль хранится BRIEF_HISTORY последних
  "CREATE TABLE IF NOT EXISTS team_briefs (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT NOT NULL, text TEXT NOT NULL, by TEXT, at TEXT NOT NULL)",
  "CREATE INDEX IF NOT EXISTS team_briefs_role ON team_briefs (role, id)",
];
/** Колонки, добавленные позже первой версии (ALTER в ensureSchema, повтор молча падает). last_seen_at — последний вход по токену;
 *  dept, phase, mode — схема команды по отделам (24.11.2026): отдел, фаза Ф1–Ф3, кто делает (agent | human | mixed); колонка mentor
 *  осталась в базе пустой — «чей метод» на сайте убран (24.11.2026: это дело промптов); routine — адрес запланированной задачи роли
 *  (trig_…), вписанный в карточке: важнее стартового из shared/wake.mjs, пусто — берётся стартовый. */
export const TEAM_EXTRA = [
  "last_seen_at TEXT",
  "dept TEXT",
  "phase INTEGER",
  "mode TEXT",
  "mentor TEXT",
  "routine TEXT",
  // найм из плана (26.11.2026, #661): кто нанял (id роли), когда и по какой заметке-обоснованию — по ним считаются агентские наймы
  // за 7 дней и будится нанявший через 14 дней (hiring.mjs)
  "hired_by TEXT",
  "hired_at TEXT",
  "hire_note INTEGER",
  // catchup (№151, catchup.mjs): когда роль последний раз спросила «что изменилось» и до какого времени она это прочитала
  // (сдвигается её первым действием на доске после catchup)
  "catchup_at TEXT",
  "read_until TEXT",
  // скиллы роли (решение Тёмы 28.11.2026 «точно не в коде», «руководить скиллами — команда админа и CEO»): JSON-массив имён скиллов
  // из skills/ репозитория, которые видит эта роль; кто и когда назначил последним. NULL — не назначали, [] — сняли все
  "skills TEXT",
  "skills_by TEXT",
  "skills_at TEXT",
  // бриф роли (решение Тёмы 28.11.2026): зона, метрика, расписание и особые правила роли — текстом; инструкция рутины у всех ролей одна
  // (tokenPrompt v2), своё роль получает в catchup (поле brief). Правит только Тёма; кто и когда — brief_by, brief_at
  "brief TEXT",
  "brief_by TEXT",
  "brief_at TEXT",
  // расписание и модель роли (просьба Тёмы №271, задача №339; правят по дереву — mayTuneWake): wake_cron — cron по Вене, по нему обход
  // воркера будит роль (wake.mjs → scheduleEvents); model — модель, которую выбрали в карточке, model_ok — модель, которую Тёма
  // подтвердил выставленной в рутине (API рутин модель не меняет); не совпадают — у карточки «ждёт Тёму»
  "wake_cron TEXT",
  "wake_by TEXT",
  "wake_at TEXT",
  "model TEXT",
  "model_ok TEXT",
  "model_by TEXT",
  "model_at TEXT",
  // почему модель сменили (model_reason): руководитель без причины модель не меняет, причина уходит заметкой на доску (modelNote)
  "model_reason TEXT",
];
/** Правки данных при смене схемы (migrate, schema.mjs): повторяемые, каждая — только там, где ещё нечего портить.
 *  Испытательного срока нет (решение Тёмы 24.11.2026: «удали вообще систему испытательного срока»): роли, нанятые «на испытание», —
 *  просто работают; в старых базах колонка trial_until осталась, но не читается.
 *  Скиллы ролей переехали из реестра (поле for в SKILLS, functions/_lib/commands.mjs) в карточку роли 28.11.2026: те же назначения,
 *  что были в коде, — только ролям, которым скиллы ещё не назначали (skills IS NULL); снятые («[]») не возвращаются. */
export const TEAM_FIXUPS = [
  "UPDATE team_roles SET state = 'active' WHERE state = 'trial'",
  ...[
    ["strateg", "tinkov-management"],
    ["architect", "clean-code-martin"],
    ["site-security", "mitnick-privacy"],
    ["channel-scout", "audience-hound"],
    ["audience-head", "bernays-audience-head"],
    ["lawyer", "call-saul-lawyer"],
  ].map(
    ([id, skill]) =>
      `UPDATE team_roles SET skills = '${JSON.stringify([skill])}', skills_by = 'перенос из реестра', skills_at = '2026-11-28T00:00:00.000Z' WHERE id = '${id}' AND skills IS NULL`,
  ),
];

/** Виды ролей: owner — Тёма (пароль админки); human — люди без токена (почта); ceo; lead — тимлид («директор»);
 *  worker — работник; controller — контролёр (безопасник): ceo ему не начальник; service — служебная учётка без ИИ (бот, скрипт):
 *  токен есть, но задач, очереди, будильника, памятки и брифа нет (shared/org.mjs, SERVICE_NOTE_KINDS). */
export const ROLE_KINDS = ["owner", "human", "ceo", "lead", "worker", "controller", "service"];
export const KIND_NAMES = {
  owner: "владелец",
  human: "человек",
  ceo: "ceo",
  lead: "тимлид",
  worker: "работник",
  controller: "контролёр",
  service: "сервис",
};
/** planned — роль есть в схеме, но не нанята: без токена, задач ей не ставят, начальником не бывает; нанимается действием activate. */
export const STATE_NAMES = { planned: "в плане", active: "работает", paused: "пауза", fired: "расстались" };
/** Уровни задач для Тёмы: срочно — без этого стоит работа или теряются деньги; на неделе; когда-нибудь. */
// Приоритет задачи (решение Тёмы 23.11.2026, канбан: P1 срочно · P2 на неделе · P3 обычная · P4 когда-нибудь); у любой задачи, не только Тёме
export const LEVELS = ["urgent", "week", "normal", "someday"];
export const LEVEL_NAMES = { urgent: "срочно", week: "на неделе", someday: "когда-нибудь" };

/** Системные роли пустой базы: Тёма (владелец) и почта (автор писем, пришедших до 26.11.2026: приём выключен, заметки остаются). Это не структура команды: отделы и роли
 *  заводятся в «Штате», в коде их нет (решение 24.11.2026). */
export const DEFAULT_ROLES = [
  {
    id: "admin",
    name: "админ",
    kind: "owner",
    reports_to: null,
    metric: "",
    schedule: "",
    mode: "human",
    state: "active",
  },
  {
    id: "mail",
    name: "почта",
    kind: "human",
    reports_to: "admin",
    metric: "",
    schedule: "",
    mode: "human",
    state: "active",
  },
];

const ID_RE = /^[a-z][a-z0-9_-]{1,31}$/;
/** Адреса /api/team/<…>, которые не роли: роль с таким id перекрыла бы их (handleTeam). */
const RESERVED_IDS = ["depts", "whois", "time"];
const chars = (s) => [...String(s ?? "")].length;
const line = (s, n) => {
  const t = String(s ?? "")
    .normalize("NFC")
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return chars(t) > n ? [...t].slice(0, n).join("") : t;
};
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
const bad = (error, status = 400) => ({ status, body: { error } });

/** Токен роли: 32 случайных байта в base64url с префиксом dt_ — видно, что это токен команды; хранится только SHA-256. */
export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return `dt_${btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")}`;
}
export async function tokenHash(token) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(token))));
  return Array.from(bytes, (x) => x.toString(16).padStart(2, "0")).join("");
}

const shape = (r) =>
  r && {
    id: r.id,
    name: r.name,
    kind: r.kind,
    reports_to: r.reports_to ?? null,
    dept: r.dept ?? null,
    phase: r.phase ?? null,
    mode: r.mode || (r.kind === "human" || r.kind === "owner" ? "human" : "agent"),
    has_token: !!r.token_hash,
    state: r.state,
    paused_at: r.paused_at ?? null,
    paused_by: r.paused_by ?? null,
    pause_note: r.pause_note ?? null,
    last_seen_at: r.last_seen_at ?? null,
    read_until: r.read_until ?? null,
    routine: r.routine ?? null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    hired_by: r.hired_by ?? null,
    hired_at: r.hired_at ?? null,
    hire_note: r.hire_note ?? null,
    skills: skillsOf(r.skills),
    skills_by: r.skills_by ?? null,
    skills_at: r.skills_at ?? null,
    has_brief: !!r.brief,
    brief_by: r.brief_by ?? null,
    brief_at: r.brief_at ?? null,
    wake_cron: r.wake_cron ?? null,
    wake_by: r.wake_by ?? null,
    wake_at: r.wake_at ?? null,
    model: r.model ?? null,
    model_ok: r.model_ok ?? null,
    model_by: r.model_by ?? null,
    model_at: r.model_at ?? null,
    model_reason: r.model_reason ?? null,
    model_waits: !!r.model && r.model !== (r.model_ok ?? null),
  };

// ---------- бриф роли ----------

/** Предел брифа: самый длинный перенесённый из инструкции рутины — около 4 300 знаков; бриф читается в начале каждого запуска. */
export const BRIEF_MAX = 12000;
/** Сколько прежних версий брифа хранится на роль. */
export const BRIEF_HISTORY = 20;
/** Бриф роли: { text, by, at } или null (не задан). */
export async function getBrief(env, id) {
  const r = await env.DB.prepare("SELECT brief, brief_by, brief_at FROM team_roles WHERE id = ?").bind(id).first();
  return r?.brief ? { text: r.brief, by: r.brief_by ?? null, at: r.brief_at ?? null } : null;
}
/** Прежние версии брифа, новые сверху: { id, text, by, at, chars }. */
export async function briefHistory(env, id, limit = 10) {
  const rows = (
    await env.DB.prepare("SELECT id, text, by, at FROM team_briefs WHERE role = ? ORDER BY id DESC LIMIT ?")
      .bind(id, Math.min(Math.max(Number(limit) || 10, 1), BRIEF_HISTORY))
      .all()
  ).results;
  return rows.map((r) => ({ ...r, chars: chars(r.text) }));
}
/** Кто правит бриф: Тёма и ceo (решение Тёмы 06.12.2026 — права ceo как у Тёмы; свой бриф ceo не правит); не владельцу и не людям. */
export const mayEditBrief = (actor, target) =>
  isFull(actor) &&
  (actor.kind === "owner" || actor.id !== target?.id) &&
  !!target &&
  target.state !== "fired" &&
  target.kind !== "owner" &&
  target.kind !== "human" &&
  !isService(target);
/** Записать бриф роли целиком; прежний — в историю (последние BRIEF_HISTORY). Пустой текст снимает бриф. Права — mayEditBrief у вызывающего. */
export async function setBrief(env, id, input, actor) {
  const text = cleanText(input);
  if (chars(text) > BRIEF_MAX) return bad(`Бриф не длиннее ${BRIEF_MAX} знаков (сейчас ${chars(text)})`);
  const cur = await getBrief(env, id);
  const raw = (await env.DB.prepare("SELECT brief FROM team_roles WHERE id = ?").bind(id).first())?.brief ?? null;
  // тот же текст — без новой версии; снять ещё не заданный бриф — записать пустую строку (NULL — «не задавали»)
  if (raw === text) return { status: 200, body: { role: await getRole(env, id), brief: cur, unchanged: true } };
  const at = iso();
  if (cur) {
    await env.DB.prepare("INSERT INTO team_briefs (role, text, by, at) VALUES (?, ?, ?, ?)")
      .bind(id, cur.text, cur.by, cur.at || at)
      .run();
    await env.DB.prepare(
      "DELETE FROM team_briefs WHERE role = ?1 AND id NOT IN (SELECT id FROM team_briefs WHERE role = ?1 ORDER BY id DESC LIMIT ?2)",
    )
      .bind(id, BRIEF_HISTORY)
      .run();
  }
  await env.DB.prepare("UPDATE team_roles SET brief = ?, brief_by = ?, brief_at = ?, updated_at = ? WHERE id = ?")
    .bind(text, actor?.name || null, at, at, id)
    .run(); // снятый бриф — пустая строка, не NULL: «сняли» отличается от «не задавали»
  return { status: 200, body: { role: await getRole(env, id), brief: await getBrief(env, id) } };
}

// ---------- скиллы роли ----------

/** Имя скилла по Agent Skills: строчная латиница, цифры, дефис (как папка в skills/). Какие имена существуют, знает реестр Pages. */
export const SKILL_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
/** Больше доктрин одной роли не нужно: каждая — тысячи слов в начале запуска. */
export const SKILLS_MAX = 8;
/** Колонка skills → массив имён; битое значение — как «не назначали». */
export function skillsOf(raw) {
  if (raw == null || raw === "") return [];
  try {
    const a = JSON.parse(raw);
    return Array.isArray(a) ? a.filter((s) => typeof s === "string" && SKILL_NAME_RE.test(s)) : [];
  } catch {
    return [];
  }
}
/** Кто назначает скиллы: Тёма — любой роли; ceo — руководителям и работникам. Себе ceo не назначает (его доктрину выбирает Тёма),
 *  независимой проверке тоже (её не направляют ни ceo, ни руководители); людям и владельцу скиллы не нужны. */
export function mayAssignSkills(actor, target) {
  if (
    !actor ||
    !target ||
    target.state === "fired" ||
    target.kind === "owner" ||
    target.kind === "human" ||
    isService(target)
  )
    return false;
  if (actor.kind === "owner") return true;
  return isFull(actor) && actor.id !== target.id;
}
/** Назначить роли её скиллы целиком (что не названо — снимается). Права проверяет вызывающий (mayAssignSkills). */
export async function setSkills(env, id, input, actor) {
  const list = Array.isArray(input) ? input : String(input ?? "").split(",");
  const names = [...new Set(list.map((s) => String(s).trim().toLowerCase()).filter(Boolean))];
  const badName = names.find((s) => !SKILL_NAME_RE.test(s));
  if (badName) return bad(`Имя скилла «${line(badName, 64)}»: строчная латиница, цифры и дефис, как папка в skills/`);
  if (names.length > SKILLS_MAX) return bad(`Скиллов у роли — не больше ${SKILLS_MAX}`);
  const at = iso();
  await env.DB.prepare("UPDATE team_roles SET skills = ?, skills_by = ?, skills_at = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(names), actor?.name || null, at, at, id)
    .run();
  return { status: 200, body: { role: await getRole(env, id) } };
}

// ---------- расписание и модель роли ----------

/** Задача Тёме на смену модели в рутине: одна на роль и модель (ref), ставит её тот, кто сменил. */
export const modelRef = (id, model) => `model:${id}:${model}`;
function ownerModelTask(env, actor, role, model) {
  const trig = routineFor(role).trig;
  const where = trig
    ? `${routinePage(trig)} → Edit → модель «${model}» → Save`
    : `рутина роли ${role.id} в claude.ai/code/routines → Edit → модель «${model}» → Save`;
  return createNote(
    env,
    {
      board: "admin",
      kind: "task",
      assignee: "admin",
      level: "week",
      actor_id: actor.id,
      estimate: "2 мин",
      ref: modelRef(role.id, model),
      text: `Модель роли ${role.name} (${role.id}) → «${model}» (выбрал ${actor.name} в карточке роли). API рутин модель не меняет, нужен щелчок: ${where}. Потом в «Штате» → карточка ${role.id} → «Модель выставлена».`,
      expect: `В рутине ${role.id} выбрана модель «${model}»; у карточки роли нет пометки «ждёт Тёму»`,
    },
    { ip: "", ua: "", country: null, voter: `agent:${actor.name}` },
  );
}

/** Причина смены модели: ceo и руководитель обязаны её назвать (от MODEL_REASON_MIN знаков), Тёма — по желанию. */
export const MODEL_REASON_MIN = 10,
  MODEL_REASON_MAX = 500;
/** Смена модели — заметкой на доску команды от того, кто менял: «было → стало, причина». */
function modelNote(env, actor, role, was, now, reason) {
  return createNote(
    env,
    {
      board: "admin",
      kind: "note",
      actor_id: actor.id,
      text: `Модель роли ${role.name} (${role.id}): ${was || "default"} → ${now || "default"}. Причина: ${reason || "не указана"}`,
    },
    { ip: "", ua: "", country: null, voter: `agent:${actor.name}` },
  );
}

/** Расписание и модель роли: { cron, model, model_ok, reason }. cron и model — по дереву (mayTuneWake); model_ok — отметка Тёмы «выставил
 *  в рутине» (снимает «ждёт Тёму»). Не переданное поле не трогается, пустая строка — снять. */
export async function setWake(env, id, input, actor, roles) {
  const target = (roles || []).find((r) => r.id === id) || (await getRole(env, id));
  if (!target) return bad("Нет такой роли", 404);
  const tune = input?.cron !== undefined || input?.model !== undefined;
  if (tune && !mayTuneWake(actor, target)) return { status: 403, body: { error: TUNE_DENIED } };
  if (input?.model_ok && !isFull(actor))
    return { status: 403, body: { error: "«Модель выставлена» отмечает Тёма: щелчок в рутине делает он" } };
  const sets = [],
    args = [],
    at = iso();
  if (input?.cron !== undefined) {
    const c = parseWakeCron(input.cron);
    if (c.error) return bad(c.error);
    if (c.cron !== (target.wake_cron ?? null)) {
      sets.push("wake_cron = ?", "wake_by = ?", "wake_at = ?");
      args.push(c.cron, actor.name, at);
    }
  }
  let model = target.model ?? null,
    changed = null;
  if (input?.model !== undefined) {
    const m = parseModel(input.model);
    if (m.error) return bad(m.error);
    if (m.model !== model) {
      const reason = line(input.reason, MODEL_REASON_MAX);
      if (actor.kind !== "owner" && chars(reason) < MODEL_REASON_MIN)
        return bad(
          `reason — почему меняете модель, от ${MODEL_REASON_MIN} знаков (число или наблюдение): причина уходит на доску`,
        );
      sets.push("model = ?", "model_by = ?", "model_at = ?", "model_reason = ?");
      args.push(m.model, actor.name, at, reason || null);
      changed = { was: model, now: m.model, reason };
    }
    model = m.model;
    // applied — роль-агент Actions (признак ставит Pages по .github/agents.json): раннер читает модель из карточки сам, щелчка в рутине
    // нет, поэтому модель сразу считается выставленной и задача Тёме не нужна
    if (input.applied === true && (m.model ?? null) !== (target.model_ok ?? null)) {
      sets.push("model_ok = ?");
      args.push(m.model);
    }
  }
  if (input?.model_ok) {
    if (!model) return bad("Модель в карточке не выбрана — отмечать нечего");
    sets.push("model_ok = ?");
    args.push(model);
  }
  if (!sets.length) return { status: 200, body: { role: await getRole(env, id) } }; // то же значение второй раз — не ошибка
  sets.push("updated_at = ?");
  args.push(at);
  await env.DB.prepare(`UPDATE team_roles SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  const out = { role: await getRole(env, id) };
  if (changed) {
    const n = await modelNote(env, actor, target, changed.was, changed.now, changed.reason);
    if (n.status >= 200 && n.status < 300) out.model_note = { id: n.body.note.id };
    else out.model_note_error = n.body?.error || `ответ ${n.status}`;
  }
  // Тёме — задача на щелчок, если модель сменил не он сам и она ещё не выставлена; повтор той же модели — тот же ref, без дубля
  if (changed?.now && input?.applied !== true && !isFull(actor) && changed.now !== (target.model_ok ?? null)) {
    const t = await ownerModelTask(env, actor, target, changed.now);
    if (t.status >= 200 && t.status < 300)
      out.owner_task = { id: t.body.note.id, task_no: t.body.note.task_no ?? null };
    else out.owner_task_error = t.body?.error || `ответ ${t.status}`;
  }
  return { status: 200, body: out };
}

// ---------- отделы ----------

const deptShape = (d) => d && { id: d.id, name: d.name, note: d.note || "", sort: d.sort || 0 };
export async function listDepts(env) {
  return (await env.DB.prepare("SELECT * FROM team_depts ORDER BY sort, created_at").all()).results.map(deptShape);
}
export const getDept = async (env, id) =>
  id ? deptShape(await env.DB.prepare("SELECT * FROM team_depts WHERE id = ?").bind(String(id)).first()) : null;
/** Отдел: завести (id латиницей, название), поправить (название, пояснение, порядок), убрать (только пустой: без живых ролей). */
export async function saveDept(env, input, { existing = null } = {}) {
  const id = existing ? existing.id : line(input?.id, 32).toLowerCase();
  if (!existing && !ID_RE.test(id)) return bad("id отдела: латиница, цифры, дефис, от 2 до 32 знаков, например sales");
  if (!existing && (await getDept(env, id))) return bad(`Отдел ${id} уже есть`, 409);
  const name = input?.name != null ? line(input.name, 40) : undefined;
  if (name !== undefined && chars(name) < 2) return bad("Название отдела — от 2 символов");
  // сравнение названий — в JS: lower() в SQLite не знает кириллицу
  if (name !== undefined) {
    const other = (await listDepts(env)).find((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase());
    if (other) return bad(`Отдел «${name}» уже есть`, 409);
  }
  const note = input?.note != null ? line(input.note, 120) : undefined;
  const sort = input?.sort != null && input.sort !== "" ? Math.round(Number(input.sort)) : undefined;
  if (sort !== undefined && Number.isNaN(sort)) return bad("sort — число (порядок отделов)");
  const at = iso();
  if (!existing) {
    if (!name) return bad("Название отдела — от 2 символов");
    const last = await env.DB.prepare("SELECT MAX(sort) AS m FROM team_depts").first();
    await env.DB.prepare(
      "INSERT INTO team_depts (id, name, note, sort, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
    )
      .bind(id, name, note || "", sort ?? (last?.m || 0) + 10, at)
      .run();
    return { status: 201, body: { dept: await getDept(env, id) } };
  }
  const sets = [],
    args = [];
  if (name !== undefined) {
    sets.push("name = ?");
    args.push(name);
  }
  if (note !== undefined) {
    sets.push("note = ?");
    args.push(note);
  }
  if (sort !== undefined) {
    sets.push("sort = ?");
    args.push(sort);
  }
  if (!sets.length) return bad("Нечего менять");
  sets.push("updated_at = ?");
  args.push(at);
  await env.DB.prepare(`UPDATE team_depts SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  return { status: 200, body: { dept: await getDept(env, id) } };
}
export async function removeDept(env, id) {
  const d = await getDept(env, id);
  if (!d) return bad("Нет такого отдела", 404);
  const used = await env.DB.prepare("SELECT COUNT(*) AS n FROM team_roles WHERE dept = ? AND state != 'fired'")
    .bind(id)
    .first();
  if ((used?.n || 0) > 0)
    return bad(
      `В отделе «${d.name}» ещё ${used.n} ${used.n === 1 ? "роль" : "ролей"}: сначала переведите их в другой отдел`,
      409,
    );
  await env.DB.batch([
    env.DB.prepare("UPDATE team_roles SET dept = NULL WHERE dept = ?").bind(id),
    env.DB.prepare("DELETE FROM team_depts WHERE id = ?").bind(id),
  ]);
  return { status: 200, body: { removed: id } };
}

/** Сеять начальный состав, если таблица пуста. Повтор безвреден. */
export async function seedTeam(env) {
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM team_roles").first();
  if ((n?.n || 0) > 0) return false;
  const at = iso();
  await env.DB.batch(DEFAULT_ROLES.map((r) => insertRole(env, r, at)));
  return true;
}
const insertRole = (env, r, at) =>
  env.DB.prepare(
    "INSERT OR IGNORE INTO team_roles (id, name, kind, reports_to, zone, metric, schedule, state, created_at, updated_at, dept, phase, mode) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9, ?10, ?11, ?12)",
  ).bind(
    r.id,
    r.name,
    r.kind,
    r.reports_to ?? null,
    r.zone || "",
    r.metric || "",
    r.schedule || "",
    r.state || "active",
    at,
    r.dept ?? null,
    r.phase ?? null,
    r.mode || (r.kind === "human" ? "human" : "agent"),
  );

export async function listRoles(env) {
  return (
    await env.DB.prepare(
      "SELECT * FROM team_roles ORDER BY CASE kind WHEN 'owner' THEN 0 WHEN 'ceo' THEN 1 WHEN 'lead' THEN 2 WHEN 'worker' THEN 3 WHEN 'controller' THEN 4 WHEN 'service' THEN 5 ELSE 6 END, COALESCE(phase, 9), created_at",
    ).all()
  ).results.map(shape);
}
export async function getRole(env, id) {
  if (!id) return null;
  const r = await env.DB.prepare("SELECT * FROM team_roles WHERE id = ?").bind(String(id)).first();
  const role = shape(r);
  if (role?.dept) role.dept_name = (await getDept(env, role.dept))?.name || role.dept; // название отдела — для промпта и карточки
  return role;
}
/** Роль по имени-подписи (проверка, что подпись не занята). Без учёта регистра. Для входа не служит: вход только по токену. */
export async function roleByName(env, name) {
  if (!name) return null;
  const want = line(name, 60).toLowerCase(); // lower() в SQLite не знает кириллицу — сравниваем в JS
  const r = (await env.DB.prepare("SELECT * FROM team_roles").all()).results.find(
    (x) => String(x.name).toLowerCase() === want,
  );
  return shape(r || null);
}
/** Кто это по токену: роль или null; уволенная роль — null (токен погашен). Удачный вход отмечается в last_seen_at (не чаще раза в
 *  минуту: Pages и так кэширует роль на минуту) — в «Штате» видно, что роль действительно ходит по своему токену. */
export async function whois(env, token) {
  if (!token) return null;
  const r = await env.DB.prepare("SELECT * FROM team_roles WHERE token_hash = ? AND state != 'fired'")
    .bind(await tokenHash(token))
    .first();
  if (r && (!r.last_seen_at || Date.now() - Date.parse(r.last_seen_at) > 60_000)) {
    r.last_seen_at = iso();
    await env.DB.prepare("UPDATE team_roles SET last_seen_at = ? WHERE id = ?")
      .bind(r.last_seen_at, r.id)
      .run()
      .catch(() => {});
  }
  return shape(r);
}

/** Присутствие владельца: Тёма открыл страницу админки по паролю (Pages зовёт POST /api/team/presence). Отмечается last_seen_at
 *  только у роли kind = owner (не у переданного id: чужую роль «на связь» так не поставить), не чаще раза в минуту. Агентов отмечает
 *  whois по токену; «на связи» у владельца считает isLive (shared/org.mjs) по тем же пяти минутам. */
export async function touchOwner(env) {
  const r = await env.DB.prepare("SELECT * FROM team_roles WHERE kind = 'owner' AND state != 'fired' LIMIT 1").first();
  if (!r) return { ok: false, error: "нет роли владельца" };
  if (!r.last_seen_at || Date.now() - Date.parse(r.last_seen_at) > 60_000) {
    r.last_seen_at = iso();
    await env.DB.prepare("UPDATE team_roles SET last_seen_at = ? WHERE id = ?")
      .bind(r.last_seen_at, r.id)
      .run()
      .catch(() => {});
  }
  return { ok: true, id: r.id, last_seen_at: r.last_seen_at };
}

// ---------- цепочка: чистые правила, их же проверяют тесты ----------

/** Подчинённые роли (без учёта пауз): кому эта роль может ставить задачи. owner — всем; ceo — тимлидам и работникам без руководителя;
 *  lead — работникам и руководителям других отделов (решение Тёмы 24.11.2026: отделы ставят задачи друг другу через руководителей);
 *  работники и контролёры — никому (только задачи Тёме). Задачу Тёме (assignee = owner) ставит любой, с уровнем, кроме работника
 *  под руководителем (ownerTaskViaBoss). Служебная учётка задач не ставит и не получает — даже от Тёмы. */
export function mayAssign(actor, target) {
  if (!actor || !target || isService(actor) || isService(target)) return false;
  if (target.kind === "owner") return !ownerTaskViaBoss(actor, target); // задача Тёме — от любого, кроме работника под руководителем
  if (actor.kind === "owner") return true;
  if (actor.kind === "ceo") return target.kind === "lead" || target.kind === "worker"; // под ceo все отделы: руководители и роли без руководителя
  if (actor.kind === "lead") return target.kind === "worker" || (target.kind === "lead" && target.id !== actor.id); // руководитель → руководителю другого отдела: он сам раскладывает на своих
  return false;
}
/** Агент не зовёт роль, которой нет в работе (решение Тёмы 04.12.2026, №455: «агенты не могли тегать агентов, которые на паузе»).
 *  Проверка на сервере: @<id> в тексте, тег для-<id> и исполнитель (assignee) — роль на паузе, «в плане» или расставшаяся (fired) даёт
 *  отказ 422 с одной строкой «пиши её руководителю»; заметка целиком не записывается. Тёма и люди (почта) звать могут, как раньше.
 *  Неизвестный id игнорируется (проверку «нет в команде» делают вызывающие). Возвращает текст отказа или null. */
export async function unreachableProblem(env, actor, { text = "", tags = [], assignee = null } = {}) {
  if (!actor || actor.kind === "owner" || actor.kind === "human" || actor.mode === "human") return null;
  const ids = [
    ...mentionsOf(text),
    ...(tags || []).map((t) => String(t).match(/^для-([a-z][a-z0-9_-]{1,31})$/)?.[1]),
    assignee ? String(assignee).toLowerCase() : null,
  ].filter(Boolean);
  const want = [...new Set(ids)].filter((id) => id !== actor.id);
  if (!want.length) return null;
  const rows = (
    await env.DB.prepare(
      `SELECT id, kind, state, reports_to, mode FROM team_roles WHERE id IN (${want.map(() => "?").join(",")})`,
    )
      .bind(...want)
      .all()
  ).results;
  for (const id of want) {
    const r = rows.find((x) => x.id === id);
    if (
      !r ||
      r.kind === "owner" ||
      r.kind === "human" ||
      r.mode === "human" ||
      !["paused", "planned", "fired"].includes(r.state)
    )
      continue;
    const why =
      r.state === "paused" ? "на паузе" : r.state === "planned" ? "ещё в плане, не нанята" : "расстались с командой";
    return `роль ${id} ${why} — пиши её руководителю ${r.reports_to || "strateg"}`;
  }
  return null;
}

/** Работник, у которого начальник не Тёма, задачу Тёме не ставит: просит руководителя заявкой, тот решает, ставить ли (слова Тёмы
 *  01.12.2026, №382: «нижнее звено лишается права писать напрямую, только через фильтр руководства»). Работник прямо под Тёмой,
 *  независимая проверка, руководители и ceo — как раньше. Возвращает текст отказа для 403 или null. */
export function ownerTaskViaBoss(actor, owner) {
  if (actor?.kind !== "worker" || !actor.reports_to || actor.reports_to === owner?.id) return null;
  return `Задачу Тёме ставит твой руководитель: заметка kind=question с тегами заявка, для-${actor.reports_to} — готовый текст задачи и число-основание`;
}
/** Переход статуса: кто может. doing/done/open — исполнитель задачи (или владелец); approved/rejected — тимлид или владелец,
 *  а задачи самого тимлида принимает ceo, владелец или руководитель, который её поставил (note.poster — id автора задачи);
 *  задачи ceo — Тёма, а те, что поставил сам Тёма (poster = admin), ceo принимает после сверки сам.
 *  Текст отказа — для ответа 403. */
export function mayTransition(actor, note, to) {
  if (!actor) return "нужна роль";
  if (isService(actor)) return SERVICE_DENIED;
  if (actor.kind === "owner") return null;
  // Задачи Тёмы двигает и руководство — ceo и руководители отделов, в любую колонку по машине переходов (решение Тёмы 25.11.2026:
  // «пускай руководители отделов тоже могут двигать таски Тёмы»): Тёма делает их руками, а отмечают на доске те, кто ведёт работу
  if (note.assignee_kind === "owner" && (actor.kind === "ceo" || actor.kind === "lead")) return null;
  const mine = note.assignee && note.assignee === actor.id;
  if (to === "approved" || to === "rejected") {
    // исключение (№436, слова Тёмы 01.12): ceo принимает СВОЮ задачу, если её поставил Тёма; чужую от Тёмы-не-Тёмы и любую другую свою — нет
    if (
      mine &&
      to === "approved" &&
      actor.kind === "ceo" &&
      note.assignee_kind === "ceo" &&
      note.status === "done" &&
      note.poster === "admin"
    )
      return null;
    if (mine) return "свою задачу не принимают: это делает начальник"; // никто не принимает сам себя
    if (note.assignee_kind === "ceo") return "задачи ceo принимает только Тёма";
    if (note.assignee_kind === "lead")
      return actor.kind === "ceo" || (actor.kind === "lead" && note.poster && note.poster === actor.id)
        ? null
        : "задачи тимлида принимает ceo, Тёма или руководитель, который её поставил";
    return actor.kind === "lead" ? null : "принимать и отклонять задачи может только тимлид (или Тёма)";
  }
  if (to === "doing" || to === "done")
    return mine || (actor.kind === "lead" && to === "doing" && note.status === "done")
      ? null
      : "в работу и в сделанные задачу переводит её исполнитель";
  if (to === "open") return mine || actor.kind === "lead" ? null : "вернуть в открытые может исполнитель или тимлид";
  return null;
}
/** Нанять из плана: Тёма — любого; ceo и роль hr — только агента и только по обоснованию (проверки — hiring.mjs, при самом найме). */
export const mayActivate = (actor) => isFull(actor) || (!!actor && isAgentHirer(actor));
/** Пауза и снятие паузы: владелец и ceo — любой роли, кроме себя и владельца. */
export function mayPause(actor, target, action) {
  if (!actor || !target || target.kind === "owner" || target.kind === "human") return false;
  if (actor.kind === "owner") return true;
  return isFull(actor) && actor.id !== target.id;
}

// ---------- запись: найм, состояние, правка карточки ----------

export function validateRole(input, { existing = false } = {}) {
  const id = line(input?.id, 32).toLowerCase();
  if (!existing && !ID_RE.test(id))
    return bad("id роли: латиница, цифры, дефис, от 2 до 32 знаков, например marketer-2");
  if (!existing && RESERVED_IDS.includes(id))
    return bad(`id «${id}» занят адресом API команды (/api/team/${id}) — выберите другой`);
  const name = line(input?.name, 60);
  if (!existing && chars(name) < 2) return bad("Подпись роли на доске — от 2 символов (например «маркетолог»)");
  const mode = input?.mode != null ? (MODES.includes(input.mode) ? input.mode : null) : undefined;
  if (mode === null) return bad("mode — кто делает: agent (агент), human (человек) или mixed (вместе)");
  // права: явный kind (из схемы или API) либо простые ответы формы — кто делает + «ставит задачи другим» + «независимая проверка»
  const flag = (v) => v === true || v === "1" || v === "true" || v === "on";
  const hasFlags = input?.leads !== undefined || input?.controls !== undefined || input?.service !== undefined;
  let kind = ROLE_KINDS.includes(input?.kind)
    ? input.kind
    : hasFlags || (!existing && mode)
      ? kindFor({
          mode: mode || "agent",
          leads: flag(input?.leads),
          controls: flag(input?.controls),
          service: flag(input?.service),
        })
      : existing
        ? null
        : "worker";
  if (!existing && kind === "owner") return bad("Владелец один — Тёма; роль owner не нанимают");
  if (kind === "human" && mode && mode !== "human") return bad("У человека без токена mode — human");
  if (kind && kind !== "human" && kind !== "owner" && mode === "human") kind = "human"; // «делает человек» — значит без токена
  const reports_to = input?.reports_to != null ? line(input.reports_to, 32).toLowerCase() || null : undefined;
  // отдел проверяется по базе в hire/updateRole (checkDept): здесь только форма значения
  const dept = input?.dept != null ? (input.dept === "" ? null : line(input.dept, 32).toLowerCase()) : undefined;
  const phase =
    input?.phase != null
      ? input.phase === ""
        ? null
        : PHASES.includes(Number(input.phase))
          ? Number(input.phase)
          : false
      : undefined;
  if (phase === false) return bad("phase — фаза 1, 2 или 3, или пусто");
  const planned = input?.planned === true || input?.planned === "1" || input?.planned === "on";
  // адрес рутины из карточки: trig_… или ссылка; пусто (null) — вернуть стартовый адрес из shared/wake.mjs; не передан — не трогать
  let routine;
  if (input?.routine !== undefined) {
    const pr = parseRoutine(input.routine);
    if (pr.error) return bad(pr.error);
    routine = pr.trig;
  }
  return { ok: true, role: { id, name, kind, reports_to, dept, phase, mode, planned, routine } };
}

/** Нанять: новая роль с токеном — сразу «работает». Токен возвращается один раз и больше нигде не хранится. */
export async function hire(env, input, by) {
  const v = validateRole(input);
  if (!v.ok) return v;
  const r = v.role;
  if (await getRole(env, r.id)) return bad(`Роль ${r.id} уже есть`, 409);
  if (await roleByName(env, r.name)) return bad(`Подпись «${r.name}» уже занята`, 409);
  const deptBad = await checkDept(env, r.dept);
  if (deptBad) return deptBad;
  const all = await listRoles(env);
  const me = { id: r.id, kind: r.kind, name: r.name, dept: r.dept ?? null };
  const headBad = headProblem(all, r.id, me);
  if (headBad) return bad(headBad); // руководитель у отдела один
  if (!r.reports_to) r.reports_to = defaultBoss(all, me); // без начальника в графе не повисеть: по правилу — руководитель отдела, ceo, Тёма
  const problem = bossProblem(all, r.id, r.reports_to, me);
  if (problem) return bad(problem);
  const at = iso();
  const mode = r.mode || (r.kind === "human" ? "human" : "agent");
  if (r.planned) {
    // в план: без токена, нанимается потом действием activate
    await insertRole(env, { ...r, mode, state: "planned" }, at).run();
    return { status: 201, body: { role: await getRole(env, r.id), token: null, by } };
  }
  const token = r.kind === "human" ? null : newToken();
  await env.DB.prepare(
    "INSERT INTO team_roles (id, name, kind, reports_to, zone, metric, schedule, token_hash, state, created_at, updated_at, dept, phase, mode) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', ?9, ?9, ?10, ?11, ?12)",
  )
    .bind(
      r.id,
      r.name,
      r.kind,
      r.reports_to ?? null,
      r.zone || "",
      r.metric || "",
      r.schedule || "",
      token ? await tokenHash(token) : null,
      at,
      r.dept ?? null,
      r.phase ?? null,
      mode,
    )
    .run();
  return { status: 201, body: { role: await getRole(env, r.id), token, by } };
}

/** pause | resume | fire | rotate | activate (нанять из плана). Проверку «кто может» делает вызывающий (mayPause, mayActivate).
 *  actor — роль, которая действует: найм агентом (ceo, hr) проходит проверки hiring.mjs и идёт без токена. */
export async function setState(env, id, action, { by = "", note = "", actor = null } = {}) {
  const role = await getRole(env, id);
  if (!role) return bad("Нет такой роли", 404);
  if (role.kind === "owner") return bad("Владельца не трогаем");
  const at = iso();
  if (action === "pause") {
    const reason = line(note, 300);
    if (!reason) return bad("Нужна причина паузы: числа и что должно измениться, чтобы вернуть");
    if (role.state === "fired") return bad("Роль уже уволена", 409);
    if (role.state === "planned") return bad("Роль ещё в плане: паузы не бывает", 409);
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'paused', paused_at = ?, paused_by = ?, pause_note = ?, updated_at = ? WHERE id = ?",
    )
      .bind(at, line(by, 60) || null, reason, at, id)
      .run();
  } else if (action === "resume") {
    if (role.state !== "paused") return bad("Роль не на паузе", 409);
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'active', paused_at = NULL, paused_by = NULL, pause_note = NULL, updated_at = ?1 WHERE id = ?2",
    )
      .bind(at, id)
      .run();
  } else if (action === "fire") {
    // Граф не рвём: подчинённые переходят к ближайшему живому начальнику уволенного (в крайнем случае — к Тёме)
    const all = await listRoles(env);
    const up = buildTree(all).parent.get(id) || null;
    const moved = up ? all.filter((x) => x.reports_to === id && x.state !== "fired").map((x) => x.id) : [];
    if (moved.length)
      await env.DB.prepare(
        `UPDATE team_roles SET reports_to = ?1, updated_at = ?2 WHERE state != 'fired' AND id IN (${moved.map((_, i) => `?${i + 3}`).join(", ")})`,
      )
        .bind(up, at, ...moved)
        .run();
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'fired', token_hash = NULL, pause_note = COALESCE(?1, pause_note), updated_at = ?2 WHERE id = ?3",
    )
      .bind(line(note, 300) || null, at, id)
      .run();
    return { status: 200, body: { role: await getRole(env, id), moved, moved_to: moved.length ? up : null } };
  } else if (action === "activate") {
    // нанять роль из плана: сразу «работает»; агенту и «вместе» — токен (один раз), человеку — без токена
    if (role.state !== "planned") return bad("Роль уже нанята", 409);
    const hiredBy = actor?.id || null;
    if (actor && actor.kind !== "owner") {
      // агент нанимает только по обоснованию; токен не выдаётся — его выдаёт Тёма в «Штате», когда подключает рутину
      const check = await agentHireProblem(env, actor, role, note);
      if (check.error) return bad(check.error, check.status);
      // проверки повторены в самом UPDATE: два одновременных найма (ceo и hr, или один activate дважды) не проходят лимит оба
      const won = await env.DB.prepare(
        `UPDATE team_roles SET state = 'active', token_hash = NULL, last_seen_at = NULL, hired_by = ?1, hired_at = ?2, hire_note = ?3, updated_at = ?2
        WHERE id = ?4 AND state = 'planned' AND NOT EXISTS (SELECT 1 FROM team_roles WHERE hire_note = ?3)
          AND (SELECT COUNT(*) FROM team_roles r JOIN team_roles b ON b.id = r.hired_by WHERE b.kind != 'owner' AND r.hired_at >= ?5) < ?6`,
      )
        .bind(
          hiredBy,
          at,
          check.note.id,
          id,
          new Date(Date.parse(at) - HIRE_RULES.windowMs).toISOString(),
          HIRE_RULES.perWindow,
        )
        .run();
      if (!won.meta?.changes) {
        const lost =
          (await getRole(env, id))?.state !== "planned"
            ? { error: "Роль уже нанята", status: 409 }
            : await agentHireProblem(env, actor, role, note);
        return bad(
          lost.error || "Найм не прошёл: другая роль нанимала в ту же секунду — повторите",
          lost.status || 409,
        ); // тот же ответ, что дала бы проверка после чужого найма
      }
      const hired = await getRole(env, id);
      const task = await ownerHireTask(env, actor, hired, check.note.id);
      return {
        status: 200,
        body: {
          role: hired,
          token: null,
          owner_task: task.body?.note ?? null,
          ...(task.body?.note
            ? {}
            : { owner_task_error: task.body?.error || `задача Тёме не поставлена (${task.status})` }),
        },
      };
    }
    if (role.kind === "human") {
      await env.DB.prepare(
        "UPDATE team_roles SET state = 'active', hired_by = ?, hired_at = ?, updated_at = ? WHERE id = ?",
      )
        .bind(hiredBy, at, at, id)
        .run();
      return { status: 200, body: { role: await getRole(env, id) } };
    }
    const token = newToken();
    await env.DB.prepare(
      "UPDATE team_roles SET state = 'active', token_hash = ?, last_seen_at = NULL, hired_by = ?, hired_at = ?, updated_at = ? WHERE id = ?",
    )
      .bind(await tokenHash(token), hiredBy, at, at, id)
      .run();
    return { status: 200, body: { role: await getRole(env, id), token } };
  } else if (action === "rotate") {
    if (role.kind === "human") return bad("У людей токена нет");
    if (role.state === "fired") return bad("Роль уволена: нанимайте заново", 409);
    if (role.state === "planned") return bad("Роль ещё в плане: сначала «нанять»", 409);
    const token = newToken();
    // новый токен — новая история входов: пока роль не вошла по нему, в «Штате» будет «после смены токена входа не было»
    await env.DB.prepare("UPDATE team_roles SET token_hash = ?, updated_at = ?, last_seen_at = NULL WHERE id = ?")
      .bind(await tokenHash(token), at, id)
      .run();
    return { status: 200, body: { role: await getRole(env, id), token } };
  } else if (action === "remove") {
    // Удалить роль, с которой расстались (план упрощения админки 08.12.2026, шаг 7): карточка и её брифы уходят из базы; заметки
    // и задачи остаются с её подписью. Работающую роль так не убрать — сначала «расстаться».
    if (role.state !== "fired")
      return bad("Удалить можно только роль, с которой расстались: сначала «расстаться»", 409);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM team_briefs WHERE role = ?").bind(id),
      env.DB.prepare("DELETE FROM team_roles WHERE id = ? AND state = 'fired'").bind(id),
    ]);
    return { status: 200, body: { role: { ...role, removed: true } } };
  } else return bad("Действие: pause, resume, fire, remove, confirm, rotate, activate");
  return { status: 200, body: { role: await getRole(env, id) } };
}

/** Правка карточки: начальник, подпись (имя), права, отдел, фаза, кто делает. Зона, метрика и расписание — в брифе роли (setBrief; решение 28.11.2026). */
export async function updateRole(env, id, input) {
  const role = await getRole(env, id);
  if (!role) return bad("Нет такой роли", 404);
  const v = validateRole({ ...input, id }, { existing: true });
  if (!v.ok) return v;
  const r = v.role,
    sets = [],
    args = [];
  const deptBad = await checkDept(env, r.dept);
  if (deptBad) return deptBad;
  const all = await listRoles(env);
  const me = { ...role, kind: r.kind || role.kind, dept: r.dept !== undefined ? r.dept : role.dept };
  if (role.kind !== "owner") {
    const headBad = headProblem(all, id, me);
    if (headBad) return bad(headBad); // руководитель у отдела один
    // перетащили на руководителя другого отдела — роль переходит в его отдел (удобство графа); на ceo — отдел не меняется
    const boss = r.reports_to !== undefined ? all.find((x) => x.id === r.reports_to) : null;
    if (boss && boss.kind === "lead" && boss.dept && boss.dept !== me.dept && me.kind !== "lead" && me.kind !== "ceo") {
      r.dept = me.dept = boss.dept;
    }
    // сменился отдел или права, а начальник не указан — начальник по правилу (руководитель отдела, ceo, Тёма)
    if (
      r.reports_to === undefined &&
      (me.dept !== role.dept || me.kind !== role.kind) &&
      bossProblem(all, id, role.reports_to, me)
    )
      r.reports_to = defaultBoss(all, me);
  }
  if (r.reports_to !== undefined) {
    if (role.kind === "owner") {
      if (r.reports_to) return bad("Владелец — вершина штата, ему никто не начальник");
    } else if (r.reports_to !== role.reports_to) {
      const problem = bossProblem(all, id, r.reports_to, me); // начальник живой, не человек, круга нет; Тёме — только ceo; отделу — его руководитель
      if (problem) return bad(problem);
      sets.push("reports_to = ?");
      args.push(r.reports_to);
    }
  }
  if (r.kind === "human" && role.kind !== "human" && all.some((x) => x.reports_to === id && x.state !== "fired"))
    return bad("У роли есть подчинённые: людей без токена начальниками не делают — сначала переведите подчинённых");
  if (r.kind === "service" && role.kind !== "service" && all.some((x) => x.reports_to === id && x.state !== "fired"))
    return bad(
      "У роли есть подчинённые: служебная учётка начальником не бывает — сначала переведите их к другому начальнику",
    );
  for (const k of ["dept", "phase", "mode"])
    if (r[k] !== undefined) {
      sets.push(`${k} = ?`);
      args.push(r[k]);
    }
  if (r.routine !== undefined && r.routine !== (role.routine ?? null)) {
    sets.push("routine = ?");
    args.push(r.routine);
  }
  if (chars(r.name) >= 2 && r.name !== role.name) {
    const other = await roleByName(env, r.name);
    if (other && other.id !== id) return bad(`Подпись «${r.name}» уже занята`, 409);
    sets.push("name = ?");
    args.push(r.name);
  }
  if (r.kind && role.kind !== "owner" && r.kind !== "owner") {
    sets.push("kind = ?");
    args.push(r.kind);
  }
  if (!sets.length) return r.routine !== undefined ? { status: 200, body: { role } } : bad("Нечего менять"); // тот же адрес рутины второй раз — не ошибка
  sets.push("updated_at = ?");
  args.push(iso());
  await env.DB.prepare(`UPDATE team_roles SET ${sets.join(", ")} WHERE id = ?`)
    .bind(...args, id)
    .run();
  return { status: 200, body: { role: await getRole(env, id) } };
}

// ---------- числа штата за окно (по доске): сдано, принято (с первого раза), возвращено, повторно, просрочено, сдвиг метрики, очередь, последний отчёт, задач Тёме; рейтинг ----------

/** Отдел роли должен быть в базе (или пусто). */
async function checkDept(env, dept) {
  if (dept === undefined || dept === null) return null;
  if (await getDept(env, dept)) return null;
  const ids = (await listDepts(env)).map((d) => d.id);
  return bad(`dept — отдел из «Штата»: ${ids.join(", ") || "отделов пока нет"} или пусто`);
}

export async function teamStats(env, days = 30) {
  const since = iso(Date.now() - days * 86_400_000);
  const q = async (sql, ...args) =>
    (
      await env.DB.prepare(sql)
        .bind(...args)
        .all()
    ).results;
  const by = (rows, key = "k") => Object.fromEntries(rows.map((r) => [r[key], r.n]));
  const done = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status IN ('done','approved') AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const approved = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status = 'approved' AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const returned = by(
    await q(
      "SELECT assignee AS k, SUM(returns) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND returns > 0 AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const twice = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND returns >= 2 AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  // рейтинг (№346): принято с первого раза, просрочки сейчас, сдвиг метрики — принятая задача с отчётом исполнителя «число → число» в треде
  const firstTime = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status = 'approved' AND returns = 0 AND updated_at >= ? GROUP BY assignee",
      since,
    ),
  );
  const overdue = by(
    await q(
      "SELECT assignee AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status IN ('open','doing') AND due IS NOT NULL AND due < ? AND archived_at IS NULL AND hidden = 0 GROUP BY assignee",
      iso().slice(0, 10),
    ),
  );
  const movedRows = await q(
    "SELECT t.assignee AS k, t.id AS id, r.text AS text FROM board_notes t JOIN board_notes r ON r.parent_id = t.id AND r.kind = 'report' AND r.role = t.assignee AND r.hidden = 0 WHERE t.board = 'admin' AND t.kind = 'task' AND t.assignee IS NOT NULL AND t.status = 'approved' AND t.updated_at >= ?",
    since,
  );
  const movedIds = {};
  for (const r of movedRows) if (MOVED_RE.test(r.text || "")) (movedIds[r.k] ||= new Set()).add(r.id);
  const queueRows = await q(
    "SELECT assignee AS k, estimate FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee IS NOT NULL AND status IN ('open','doing') AND archived_at IS NULL AND hidden = 0",
  );
  const queue = {},
    queueRuns = {},
    queueHours = {};
  for (const r of queueRows) {
    queue[r.k] = (queue[r.k] || 0) + 1;
    const e = estimateParts(r.estimate);
    if (e.runs) queueRuns[r.k] = (queueRuns[r.k] || 0) + e.runs;
    if (e.hours) queueHours[r.k] = +((queueHours[r.k] || 0) + e.hours).toFixed(1);
  }
  const lastReport = by(
    await q(
      "SELECT role AS k, MAX(created_at) AS n FROM board_notes WHERE board = 'admin' AND role IS NOT NULL AND kind IN ('report','task','idea','note','question') GROUP BY role",
    ),
  );
  const forOwner = by(
    await q(
      "SELECT role AS k, COUNT(*) AS n FROM board_notes WHERE board = 'admin' AND kind = 'task' AND assignee = 'admin' AND role IS NOT NULL AND created_at >= ? GROUP BY role",
      since,
    ),
  );
  const roles = await listRoles(env);
  const departments = (await listDepts(env)).map((d) => ({
    ...d,
    hired: roles.filter((r) => r.dept === d.id && r.state !== "fired" && r.state !== "planned").length,
    planned: roles.filter((r) => r.dept === d.id && r.state === "planned").length,
  }));
  const dn = Object.fromEntries(departments.map((d) => [d.id, d.name]));
  const withStats = roles
    .map((r) => ({ ...r, dept_name: r.dept ? dn[r.dept] || r.dept : null }))
    .map((r) => ({
      ...r,
      stats: {
        done: done[r.id] || 0,
        approved: approved[r.id] || 0,
        first_time: firstTime[r.id] || 0,
        returned: returned[r.id] || 0,
        returned_twice: twice[r.id] || 0,
        overdue: overdue[r.id] || 0,
        metric_moved: movedIds[r.id]?.size || 0,
        queue: queue[r.id] || 0,
        queue_runs: queueRuns[r.id] || 0,
        queue_hours: queueHours[r.id] || 0,
        last_report: lastReport[r.id] || null,
        tasks_for_owner: forOwner[r.id] || 0,
      },
    }));
  const rank = rankRoles(withStats); // нанятые агенты: балл и место (shared/org.mjs, формула — docs/BOARD.md)
  return { days, departments, roles: withStats.map((r) => (rank.has(r.id) ? { ...r, rating: rank.get(r.id) } : r)) };
}

// ---------- HTTP: /api/team, /api/team/depts, /api/team/whois, /api/team/<id>, /api/team/<id>/<pause|resume|fire|rotate|activate> (под паролем) ----------

export async function handleTeam(request, env, url, parts) {
  const sub = parts[2] || null,
    action = parts[3] || null;
  const body = request.method === "GET" ? {} : (await request.json().catch(() => null)) || {};
  if (!sub) {
    if (request.method === "GET")
      return json(await teamStats(env, Math.min(Math.max(Number(url.searchParams.get("days")) || 30, 1), 365)));
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await hire(env, body, body.by);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Отделы: GET /api/team/depts, POST /api/team/depts { id, name, note }, PATCH /api/team/depts/<id> { name, note, sort }, DELETE /api/team/depts/<id>
  if (sub === "depts") {
    if (request.method === "GET" && !action) return json({ departments: await listDepts(env) });
    if (request.method === "POST" && !action) {
      const r = await saveDept(env, body);
      return json(r.body ?? { error: r.error }, r.status ?? 400);
    }
    if (action && (request.method === "PATCH" || request.method === "POST")) {
      const d = await getDept(env, action);
      if (!d) return json({ error: "Нет такого отдела" }, 404);
      const r = await saveDept(env, body, { existing: d });
      return json(r.body ?? { error: r.error }, r.status ?? 400);
    }
    if (action && request.method === "DELETE") {
      const r = await removeDept(env, action);
      return json(r.body ?? { error: r.error }, r.status ?? 400);
    }
    return json({ error: "method" }, 405);
  }
  // Табель: GET /api/team/time?days=1|7|30 — когда роли работали, по часам суток (Вена); src/timesheet.mjs
  if (sub === "time") {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    return json(await teamTime(env, Number(url.searchParams.get("days")) || 7));
  }
  // Присутствие владельца: POST /api/team/presence без тела — отметка «Тёма в админке» (точка «на связи» у роли admin)
  if (sub === "presence") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const r = await touchOwner(env);
    return json(r, r.ok ? 200 : 404);
  }
  if (sub === "whois") {
    if (request.method !== "POST") return json({ error: "method" }, 405);
    const role = body.token ? await whois(env, body.token) : null;
    return role
      ? json({ role: { ...role, grants: await grantsForRole(env, role.id) } })
      : json({ error: "unknown" }, 404);
  }
  const id = String(sub).toLowerCase();
  if (!action) {
    if (request.method === "GET") {
      const role = await getRole(env, id);
      return role ? json({ role }) : json({ error: "not found" }, 404);
    }
    if (request.method !== "PATCH" && request.method !== "POST") return json({ error: "method" }, 405);
    const r = await updateRole(env, id, body);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Бриф роли: GET /api/team/<id>/brief — текущий и прежние версии (?history=N, до BRIEF_HISTORY); читать может любая роль (Pages)
  if (action === "brief" && request.method === "GET") {
    const role = await getRole(env, id);
    if (!role) return json({ error: "Нет такой роли" }, 404);
    return json({
      role: id,
      brief: await getBrief(env, id),
      history: await briefHistory(env, id, url.searchParams.get("history") || 10),
    });
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // кто может: вызывающий (Pages) передаёт actor — роль, от имени которой действует; владелец — всё
  const actor = body.actor_id ? await getRole(env, String(body.actor_id).toLowerCase()) : null;
  const target = await getRole(env, id);
  if (!target) return json({ error: "Нет такой роли" }, 404);
  // Бриф роли: POST /api/team/<id>/brief { text, actor_id } — текст целиком, пустой снимает; правят Тёма и ceo, не себе (mayEditBrief)
  if (action === "brief") {
    if (!mayEditBrief(actor, target))
      return json(
        {
          error: ["owner", "human"].includes(target.kind)
            ? "Бриф — для ролей-агентов: владельцу и людям не нужен"
            : target.state === "fired"
              ? "С ролью расстались: бриф не правят"
              : "Бриф роли правят только Тёма и ceo (ceo — не себе); остальные предлагают правку задачей с готовым текстом и числом-основанием",
        },
        403,
      );
    const r = await setBrief(env, id, body.text, actor);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Скиллы роли: POST /api/team/<id>/skills { skills: [имя, …], actor_id } — полный новый список; назначают Тёма и ceo (mayAssignSkills)
  if (action === "skills") {
    if (!mayAssignSkills(actor, target))
      return json(
        {
          error:
            target.state === "fired"
              ? "С ролью расстались: скиллы ей не назначают"
              : ["owner", "human"].includes(target.kind)
                ? "Скиллы — для ролей-агентов: владельцу и людям не назначаются"
                : "Скиллы назначают Тёма и ceo; ceo — руководителям и работникам, себе и независимой проверке — только Тёма",
        },
        403,
      );
    const r = await setSkills(env, id, body.skills, actor);
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  // Расписание и модель: POST /api/team/<id>/wake { cron?, model?, model_ok?, actor_id } — права по дереву (mayTuneWake), отметка — Тёма
  if (action === "wake") {
    const r = await setWake(env, id, body, actor, await listRoles(env));
    return json(r.body ?? { error: r.error }, r.status ?? 400);
  }
  const allowed =
    action === "activate"
      ? mayActivate(actor)
      : action === "remove"
        ? actor?.kind === "owner"
        : ["fire", "rotate"].includes(action)
          ? actor?.kind === "owner" || (isFull(actor) && actor.id !== id)
          : mayPause(actor, target, action);
  if (!allowed)
    return json(
      {
        error:
          action === "pause"
            ? "Паузу ставят Тёма и ceo (ceo — не себе)"
            : action === "resume"
              ? "Снимают паузу Тёма и ceo"
              : action === "activate"
                ? "Нанимают Тёма, ceo и роль hr (агенты — только агентов и по обоснованию)"
                : "Увольнять и менять токен может только Тёма",
      },
      403,
    );
  const r = await setState(env, id, action, { by: actor?.name || body.by, note: body.note, actor });
  return json(r.body ?? { error: r.error }, r.status ?? 400);
}
