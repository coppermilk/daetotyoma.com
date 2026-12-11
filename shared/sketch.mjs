// Скетч — один ролик во всех сетях (строка /admin/videos.json; склейка — src/lib/cluster.ts). Здесь — его постоянный адрес в админке
// и ручные решения по склейке, общие для функций сайта, сборки и тестов.
//
// Адрес страницы скетча — /admin/content/video/<id>/, где id — id копии в первой из сетей по порядку ниже: он не зависит от названия и не
// меняется при пересборке; если склейку поправили, адрес ведёт в тот скетч, где эта копия оказалась.
export const SKETCH_ID_ORDER = ["tiktok", "youtube", "instagram", "pinterest"];
/** Постоянный id скетча для адреса страницы; null — у строки нет ни одной копии. */
export function sketchId(row) {
  for (const p of SKETCH_ID_ORDER) if (row?.by?.[p]?.id) return String(row.by[p].id);
  return null;
}
/** Скетч по id любой его копии (точное совпадение); нет — null. */
export const findSketch = (videos, id) =>
  (videos || []).find((r) => Object.values(r.by || {}).some((b) => b && String(b.id) === String(id))) || null;

// ---------- ручные решения по склейке ----------
// Имена — коды коротких ссылок копий (n7su53s). merge — списки имён, которые считать одним скетчем; split — списки имён, которые
// никогда не клеить друг с другом. Два хранилища с одним смыслом: файл репозитория data/merge_overrides.json (правился руками) и
// решения со страницы скетча (KV сайта → /merge-overrides.json → сборка). Сборка складывает оба; правки главнее любых эвристик.
const NAME = /^[a-z0-9]{6,12}$/;
/** Чистый список имён: коды ссылок без повторов, по алфавиту (одинаковые решения сравниваются строкой). */
export const cleanNames = (names) =>
  [
    ...new Set(
      (Array.isArray(names) ? names : String(names ?? "").split(/[\s,]+/))
        .map((x) => String(x).trim().toLowerCase())
        .filter((x) => NAME.test(x)),
    ),
  ].sort();
const keyOf = (names) => cleanNames(names).join(",");
/** Решения сайта в чистом виде: { merge: [{ names, at }], split: [{ names, at }] } — мусор и повторы отброшены. */
export function cleanDecisions(raw) {
  const pick = (list) => {
    const seen = new Set();
    return (Array.isArray(list) ? list : [])
      .map((d) => ({ names: cleanNames(d?.names ?? d), at: typeof d?.at === "string" ? d.at : null }))
      .filter((d) => d.names.length >= 2 && !seen.has(keyOf(d.names)) && seen.add(keyOf(d.names)));
  };
  return { merge: pick(raw?.merge), split: pick(raw?.split) };
}
/** Добавить или убрать решение: kind — merge | split, on — добавить (true) или убрать. Возвращает новые решения и было ли изменение. */
export function changeDecision(raw, kind, names, on, at = new Date().toISOString()) {
  const d = cleanDecisions(raw),
    list = cleanNames(names);
  if (!["merge", "split"].includes(kind) || list.length < 2) return { decisions: d, changed: false };
  const has = d[kind].some((x) => keyOf(x.names) === keyOf(list));
  if (on === has) return { decisions: d, changed: false };
  d[kind] = on ? [...d[kind], { names: list, at }] : d[kind].filter((x) => keyOf(x.names) !== keyOf(list));
  return { decisions: d, changed: true };
}
/** Сложить решения файла репозитория и сайта в вид, который читает склейка: { merge: [[…]], split: [[…]] } без повторов. */
export function mergeOverrides(file = {}, site = {}) {
  const s = cleanDecisions(site);
  const join = (a, b) => {
    const seen = new Set();
    return [...(Array.isArray(a) ? a : []).map(cleanNames), ...b.map((x) => x.names)].filter(
      (n) => n.length >= 2 && !seen.has(keyOf(n)) && seen.add(keyOf(n)),
    );
  };
  return { merge: join(file.merge, s.merge), split: join(file.split, s.split) };
}
/** Решения, которые касаются скетча с этими кодами копий: [{ kind, names, from: "file" | "site", at }]. */
export function decisionsFor(codes, file = {}, site = {}) {
  const mine = new Set(cleanNames(codes)),
    s = cleanDecisions(site),
    out = [];
  for (const kind of ["merge", "split"]) {
    for (const n of (Array.isArray(file[kind]) ? file[kind] : []).map(cleanNames))
      if (n.some((x) => mine.has(x))) out.push({ kind, names: n, from: "file", at: null });
    for (const d of s[kind])
      if (d.names.some((x) => mine.has(x))) out.push({ kind, names: d.names, from: "site", at: d.at });
  }
  return out;
}
