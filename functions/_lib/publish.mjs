// Content → Queue (/admin/content/queue/) — everything that goes to the networks in one model «sketch × network × time × status».
// It joins four former systems: the video queue for eight networks, the Telegram poster with drafts and approval, the auto-comment
// under a new video, and channel edits. Here they are one list with one set of statuses: draft · awaiting approval · queued ·
// published · error. Data — the existing commands autopost_queue, post_drafts, autocomment, tgedit and connections; writes —
// autopost_add, autopost_cancel, autopost_check, autopost_settings, post_approve (forms — the router's FORMS table). Videos from Drive
// enter the queue by themselves: the «Drive pickup» block (driveHtml) — folder, slots and networks; the slot rule is
// shared/slots.mjs, the social worker returns the schedule (the queue's schedule field).
// Publishing to networks is turned on by a checkbox in the same settings; a video shows links to published posts and the reason per
// network where it failed; which networks the service supports and whether the sign-in has the publish right is the «Publishing»
// column in «Connections». File choice is Google Picker with the drive.file right, run by the external script public/admin/autopost.js
// (CSP: scripts as files only; Google only on this page). Time is always Vienna, «ДД.ММ.ГГГГ, ЧЧ:ММ» (when from html.mjs); the caption
// is shared and per network with its limit.
import { esc, plain, fmtN, when, whenDay, shell, ARROW, TZ } from "./html.mjs";
import { href } from "./nav.mjs";
import { pageHead, jsonLink, alertBox, empty, st, tabs, staleNote } from "./components.mjs";
import { PUBLISH_NETWORKS, PUBLISH_IDS, networkName, captionLimit } from "../../shared/networks.mjs";
import { DEFAULT_SCHEDULE, zonedParts, zonedMs, nextSlotStart } from "../../shared/slots.mjs";
import { TELEGRAM_CHANNEL } from "../../shared/site.mjs";
import { loginUrl } from "../../shared/connections.mjs";
import { addDays } from "../../shared/days.mjs";
import { isHidden } from "./acks.mjs";
import { t } from "../../shared/phrases/admin.mjs";

// Only this page allows Google scripts and windows (Picker and Google Identity Services sign-in); the rest of the admin does not.
// Referrer carries the site address: the Picker key is restricted by HTTP referrer, without it Google answers «key not accepted».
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

/** Publication statuses — one set for all channels: [label, chip tone]. closed — withdrawn or rejected: in the list only in history. */
// the label is a phrase read when it is asked for (the language of the request), the tone is data
export const STATUSES = {
  get approval() {
    return [t("publish.statusApproval"), "warn"];
  },
  get error() {
    return [t("publish.statusError"), "bad"];
  },
  get queued() {
    return [t("publish.statusQueued"), "info"];
  },
  get draft() {
    return [t("publish.statusDraft"), "off"];
  },
  get published() {
    return [t("publish.statusPublished"), "ok"];
  },
  get closed() {
    return [t("publish.statusClosed"), "off"];
  },
};
/** Display order: what needs action first. */
export const STATUS_ORDER = ["approval", "error", "queued", "draft", "published"];
export const CHANNELS = {
  get video() {
    return t("publish.channelVideo");
  },
  get telegram() {
    return t("publish.channelTelegram");
  },
  get comment() {
    return t("publish.channelComment");
  },
  get edit() {
    return t("publish.channelEdit");
  },
};
/** What the file picker lacks: the worker social names it by key (picker.missing), the page by these words. */
export const PICKER_PARTS = {
  get picker_key() {
    return t("publish.pickerKey");
  },
  get oauth_client() {
    return t("publish.oauthClient");
  },
};
/** Publishing slots until the worker returns its own: Monday and Thursday 17:00–19:00 Vienna time (shared/slots.mjs). */
export const SLOTS = DEFAULT_SCHEDULE;
/** The slot schedule from the queue answer (changed in «Drive pickup»); the queue did not answer — the default schedule. */
export const slotsOf = (q) => (q?.schedule?.days?.length ? q.schedule : SLOTS);
const RECENT_MS = 14 * 86_400_000;
/** How many published items are visible at once in the common list. */
export const PUBLISHED_SHOWN = 5;

