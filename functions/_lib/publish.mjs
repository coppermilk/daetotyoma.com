// «Контент» → «Очередь» (/admin/content/queue/) — всё, что уходит в сети, в одной модели «скетч × сеть × время × статус» (план
// рефакторинга, этап 4). Раньше «автопост» был четырьмя несвязанными системами без общего места: очередь роликов на восемь сетей,
// Telegram-постер с черновиками и согласованием, автокомментарий под новым роликом и правки канала. Здесь они — один список с одним
// набором статусов: черновик · ждёт согласования · в очереди · опубликовано · ошибка. Данные — существующие команды autopost_queue,
// post_drafts, autocomment, tgedit и connections; записи — autopost_add, autopost_cancel, autopost_check, autopost_settings,
// post_approve (формы — таблица FORMS роутера). Ролики с Диска встают в очередь и сами: блок «Подхват с Диска» (driveHtml) — папка,
// слоты и сети; правило слотов — shared/slots.mjs, расписание отдаёт воркер social (поле schedule очереди).
// Публикация в сети (№427): включается галочкой в тех же настройках; у ролика — ссылки на вышедшие посты и причина по каждой
// сети, где не вышло; в какие сети сервис умеет и есть ли у входа право публикации — столбец «Публикация» в «Подключениях».
// Выбор файла — Google Picker с правом drive.file: его ведёт внешний скрипт public/admin/autopost.js (CSP: скрипты только файлами;
// Google — только на этой странице). Время — всегда по Вене, «ДД.ММ.ГГГГ, ЧЧ:ММ» (when из html.mjs); подпись — общая и своя для сети с её пределом.
import { esc, plain, fmtN, when, whenDay, shell, ARROW, TZ } from "./html.mjs";
import { href } from "./nav.mjs";
import { pageHead, jsonLink, alertBox, empty, st, tabs, staleNote } from "./components.mjs";
import { PUBLISH_NETWORKS, PUBLISH_IDS, networkName, captionLimit } from "../../shared/networks.mjs";
import { DEFAULT_SCHEDULE, zonedParts, zonedMs, nextSlotStart } from "../../shared/slots.mjs";
import { TELEGRAM_CHANNEL } from "../../shared/site.mjs";
import { loginUrl } from "../../shared/connections.mjs";
import { isHidden } from "./acks.mjs";

// Только этой странице — скрипты и окна Google (Picker и вход Google Identity Services); остальная админка их не пускает.
// Referrer — с адресом сайта: ключ Picker ограничен по HTTP-referrer, без него Google отвечает «ключ не принят».
export const PUBLISH_CSP =
  "default-src 'none'; script-src 'self' https://apis.google.com https://accounts.google.com; frame-src https://docs.google.com https://drive.google.com https://accounts.google.com https://content.googleapis.com; connect-src 'self' https://accounts.google.com https://www.googleapis.com; style-src 'self' 'unsafe-inline' https://accounts.google.com; img-src https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": PUBLISH_CSP,
};

/** Статусы публикации — одни для всех каналов: [подпись, тон чипа]. closed — снято или отклонено: в списке только в «истории». */
export const STATUSES = {
  approval: ["ждёт согласования", "warn"],
  error: ["ошибка", "bad"],
  queued: ["в очереди", "info"],
  draft: ["черновик", "off"],
  published: ["опубликовано", "ok"],
  closed: ["снято", "off"],
};
/** Порядок показа: сначала то, что требует действия. */
export const STATUS_ORDER = ["approval", "error", "queued", "draft", "published"];
export const CHANNELS = {
  video: "ролик в сети",
  telegram: "пост в Telegram",
  comment: "автокомментарий",
  edit: "правка канала",
};
/** What the file picker lacks: the worker social names it by key (picker.missing), the page by these words. */
export const PICKER_PARTS = { picker_key: "ключ Google Picker", oauth_client: "клиент Google OAuth" };
/** Слоты публикаций, пока воркер не отдал свои: понедельник и четверг 17:00–19:00 по Вене (shared/slots.mjs). */
export const SLOTS = DEFAULT_SCHEDULE;
/** Расписание слотов из ответа очереди (его меняют в «Подхвате с Диска»); очередь не ответила — расписание по умолчанию. */
export const slotsOf = (q) => (q?.schedule?.days?.length ? q.schedule : SLOTS);
const RECENT_MS = 14 * 86_400_000;
/** Сколько опубликованного видно сразу в общем списке. */
export const PUBLISHED_SHOWN = 5;

