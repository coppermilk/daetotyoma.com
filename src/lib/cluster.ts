/**
 * Merging videos from different networks into one sketch — the shared module for «Посты», «Контент» and «Видео» (the full
 * rule is in docs/ANNOUNCE.md, section «Как ролики склеиваются в один скетч»). A pure function without site data: videos,
 * config (data/platforms.json → merge) and manual overrides (data/merge_overrides.json) in; groups and a report of doubtful
 * spots out. Checked by `npm test` (tests/cluster.test.mjs) on a feed snapshot with expected groups.
 *
 * In short: videos from different networks are one sketch if the networks do not overlap, the dates differ by at most `days`,
 * the duration by at most `duration_sec` (if both know it), the numbers in the caption match, and the text is similar after
 * normalization (share of the short caption's words in the long one ≥ contain, word Jaccard ≥ jaccard or character
 * similarity ≥ chars). A long window up to `long_days` — for identical captions with duration ±long_duration_sec. Weak merging
 * when the text is not similar or one caption is empty: the same day (±weak_days), duration ±weak_duration_sec, a single
 * candidate, and a shared significant hashtag or an empty caption. A repeat on one network: the same caption, ±repeat_days,
 * duration ±duration_sec — stays in the group as a repeat (the link goes to the earlier one). Two candidates for one place —
 * do not merge, report it. Manual overrides beat any heuristic.
 */

export interface ClusterItem {
  id: string; // link name without the folder (n7su53s): manual overrides and the report use the same form
  net: string; // tiktok | youtube | instagram | …
  text: string; // the caption as is: with hashtags, handles, links, emoji
  tags: string[]; // hashtags without "#", lowercase
  published: string | null; // ISO 8601
  duration: number | null; // seconds, if the network returns them
}

export interface MergeConfig {
  days: number; // date window for merging by text (calendar days)
  duration_sec: number; // duration tolerance for merging by text and for repeats
  contain: number; // share of the short caption's words found in the long one
  jaccard: number; // word Jaccard coefficient
  chars: number; // character similarity (1 − Levenshtein distance / length)
  long_days: number; // long window: identical captions
  long_duration_sec: number; // …and duration no further apart than this
  weak_days: number; // weak merging: the same day (± this)
  weak_duration_sec: number; // …and duration no further apart than this
  repeat_days: number; // a repeat on one network: the same caption no more than this many days apart
  insignificant_tags: string[]; // hashtags that mean nothing for weak merging
}

export interface Overrides {
  merge?: string[][];
  split?: string[][];
}

export interface ClusterGroup {
  ids: string[]; // all members in upload date order
  repeats: string[]; // repeats on the same network (the post link goes to the earlier member)
}