// ---------- Vienna time ----------
const parts = (ms) => zonedParts(ms, TZ);
/** The moment (ms) for a Vienna wall-clock time (conversion — shared/slots.mjs). */
export const viennaMs = (y, mo, d, h = 0, mi = 0) => zonedMs(TZ, y, mo, d, h, mi);
/** «03.12.2026 17:00» (Vienna) → ISO; not parsed or the date is not in the calendar — null. */
export function parseVienna(text) {
  const m = String(text ?? "")
    .trim()
    .match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})[ ,T]+(\d{1,2})[:.](\d{2})$/);
  if (!m) return null;
  const [d, mo, y, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const ms = viennaMs(y, mo, d, h, mi),
    p = parts(ms);
  return p.d === d && p.mo === mo && p.y === y ? new Date(ms).toISOString() : null;
}
const pad = (n) => String(n).padStart(2, "0");
/** A Vienna day: { y, mo, d, wd (0 — Sun), day: «YYYY-MM-DD» }. */
export const viennaDay = (ms) => {
  const p = parts(ms);
  return { ...p, day: `${p.y}-${pad(p.mo)}-${pad(p.d)}` };
};
const dayMs = (day, h = 0, mi = 0) => {
  const [y, mo, d] = day.split("-").map(Number);
  return viennaMs(y, mo, d, h, mi);
};
/** Start of the nearest publishing slot (ISO): a running slot comes first, as in the Drive pickup (shared/slots.mjs). */
export const nextSlot = (now = Date.now(), slots = SLOTS) => nextSlotStart(slots, now, TZ);
/** «Today at 17:00»; if it has passed — tomorrow at 17:00: { iso, label }. */
export function todayAt(now = Date.now(), hour = 17) {
  const today = viennaDay(now).day,
    ms = dayMs(today, hour);
  return ms > now
    ? { iso: new Date(ms).toISOString(), label: t("publish.todayAt", { time: `${pad(hour)}:00` }) }
    : {
        iso: new Date(dayMs(addDays(today, 1), hour)).toISOString(),
        label: t("publish.tomorrowAt", { time: `${pad(hour)}:00` }),
      };
}
/** Publishing time from the form: when — slot · today · custom (at_text «ДД.ММ.ГГГГ ЧЧ:ММ» Vienna); the former at_iso and at fields as before. */
export function publishAt(form, now = Date.now()) {
  const kind = form?.get?.("when");
  // the slot was computed by the page from the queue schedule (slot_iso); without it — by the default schedule
  if (kind === "slot") return form.get("slot_iso") || nextSlot(now) || "";
  if (kind === "today") return todayAt(now).iso;
  if (kind === "custom") return parseVienna(form.get("at_text")) || "";
  return form?.get?.("at_iso") || form?.get?.("at") || "";
}
/** A network's own caption from the caption_<network> fields: non-empty ones only. */
export const ownCaptions = (form) =>
  Object.fromEntries(
    PUBLISH_IDS.map((id) => [id, String(form?.get?.(`caption_${id}`) ?? "").trim()]).filter(([, text]) => text),
  );