// ---------- время по Вене ----------
const parts = (ms) => zonedParts(ms, TZ);
/** Момент (мс) для времени на часах Вены (перевод — shared/slots.mjs). */
export const viennaMs = (y, mo, d, h = 0, mi = 0) => zonedMs(TZ, y, mo, d, h, mi);
/** «03.12.2026 17:00» (по Вене) → ISO; не разобралось или даты нет в календаре — null. */
export function parseVienna(text) {
  const m = String(text ?? "")
    .trim()
    .match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})[ ,T]+(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const [d, mo, y, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const t = viennaMs(y, mo, d, h, mi),
    p = parts(t);
  return p.d === d && p.mo === mo && p.y === y ? new Date(t).toISOString() : null;
}
const pad = (n) => String(n).padStart(2, "0");
/** День по Вене: { y, mo, d, wd (0 — вс), day: «ГГГГ-ММ-ДД» }. */
export const viennaDay = (ms) => {
  const p = parts(ms);
  return { ...p, day: `${p.y}-${pad(p.mo)}-${pad(p.d)}` };
};
const addDays = (day, n) => {
  const [y, mo, d] = day.split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
};
const dayMs = (day, h = 0, mi = 0) => {
  const [y, mo, d] = day.split("-").map(Number);
  return viennaMs(y, mo, d, h, mi);
};
/** Начало ближайшего слота публикации (ISO): идущий слот — первый, как при подхвате с Диска (shared/slots.mjs). */
export const nextSlot = (now = Date.now(), slots = SLOTS) => nextSlotStart(slots, now, TZ);
/** «Сегодня в 17:00»; если уже прошло — завтра в 17:00: { iso, label }. */
export function todayAt(now = Date.now(), hour = 17) {
  const today = viennaDay(now).day,
    t = dayMs(today, hour);
  return t > now
    ? { iso: new Date(t).toISOString(), label: `сегодня в ${pad(hour)}:00` }
    : { iso: new Date(dayMs(addDays(today, 1), hour)).toISOString(), label: `завтра в ${pad(hour)}:00` };
}
/** Время публикации из формы: when — slot · today · custom (at_text «ДД.ММ.ГГГГ ЧЧ:ММ» по Вене); прежние поля at_iso и at — как были. */
export function publishAt(form, now = Date.now()) {
  const kind = form?.get?.("when");
  // слот посчитан страницей по расписанию очереди (slot_iso); без него — по расписанию по умолчанию
  if (kind === "slot") return form.get("slot_iso") || nextSlot(now) || "";
  if (kind === "today") return todayAt(now).iso;
  if (kind === "custom") return parseVienna(form.get("at_text")) || "";
  return form?.get?.("at_iso") || form?.get?.("at") || "";
}
/** Своя подпись для сети из полей caption_<сеть>: только непустые. */
export const ownCaptions = (form) =>
  Object.fromEntries(
    PUBLISH_IDS.map((id) => [id, String(form?.get?.(`caption_${id}`) ?? "").trim()]).filter(([, text]) => text),
  );

// ---------- модель ----------
const WD = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const dmy = whenDay;
const tm = (iso) => when(iso, { hour: "2-digit", minute: "2-digit" });
/** Причина ошибки по-человечески: разметка вычищена, пусто — так и сказано. */
const why = (text) => plain(text || "").trim() || "причина не названа";
const POST_STATE = {
  pending: "ждёт",
  processing: "обрабатывается сетью",
  published: "вышел",
  error: "ошибка",
  skipped: "сервис ещё не умеет",
};
/** Вышедшие посты ролика: [[сеть, адрес]] — для ссылок в строке очереди. */
const postLinks = (x) =>
  (x.networks || [])
    .filter((n) => x.posts?.[n]?.status === "published" && /^https:\/\//.test(x.posts[n].url || ""))
    .map((n) => [n, x.posts[n].url]);
/**
 * Выходы поста Telegram: адреса постов канала (id из post_drafts → decided → posts) и ссылки на ролик в сетях (post_drafts → links) —
 * только то, что команда уже вернула; адрес не выдумывается. Порядок: Telegram, затем сети из справочника.
 */
export const draftLinks = (d, channel = TELEGRAM_CHANNEL) => {
  const own = channel
    ? (d.posts || [])
        .filter((id) => Number.isInteger(id) && id > 0)
        .map((id) => ["telegram", `https://t.me/${channel}/${id}`])
    : [];
  const nets = Object.entries(d.links || {})
    .filter(([n, url]) => n !== "telegram" && /^https:\/\//.test(String(url || "")) && networkName(n) !== n)
    .map(([n, url]) => [n, String(url)]);
  return [...own, ...nets];
};
/** Ход публикации по сетям одной строкой: «YouTube — вышел; Facebook — ошибка (причина)». */
const postStates = (x) =>
  (x.networks || [])
    .filter((n) => x.posts?.[n])
    .map((n) => {
      const p = x.posts[n];
      return `${networkName(n)} — ${POST_STATE[p.status] || p.status}${p.status !== "published" && p.error ? ` (${why(p.error)})` : ""}`;
    })
    .join("; ");

/**
 * Единый список публикаций из четырёх источников. Строка: { id, channel, title, networks, at (ISO или null), status, note,
 * actions: [...] }. Каждый источник необязателен: не ответил — его строк нет, а страница говорит, чего не хватает.
 */
export function publications({
  autopost = null,
  drafts = null,
  autocomment = null,
  tgedit = null,
  now = Date.now(),
} = {}) {
  const rows = [];
  for (const x of autopost?.items || []) {
    const title = x.name || "ролик с Диска";
    const base = {
      id: `video:${x.id}`,
      channel: "video",
      title,
      networks: x.networks || [],
      at: x.at || null,
      caption: x.caption || "",
      own: Object.keys(x.captions || {}),
    };
    if (x.status === "error")
      rows.push({
        ...base,
        status: "error",
        note: why(x.error),
        links: postLinks(x),
        actions: postLinks(x).length ? [["cancel", x.id]] : [["retry"], ["cancel", x.id]],
      }); // часть сетей уже вышла — «Повторить» выложило бы ролик туда второй раз
    else if (x.status === "published")
      rows.push({ ...base, status: "published", note: postStates(x), links: postLinks(x) });
    else if (x.status === "publishing")
      rows.push({
        ...base,
        status: "queued",
        note: `публикуется: ${postStates(x) || "сети ещё не начаты"}`,
        links: postLinks(x),
      });
    else if (x.status === "cancelled")
      rows.push({ ...base, status: "closed", note: "снято из очереди", at: x.updated_at || x.at });
    else
      rows.push({
        ...base,
        status: "queued",
        note: [
          x.source === "drive" && "пришёл с Диска сам, слот — по расписанию",
          x.status === "copying"
            ? "файл копируется в хранилище"
            : autopost.publishing === false
              ? "файл в хранилище; публикация в сети выключена"
              : "",
          x.hold, // a refusal of the worker: its phrase as a line, put in by call() (shared/phrases/refusals.mjs → spoken)
        ]
          .filter(Boolean)
          .join("; "),
        actions: [["cancel", x.id]],
      });
  }
  // посты канала о новых роликах: ждущие решения и последние решения (команда post_drafts); показываем текст глазами читателя
  for (const d of [...(drafts?.drafts || []), ...(drafts?.decided || [])]) {
    const base = {
      id: `telegram:${d.id}`,
      channel: "telegram",
      title: d.title || "пост о новом ролике",
      networks: ["telegram"],
      at: d.at || null,
      text: d.plain || "",
    };
    if (d.status === "pending")
      rows.push({
        ...base,
        status: "approval",
        note: "пост собран сайтом: юзербот опубликует ровно этот текст",
        actions: [["approve", d.id, d.rev]],
      });
    else if (d.status === "yes")
      rows.push({
        ...base,
        status: "queued",
        note: `согласован${d.by ? ` (${d.by})` : ""}: юзербот опубликует в канал`,
      });
    else if (d.status === "stuck")
      rows.push({
        ...base,
        status: "error",
        note: `согласован${d.by ? ` (${d.by})` : ""}, но в канале его нет: проверить юзербота`,
      });
    else if (d.status === "published")
      rows.push({
        ...base,
        status: "published",
        at: d.published_at || d.at,
        note: d.posts?.length ? `пост${d.posts.length > 1 ? "ы" : ""} канала: ${d.posts.join(", ")}` : "вышел в канал",
        links: draftLinks(d),
      });
    else rows.push({ ...base, status: "closed", note: `отклонён${d.reason ? `: ${d.reason}` : ""}` });
  }
  for (const [net, a] of Object.entries(autocomment?.networks || {})) {
    const base = {
      id: `comment:${net}`,
      channel: "comment",
      title: "Вопрос под новым роликом",
      networks: [net],
      at: null,
    };
    const last =
      Object.values(a.used || {})
        .sort()
        .pop() || null;
    if (!a.connected) rows.push({ ...base, status: "error", note: "сеть не подключена", actions: [["connect", net]] });
    else if (!a.can_comment)
      rows.push({
        ...base,
        status: "error",
        note: "у входа нет права на комментарии: войдите в сеть заново",
        actions: [["connect", net]],
      });
    else if (!a.enabled) rows.push({ ...base, status: "draft", note: "автокомментарий выключен" });
    else if (a.preview?.action === "dry-run" && a.preview.text)
      rows.push({
        ...base,
        status: "queued",
        note: `выйдет под свежим роликом: «${a.preview.text}»`,
        link: a.preview.video?.url || null,
      });
    else
      rows.push({
        ...base,
        status: "published",
        at: last,
        note: `комментариев вышло: ${a.commented ?? 0}${a.preview?.reason ? `; последний ролик — ${String(a.preview.reason).replace(/\s\d{4}-\d{2}-\d{2}T[\d:.]+Z/, "")}` : ""}`,
        link: a.preview?.video?.url || null,
      });
  }
  // правки канала — пакетами по десяткам постов: в общем списке по строке на статус (сколько ждёт, пропущено, выполнено за две
  // недели), построчно — страница «Правки канала»
  const editsHref = `${href("settings.status")}?log=edits#log`,
    recent = (r) => !r.at || now - Date.parse(r.at) <= RECENT_MS;
  const waiting = tgedit?.feed?.packages || [],
    skipped = (tgedit?.skipped || []).filter(recent),
    applied = (tgedit?.archive || []).filter(recent);
  const lastAt = (list) =>
    list
      .map((r) => r.at)
      .filter(Boolean)
      .sort()
      .pop() || null;
  if (waiting.length)
    rows.push({
      id: "edit:queued",
      channel: "edit",
      title: `Правки канала: ждут движка — ${waiting.length}`,
      networks: ["telegram"],
      at: null,
      status: "queued",
      note: waiting
        .slice(0, 5)
        .map((p) => p.package || p.id)
        .filter(Boolean)
        .join(", "),
      page: editsHref,
    });
  if (skipped.length)
    rows.push({
      id: "edit:error",
      channel: "edit",
      title: `Правки канала: пропущено — ${skipped.length}`,
      networks: ["telegram"],
      at: lastAt(skipped),
      status: "error",
      note: `движок к ним не вернётся, поправить — новым пакетом; причины: ${[...new Set(skipped.map((r) => why(r.reason || r.status)))].slice(0, 4).join(", ")}`,
      page: editsHref,
    });
  if (applied.length)
    rows.push({
      id: "edit:published",
      channel: "edit",
      title: `Правки канала: выполнено — ${applied.length}`,
      networks: ["telegram"],
      at: lastAt(applied),
      status: "published",
      note: `пакеты: ${[...new Set(applied.map((r) => r.package))].slice(0, 6).join(", ")}`,
      page: editsHref,
    });
  // опубликованное и снятое старше двух недель — уже история: её показывают страницы каналов
  const fresh = rows.filter(
    (r) => !["published", "closed"].includes(r.status) || !r.at || now - Date.parse(r.at) <= RECENT_MS,
  );
  const order = (r) => STATUS_ORDER.indexOf(r.status);
  return fresh.sort(
    (a, b) =>
      order(a) - order(b) ||
      (a.status === "published" || a.status === "closed"
        ? String(b.at || "").localeCompare(String(a.at || ""))
        : String(a.at || "9").localeCompare(String(b.at || "9"))),
  );
}
/** Ключ и отпечаток причины строки для отметки «закрыто» (acks.mjs): ошибка закрыта, пока её время или текст те же. */
export const closeKey = (r) =>
  `queue:${String(r.id)
    .replace(/[^\w.:-]/g, "_")
    .slice(0, 110)}`;
export const closeSig = (r) => String(r.at || r.note || "");
/** Ошибки, которые Тёма закрыл, уходят в «снято» и в счётчики не входят — одинаково в «Очереди» и на «Сегодня». */
export const applyClosed = (rows, acks = {}, now = Date.now()) =>
  rows.map((r) =>
    r.status === "error" && isHidden(acks?.[closeKey(r)], closeSig(r), now)
      ? { ...r, status: "closed", closed_error: true }
      : r,
  );
/** Сколько строк в каждом статусе (для вкладок-фильтров). */
export const countByStatus = (rows) =>
  Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length]));

