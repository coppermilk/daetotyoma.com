// A readable name for a video link: tiktok.daetotyoma.com/chernyy-pidzhak instead of tiktok.daetotyoma.com/jb4nw3g. The network
// is the subdomain ("where"), the name is the transliterated sketch title. The hash code stays the link's main name in the
// database: clicks on both addresses are written to it, the count is shared.
//
// Only the formula lives here: it SUGGESTS a name for a new video. The go worker fixes a given name in its database
// (link_names) and never changes it again: an address in a channel post lives for years, while captions get edited, videos
// get deleted and the feed is sometimes empty.
// Rule: the title's first sentence without #tags, @handles and addresses → words minus the stop words in STOP → transliteration
// → 1–3 words, up to BASE_MAX characters, hyphenated. If the name is taken (in the database or by another new video of the
// same network), the next title word is added (up to 40 characters); digits are never added; if there are not enough words
// even with stop words, the video has no readable name and the hash code is used.

const BASE_MAX = 24;
const NAME_MAX = 40;
/** Public form of a name: hyphenated Latin, no digits — so it cannot be confused with a hash code (codes almost always have digits). */
export const NAME_RE = /^[a-z]+(?:-[a-z]+){0,7}$/;

const TRANSLIT = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
  і: "i",
  ї: "yi",
  є: "ye",
  ґ: "g",
};
// Stop words and common opening verbs («Продаю чёрный пиджак» → chernyy-pidzhak): they say nothing in a name.
const STOP = new Set(
  `а и но да или же ли бы не ни то как так что это этот эта эти тот та те вот ну уже ещё еще всё все весь вся
очень просто только тоже даже почти когда если пока чтобы потому где куда кто чей
я ты он она оно мы вы они мой моя моё мои твой твоя меня тебя его её ее их мне тебе нам вам им нас вас себя свой своя
в во на с со к ко у о об обо от до по за из изо для при про без над под через между перед после около
продаю купил купила думаю хочу хотел хотела говорю сказал сказала пошёл пошел пошла пришёл пришел пришла есть был была было были
будет могу можно надо нужно знаешь знаю смотри давай когда-то the a an of to in on and or is are`.split(/\s+/),
);

/** Transliteration of one word (already lowercase); null — the word is not made of Cyrillic and Latin letters. */
export function translit(word) {
  let out = "";
  for (const ch of word) {
    if (/[a-z]/.test(ch)) out += ch;
    else if (Object.hasOwn(TRANSLIT, ch)) out += TRANSLIT[ch];
    else return null;
  }
  return out || null;
}

const clean = (s) =>
  String(s || "")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/@[\w.]+/g, " ")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) || "";

/** Title words in order, in Latin: { words, base } — base is how many words the first sentence gave. */
function titleWords(title, keepStop = false) {
  const line = clean(title).toLowerCase();
  const words = [];
  let base = -1;
  for (const part of line.split(/([.!?…:;]+)/)) {
    if (/^[.!?…:;]+$/.test(part)) {
      if (words.length) base = base < 0 ? words.length : base;
      continue;
    }
    for (const raw of part.split(/[^\p{L}-]+/u)) {
      for (const w of raw.split("-")) {
        if (w.length < 2 || (!keepStop && STOP.has(w))) continue;
        const t = translit(w);
        if (t && t.length >= 2) words.push(t);
      }
    }
  }
  return { words, base: base < 0 ? words.length : base };
}

/**
 * Candidate names of a video in order of preference: first the base (1–3 words of the first sentence, up to 24 characters),
 * then the base plus the next title words one by one (up to 40 characters). The first title that yields words, from `titles`
 * in order (a TikTok caption is sometimes only #tags — then the description is used). An empty list — no readable name.
 */
export function nameCandidates(...titles) {
  // A title made only of stop words («я ещё думаю») gets a name too, but only if no title has better words:
  // a random code is not shown to people, even though a name of stop words says little.
  for (const keepStop of [false, true])
    for (const title of titles) {
      const { words, base } = titleWords(title, keepStop);
      if (!words.length) continue;
      const head = [words[0].slice(0, BASE_MAX)];
      for (let i = 1; i < Math.min(base, 3) && `${head.join("-")}-${words[i]}`.length <= BASE_MAX; i++)
        head.push(words[i]);
      const out = [head.join("-")];
      for (let i = head.length; i < words.length; i++) {
        const next = `${out.at(-1)}-${words[i]}`;
        if (next.length > NAME_MAX) break;
        if (next !== out.at(-1)) out.push(next);
      }
      return out.filter((n) => NAME_RE.test(n));
    }
  return [];
}

/**
 * Video names: Map(source → name). items — [{ source: "network:id", titles: [string…], published }]; fixed — names already given
 * (Map source → name, from the worker's database): they never change and stay taken forever, even if the video is no longer in
 * the feed. New videos get names in publishing order (the earlier one chooses first, on an equal date — by source); names are
 * unique within a network (the subdomain is part of the address).
 */
export function assignNames(items, fixed = new Map()) {
  const names = new Map(fixed);
  const taken = new Set([...fixed].map(([source, name]) => `${source.split(":")[0]}/${name}`));
  const sorted = [...items].sort(
    (a, b) => String(a.published || "9").localeCompare(String(b.published || "9")) || a.source.localeCompare(b.source),
  );
  for (const it of sorted) {
    if (names.has(it.source)) continue;
    const net = it.source.split(":")[0];
    const name = nameCandidates(...(it.titles || [])).find((n) => !taken.has(`${net}/${n}`));
    if (!name) continue;
    taken.add(`${net}/${name}`);
    names.set(it.source, name);
  }
  return names;
}