// ---------- model ----------
// weekdays by Date#getDay (0 — Sunday): phrase keys, read where the day is written
const WD = [
  "publish.wdSun",
  "publish.wdMon",
  "publish.wdTue",
  "publish.wdWed",
  "publish.wdThu",
  "publish.wdFri",
  "publish.wdSat",
];
const weekday = (n) => t(WD[n]);
const dmy = whenDay;
const tm = (iso) => when(iso, { hour: "2-digit", minute: "2-digit" });
/** The error reason in human terms: markup stripped, empty is said so. */
const why = (text) => plain(text || "").trim() || t("publish.noReason");
// the state of a post in a network (stored value → phrase key)
const POST_STATE = {
  pending: "publish.postPending",
  processing: "publish.postProcessing",
  published: "publish.postPublished",
  error: "publish.postError",
  skipped: "publish.postSkipped",
};
/** A video's published posts: [[network, address]] — for links in a queue row. */
const postLinks = (x) =>
  (x.networks || [])
    .filter((n) => x.posts?.[n]?.status === "published" && /^https:\/\//.test(x.posts[n].url || ""))
    .map((n) => [n, x.posts[n].url]);
/**
 * Outputs of a Telegram post: channel post addresses (id from post_drafts → decided → posts) and links to the video on networks
 * (post_drafts → links) — only what the command returned; an address is never made up. Order: Telegram, then networks from the reference.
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
/** Publishing progress per network in one line: «YouTube — вышел; Facebook — ошибка (причина)». */
const postStates = (x) =>
  (x.networks || [])
    .filter((n) => x.posts?.[n])
    .map((n) => {
      const p = x.posts[n];
      return `${networkName(n)} — ${POST_STATE[p.status] ? t(POST_STATE[p.status]) : p.status}${p.status !== "published" && p.error ? ` (${why(p.error)})` : ""}`;
    })
    .join("; ");

/**
 * One publication list from four sources. A row: { id, channel, title, networks, at (ISO or null), status, note, actions: [...] }.
 * Each source is optional: if it did not answer, its rows are absent and the page says what is missing.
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
    const title = x.name || t("publish.driveVideo");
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
      }); // some networks are already out — «Retry» would post the video there a second time
    else if (x.status === "published")
      rows.push({ ...base, status: "published", note: postStates(x), links: postLinks(x) });
    else if (x.status === "publishing")
      rows.push({
        ...base,
        status: "queued",
        note: t("publish.publishing", { states: postStates(x) || t("publish.notStarted") }),
        links: postLinks(x),
      });
    else if (x.status === "cancelled")
      rows.push({ ...base, status: "closed", note: t("publish.cancelled"), at: x.updated_at || x.at });
    else
      rows.push({
        ...base,
        status: "queued",
        note: [
          x.source === "drive" && t("publish.fromDrive"),
          x.status === "copying" ? t("publish.copying") : autopost.publishing === false ? t("publish.storedOff") : "",
          x.hold, // a refusal of the worker: its phrase as a line, put in by call() (shared/phrases/refusals.mjs → spoken)
        ]
          .filter(Boolean)
          .join("; "),
        actions: [["cancel", x.id]],
      });
  }
  // channel posts about new videos: awaiting decision and recent decisions (command post_drafts); the text is shown as a reader sees it
  for (const d of [...(drafts?.drafts || []), ...(drafts?.decided || [])]) {
    const base = {
      id: `telegram:${d.id}`,
      channel: "telegram",
      title: d.title || t("publish.newVideoPost"),
      networks: ["telegram"],
      at: d.at || null,
      text: d.plain || "",
    };
    if (d.status === "pending")
      rows.push({
        ...base,
        status: "approval",
        note: t("publish.draftPending"),
        actions: [["approve", d.id, d.rev]],
      });
    else if (d.status === "yes" || d.status === "scheduled")
      rows.push({
        ...base,
        status: "queued",
        // a planned post waits for its hour: the row carries that hour, not the moment of "yes"
        ...(d.status === "scheduled" ? { at: d.publish_at || base.at } : {}),
        // a post the owner edited in Telegram is closed to the site until he releases it (command post_release)
        ...(d.edited_in_telegram
          ? {
              note: t("publish.editedInTelegram", { at: when(d.edited_in_telegram) }),
              actions: [["release", d.id]],
            }
          : { note: d.by ? t("publish.approvedBy", { by: d.by }) : t("publish.approved") }),
      });
    else if (d.status === "stuck")
      rows.push({
        ...base,
        status: "error",
        note: d.by ? t("publish.stuckBy", { by: d.by }) : t("publish.stuck"),
      });
    else if (d.status === "published")
      rows.push({
        ...base,
        status: "published",
        at: d.published_at || d.at,
        note: d.posts?.length
          ? d.posts.length > 1
            ? t("publish.channelPosts", { posts: d.posts.join(", ") })
            : t("publish.channelPost", { posts: d.posts.join(", ") })
          : t("publish.inChannel"),
        links: draftLinks(d),
      });
    else if (d.left_in_telegram)
      // withdrawn on the site, yet its message still waits in Telegram: a double goes out unless the owner removes it
      rows.push({
        ...base,
        status: "error",
        note: d.telegram_msg ? t("publish.leftInTelegramMsg", { msg: d.telegram_msg }) : t("publish.leftInTelegram"),
      });
    else
      rows.push({
        ...base,
        status: "closed",
        note: d.reason ? t("publish.rejectedFor", { reason: d.reason }) : t("publish.rejected"),
      });
  }
  for (const [net, a] of Object.entries(autocomment?.networks || {})) {
    const base = {
      id: `comment:${net}`,
      channel: "comment",
      title: t("publish.question"),
      networks: [net],
      at: null,
    };
    const last =
      Object.values(a.used || {})
        .sort()
        .pop() || null;
    if (!a.connected) rows.push({ ...base, status: "error", note: t("publish.netOff"), actions: [["connect", net]] });
    else if (!a.can_comment)
      rows.push({
        ...base,
        status: "error",
        note: t("publish.noCommentRight"),
        actions: [["connect", net]],
      });
    else if (!a.enabled) rows.push({ ...base, status: "draft", note: t("publish.commentOff") });
    else if (a.preview?.action === "dry-run" && a.preview.text)
      rows.push({
        ...base,
        status: "queued",
        note: t("publish.commentNext", { text: a.preview.text }),
        link: a.preview.video?.url || null,
      });
    else
      rows.push({
        ...base,
        status: "published",
        at: last,
        note: `${t("publish.commentsOut", { count: a.commented ?? 0 })}${a.preview?.reason ? `; ${t("publish.lastVideo", { reason: String(a.preview.reason).replace(/\s\d{4}-\d{2}-\d{2}T[\d:.]+Z/, "") })}` : ""}`,
        link: a.preview?.video?.url || null,
      });
  }
  // channel edits come in batches of tens of posts: in the common list one row per status (how many wait, skipped, done in two
  // weeks), line by line — the «Channel edits» page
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
      title: t("publish.editsWaiting", { count: waiting.length }),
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
      title: t("publish.editsSkipped", { count: skipped.length }),
      networks: ["telegram"],
      at: lastAt(skipped),
      status: "error",
      note: t("publish.editsSkippedNote", {
        reasons: [...new Set(skipped.map((r) => why(r.reason || r.status)))].slice(0, 4).join(", "),
      }),
      page: editsHref,
    });
  if (applied.length)
    rows.push({
      id: "edit:published",
      channel: "edit",
      title: t("publish.editsApplied", { count: applied.length }),
      networks: ["telegram"],
      at: lastAt(applied),
      status: "published",
      note: t("publish.packages", { packages: [...new Set(applied.map((r) => r.package))].slice(0, 6).join(", ") }),
      page: editsHref,
    });
  // published and withdrawn older than two weeks are history: the channel pages show it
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
/** Key and fingerprint of a row's cause for the «closed» mark (acks.mjs): an error stays closed while its time or text are the same. */
export const closeKey = (r) =>
  `queue:${String(r.id)
    .replace(/[^\w.:-]/g, "_")
    .slice(0, 110)}`;
export const closeSig = (r) => String(r.at || r.note || "");
/** Errors Tyoma closed go to «withdrawn» and are not counted — the same in Queue and on Today. */
export const applyClosed = (rows, acks = {}, now = Date.now()) =>
  rows.map((r) =>
    r.status === "error" && isHidden(acks?.[closeKey(r)], closeSig(r), now)
      ? { ...r, status: "closed", closed_error: true }
      : r,
  );
/** How many rows per status (for filter tabs). */
export const countByStatus = (rows) =>
  Object.fromEntries(STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s).length]));