/** Неделя календаря: понедельник недели дня from (или текущей) и семь дней со слотами и публикациями, у которых есть время. */
export function weekModel(rows, { now = Date.now(), from = "", slots = SLOTS } = {}) {
  const base = /^\d{4}-\d{2}-\d{2}$/.test(from) ? from : viennaDay(now).day;
  const wd = new Date(`${base}T12:00:00Z`).getUTCDay(),
    monday = addDays(base, -((wd + 6) % 7)),
    today = viennaDay(now).day;
  const days = Array.from({ length: 7 }, (_, i) => {
    const day = addDays(monday, i),
      w = (i + 1) % 7;
    const items = rows
      .filter((r) => r.at && r.status !== "closed" && viennaDay(Date.parse(r.at)).day === day)
      .sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return {
      day,
      label: `${WD[w]} ${day.slice(8)}.${day.slice(5, 7)}`,
      today: day === today,
      past: day < today,
      slot: slots.days.includes(w),
      items,
    };
  });
  return {
    slots,
    monday,
    prev: addDays(monday, -7),
    next: addDays(monday, 7),
    current: addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7)),
    days,
  };
}

// ---------- разметка ----------
const nets = (ids = []) => ids.map(networkName).map(esc).join(", ");
const post = (action, inner, cls = "") =>
  `<form method="post" action="${action}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
function actionsHtml(r, { connections = {} } = {}) {
  return (r.actions || [])
    .map(([kind, arg, rev]) => {
      if (kind === "cancel")
        return post(
          "/admin/autopost/cancel",
          `<input type="hidden" name="id" value="${esc(arg)}"><button type="submit" class="ghost">Снять</button>`,
        );
      if (kind === "retry")
        return `<a class="btn ghost" href="#new" title="Файл нужно выбрать заново: доступ к Диску выдаётся на час и не хранится">Повторить</a>`;
      if (kind === "connect")
        return `<a class="btn ghost" href="${esc(connections[arg]?.login_url || href("settings.connections"))}">Подключить</a>`;
      if (kind === "approve")
        return `${post("/admin/publish/approve", `<input type="hidden" name="id" value="${esc(arg)}"><input type="hidden" name="rev" value="${esc(rev)}"><input type="hidden" name="verdict" value="yes"><button type="submit">Одобрить</button>`)}<details class="pb-no"><summary class="btn ghost">Отклонить</summary>${post("/admin/publish/approve", `<input type="hidden" name="id" value="${esc(arg)}"><input type="hidden" name="verdict" value="no"><label class="fld"><span>Почему нет <b>*</b></span><input name="reason" required maxlength="300" placeholder="что поправить в тексте"></label><button type="submit" class="danger">Отклонить пост</button>`)}</details>`;
      return "";
    })
    .join("");
}
/** Выходы опубликованной записи: ссылки по сетям; у ролика и поста канала без известных адресов — серая метка, без выдумки. */
export const outputsHtml = (r) => {
  if (r.links?.length)
    return `<div class="pb-note muted pb-out">Выходы: ${r.links.map(([n, url]) => `<a class="pb-link" href="${esc(url)}" target="_blank" rel="noopener">${esc(networkName(n))} ${ARROW}</a>`).join(" ")}</div>`;
  return r.status === "published" && (r.channel === "video" || r.channel === "telegram")
    ? `<div class="pb-note muted pb-out"><span class="pb-nolink">ссылки нет</span></div>`
    : "";
};
function rowHtml(r, opts) {
  const [label, tone] = STATUSES[r.status] || [r.status, "off"];
  const time = r.at
    ? `<span class="mono">${when(r.at)}</span> <span class="muted">Вена</span>`
    : '<span class="muted">время не задано</span>';
  const text = r.text
    ? `<details class="pb-text"><summary>текст поста</summary><p>${esc(r.text)}</p></details>`
    : r.caption
      ? `<details class="pb-text"><summary>подпись${r.own?.length ? ` · своя для: ${nets(r.own)}` : ""}</summary><p>${esc(r.caption)}</p></details>`
      : "";
  // ошибку можно закрыть: строка уйдёт из списка и счётчиков и вернётся сама, если причина изменится (acks.mjs)
  const close =
    r.status === "error"
      ? post(
          "/admin/content/queue/close",
          `<input type="hidden" name="key" value="${esc(closeKey(r))}"><input type="hidden" name="sig" value="${esc(closeSig(r))}"><button type="submit" class="light" title="Убрать ошибку из списка: вернётся сама, если причина изменится">закрыть</button>`,
        )
      : "";
  const acts = `${actionsHtml(r, opts)}${close}`;
  const links = outputsHtml(r);
  return `<li class="pb-row s-${r.status}"><div class="pb-main"><div class="pb-title">${r.link ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.title)} ${ARROW}</a>` : r.page ? `<a href="${esc(r.page)}">${esc(r.title)}</a>` : `<b>${esc(r.title)}</b>`}</div>
<div class="pb-facts muted">${esc(CHANNELS[r.channel] || r.channel)} · ${nets(r.networks) || "сети не выбраны"} · ${time}</div>${r.note ? `<div class="pb-note${r.status === "error" ? " down" : " muted"}">${esc(r.note)}</div>` : ""}${links}${text}</div>
<div class="pb-side">${st(label, tone)}${acts ? `<div class="pb-act">${acts}</div>` : ""}</div></li>`;
}
export function listHtml(rows, opts = {}) {
  if (!rows.length) return "";
  const groups = STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s)]).filter(([, list]) => list.length);
  // опубликованное — справка: видно первые PUBLISHED_SHOWN, остальное — за «ещё N» (если статус не выбран фильтром)
  const cut = (s, list) =>
    s === "published" && !opts.full && list.length > PUBLISHED_SHOWN
      ? [list.slice(0, PUBLISHED_SHOWN), list.slice(PUBLISHED_SHOWN)]
      : [list, []];
  return groups
    .map(([s, list]) => {
      const [top, rest] = cut(s, list);
      return `<h3 class="pb-g">${esc(GROUP_TITLES[s])} <span class="muted">${list.length}</span></h3><ul class="pb-list">${top.map((r) => rowHtml(r, opts)).join("")}</ul>${rest.length ? `<details class="td-rest"><summary>ещё ${rest.length}</summary><ul class="pb-list">${rest.map((r) => rowHtml(r, opts)).join("")}</ul></details>` : ""}`;
    })
    .join("");
}
const GROUP_TITLES = {
  approval: "Ждут согласования",
  error: "Ошибки",
  queued: "В очереди",
  draft: "Черновики и выключенное",
  published: "Опубликовано за две недели",
};