export interface ClusterReport {
  ambiguous: { net: string; ids: string[]; title: string }[]; // two candidates for one place: not merged
  cuts: { ids: string[]; title: string }[]; // the same caption on the same network but a different cut: not merged
  merged: { ids: string[]; title: string; how: string }[]; // what merged not by text (long window, weak merging, override)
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

// ---------- caption normalization ----------

const URL_RE = /(https?:\/\/|www\.)\S+/gi;
const DOMAIN_RE = /\b[\w-]+\.(?:com|ru|ua|org|net|me|de|at|io|tv|app|co|be)(?:\/\S*)?/gi;
const TAG_RE = /#[\p{L}\p{N}_]+/gu;
const MENTION_RE = /@\S+/g; // @handle, @it's, @тгк:
const NICK_WORD_RE = /\b(?=[a-z0-9_]*[a-z])(?=[a-z0-9_]*[0-9_])[a-z0-9_]+\b/g; // Latin with a digit or underscore: user797…, da_eto_tyoma

const MAX_MENTION_WORDS = 3; // plain words in a row that may sit inside a multi-word TikTok mention
const isHandle = (w: string) => w.startsWith("@");
const isPlainWord = (w: string) => /^[\p{L}\p{N}_]+$/u.test(w);

/**
 * TikTok lets a mention span several words ("@Corgi at Hogwarts @DANBEK"), so at the end of a caption the handles
 * are cut together with the words between them. Only a tail made of handles, hashtags and up to three plain words in a row
 * that ends with a handle is cut: "@ann and @bob funny sketch" keeps its text. Leading handles are left to MENTION_RE.
 */
export function stripMentionTail(text: string): string {
  const tokens = text.split(/\s+/).filter(Boolean);
  let start = 0;
  while (start < tokens.length && isHandle(tokens[start]!)) start++;
  for (let i = start; i < tokens.length; i++) {
    if (!isHandle(tokens[i]!)) continue;
    let plainRun = 0;
    let lastHandle = i;
    let ok = true;
    for (let j = i + 1; j < tokens.length && ok; j++) {
      const w = tokens[j]!;
      if (isHandle(w)) {
        lastHandle = j;
        plainRun = 0;
      } else if (w.startsWith("#")) continue;
      else if (isPlainWord(w) && ++plainRun <= MAX_MENTION_WORDS) continue;
      else ok = false;
    }
    if (!ok) continue;
    const trailingTags = tokens.slice(lastHandle + 1);
    if (trailingTags.some((w) => !w.startsWith("#"))) continue;
    return [...tokens.slice(0, i), ...trailingTags].join(" ");
  }
  return tokens.join(" ");
}

/** A caption for comparison: lowercase, ё = е, without links, hashtags, handles, emoji, emoticons and punctuation. */
export function normText(text: string | null | undefined): string {
  return stripMentionTail(text || "")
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
const isEmpty = (t: string) => t.length < MIN_TEXT; // an empty caption or only a link/hashtags

/** Numbers in a caption («1 часть», «часть 2», «2)») — must match between copies. */
export const numbersOf = (t: string) =>
  (t.match(/\d+/g) || [])
    .map(Number)
    .sort((a, b) => a - b)
    .join(",");

const wordSet = (t: string) => new Set(t ? t.split(" ") : []);
const intersection = (a: Set<string>, b: Set<string>) => [...a].filter((w) => b.has(w)).length;

/** 1 − Levenshtein distance / length of the longer string. */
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

/** Whether two normalized captions are similar (by at least one measure). */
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

/** One caption is fully contained in the other (by words), or they are identical. */
const contained = (a: string, b: string) => {
  if (a === b) return true;
  const A = wordSet(a),
    B = wordSet(b);
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  return small.size > 0 && [...small].every((w) => big.has(w));
};

// ---------- internal representation ----------

interface Node {
  id: string;
  net: string;
  raw: ClusterItem;
  text: string;
  numbers: string;
  empty: boolean;
  tags: Set<string>;
  allTags: string;
  day: number | null; // calendar day (UTC) in days since the epoch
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
/** When durations cannot be compared (Instagram has none), episodes of one series with identical captions differ only by
 * hashtags: if both have them, the sets must match entirely. */
const tagsCompatible = (a: Node, b: Node) =>
  durDiff(a, b) != null || !a.allTags || !b.allTags || a.allTags === b.allTags;

// ---------- main function ----------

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

  // manual overrides: pairs that must not merge and groups that must
  const splitPairs = new Set<string>();
  for (const list of overrides.split ?? [])
    for (const a of list) for (const b of list) if (a !== b) splitPairs.add(`${a}|${b}`);
  const forbidden = (a: Node, b: Node) => splitPairs.has(`${a.id}|${b.id}`);
  const forced = new Set<string>();
  const forcedIds = new Set<string>(); // a video from a manual override may be a "repeat" on its own network without checks
  for (const list of overrides.merge ?? [])
    for (const a of list) {
      forcedIds.add(a);
      for (const b of list) if (a !== b) forced.add(`${a}|${b}`);
    }
  const isForced = (a: Node, b: Node) => forced.has(`${a.id}|${b.id}`);

  // ---- phase 1: text edges (different networks), repeats (same network), manual overrides; connected components
  const parent = nodes.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const union = (i: number, j: number) => {
    parent[find(i)] = find(j);
  };
  const repost = new Set<string>(); // id pairs that are repeats of each other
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
        if (!sameTags) continue; // the same caption but different hashtags: another episode of the series, neither a repeat nor a cut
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

  // One place per network: several videos of one network in a component are allowed only if they are repeats of each other,
  // otherwise both candidates leave the group and go to the report. Pairs split by an override do not stay together either.
  let groups: Node[][] = [];
  for (const members of comps.values()) {
    let keep = members;
    const byNet = new Map<string, Node[]>();
    for (const n of keep) byNet.set(n.net, [...(byNet.get(n.net) ?? []), n]);
    for (const [net, list] of byNet) {
      if (list.length < 2) continue;
      // first out go those whose duration contradicts the other members (a different cut that got in through Instagram without a duration)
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

  // ---- phases 2 and 3: a group missing a network gets a SINGLE video of that network if the candidate is unique on both sides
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
    const perSlot = new Map<string, number[]>(); // "group|network" → candidates (indexes of singles)
    const perSingle = new Map<number, string[]>(); // single → slots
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
    // single with single: a pair without groups — also a one-member group and a candidate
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

  // phase 2, long window: an identical caption or one contained in the other, duration ±long_duration_sec, up to long_days
  phase(
    "длинное окно",
    (g, n) =>
      closestDays(g, n) <= cfg.long_days &&
      sameNumbers(g, n) &&
      durationsOk(g, n, cfg.long_duration_sec, true) &&
      !n.empty &&
      g.some((m) => !m.empty && contained(m.text, n.text)),
  );
  // phase 3, weak merging: text not similar or empty; the same day, duration ±weak_duration_sec, a shared significant hashtag or an empty caption
  phase(
    "слабая склейка",
    (g, n) =>
      closestDays(g, n) <= cfg.weak_days &&
      sameNumbers(g, n) &&
      durationsOk(g, n, cfg.weak_duration_sec, false) &&
      !g.some((m) => strongTextPair(m, n)) &&
      (n.empty || g.some((m) => m.empty) || commonTag(g, n)),
  );

  // ---- result: members by date, repeats — all but the earliest on their network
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