/** A calendar week: Monday of the week of day from (or the current one) and seven days with slots and publications that have a time. */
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
      label: `${weekday(w)} ${day.slice(8)}.${day.slice(5, 7)}`,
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

// ---------- markup ----------
const nets = (ids = []) => ids.map(networkName).map(esc).join(", ");
const post = (action, inner, cls = "") =>
  `<form method="post" action="${action}"${cls ? ` class="${cls}"` : ""}>${inner}</form>`;
function actionsHtml(r, { connections = {} } = {}) {
  return (r.actions || [])
    .map(([kind, arg, rev]) => {
      if (kind === "cancel")
        return post(
          "/admin/autopost/cancel",
          `<input type="hidden" name="id" value="${esc(arg)}"><button type="submit" class="ghost">${t("publish.cancel")}</button>`,
        );
      if (kind === "retry")
        return `<a class="btn ghost" href="#new" title="${t("publish.retryHint")}">${t("publish.retry")}</a>`;
      if (kind === "connect")
        return `<a class="btn ghost" href="${esc(connections[arg]?.login_url || href("settings.connections"))}">${t("publish.connect")}</a>`;
      if (kind === "release")
        return post(
          "/admin/publish/release",
          `<input type="hidden" name="id" value="${esc(arg)}"><button type="submit" class="ghost" title="${t("publish.releaseHint")}">${t("publish.release")}</button>`,
        );
      if (kind === "approve")
        return `${post("/admin/publish/approve", `<input type="hidden" name="id" value="${esc(arg)}"><input type="hidden" name="rev" value="${esc(rev)}"><input type="hidden" name="verdict" value="yes"><button type="submit">${t("publish.approve")}</button>`)}<details class="pb-no"><summary class="btn ghost">${t("publish.reject")}</summary>${post("/admin/publish/approve", `<input type="hidden" name="id" value="${esc(arg)}"><input type="hidden" name="verdict" value="no"><label class="fld"><span>${t("publish.whyNot")} <b>*</b></span><input name="reason" required maxlength="300" placeholder="${t("publish.whyNotPlaceholder")}"></label><button type="submit" class="danger">${t("publish.rejectPost")}</button>`)}</details>`;
      return "";
    })
    .join("");
}
/** Outputs of a published record: links per network; a video or channel post without known addresses gets a grey mark, nothing made up. */
export const outputsHtml = (r) => {
  if (r.links?.length)
    return `<div class="pb-note muted pb-out">${t("publish.outputs", { links: r.links.map(([n, url]) => `<a class="pb-link" href="${esc(url)}" target="_blank" rel="noopener">${esc(networkName(n))} ${ARROW}</a>`).join(" ") })}</div>`;
  return r.status === "published" && (r.channel === "video" || r.channel === "telegram")
    ? `<div class="pb-note muted pb-out"><span class="pb-nolink">${t("publish.noLink")}</span></div>`
    : "";
};
function rowHtml(r, opts) {
  const [label, tone] = STATUSES[r.status] || [r.status, "off"];
  const time = r.at
    ? `<span class="mono">${when(r.at)}</span> <span class="muted">${t("publish.vienna")}</span>`
    : `<span class="muted">${t("publish.noTime")}</span>`;
  const text = r.text
    ? `<details class="pb-text"><summary>${t("publish.postText")}</summary><p>${esc(r.text)}</p></details>`
    : r.caption
      ? `<details class="pb-text"><summary>${t("publish.caption")}${r.own?.length ? ` · ${t("publish.ownFor", { nets: nets(r.own) })}` : ""}</summary><p>${esc(r.caption)}</p></details>`
      : "";
  // an error can be closed: the row leaves the list and counters and comes back by itself if the cause changes (acks.mjs)
  const close =
    r.status === "error"
      ? post(
          "/admin/content/queue/close",
          `<input type="hidden" name="key" value="${esc(closeKey(r))}"><input type="hidden" name="sig" value="${esc(closeSig(r))}"><button type="submit" class="light" title="${t("publish.closeHint")}">${t("publish.close")}</button>`,
        )
      : "";
  const acts = `${actionsHtml(r, opts)}${close}`;
  const links = outputsHtml(r);
  return `<li class="pb-row s-${r.status}"><div class="pb-main"><div class="pb-title">${r.link ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.title)} ${ARROW}</a>` : r.page ? `<a href="${esc(r.page)}">${esc(r.title)}</a>` : `<b>${esc(r.title)}</b>`}</div>