/** Дни слотов словами, с понедельника: «пн, чт». */
const slotDays = (slots) =>
  [1, 2, 3, 4, 5, 6, 0]
    .filter((d) => slots.days.includes(d))
    .map((d) => WD[d])
    .join(", ");

/**
 * «Подхват с Диска»: новые ролики папки сами встают в очередь. Состояние одной строкой, «Проверить сейчас» и настройки —
 * папка, дни и окно слота, сети. Очередь не ответила — блока нет.
 */
/** Вход Google с правом Диска: адрес из «Подключений», а если их нет (источник не ответил) — прямой адрес входа воркера social. */
export const driveLogin = (conn = {}) => {
  const base = conn.youtube?.login_url || loginUrl("youtube");
  return `${base}${base.includes("?") ? "&" : "?"}drive=1`;
};
/** Refusals of a Drive check that a new login of Google with the right of the Drive cures (codes of the worker social). */
const DRIVE_LOGIN_CODES = new Set([
  "autopost.google_not_connected",
  "autopost.drive_scope_missing",
  "autopost.drive_read_denied",
  "autopost.google_token_rejected",
]);
/** Нужен ли вход с правом Диска: права нет или последняя проверка упёрлась в него. Одно определение — для строки сети и для блока.
 *  By the code: of the check itself or of the copy of one of its files (failed). */
