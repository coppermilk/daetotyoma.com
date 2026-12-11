/**
 * Склейка роликов из разных сетей в один скетч — общий модуль для «Постов», «Контента» и «Видео» (правило целиком —
 * docs/ANNOUNCE.md, раздел «Как ролики склеиваются в один скетч»). Чистая функция без данных сайта: на входе ролики, конфиг
 * (data/platforms.json → merge) и ручные правки (data/merge_overrides.json), на выходе группы и отчёт о спорных местах.
 * Проверяется `npm test` (tests/cluster.test.mjs) на снимке фидов с ожидаемыми группами.
 *
 * Коротко: ролики из разных сетей — один скетч, если сети не пересекаются, даты расходятся не больше чем на `days`,
 * длительность — не больше чем на `duration_sec` (если известна у обоих), числа в подписи совпадают, а текст похож после
 * нормализации (вхождение слов короткой подписи в длинную ≥ contain, Жаккар по словам ≥ jaccard или посимвольная похожесть
 * ≥ chars). Длинное окно до `long_days` — для одинаковых подписей с длительностью ±long_duration_sec. Слабая склейка, когда
 * текст не похож или одна подпись пустая: тот же день (±weak_days), длительность ±weak_duration_sec, единственный кандидат,
 * и общий значимый хештег или пустая подпись. Повтор в одной сети: та же подпись, ±repeat_days, длительность ±duration_sec —
 * в группе остаётся как повтор (ссылка у более раннего). Два кандидата на одно место — не клеить, в отчёт. Ручные правки
 * главнее любых эвристик.
 */

export interface ClusterItem {
  id: string; // имя ссылки без папки (n7su53s): так же пишутся ручные правки и отчёт
  net: string; // tiktok | youtube | instagram | …
  text: string; // подпись как есть: с хештегами, никами, ссылками, эмодзи
  tags: string[]; // хештеги без «#», в нижнем регистре
  published: string | null; // ISO 8601
  duration: number | null; // секунды, если сеть их отдаёт
}

export interface MergeConfig {
  days: number; // окно дат для склейки по тексту (календарных дней)
  duration_sec: number; // допуск длительности для склейки по тексту и для повтора
  contain: number; // доля слов короткой подписи, входящих в длинную
  jaccard: number; // коэффициент Жаккара по словам
  chars: number; // посимвольная похожесть (1 − расстояние Левенштейна / длина)
  long_days: number; // длинное окно: одинаковые подписи
  long_duration_sec: number; // …и длительность не дальше чем на столько
  weak_days: number; // слабая склейка: тот же день (±столько)
  weak_duration_sec: number; // …и длительность не дальше чем на столько
  repeat_days: number; // повтор в одной сети: та же подпись не дальше чем на столько дней
  insignificant_tags: string[]; // хештеги, которые ничего не значат для слабой склейки
}

export interface Overrides {
  merge?: string[][];
  split?: string[][];
}

export interface ClusterGroup {
  ids: string[]; // все участники в порядке даты публикации
  repeats: string[]; // повторы в той же сети (ссылка в посте — у более раннего участника)
}

export interface ClusterReport {
  ambiguous: { net: string; ids: string[]; title: string }[]; // два кандидата на одно место: не склеено
  cuts: { ids: string[]; title: string }[]; // та же подпись в той же сети, но другая нарезка: не склеено
  merged: { ids: string[]; title: string; how: string }[]; // что склеилось не по тексту (длинное окно, слабая склейка, правка)
}

export interface ClusterResult {
  groups: ClusterGroup[];
  report: ClusterReport;
}

export const DEFAULT_MERGE: MergeConfig = {
  days: 3,
  duration_sec: 2,
  contain: 0.8,
  jaccard: 0.5,
  chars: 0.8,
  long_days: 21,
  long_duration_sec: 1,
  weak_days: 1,
  weak_duration_sec: 1,
  repeat_days: 3,
  insignificant_tags: ["комедия", "скетч", "смешноевидео", "юмор", "топ", "тикток", "рекомендации"],
};

// ---------- нормализация подписи ----------

const URL_RE = /(https?:\/\/|www\.)\S+/gi;
const DOMAIN_RE = /\b[\w-]+\.(?:com|ru|ua|org|net|me|de|at|io|tv|app|co|be)(?:\/\S*)?/gi;
const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const MENTION_RE = /@\S+/g; // @ник, @it's, @тгк:
const NICK_WORD_RE = /\b(?=[a-z0-9_]*[a-z])(?=[a-z0-9_]*[0-9_])[a-z0-9_]+\b/g; // латиница с цифрой или подчёркиванием: user797…, da_eto_tyoma