<div class="pb-facts muted">${esc(CHANNELS[r.channel] || r.channel)} · ${nets(r.networks) || t("publish.noNetworks")} · ${time}</div>${r.note ? `<div class="pb-note${r.status === "error" ? " down" : " muted"}">${esc(r.note)}</div>` : ""}${links}${text}</div>
<div class="pb-side">${st(label, tone)}${acts ? `<div class="pb-act">${acts}</div>` : ""}</div></li>`;
}
export function listHtml(rows, opts = {}) {
  if (!rows.length) return "";
  const groups = STATUS_ORDER.map((s) => [s, rows.filter((r) => r.status === s)]).filter(([, list]) => list.length);
  // published items are for reference: the first PUBLISHED_SHOWN are visible, the rest behind «N more» (unless the status is filtered)
  const cut = (s, list) =>
    s === "published" && !opts.full && list.length > PUBLISHED_SHOWN
      ? [list.slice(0, PUBLISHED_SHOWN), list.slice(PUBLISHED_SHOWN)]
      : [list, []];
  return groups
    .map(([s, list]) => {
      const [top, rest] = cut(s, list);
      return `<h3 class="pb-g">${esc(t(GROUP_TITLES[s]))} <span class="muted">${list.length}</span></h3><ul class="pb-list">${top.map((r) => rowHtml(r, opts)).join("")}</ul>${rest.length ? `<details class="td-rest"><summary>${t("publish.moreN", { count: rest.length })}</summary><ul class="pb-list">${rest.map((r) => rowHtml(r, opts)).join("")}</ul></details>` : ""}`;
    })
    .join("");
}
// the heading of a group of the list (status → phrase key); a tab names the published ones without «over two weeks»
const GROUP_TITLES = {
  approval: "publish.groupApproval",
  error: "publish.groupError",
  queued: "publish.groupQueued",
  draft: "publish.groupDraft",
  published: "publish.groupPublished",
};
const TAB_TITLES = { ...GROUP_TITLES, published: "publish.tabPublished" };

/** Slot days in words, from Monday: «пн, чт». */
const slotDays = (slots) =>
  [1, 2, 3, 4, 5, 6, 0]
    .filter((d) => slots.days.includes(d))
    .map((d) => weekday(d))
    .join(", ");

/**
 * «Drive pickup»: new videos in the folder join the queue by themselves. State in one line, «Check now» and settings —
 * folder, days and slot window, networks. The queue did not answer — no block.
 */
/** Google sign-in with the Drive right: the address from «Connections», and if there are none (the source did not answer) — the social worker's direct sign-in address. */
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
/** Whether a sign-in with the Drive right is needed: no right, or the last check hit it. One definition for the network row and the block.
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
  const hint = t("publish.driveHint");
  const enter = `<a class="btn" href="${esc(login)}">${t("publish.driveLogin")}</a>`;
  const state = !d.folder_id
    ? alertBox("info", t("publish.noFolder"), t("publish.noFolderText"))
    : last && !last.ok && need
      ? alertBox("bad", t("publish.driveCheckFailed"), `${esc(why(last.error))} ${esc(hint)}`, enter)
      : d.access === false
        ? alertBox("warn", t("publish.noDriveAccess"), `${t("publish.cannotRead")} ${esc(hint)}`, enter)
        : last && !last.ok
          ? alertBox("bad", t("publish.driveCheckFailed"), esc(why(last.error)))
          : "";
  // The Drive sign-in button is in the «Google Drive» row of the networks table («Connections»); here only in the failed-check banner.
  const checked = last
    ? t("publish.checkedHtml", {
        date: when(last.at),
        result: last.added?.length
          ? t("publish.added", { files: esc(last.added.join(", ")) })
          : t("publish.nothingNew"),
      })
    : t("publish.neverChecked");
  const day = (n) =>
    `<label class="pb-net"><input type="checkbox" name="days" value="${n}"${slots.days.includes(n) ? " checked" : ""}> <span>${weekday(n)}</span></label>`;
  const net = (n) =>
    `<label class="pb-net"><input type="checkbox" name="networks" value="${esc(n.id)}"${(d.networks || []).includes(n.id) ? " checked" : ""}> <span>${esc(n.name)}</span></label>`;
  return `<section class="card pb-new" aria-label="${t("publish.driveSection")}">