export const driveNeed = (d) =>
  d?.access === false ||
  (!!d?.last && !d.last.ok && [d.last, ...(d.last.failed || [])].some((x) => DRIVE_LOGIN_CODES.has(x?.code)));
export const driveWhy = (text) => why(text);

export function driveHtml({ q, conn = {} }) {
  if (!q?.drive) return "";
  const d = q.drive,
    slots = slotsOf(q),
    last = d.last;
  const login = driveLogin(conn),
    need = driveNeed(d);
  const hint = "Нужна галочка «Просмотр файлов на Google Диске» на экране входа Google.";
  const enter = `<a class="btn" href="${esc(login)}">Войти в Google для Диска</a>`;
  const state = !d.folder_id
    ? alertBox(
        "info",
        "Папка Диска не задана",
        "Вставьте ссылку на папку с роликами в настройках ниже — новые файлы из неё будут вставать в очередь сами.",
      )
    : last && !last.ok && need
      ? alertBox("bad", "Последняя проверка Диска не удалась", `${esc(why(last.error))} ${esc(hint)}`, enter)
      : d.access === false
        ? alertBox("warn", "Нет доступа к Диску", `Вход Google сайта не может читать папку. ${esc(hint)}`, enter)
        : last && !last.ok
          ? alertBox("bad", "Последняя проверка Диска не удалась", esc(why(last.error)))
          : "";
  // Кнопка входа с правом Диска — в строке «Google Диск» таблицы сетей («Подключения»); здесь она только в плашке о неудачной проверке.
  const checked = last
    ? `Проверено <span class="mono">${when(last.at)}</span> — ${last.added?.length ? `в очередь: ${esc(last.added.join(", "))}` : "новых роликов нет"}.`
    : "Диск ещё не проверялся.";
  const day = (n) =>
    `<label class="pb-net"><input type="checkbox" name="days" value="${n}"${slots.days.includes(n) ? " checked" : ""}> <span>${WD[n]}</span></label>`;
  const net = (n) =>
    `<label class="pb-net"><input type="checkbox" name="networks" value="${esc(n.id)}"${(d.networks || []).includes(n.id) ? " checked" : ""}> <span>${esc(n.name)}</span></label>`;
  return `<section class="card pb-new" aria-label="Подхват с Диска">
<p class="muted">Новый ролик в папке Диска сам встаёт в очередь: один ролик на слот, новые файлы первыми; подпись — имя файла как есть, видео — без изменений. Диск проверяется раз в час. ${checked}</p>${state}
<div class="pb-act start">${post("/admin/autopost/check", `<button type="submit" class="ghost"${d.folder_id ? "" : " disabled"}>Проверить сейчас</button>`)}</div>
<details class="pb-own"${d.folder_id ? "" : " open"}><summary>Настройки: папка, слоты, сети</summary>
<form class="pb-form" method="post" action="/admin/autopost/settings">
<label class="fld"><span class="pb-l">Папка Google Диска</span><input name="folder" value="${esc(d.folder_id || "")}" maxlength="300" autocomplete="off" placeholder="https://drive.google.com/drive/folders/…"><small>Ссылка на папку или её id. В очередь идут файлы, которые появятся после сохранения; пусто — подхват выключен.</small></label>
<fieldset class="pb-nets"><legend class="pb-l">Дни слотов <b>*</b></legend>${[1, 2, 3, 4, 5, 6, 0].map(day).join("")}</fieldset>
<fieldset class="pb-when"><legend class="pb-l">Окно слота <b>*</b> <small class="muted">время по Вене</small></legend><label>с <input name="from" value="${esc(slots.from)}" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" aria-label="Начало слота, ЧЧ:ММ"> до <input name="to" value="${esc(slots.to)}" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" aria-label="Конец слота, ЧЧ:ММ"></label></fieldset>
<fieldset class="pb-nets"><legend class="pb-l">Сети для роликов с Диска <b>*</b></legend>${PUBLISH_NETWORKS.map(net).join("")}</fieldset>
<label class="pb-net"><input type="checkbox" name="publish" value="1"${q.publishing ? " checked" : ""}> <span>Публиковать ролики очереди в сети по расписанию</span></label>
<div class="savebar pb-save"><span class="what">Очередь пересчитается сразу.</span><button type="submit">Сохранить</button></div>
</form></details></section>`;
}

