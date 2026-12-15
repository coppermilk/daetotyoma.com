// «Команда» → «Расход» (/admin/team/spend/; план упрощения админки 08.12.2026, шаг 8): три прежние страницы — «Стоп запусков»,
// «Токены» и «Активность» — одной, блоками сверху вниз: лимиты и стоп, расход токенов по ролям (чип роли), активность по часам.
// Переключатель периода один на страницу (сегодня · 7 · 30 · 90 дней); табель по часам копится 30 дней — на «90» он за 30.
// Данные — команды реестра team_limit, tokens, team_time, usage (part: mcp) и team; отрисовщики блоков — прежние
// (limit.mjs, tokens-page.mjs, timesheet.mjs), сюда они отдают тело без оболочки.
import { page } from "./html.mjs";
import { block, bodyOf, mergedBody, staleNote } from "./components.mjs";
import { periods, periodList } from "./ui.mjs";
import { href } from "./nav.mjs";
import { limitPage } from "./limit.mjs";
import { tokensPage } from "./tokens-page.mjs";
import { timeBody, timeModel, TIME_DAYS } from "./timesheet.mjs";
import { callsByRole } from "./usage.mjs";
import { t } from "../../shared/phrases/admin.mjs";

/** Периоды страницы — те же слова, что везде (ui.mjs, PERIODS): «сегодня» есть только здесь, года и «всё время» нет — табель и
 *  счётчик токенов столько не хранят. */
export const SPEND_DAYS = periodList([1, 7, 30, 90]);
export const spendDays = (asked, kept = 0) =>
  SPEND_DAYS.some(([n]) => n === Number(asked))
    ? Number(asked)
    : SPEND_DAYS.some(([n]) => n === Number(kept))
      ? Number(kept)
      : 7;

/** Страница: ctx и cached — реестр команд с коротким кэшем (cache.mjs), url — адрес (days, saved, error, msg, fresh). */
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
