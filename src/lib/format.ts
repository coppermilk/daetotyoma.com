/** 537600 → «537,6 тыс.», 66000 → «66 тыс.», 1200000 → «1,2 млн» — как подписаны просмотры в эталоне. */
export function formatViews(n: number): string {
  if (n >= 1_000_000) return `${oneDecimal(n / 1_000_000)} млн`;
  if (n >= 1_000) return `${oneDecimal(n / 1_000)} тыс.`;
  return String(n);
}

function oneDecimal(x: number): string {
  const s = (Math.round(x * 10) / 10).toFixed(1);
  return s.endsWith('.0') ? s.slice(0, -2) : s.replace('.', ',');
}

/** Цифры из audience.json в эталоне округлены до тысяч: «781,2 тыс.» → «781 тыс.», «81,4 тыс.» → «81 тыс.»; «6,4 млн» не трогаем. */
export function roundStat(s: string): string {
  return s.replace(/^(\d+),\d+ тыс\.$/, '$1 тыс.');
}

/** 394400 → «394 тыс.» — как в тексте «Коллабораций», без десятых. */
export function roundThousands(n: number): string {
  return `${Math.round(n / 1000)} тыс.`;
}

const MONTHS = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];

/** Из строки источника «… снято 17.11.2026» → «ноябрь 2026» для кикера «Кто смотрит». */
export function statsMonth(source: string): string {
  const m = source.match(/(\d{2})\.(\d{2})\.(\d{4})/);
  if (!m) return '';
  return `${MONTHS[Number(m[2]) - 1]} ${m[3]}`;
}

const MONTHS_GEN = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

/** ISO-дата → «5 ноября 2026». */
export function formatDate(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${d.getDate()} ${MONTHS_GEN[d.getMonth()]} ${d.getFullYear()}`;
}