export function weekHtml(w, base) {
  const link = (monday, label) => `<a href="${base}?week=${monday}#week">${label}</a>`;
  const day = (d) => {
    const slot = d.slot
      ? `<span class="pb-slot" title="Окно публикаций по Вене: ${esc(slotDays(w.slots))}, ${w.slots.from}–${w.slots.to}">слот ${w.slots.from}–${w.slots.to}</span>`
      : "";
    const items = d.items
      .map((r) => {
        const [label, tone] = STATUSES[r.status];
        return `<li class="s-${r.status}"><span class="mono">${tm(r.at)}</span> ${esc(r.title)}<span class="muted"> · ${nets(r.networks)}</span> ${st(label, tone)}${r.status === "published" ? outputsHtml(r) : ""}</li>`;
      })
      .join("");
    return `<section class="pb-day${d.today ? " today" : ""}${d.past ? " past" : ""}${d.slot ? " has-slot" : ""}${d.items.length ? "" : " free"}" aria-label="${esc(d.label)}"><h3>${esc(d.label)}${d.today ? ' <span class="muted">сегодня</span>' : ""}</h3>${slot}${items ? `<ul>${items}</ul>` : `<p class="muted">${d.slot && !d.past ? "слот свободен" : "—"}</p>`}</section>`;
  };
  return `<section class="pb-week" id="week" aria-label="Неделя публикаций"><div class="pb-week-h"><h2>Неделя ${w.days[0].label.slice(3)} – ${w.days[6].label.slice(3)}</h2><p class="periods">${link(w.prev, "← раньше")}${w.monday === w.current ? "" : link(w.current, "эта неделя")}${link(w.next, "позже →")}</p></div><p class="muted">Время — по Вене. Подсвечены окна публикаций: ${esc(slotDays(w.slots))}, ${w.slots.from}–${w.slots.to}.</p><div class="pb-days">${w.days.map(day).join("")}</div></section>`;
}

