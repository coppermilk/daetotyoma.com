// Team → Usage (/admin/team/spend/): three former pages — launch stop, tokens and activity — in one, blocks from top to bottom:
// limits and stop, token usage by role (role chip), activity by hour. One period switch per page (today · 7 · 30 · 90 days); the
// hourly timesheet keeps 30 days — at «90» it shows 30. Data — the registry commands team_limit, tokens, team_time, usage (part: mcp)
// and team; the block renderers are limit.mjs, tokens-page.mjs, timesheet.mjs, they return a body without the shell here.
import { page } from "./html.mjs";
import { block, bodyOf, mergedBody, staleNote } from "./components.mjs";
import { periods, periodList } from "./ui.mjs";
import { href } from "./nav.mjs";
import { limitPage } from "./limit.mjs";
import { tokensPage } from "./tokens-page.mjs";
import { timeBody, timeModel, TIME_DAYS } from "./timesheet.mjs";
import { callsByRole } from "./usage.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** Page periods — the same words as everywhere (ui.mjs, PERIODS): «today» exists only here, a year and «all time» do not — the
 *  timesheet and the token counter do not keep that long. */
export const SPEND_DAYS = periodList([1, 7, 30, 90]);
export const spendDays = (asked, kept = 0) =>
  SPEND_DAYS.some(([n]) => n === Number(asked))
    ? Number(asked)
    : SPEND_DAYS.some(([n]) => n === Number(kept))
      ? Number(kept)
      : 7;

/** The page: ctx and cached — the command registry with the short cache (cache.mjs), url — the address (days, saved, error, msg, fresh). */
export async function spendPage({ ctx, cached, url, request }) {
  const kept = Number((request?.headers.get("cookie") || "").match(/(?:^|;\s*)adm_time_days=(\d{1,2})/)?.[1]);
  const asked = Number(url.searchParams.get("days")),
    days = spendDays(asked, kept),
    fresh = url.searchParams.get("fresh") === "1";
  const grid = TIME_DAYS.includes(days) ? days : TIME_DAYS[TIME_DAYS.length - 1];
  const get = (name, input, ttl) => cached(name, ctx, input, { ttl, fresh });
  const [lim, tok, tm, calls, team] = await Promise.all([
    get("team_limit", {}, 20),
    get("tokens", { days }, 60),
    get("team_time", { days: grid }, 60),
    get("usage", { days, part: "mcp" }, 60),
    get("team", {}, 60),
  ]);
  const roles = team.ok ? team.data.roles || [] : [];
  const stale = [
    [lim, t("spend.staleLimits")],
    [tok, t("spend.staleTokens")],
    [tm, t("spend.staleTimesheet")],
    [calls, t("spend.staleCalls")],
    [team, t("spend.staleStaff")],
  ]
    .filter(([r]) => r.cache?.from === "stale")
    .map(([r, name]) => ({ name, at: r.cache.at, error: r.cache.error }));
  const msg = url.searchParams.has("saved")
    ? t("spend.saved", { what: url.searchParams.get("saved") })
    : url.searchParams.get("msg") || "";
  const m = timeModel(
    tm.ok ? { days: tm.data.days, now_hour: tm.data.now_hour, roles: tm.data.roles } : { days: grid, roles: [] },
  );
  const blocks = [
    block(
      "limit",
      t("spend.limitTitle"),
      limitPage({
        d: lim.ok ? lim.data : null,
        msg: url.searchParams.has("saved") ? msg : "",
        error: url.searchParams.get("error") || (lim.ok ? "" : lim.error),
        wrap: bodyOf,
      }),
      { note: lim.ok ? (lim.data.stop ? t("spend.launchesStopped") : t("spend.launchesGo")) : "" },
    ),
    block(
      "tokens",
      t("spend.tokensTitle"),
      tokensPage({
        d: tok.ok ? tok.data : null,
        days,
        error: tok.ok ? "" : tok.error,
        roles,
        nav: false,
        wrap: bodyOf,
      }),
    ),
    block(
      "activity",
      t("spend.activityTitle"),
      timeBody({
        m,
        error: tm.ok ? "" : t("spend.timesheetFailed", { error: tm.error }),
        period: days,
        calls: calls.ok ? callsByRole(calls.data.mcp) : null,
        callsError: calls.ok ? "" : calls.error,
        roles,
        nav: false,
      }),
      { open: days <= 7 },
    ),
  ];
  const body = mergedBody({
    title: t("spend.title"),
    lead: t("spend.lead"),
    top: `${staleNote(stale, `${href("team.spend")}?days=${days}&fresh=1`)}${periods(href("team.spend"), days, "", SPEND_DAYS)}`,
    blocks,
  });
  const headers = SPEND_DAYS.some(([n]) => n === asked)
    ? { "Set-Cookie": `adm_time_days=${asked}; Path=/admin; HttpOnly; Secure; SameSite=Lax` }
    : undefined;
  return page(t("spend.title"), body, {
    current: "team.spend",
    msg: url.searchParams.has("saved") ? "" : msg,
    status: !lim.ok && !tok.ok && !tm.ok ? 503 : 200,
    headers,
  });
}
