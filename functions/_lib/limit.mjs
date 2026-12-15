// Team → Usage, the «Limits and launch stop» block (/admin/team/spend/#limit): the Claude plan limit percentage and «disable all» —
// a view of the registry command team_limit (commands.mjs). The go worker code decides (workers/go/src/limit.mjs); agents see neither the page nor the command.
import { esc, when as whenVienna, page } from "./html.mjs";
import { pageHead, alertBox } from "./components.mjs";
import { href } from "./nav.mjs";
import { TIME_ZONE } from "../../shared/i18n.mjs";
import { t } from "../../shared/phrases/admin.mjs";

const at = (ms) => (ms ? whenVienna(ms) : "");
/** A value for a datetime-local field in Vienna time: «YYYY-MM-DDTHH:MM». */
const local = (ms) => {
  if (!ms) return "";
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    })
      .formatToParts(ms)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};
// read when a page is drawn: the words are in the language of the request
const weekdays = () => [
  t("limit.sunday"),
  t("limit.monday"),
  t("limit.tuesday"),
  t("limit.wednesday"),
  t("limit.thursday"),
  t("limit.friday"),
  t("limit.saturday"),
];
const windows = () => [
  ["five_hour", t("limit.windowFive")],
  ["seven_day", t("limit.windowWeek")],
  ["gateway", t("limit.windowGateway")],
];
const pct = (w) => (Number.isFinite(w?.pct) ? w.pct : 0);

