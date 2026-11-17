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