<p class="muted">${t("publish.driveIntro")} ${checked}</p>${state}
<div class="pb-act start">${post("/admin/autopost/check", `<button type="submit" class="ghost"${d.folder_id ? "" : " disabled"}>${t("publish.checkNow")}</button>`)}</div>
<details class="pb-own"${d.folder_id ? "" : " open"}><summary>${t("publish.driveSettings")}</summary>
<form class="pb-form" method="post" action="/admin/autopost/settings">
<label class="fld"><span class="pb-l">${t("publish.folder")}</span><input name="folder" value="${esc(d.folder_id || "")}" maxlength="300" autocomplete="off" placeholder="https://drive.google.com/drive/folders/…"><small>${t("publish.folderHint")}</small></label>
<fieldset class="pb-nets"><legend class="pb-l">${t("publish.slotDays")} <b>*</b></legend>${[1, 2, 3, 4, 5, 6, 0].map(day).join("")}</fieldset>
<fieldset class="pb-when"><legend class="pb-l">${t("publish.slotWindow")} <b>*</b> <small class="muted">${t("publish.viennaTime")}</small></legend><label>${t("publish.fromTo", { from: `<input name="from" value="${esc(slots.from)}" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" aria-label="${t("publish.slotStart")}">`, to: `<input name="to" value="${esc(slots.to)}" required inputmode="numeric" pattern="\\d{1,2}:\\d{2}" aria-label="${t("publish.slotEnd")}">` })}</label></fieldset>
<fieldset class="pb-nets"><legend class="pb-l">${t("publish.driveNetworks")} <b>*</b></legend>${PUBLISH_NETWORKS.map(net).join("")}</fieldset>
<label class="pb-net"><input type="checkbox" name="publish" value="1"${q.publishing ? " checked" : ""}> <span>${t("publish.publishOn")}</span></label>
<div class="savebar pb-save"><span class="what">${t("publish.recount")}</span><button type="submit">${t("publish.save")}</button></div>
</form></details></section>`;
}

export function weekHtml(w, base) {
  const link = (monday, label) => `<a href="${base}?week=${monday}#week">${label}</a>`;
  const day = (d) => {
    const slot = d.slot
      ? `<span class="pb-slot" title="${t("publish.slotWindowHint", { days: esc(slotDays(w.slots)), from: w.slots.from, to: w.slots.to })}">${t("publish.slot", { from: w.slots.from, to: w.slots.to })}</span>`
      : "";
    const items = d.items
      .map((r) => {
        const [label, tone] = STATUSES[r.status];
        return `<li class="s-${r.status}"><span class="mono">${tm(r.at)}</span> ${esc(r.title)}<span class="muted"> · ${nets(r.networks)}</span> ${st(label, tone)}${r.status === "published" ? outputsHtml(r) : ""}</li>`;
      })
      .join("");
    return `<section class="pb-day${d.today ? " today" : ""}${d.past ? " past" : ""}${d.slot ? " has-slot" : ""}${d.items.length ? "" : " free"}" aria-label="${esc(d.label)}"><h3>${esc(d.label)}${d.today ? ` <span class="muted">${t("publish.today")}</span>` : ""}</h3>${slot}${items ? `<ul>${items}</ul>` : `<p class="muted">${d.slot && !d.past ? t("publish.slotFree") : "—"}</p>`}</section>`;
  };
  // the day and month of a day of the week («30.11»), as its label writes them after the weekday
  const dm = (d) => `${d.day.slice(8)}.${d.day.slice(5, 7)}`;
  return `<section class="pb-week" id="week" aria-label="${t("publish.weekLabel")}"><div class="pb-week-h"><h2>${t("publish.week", { from: dm(w.days[0]), to: dm(w.days[6]) })}</h2><p class="periods">${link(w.prev, t("publish.earlier"))}${w.monday === w.current ? "" : link(w.current, t("publish.thisWeek"))}${link(w.next, t("publish.later"))}</p></div><p class="muted">${t("publish.weekNote", { days: esc(slotDays(w.slots)), from: w.slots.from, to: w.slots.to })}</p><div class="pb-days">${w.days.map(day).join("")}</div></section>`;
}

/** The «Schedule a publication» form: file from Drive → networks → caption → time. conn — rows of the connections command by network id. */
export function formHtml({ q, conn = {}, now = Date.now() }) {
  const slots = slotsOf(q);
  const p = q?.picker || {};
  const usable = (id) => conn[id]?.connected === true;
  const known = Object.keys(conn).length > 0;
  const netRow = (n) => {
    const on = !known || usable(n.id);
    const state = on
      ? ""
      : `<small class="muted">${t("publish.notConnected")} · <a href="${esc(conn[n.id]?.login_url || href("settings.connections"))}">${t("publish.connectLower")}</a></small>`;
    return `<label class="pb-net${on ? "" : " off"}"><input type="checkbox" name="networks" value="${esc(n.id)}"${on ? "" : " disabled"}> <span>${esc(n.name)}</span>${state}</label>`;
  };
  const slot = nextSlot(now, slots),
    today = todayAt(now);
  const own = PUBLISH_NETWORKS.filter((n) => !known || usable(n.id))
    .map(
      (n) =>
        `<label class="fld"><span>${esc(n.name)} <small>${t("publish.upTo", { count: fmtN(captionLimit(n.id)) })}</small></span><textarea name="caption_${esc(n.id)}" rows="2" maxlength="${captionLimit(n.id)}" data-label="${t("publish.captionOf", { name: esc(n.name) })}" placeholder="${t("publish.asCommon")}"></textarea></label>`,
    )
    .join("");
  const disabled = !q?.storage || !p.configured;
  return `<section class="card pb-new" id="new" aria-labelledby="h-new"><h2 class="first" id="h-new">${t("publish.addPublication")}</h2>