/** Форма «Поставить публикацию»: файл с Диска → сети → подпись → время. conn — строки команды connections по id сети. */
export function formHtml({ q, conn = {}, now = Date.now() }) {
  const slots = slotsOf(q);
  const p = q?.picker || {};
  const usable = (id) => conn[id]?.connected === true;
  const known = Object.keys(conn).length > 0;
  const netRow = (n) => {
    const on = !known || usable(n.id);
    const state = on
      ? ""
      : `<small class="muted">не подключена · <a href="${esc(conn[n.id]?.login_url || href("settings.connections"))}">подключить</a></small>`;
    return `<label class="pb-net${on ? "" : " off"}"><input type="checkbox" name="networks" value="${esc(n.id)}"${on ? "" : " disabled"}> <span>${esc(n.name)}</span>${state}</label>`;
  };
  const slot = nextSlot(now, slots),
    today = todayAt(now);
  const own = PUBLISH_NETWORKS.filter((n) => !known || usable(n.id))
    .map(
      (n) =>
        `<label class="fld"><span>${esc(n.name)} <small>до ${fmtN(captionLimit(n.id))} знаков</small></span><textarea name="caption_${esc(n.id)}" rows="2" maxlength="${captionLimit(n.id)}" data-label="подпись ${esc(n.name)}" placeholder="как общая"></textarea></label>`,
    )
    .join("");
  const disabled = !q?.storage || !p.configured;
  return `<section class="card pb-new" id="new" aria-labelledby="h-new"><h2 class="first" id="h-new">Поставить публикацию</h2>
<form id="ap" class="pb-form" method="post" action="/admin/autopost" data-guard data-key="${esc(p.key || "")}" data-client="${esc(p.client_id || "")}" data-app="${esc(p.app_id || "")}" data-scope="${esc(p.scope || "")}">
<input type="hidden" name="file_id" value=""><input type="hidden" name="access_token" value="">
<div class="pb-step"><span class="pb-n" aria-hidden="true">1</span><div><span class="pb-l">Ролик с Google Диска <b>*</b></span><div class="pb-file"><button type="button" id="ap-pick" class="ghost ap-needs-js"${p.configured ? "" : " disabled"}>Выбрать на Диске</button><span id="ap-name" class="muted" role="status">файл не выбран</span></div>
<noscript><p class="muted">Выбор файла с Диска работает со скриптами браузера.</p></noscript></div></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">2</span><fieldset class="pb-nets"><legend class="pb-l">Сети <b>*</b></legend>${PUBLISH_NETWORKS.map(netRow).join("")}</fieldset></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">3</span><div><label class="fld"><span class="pb-l">Подпись — общая для всех сетей</span><textarea id="ap-cap" name="caption" rows="3" maxlength="5000" data-label="подпись"></textarea><small>В сеть уходит не длиннее её предела: Snapchat 250, X 280, Threads и Pinterest 500, Instagram и TikTok 2 200.</small></label>
<details class="pb-own"><summary>Своя подпись для сети</summary>${own || '<p class="muted">Нет подключённых сетей.</p>'}</details></div></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">4</span><fieldset class="pb-when"><legend class="pb-l">Когда <b>*</b> <small class="muted">время по Вене</small></legend>
${slot ? `<input type="hidden" name="slot_iso" value="${esc(slot)}"><label><input type="radio" name="when" value="slot" checked> ближайший слот — <b class="mono">${WD[viennaDay(Date.parse(slot)).wd]} ${when(slot)}</b></label>` : ""}
<label><input type="radio" name="when" value="today"${slot ? "" : " checked"}> ${esc(today.label)} — <b class="mono">${when(today.iso)}</b></label>
<label><input type="radio" name="when" value="custom"> своё время <input name="at_text" inputmode="numeric" autocomplete="off" pattern="\\d{1,2}\\.\\d{1,2}\\.\\d{4}[ ,]+\\d{1,2}[:.]\\d{2}" placeholder="ДД.ММ.ГГГГ ЧЧ:ММ" aria-label="Своё время публикации по Вене, ДД.ММ.ГГГГ ЧЧ:ММ" data-label="время"></label></fieldset></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">5</span><label class="pb-trial muted"><input type="checkbox" name="trial" value="1" disabled> Пробный режим: записать в журнал без отправки в сеть <small>— появится отдельной задачей, по умолчанию выключен</small></label></div>
<div class="savebar pb-save"><span class="what" id="ap-err" role="status">Ролик, сети и время — обязательны.</span><button type="submit" id="ap-go"${disabled ? " disabled" : ""}>Поставить в очередь</button></div>
</form></section>`;
}

