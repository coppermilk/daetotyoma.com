// The words inside the charts of «Видео» (src/lib/admin-charts.ts: SVG built at build time): month names of the axes, the
// tooltips, the notes on a chart and the label a screen reader reads for it.
export default {
  jan: "янв",
  feb: "фев",
  mar: "мар",
  apr: "апр",
  may: "май",
  jun: "июн",
  jul: "июл",
  aug: "авг",
  sep: "сен",
  oct: "окт",
  nov: "ноя",
  dec: "дек",
  monthYear: "{month} {year}",

  // fresh videos against the median
  pointLabel: "Свежие ролики против медианы просмотров за год",
  pointTip: "{title}: {views} просмотров во всех сетях, медиана {median}",
  medianYear: "медиана за год: {value}",

  // views by month of release
  timelineLabel: "Просмотры по месяцу выхода роликов",
  igNoViews: "Instagram: нет данных о просмотрах",
  videos: { one: "{n} ролик", few: "{n} ролика", many: "{n} роликов", other: "{n} роликов" },
  monthTip: "{month}: {videos}, {views} просмотров",
  monthTipTop: "{month}: {videos}, {views} просмотров; самый популярный — «{title}», {topViews}",
  peak: "«{title}» — {views}",
  emptyMonths: "○ — месяцы без новых роликов",
  emptyMonthsList: "○ — месяцы без новых роликов ({months})",

  // seasons, year to year
  seasonsLabel: "Просмотры по месяцам, год к году",
  seasonTip: "{month}: {views} просмотров, роликов {count}",
};