export function limitPage({ d, msg, error = "", now = Date.now(), wrap = page }) {
  const current = href("team.spend");
  const intro = pageHead({
    title: t("limit.title"),
    lead: t("limit.lead"),
  });
  if (!d)
    return wrap(t("limit.title"), `${intro}<p class="msg">${esc(error || t("limit.noState"))}</p>`, {
      current,
      msg,
    });
  const until =
    d.stop?.reason === "all"
      ? t("limit.allOff")
      : d.stop
        ? t("limit.stoppedUntil", {
            window: esc(windows().find(([k]) => k === d.stop.reason)?.[1] || d.stop.reason),
            at: esc(at(d.stop.resets_at)),
          })
        : "";
  const state = error
    ? alertBox("bad", t("limit.notSaved"), error)
    : msg
      ? alertBox("ok", msg)
      : d.stop
        ? alertBox("warn", t("limit.stopped"), until)
        : alertBox("ok", t("limit.going"));
  const five = d.five_hour,
    week = d.seven_day;
  // known — the window number was entered or came from a session and the window is still running; otherwise usage is unknown: the field is empty, 0 % is not shown
  const knownOf = (key, value) => !!value && value.resets_at > now && (key !== "seven_day" || value.known !== false);
  const sourceOf = (value) => {
    const when = value.at ? ` ${t("limit.atVienna", { at: esc(at(value.at)) })}` : "";
    return value.src === "status"
      ? `${t("limit.fromStatus")}${when}`
      : value.src === "session"
        ? `${t("limit.fromSession")}${when}${value.probe ? t("limit.probe") : ""}`
        : `${t("limit.byHand")}${when}`;
  };
  const slider = (key, title, value, caption, resets) => {
    const known = knownOf(key, value),
      used = known ? pct(value) : 0,
      threshold = Number.isFinite(value?.stop_pct) ? value.stop_pct : 75;
    const usage = known
      ? `<p><strong id="${key}-value">${t("limit.used", { pct: used })}</strong> <span id="${key}-remaining">${t("limit.remaining", { pct: 100 - used })}</span></p><p class="muted">${sourceOf(value)}</p>`
      : `<p><strong id="${key}-value">${t("limit.unknown")}</strong> <span id="${key}-remaining"></span></p><p class="muted">${value && value.resets_at > 0 && value.resets_at <= now ? t("limit.noDataAfterReset") : t("limit.noData")}</p>`;
    return `<section class="limit-window"><h2>${title}</h2><label for="${key}">${t("limit.usedNow")}</label><input id="${key}" class="limit-used" type="number" name="${key}" min="0" max="100" step="0.1" value="${known ? used : ""}" placeholder="${t("limit.noDataPlaceholder")}" aria-describedby="${key}-value ${key}-remaining"><label for="${key}-range">${t("limit.threshold", { pct: threshold })}</label><div class="limit-track"><progress id="${key}-progress" class="limit-progress" max="100" value="${used}" aria-hidden="true"></progress><input id="${key}-range" class="limit-range" type="range" name="${key}_stop_pct" min="0" max="100" step="1" value="${threshold}" aria-describedby="${key}-threshold"></div><div class="limit-scale"><span>0 %</span><span id="${key}-threshold">${t("limit.stopAt", { pct: threshold })}</span><span>100 %</span></div>${usage}${resets}</section>`;
  };
  const fiveReset =
    five?.resets_at > now
      ? `<p class="muted">${t("limit.onceUntil", { at: esc(at(five.resets_at)) })}</p><label>${t("limit.resetTime")}<input type="datetime-local" name="five_hour_resets" value="${esc(local(five.resets_at))}"></label>`
      : `<p class="muted">${five?.resets_at > 0 ? t("limit.wasReset") : t("limit.setReset")}</p><label>${t("limit.onceUntilLabel")} <input type="datetime-local" name="five_hour_resets" value=""></label>`;
  const weeklyRule = d.weekly_rule || { weekday: 2, time: "04:00" };
  const g = d.gateway || { cap_usd: 20, stop_pct: 75, spend_usd: null, pct: null };
  const gUsed = Number.isFinite(g.pct) ? Math.min(100, g.pct) : 0;
  const gState = g.error
    ? `<p class="muted">${Number.isFinite(g.spend_usd) ? t("limit.gatewayFailedOld", { error: esc(g.error) }) : t("limit.gatewayFailed", { error: esc(g.error) })}</p>`
    : "";
  const gStamp = g.fetched_at
    ? t("limit.gatewayUpdated", { at: esc(at(Date.parse(g.fetched_at))) })
    : t("limit.gatewayNotYet");
  const gateway = `<section class="limit-window"><h2>${t("limit.gatewayTitle")}</h2><label for="gateway_cap_usd">${t("limit.gatewayCap")}</label><input id="gateway_cap_usd" class="limit-cap" type="number" name="gateway_cap_usd" min="1" max="100000" step="1" value="${esc(String(g.cap_usd))}"><label for="gateway-range">${t("limit.threshold", { pct: esc(String(g.stop_pct)) })}</label><div class="limit-track"><progress id="gateway-progress" class="limit-progress" max="100" value="${gUsed}" aria-hidden="true"></progress><input id="gateway-range" class="limit-range" type="range" name="gateway_stop_pct" min="0" max="100" step="1" value="${esc(String(g.stop_pct))}" aria-describedby="gateway-threshold"></div><div class="limit-scale"><span>0 %</span><span id="gateway-threshold">${t("limit.stopAt", { pct: esc(String(g.stop_pct)) })}</span><span>100 %</span></div><p><strong>${Number.isFinite(g.spend_usd) ? t("limit.gatewaySpend", { spend: esc(g.spend_usd.toFixed(2)), cap: esc(String(g.cap_usd)) }) : t("limit.gatewayNoData", { cap: esc(String(g.cap_usd)) })}</strong>${Number.isFinite(g.pct) ? ` · ${esc(String(Math.round(g.pct * 10) / 10))} %` : ""}</p><p class="muted">${t("limit.gatewayNote", { stamp: gStamp, at: esc(at(g.resets_at)) })}</p>${gState}</section>`;
  const fields = `${slider("five_hour", t("limit.windowFive"), five, t("limit.spent"), fiveReset)}${slider(
    "seven_day",
    t("limit.windowWeek"),
    week,
    t("limit.spent"),
    `<p class="muted">${t("limit.weekly")}</p><div class="grid"><label>${t("limit.weekday")}<select name="seven_day_weekday">${weekdays()
      .map((day, i) => `<option value="${i}"${Number(weeklyRule.weekday) === i ? " selected" : ""}>${day}</option>`)
      .join(
        "",
      )}</select></label><label>${t("limit.time")}<input type="time" name="seven_day_time" value="${esc(weeklyRule.time)}"></label></div><p class="muted">${t("limit.nextReset", { at: esc(at(week?.resets_at)) })}</p>`,
  )}${gateway}`;
  const form = `<form method="post" action="/admin/limit" class="card limit-form" data-limit-form><div class="grid">${fields}</div><p><button type="submit">${t("limit.save")}</button><span class="muted" data-limit-status aria-live="polite"></span></p></form><script src="/admin/limit.js" defer></script>`;
  const all = `<form method="post" action="/admin/limit" class="card"><input type="hidden" name="only" value="stop_all"><input type="hidden" name="stop_all" value="${d.stop_all ? "0" : "1"}">
    <p><button type="submit"${d.stop_all ? ' class="light"' : ""}>${d.stop_all ? t("limit.allOn") : t("limit.allStop")}</button></p></form>`;
  const upd =
    !msg && d.updated_at ? `<p class="muted">${t("limit.savedAt", { at: esc(at(Date.parse(d.updated_at))) })}</p>` : "";
  return wrap(t("limit.title"), `${intro}${state}${form}${all}${upd}`, { current, msg });
}

/** Form → command input: the «disable all» button sends only the flag; the percentage form — both windows (an empty field — the window removed). */
export function limitInput(f) {
  if (f?.get("only") === "stop_all") return { stop_all: f.get("stop_all") === "1" };
  // the Claude Code status line (scripts/limit-status.mjs) sends only what it read: what the form lacks stays as it was
  if (f?.get("src") === "status") {
    const out = { src: "status" };
    for (const k of ["five_hour", "five_hour_resets", "seven_day", "seven_day_weekday", "seven_day_time"])
      if (f.has(k)) out[k] = k === "seven_day_weekday" ? Number(f.get(k)) : f.get(k);
    return out;
  }
  const out = {};
  for (const k of ["five_hour", "seven_day"]) {
    out[k] = f?.get(k) ?? "0";
    out[`${k}_stop_pct`] = f?.get(`${k}_stop_pct`) ?? "75";
  }
  out.five_hour_resets = f?.get("five_hour_resets") ?? "";
  out.seven_day_weekday = f?.get("seven_day_weekday") ?? "2";
  out.seven_day_time = f?.get("seven_day_time") ?? "04:00";
  if (f?.has?.("gateway_cap_usd")) out.gateway_cap_usd = f.get("gateway_cap_usd");
  if (f?.has?.("gateway_stop_pct")) out.gateway_stop_pct = f.get("gateway_stop_pct");
  return out;
}
