// Метки размещения из адреса: utm_* или короткие s/src/from/c/p — где именно стояла ссылка или посадочная страница.
// Значение чистится: остаются буквы, цифры и «_ . - + :». Мусор из шаблона сообщения (обратная кавычка в хвосте ?s=tg-dm`, пробел,
// кавычка, скобка) иначе делал из одной метки две («tg-dm» и «tg-dm`»), и сумма по источнику расходилась. Пробел — разделитель
// между метками в строке, поэтому в значении ему не место.
const KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "s", "src", "from", "c", "p"];
export const cleanTag = (v) =>
  String(v ?? "")
    .normalize("NFC")
    .replace(/[^\p{L}\p{N}_.+:-]/gu, "")
    .slice(0, 40);

export function campaignOf(url) {
  const parts = [];
  for (const k of KEYS) {
    const v = cleanTag(url.searchParams.get(k));
    if (v) parts.push(k === "s" ? v : `${k.replace(/^utm_/, "")}=${v}`);
  }
  return parts.join(" ").slice(0, 120) || null;
}