export function queueView({
  q = null,
  drafts = null,
  autocomment = null,
  tgedit = null,
  connections = null,
  acks = {},
  errors = [],
  stale = [],
  status = "",
  week = "",
  msg = "",
  now = Date.now(),
}) {
  const current = "content.queue",
    base = href(current);
  const rows = applyClosed(publications({ autopost: q, drafts, autocomment, tgedit, now }), acks, now);
  const counts = countByStatus(rows);
  const closedRows = rows.filter((r) => r.closed_error);
  const closedHtml = closedRows.length
    ? `<details class="td-rest"><summary>Закрытые ошибки: ${closedRows.length}</summary><ul class="pb-list">${closedRows.map((r) => `<li class="pb-row s-closed"><div class="pb-main"><div class="pb-title"><b>${esc(r.title)}</b></div>${r.note ? `<div class="pb-note muted">${esc(r.note)}</div>` : ""}</div><div class="pb-side">${post("/admin/content/queue/reopen", `<input type="hidden" name="key" value="${esc(closeKey(r))}"><button type="submit" class="light">вернуть</button>`)}</div></li>`).join("")}</ul></details>`
    : "";
  const conn = Object.fromEntries((connections?.rows || []).map((r) => [r.id, r]));
  const head = pageHead({
    title: "Очередь публикаций",
    lead: "Всё, что уходит в сети, одним списком: ролики, посты в Telegram, автокомментарии и правки канала. Статусы одни для всех: ждёт согласования, в очереди, опубликовано, ошибка.",
    actions: `<a class="btn" href="#new">Поставить публикацию</a>`,
    dev: `Источники — команды <code>autopost_queue</code>, <code>post_drafts</code>, <code>autocomment</code>, <code>tgedit</code>, <code>connections</code>; записи — <code>autopost_add</code>, <code>autopost_cancel</code>, <code>autopost_check</code>, <code>autopost_settings</code>, <code>post_approve</code>. ${jsonLink("autopost_queue")}, ${jsonLink("post_drafts")}. Хранилище роликов — привязка R2 <code>AUTOPOST</code> воркера social (<code>docs/DEPLOY.md</code>); ключи Google Picker — <code>docs/SECRETS.md</code>.`,
  });
  const failed = `${errors.length ? alertBox("warn", "Часть источников не ответила", `${errors.map(esc).join("; ")}. <a href="${base}">Повторить</a>`) : ""}${staleNote(stale, `${base}?fresh=1`)}`;
  const warns = q
    ? [
        q.publishing === false &&
          alertBox(
            "info",
            "Публикация роликов в сети выключена",
            `Ролик копируется в хранилище и ждёт в очереди. Включается галочкой в настройках подхвата с Диска — <a href="${href("settings.connections")}#drive">Подключения</a>; там же видно, у каких сетей есть право публикации.`,
          ),
        !q.storage && alertBox("warn", "Хранилище роликов не подключено", "Поставить ролик в очередь пока нельзя."),
        !q.picker?.configured &&
          alertBox(
            "warn",
            "Выбор файла с Диска не настроен",
            `Не хватает: ${esc((q.picker?.missing || []).map((k) => PICKER_PARTS[k] ?? k).join(", "))}. Пока это не сделано, кнопка «Выбрать на Диске» недоступна.`,
          ),
      ]
        .filter(Boolean)
        .join("")
    : "";
  const filter = STATUS_ORDER.includes(status) ? status : "";
  const nav = tabs(
    [
      [base, "Все", rows.filter((r) => r.status !== "closed").length],
      ...STATUS_ORDER.filter((s) => counts[s] || s === filter).map((s) => [
        `${base}?status=${s}`,
        GROUP_TITLES[s].replace(" за две недели", ""),
        counts[s],
      ]),
    ],
    filter ? `${base}?status=${filter}` : base,
    "Статус публикаций",
  );
  const shown = rows.filter((r) => (filter ? r.status === filter : r.status !== "closed"));
  const list = shown.length
    ? listHtml(shown, { connections: conn, full: !!filter })
    : empty(
        filter ? "В этом статусе пусто" : "Публикаций пока нет",
        "Поставьте ролик с Диска в очередь: сети, время, подпись.",
        ["#new", "Поставить публикацию"],
      );
  const body = `${head}${failed}${warns}${weekHtml(weekModel(rows, { now, from: week, slots: slotsOf(q) }), base)}<h2 id="list">Все публикации</h2>${nav}${list}${closedHtml}${formHtml({ q, conn, now })}
<p class="muted">Подхват роликов с Диска и права публикации в сети — в <a href="${href("settings.connections")}#drive">Подключениях</a>; готовые посты канала по каждому скетчу — в <a href="${href("content.video.posts")}">Видео</a>; что движок сделал с постами — в <a href="${href("settings.status")}?log=edits#log">журнале «Состояния»</a>.</p>`;
  return shell({
    title: "Очередь публикаций",
    body,
    current,
    msg,
    head: `<script src="/admin/autopost.js" defer></script>`,
  });
}

export const queuePage = (opts) =>
  new Response(queueView(opts), {
    status: 200,
    headers: opts.timing ? { ...HEADERS, "Server-Timing": opts.timing } : HEADERS,
  });