/** Подпись для сравнения: нижний регистр, ё = е, без ссылок, хештегов, ников, эмодзи, смайлов и знаков. */
export function normText(text: string | null | undefined): string {
  return (text || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(URL_RE, " ")
    .replace(DOMAIN_RE, " ")
    .replace(TAG_RE, " ")
    .replace(MENTION_RE, " ")
    .replace(NICK_WORD_RE, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const MIN_TEXT = 3;
const isEmpty = (t: string) => t.length < MIN_TEXT; // пустая подпись или только ссылка/хештеги

/** Числа подписи («1 часть», «часть 2», «2)») — обязаны совпадать у копий. */
export const numbersOf = (t: string) =>
  (t.match(/\d+/g) || [])
    .map(Number)
    .sort((a, b) => a - b)
    .join(",");

const wordSet = (t: string) => new Set(t ? t.split(" ") : []);
const intersection = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;

/** 1 − расстояние Левенштейна / длина более длинной строки. */
export function charSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const n = a.length,
    m = b.length;
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    for (let j = 1; j <= m; j++)
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[m]! / Math.max(n, m);
}

/** Похожи ли две нормализованные подписи (хотя бы по одному признаку). */
export function similar(a: string, b: string, cfg: MergeConfig): boolean {
  if (isEmpty(a) || isEmpty(b)) return false;
  if (a === b) return true;
  const A = wordSet(a),
    B = wordSet(b);
  const inter = intersection(A, B);
  const shorter = Math.min(A.size, B.size);
  if (shorter >= 2 && inter / shorter >= cfg.contain) return true;
  if (inter / (A.size + B.size - inter) >= cfg.jaccard) return true;
  return charSimilarity(a, b) >= cfg.chars;
}

/** Одна подпись целиком входит в другую (по словам) или они одинаковы. */
const contained = (a: string, b: string) => {
  if (a === b) return true;
  const A = wordSet(a),
    B = wordSet(b);
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  return small.size > 0 && [...small].every((w) => big.has(w));
};

// ---------- внутреннее представление ----------

interface Node {
  id: string;
  net: string;
  raw: ClusterItem;
  text: string;
  numbers: string;
  empty: boolean;
  tags: Set<string>;
  allTags: string;
  day: number | null; // календарный день (UTC) в днях от эпохи
  duration: number | null;
}

const DAY = 86_400_000;
const dayOf = (iso: string | null) => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isNaN(t) ? null : Math.floor(t / DAY);
};
const timeOf = (n: Node) => (n.raw.published ? Date.parse(n.raw.published) || 0 : 0);
const dayDiff = (a: Node, b: Node) => (a.day == null || b.day == null ? Infinity : Math.abs(a.day - b.day));
const durDiff = (a: Node, b: Node) =>
  a.duration == null || b.duration == null ? null : Math.abs(a.duration - b.duration);
const durOk = (a: Node, b: Node, tol: number) => {
  const d = durDiff(a, b);
  return d == null || d <= tol;
};
const bothDurOk = (a: Node, b: Node, tol: number) => {
  const d = durDiff(a, b);
  return d != null && d <= tol;
};
const title = (n: Node) => (n.raw.text || "").replace(/\s+/g, " ").trim().slice(0, 60) || n.id;
/** Когда длительность сравнить нельзя (у Instagram её нет), выпуски одной рубрики с одинаковой подписью различаются
 * только хештегами: если они есть у обоих, наборы должны совпасть целиком. */
const tagsCompatible = (a: Node, b: Node) =>
  durDiff(a, b) != null || !a.allTags || !b.allTags || a.allTags === b.allTags;

// ---------- основная функция ----------

export function clusterItems(
  items: ClusterItem[],
  config: Partial<MergeConfig> = {},
  overrides: Overrides = {},
): ClusterResult {
  const cfg: MergeConfig = { ...DEFAULT_MERGE, ...config };
  const bad = new Set(cfg.insignificant_tags.map((t) => t.toLowerCase().replace(/ё/g, "е")));
  const nodes: Node[] = items.map((raw) => {
    const text = normText(raw.text);
    const all = [...new Set(raw.tags.map((t) => t.toLowerCase().replace(/^#/, "").replace(/ё/g, "е")))].sort();
    return {
      id: raw.id,
      net: raw.net,
      raw,
      text,
      numbers: numbersOf(text),
      empty: isEmpty(text),
      tags: new Set(all.filter((t) => !bad.has(t))),
      allTags: all.join(" "),
      day: dayOf(raw.published),
      duration: raw.duration,
    };
  });
  nodes.sort((a, b) => timeOf(a) - timeOf(b) || a.net.localeCompare(b.net) || a.id.localeCompare(b.id));
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const report: ClusterReport = { ambiguous: [], cuts: [], merged: [] };

  // ручные правки: пары, которые нельзя клеить, и группы, которые надо
  const splitPairs = new Set<string>();
  for (const list of overrides.split ?? [])
    for (const a of list) for (const b of list) if (a !== b) splitPairs.add(`${a}|${b}`);
  const forbidden = (a: Node, b: Node) => splitPairs.has(`${a.id}|${b.id}`);
  const forced = new Set<string>();
  const forcedIds = new Set<string>(); // ролик из ручной правки в своей сети может быть «повтором» без проверок
  for (const list of overrides.merge ?? [])
    for (const a of list) {
      forcedIds.add(a);
      for (const b of list) if (a !== b) forced.add(`${a}|${b}`);
    }
  const isForced = (a: Node, b: Node) => forced.has(`${a.id}|${b.id}`);

  // ---- фаза 1: рёбра по тексту (разные сети), повторы (та же сеть), ручные правки; компоненты связности
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const union = (i: number, j: number) => {
    parent[find(i)] = find(j);
  };
  const repost = new Set<string>(); // пары id, которые являются повторами друг друга
  const pairKey = (a: Node, b: Node) => (a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`);
  const strongTextPair = (a: Node, b: Node) => a.numbers === b.numbers && similar(a.text, b.text, cfg);
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]!;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j]!;
      if (forbidden(a, b)) continue;
      if (isForced(a, b)) {
        union(i, j);
        if (a.net === b.net) repost.add(pairKey(a, b));
        report.merged.push({ ids: [a.id, b.id], title: title(a), how: "ручная правка" });
        continue;
      }
      const dd = dayDiff(a, b);
      if (a.net === b.net) {
        if (a.empty || a.text !== b.text || dd > cfg.repeat_days) continue;
        const sameTags = !a.allTags || !b.allTags || a.allTags === b.allTags;
        if (!sameTags) continue; // та же подпись, но другие хештеги: другой выпуск рубрики, не повтор и не нарезка
        if (durOk(a, b, cfg.duration_sec)) {
          union(i, j);
          repost.add(pairKey(a, b));
        } else report.cuts.push({ ids: [a.id, b.id], title: title(a) });
        continue;
      }
      if (dd > cfg.days) continue;
      if (!durOk(a, b, cfg.duration_sec) || !tagsCompatible(a, b)) continue;
      if (strongTextPair(a, b)) union(i, j);
    }
  }
  const comps = new Map<number, Node[]>();
  for (let i = 0; i < nodes.length; i++) {
    const r = find(i);
    comps.set(r, [...(comps.get(r) ?? []), nodes[i]!]);
  }

  // Одно место на сеть: несколько роликов одной сети в компоненте допустимы, только если это повторы друг друга,
  // иначе оба кандидата выходят из группы и попадают в отчёт. Разведённые правкой пары тоже не остаются вместе.
  let groups: Node[][] = [];
  for (const members of comps.values()) {
    let keep = members;
    const byNet = new Map<string, Node[]>();
    for (const n of keep) byNet.set(n.net, [...(byNet.get(n.net) ?? []), n]);
    for (const [net, list] of byNet) {
      if (list.length < 2) continue;
      // сначала вон те, чья длительность противоречит остальным участникам (другая нарезка, попавшая через Instagram без длительности)
      const others = keep.filter((n) => n.net !== net && n.duration != null);
      const fits = list.filter(
        (n) => forcedIds.has(n.id) || n.duration == null || others.every((m) => bothDurOk(m, n, cfg.duration_sec)),
      );
      const dropped = list.filter((n) => !fits.includes(n));
      keep = keep.filter((n) => !dropped.includes(n));
      groups.push(...dropped.map((n) => [n]));
      if (fits.length < 2) continue;
      const allReposts = fits.every((x) =>
        fits.every((y) => x === y || repost.has(pairKey(x, y)) || forcedIds.has(x.id) || forcedIds.has(y.id)),
      );
      if (allReposts) continue;
      report.ambiguous.push({
        net,
        ids: fits.map((n) => n.id),
        title: title(keep.find((n) => n.net !== net) ?? fits[0]!),
      });
      keep = keep.filter((n) => n.net !== net);
      groups.push(...fits.map((n) => [n]));
    }
    for (const n of [...keep])
      for (const m of keep)
        if (n !== m && forbidden(n, m) && keep.includes(n) && keep.includes(m)) {
          keep = keep.filter((x) => x !== (timeOf(n) >= timeOf(m) ? n : m));
          groups.push([timeOf(n) >= timeOf(m) ? n : m]);
        }
    if (keep.length) groups.push(keep);
  }

  // ---- фазы 2 и 3: группе, где нет сети, добавляется ОДИНОЧНЫЙ ролик этой сети, если кандидат единственный с обеих сторон
  const anchorDay = (g: Node[]) => Math.min(...g.map((n) => n.day ?? Infinity));
  const closestDays = (g: Node[], n: Node) => Math.min(...g.map((m) => dayDiff(m, n)));
  const durationsOk = (g: Node[], n: Node, tol: number, both: boolean) =>
    g.every((m) => (both ? m.duration == null || bothDurOk(m, n, tol) : durOk(m, n, tol))) &&
    (!both || g.some((m) => m.duration != null));
  const sameNumbers = (g: Node[], n: Node) => g.every((m) => m.empty || n.empty || m.numbers === n.numbers);
  const notSplit = (g: Node[], n: Node) => g.every((m) => !forbidden(m, n));
  const commonTag = (g: Node[], n: Node) => g.some((m) => [...m.tags].some((t) => n.tags.has(t)));

  const phase = (how: string, fits: (g: Node[], n: Node) => boolean) => {
    groups.sort((a, b) => anchorDay(a) - anchorDay(b));
    const singles = groups.map((g, i) => [g, i] as const).filter(([g]) => g.length === 1);
    const perSlot = new Map<string, number[]>(); // «группа|сеть» → кандидаты (индексы одиночек)
    const perSingle = new Map<number, string[]>(); // одиночка → слоты
    for (const [gi, g] of groups.entries()) {
      if (g.length === 1) continue;
      const nets = new Set(g.map((n) => n.net));
      for (const [s, si] of singles) {
        const n = s[0]!;
        if (nets.has(n.net) || !notSplit(g, n) || !fits(g, n)) continue;
        const slot = `${gi}|${n.net}`;
        perSlot.set(slot, [...(perSlot.get(slot) ?? []), si]);
        perSingle.set(si, [...(perSingle.get(si) ?? []), slot]);
      }
    }
    // одиночка с одиночкой: пара без групп — тоже группа из одного и кандидат
    for (const [s, si] of singles)
      for (const [t, ti] of singles) {
        if (si >= ti) continue;
        const a = s[0]!,
          b = t[0]!;
        if (a.net === b.net || !notSplit(s, b) || !fits(s, b)) continue;
        const slot = `${si}|${b.net}`;
        perSlot.set(slot, [...(perSlot.get(slot) ?? []), ti]);
        perSingle.set(ti, [...(perSingle.get(ti) ?? []), slot]);
        const back = `${ti}|${a.net}`;
        perSlot.set(back, [...(perSlot.get(back) ?? []), si]);
        perSingle.set(si, [...(perSingle.get(si) ?? []), back]);
      }
    const taken = new Set<number>();
    for (const [slot, cands] of perSlot) {
      const gi = Number(slot.split("|")[0]);
      if (cands.length > 1) {
        report.ambiguous.push({
          net: slot.split("|")[1]!,
          ids: cands.map((si) => groups[si]![0]!.id),
          title: title(groups[gi]![0]!),
        });
        continue;
      }
      const si = cands[0]!;
      if (taken.has(si) || taken.has(gi) || (perSingle.get(si) ?? []).length > 1) continue;
      taken.add(si);
      groups[gi]!.push(groups[si]![0]!);
      report.merged.push({ ids: [groups[gi]![0]!.id, groups[si]![0]!.id], title: title(groups[gi]![0]!), how });
      groups[si] = [];
    }
    groups = groups.filter((g) => g.length);
  };

  // фаза 2, длинное окно: одинаковая подпись или одна входит в другую, длительность ±long_duration_sec, до long_days
  phase(
    "длинное окно",
    (g, n) =>
      closestDays(g, n) <= cfg.long_days &&
      sameNumbers(g, n) &&
      durationsOk(g, n, cfg.long_duration_sec, true) &&
      !n.empty &&
      g.some((m) => !m.empty && contained(m.text, n.text)),
  );
  // фаза 3, слабая склейка: текст не похож или пустой; тот же день, длительность ±weak_duration_sec, общий значимый хештег или пустая подпись
  phase(
    "слабая склейка",
    (g, n) =>
      closestDays(g, n) <= cfg.weak_days &&
      sameNumbers(g, n) &&
      durationsOk(g, n, cfg.weak_duration_sec, false) &&
      !g.some((m) => strongTextPair(m, n)) &&
      (n.empty || g.some((m) => m.empty) || commonTag(g, n)),
  );

  // ---- итог: участники по дате, повторы — все, кроме самого раннего в своей сети
  const out: ClusterGroup[] = groups.map((g) => {
    const members = [...g].sort((a, b) => timeOf(a) - timeOf(b) || a.id.localeCompare(b.id));
    const seen = new Set<string>();
    const repeats: string[] = [];
    for (const n of members) {
      if (seen.has(n.net)) repeats.push(n.id);
      else seen.add(n.net);
    }
    return { ids: members.map((n) => n.id), repeats };
  });
  out.sort((a, b) => (index.get(a.ids[0]!) ?? 0) - (index.get(b.ids[0]!) ?? 0));
  return { groups: out, report };
}