<form id="ap" class="pb-form" method="post" action="/admin/autopost" data-guard data-key="${esc(p.key || "")}" data-client="${esc(p.client_id || "")}" data-app="${esc(p.app_id || "")}" data-scope="${esc(p.scope || "")}">
<input type="hidden" name="file_id" value=""><input type="hidden" name="access_token" value="">
<div class="pb-step"><span class="pb-n" aria-hidden="true">1</span><div><span class="pb-l">${t("publish.videoFromDrive")} <b>*</b></span><div class="pb-file"><button type="button" id="ap-pick" class="ghost ap-needs-js"${p.configured ? "" : " disabled"}>${t("publish.pick")}</button><span id="ap-name" class="muted" role="status">${t("publish.noFile")}</span></div>
<noscript><p class="muted">${t("publish.needsScripts")}</p></noscript></div></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">2</span><fieldset class="pb-nets"><legend class="pb-l">${t("publish.networks")} <b>*</b></legend>${PUBLISH_NETWORKS.map(netRow).join("")}</fieldset></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">3</span><div><label class="fld"><span class="pb-l">${t("publish.commonCaption")}</span><textarea id="ap-cap" name="caption" rows="3" maxlength="5000" data-label="${t("publish.captionField")}"></textarea><small>${t("publish.captionLimits")}</small></label>
<details class="pb-own"><summary>${t("publish.ownCaption")}</summary>${own || `<p class="muted">${t("publish.noConnected")}</p>`}</details></div></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">4</span><fieldset class="pb-when"><legend class="pb-l">${t("publish.when")} <b>*</b> <small class="muted">${t("publish.viennaTime")}</small></legend>
${slot ? `<input type="hidden" name="slot_iso" value="${esc(slot)}"><label><input type="radio" name="when" value="slot" checked> ${t("publish.nearestSlotHtml", { time: `${weekday(viennaDay(Date.parse(slot)).wd)} ${when(slot)}` })}</label>` : ""}
<label><input type="radio" name="when" value="today"${slot ? "" : " checked"}> ${esc(today.label)} — <b class="mono">${when(today.iso)}</b></label>
<label><input type="radio" name="when" value="custom"> ${t("publish.customTime")} <input name="at_text" inputmode="numeric" autocomplete="off" pattern="\\d{1,2}\\.\\d{1,2}\\.\\d{4}[ ,]+\\d{1,2}[:.]\\d{2}" placeholder="${t("publish.timeFormat")}" aria-label="${t("publish.customTimeLabel")}" data-label="${t("publish.timeField")}"></label></fieldset></div>
<div class="pb-step"><span class="pb-n" aria-hidden="true">5</span><label class="pb-trial muted"><input type="checkbox" name="trial" value="1" disabled> ${t("publish.trial")} <small>${t("publish.trialNote")}</small></label></div>
<div class="savebar pb-save"><span class="what" id="ap-err" role="status">${t("publish.required")}</span><button type="submit" id="ap-go"${disabled ? " disabled" : ""}>${t("publish.enqueue")}</button></div>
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
    ? `<details class="td-rest"><summary>${t("publish.closedErrors", { count: closedRows.length })}</summary><ul class="pb-list">${closedRows.map((r) => `<li class="pb-row s-closed"><div class="pb-main"><div class="pb-title"><b>${esc(r.title)}</b></div>${r.note ? `<div class="pb-note muted">${esc(r.note)}</div>` : ""}</div><div class="pb-side">${post("/admin/content/queue/reopen", `<input type="hidden" name="key" value="${esc(closeKey(r))}"><button type="submit" class="light">${t("publish.reopen")}</button>`)}</div></li>`).join("")}</ul></details>`
    : "";
  const conn = Object.fromEntries((connections?.rows || []).map((r) => [r.id, r]));
  const head = pageHead({
    title: t("publish.title"),
    lead: t("publish.lead"),
    actions: `<a class="btn" href="#new">${t("publish.addPublication")}</a>`,
    dev: t("publish.devHtml", { queueJson: jsonLink("autopost_queue"), draftsJson: jsonLink("post_drafts") }),
  });
  const failed = `${errors.length ? alertBox("warn", t("publish.sourcesFailed"), `${errors.map(esc).join("; ")}. <a href="${base}">${t("publish.retry")}</a>`) : ""}${staleNote(stale, `${base}?fresh=1`)}`;
  const warns = q
    ? [
        q.publishing === false &&
          alertBox(
            "info",
            t("publish.publishingOff"),
            t("publish.publishingOffTextHtml", { href: `${href("settings.connections")}#drive` }),
          ),
        !q.storage && alertBox("warn", t("publish.noStorage"), t("publish.noStorageText")),
        !q.picker?.configured &&
          alertBox(
            "warn",
            t("publish.noPicker"),
            t("publish.noPickerText", {
              missing: esc((q.picker?.missing || []).map((k) => PICKER_PARTS[k] ?? k).join(", ")),
            }),
          ),
      ]
        .filter(Boolean)
        .join("")
    : "";
  const filter = STATUS_ORDER.includes(status) ? status : "";
  const nav = tabs(
    [
      [base, t("publish.all"), rows.filter((r) => r.status !== "closed").length],
      ...STATUS_ORDER.filter((s) => counts[s] || s === filter).map((s) => [
        `${base}?status=${s}`,
        t(TAB_TITLES[s]),
        counts[s],
      ]),
    ],
    filter ? `${base}?status=${filter}` : base,
    t("publish.statusTabs"),
  );
  const shown = rows.filter((r) => (filter ? r.status === filter : r.status !== "closed"));
  const list = shown.length
    ? listHtml(shown, { connections: conn, full: !!filter })
    : empty(filter ? t("publish.emptyStatus") : t("publish.noPublications"), t("publish.emptyText"), [
        "#new",
        t("publish.addPublication"),
      ]);
  const body = `${head}${failed}${warns}${weekHtml(weekModel(rows, { now, from: week, slots: slotsOf(q) }), base)}<h2 id="list">${t("publish.allPublications")}</h2>${nav}${list}${closedHtml}${formHtml({ q, conn, now })}
<p class="muted">${t("publish.footerHtml", { connections: `${href("settings.connections")}#drive`, posts: href("content.video.posts"), log: `${href("settings.status")}?log=edits#log` })}</p>`;
  return shell({
    title: t("publish.title"),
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
