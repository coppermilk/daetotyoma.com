// Читаемое имя ссылки на ролик (решение Тёмы 01.12.2026, задача №321): tiktok.daetotyoma.com/chernyy-pidzhak вместо
// tiktok.daetotyoma.com/jb4nw3g. Сеть — поддомен («куда»), имя — транслит названия скетча. Хешевый код остаётся основным
// именем ссылки в базе: переходы по обоим адресам пишутся на него, счёт общий.
//
// Здесь только формула: она ПРЕДЛАГАЕТ имя новому ролику. Выданное имя закрепляет воркер go в своей базе (link_names) и больше
// не меняет: адрес из поста канала живёт годами, а подпись правят, ролики удаляют, фид бывает пустым (приёмка №321).
// Правило: первая фраза названия без #тегов, @ников и адресов → слова без служебных из STOP → транслит → 1–3 слова,
// до BASE_MAX знаков, через дефис. Имя занято (в базе или другим новым роликом той же сети) — добавляется следующее слово
// названия (до 40 знаков), цифры не добавляются; слов не хватило даже со служебными — у ролика нет читаемого имени, работает хешевый код.

const BASE_MAX = 24;
const NAME_MAX = 40;
/** Публичный вид имени: латиница через дефис, без цифр — так его не спутать с хешевым кодом (в коде почти всегда есть цифры). */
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
// Служебные слова и частые глаголы-зачины («Продаю чёрный пиджак» → chernyy-pidzhak): в имени они ничего не говорят.
const STOP = new Set(
  `а и но да или же ли бы не ни то как так что это этот эта эти тот та те вот ну уже ещё еще всё все весь вся
очень просто только тоже даже почти когда если пока чтобы потому где куда кто чей
я ты он она оно мы вы они мой моя моё мои твой твоя меня тебя его её ее их мне тебе нам вам им нас вас себя свой своя
в во на с со к ко у о об обо от до по за из изо для при про без над под через между перед после около
продаю купил купила думаю хочу хотел хотела говорю сказал сказала пошёл пошел пошла пришёл пришел пришла есть был была было были
будет могу можно надо нужно знаешь знаю смотри давай когда-то the a an of to in on and or is are`.split(/\s+/),
);

/** Транслит одного слова (уже в нижнем регистре); null — слово не из букв кириллицы и латиницы. */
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

/** Слова названия по порядку в латинице: { words, base } — base — сколько слов дала первая фраза. */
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
 * Имена-кандидаты ролика по порядку предпочтения: сначала основа (1–3 слова первой фразы, до 24 знаков), потом основа
 * плюс следующие слова названия по одному (до 40 знаков). Первое название, давшее слова, — из titles по порядку
 * (у TikTok подпись бывает из одних #тегов — тогда берётся описание). Пустой список — читаемого имени нет.
 */
export function nameCandidates(...titles) {
  // Название из одних служебных слов («я ещё думаю») тоже получает имя, но только если ни в одном названии нет слов получше:
  // случайный код людям не показываем (№539), хотя имя из служебных слов говорит мало.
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
 * Имена роликов: Map(source → имя). items — [{ source: «сеть:id», titles: [строка…], published }]; fixed — уже выданные имена
 * (Map source → имя, из базы воркера): они не меняются и заняты навсегда, даже если ролика больше нет в фиде. Новые ролики
 * получают имена по очереди публикации (раньше вышедший выбирает первым, при равной дате — по source); имена уникальны
 * внутри сети (поддомен — часть адреса).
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
