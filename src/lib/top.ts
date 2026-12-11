import type { Platform, Short } from "./shorts";
import type { Pin, PinBoard } from "./feeds";

/**
 * Чистая часть топа коротких видео «Контента» (без чтения фидов и JSON — её проверяет tests/shorts-top.test.mjs):
 * ключ названия, подклейка пина Pinterest к скетчу (то же правило у «Постов» — src/lib/announce.ts) и отбор топа.
 * Правила и настройки — data/platforms.json → shorts, docs/ANNOUNCE.md.
 */

/** Ключ названия: без тегов, упоминаний, эмодзи и знаков, в нижнем регистре, ё = е. */
export function titleKey(title: string): string {
  return (title || "")
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/#[\p{L}\p{N}_]+/gu, " ")
    .replace(/@[\w.]+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const DAY = 86_400_000;

/**
 * Пины по ключу названия: пин — копия скетча, если ключ названия совпадает, а дата в пределах dedupe_days от публикации
 * скетча (ближайший по дате). Ключи короче 4 знаков не клеятся.
 */
export function pinMatcher(
  boards: PinBoard[],
  dedupeDays: number,
): (key: string, published: string | null) => Pin | null {
  const byKey = new Map<string, Pin[]>();
  for (const b of boards) {
    for (const pin of b.pins) {
      const key = titleKey(pin.title || pin.description);
      if (key.length < 4) continue;
      byKey.set(key, [...(byKey.get(key) ?? []), pin]);
    }
  }
  return (key, published) => {
    const list = byKey.get(key);
    if (!list?.length) return null;
    if (!published) return list[0];
    const t = Date.parse(published);
    const near = list
      .filter((p) => !p.created_at || Math.abs(Date.parse(p.created_at) - t) <= dedupeDays * DAY)
      .sort(
        (a, b) =>
          Math.abs(Date.parse(a.created_at ?? published) - t) - Math.abs(Date.parse(b.created_at ?? published) - t),
      );
    return near[0] ?? null;
  };
}

/** Скетч, к которому подклеен пин, и почему (поле sketch у пина в /admin/data.json и by.pinterest.match в /admin/videos.json). */
export interface PinSketch {
  key: string;
  title: string;
  published: string | null;
  delta_days: number | null;
  reason: string;
}

/**
 * Пин → скетч по тому же правилу, что pinMatcher (название + время): для каждого скетча берётся ближайший по дате пин с тем же
 * ключом названия в пределах dedupeDays; пин, который достался двум скетчам, остаётся у ближайшего. sketch — скетч и причина
 * совпадения (ключ, разница в днях, окно); null — не подклеен, тогда reason говорит почему (короткое название, нет скетча с
 * таким названием или дата дальше окна).
 */
export function pinSketches(
  boards: PinBoard[],
  sketches: { key: string; title: string; published: string | null }[],
  dedupeDays: number,
): Map<string, { sketch: PinSketch | null; reason: string }> {
  const match = pinMatcher(boards, dedupeDays);
  const best = new Map<string, PinSketch>();
  const keys = new Map<string, { title: string; published: string | null }[]>();
  for (const s of sketches) {
    if (s.key.length < 4) continue;
    keys.set(s.key, [...(keys.get(s.key) ?? []), s]);
    const pin = match(s.key, s.published);
    if (!pin) continue;
    const delta =
      pin.created_at && s.published ? Math.round((Date.parse(pin.created_at) - Date.parse(s.published)) / DAY) : null;
    const prev = best.get(pin.id);
    if (prev && Math.abs(prev.delta_days ?? 0) <= Math.abs(delta ?? 0)) continue;
    const when =
      delta == null
        ? "дата неизвестна"
        : `пин ${delta >= 0 ? "через" : "за"} ${Math.abs(delta)} дн. от публикации скетча`;
    best.set(pin.id, {
      key: s.key,
      title: s.title,
      published: s.published,
      delta_days: delta,
      reason: `название «${s.key}» + время: ${when} (окно ±${dedupeDays} дн.)`,
    });
  }
  const out = new Map<string, { sketch: PinSketch | null; reason: string }>();
  for (const pin of boards.flatMap((b) => b.pins)) {
    const sk = best.get(pin.id);
    if (sk) {
      out.set(pin.id, { sketch: sk, reason: sk.reason });
      continue;
    }
    const key = titleKey(pin.title || pin.description);
    const same = keys.get(key);
    const reason =
      key.length < 4
        ? "название пина короче 4 знаков — не клеится"
        : !same
          ? `нет скетча с названием «${key}»`
          : same.some(
                (x) =>
                  !pin.created_at ||
                  !x.published ||
                  Math.abs(Date.parse(pin.created_at) - Date.parse(x.published)) <= dedupeDays * DAY,
              )
            ? `название «${key}» и время совпали, но к скетчу ближе по времени другой пин`
            : `название «${key}» совпало, но время нет: пин ${pin.created_at?.slice(0, 10) ?? "без даты"}, скетч ${same.map((x) => x.published?.slice(0, 10) ?? "без даты").join(", ")} (окно ±${dedupeDays} дн.)`;
    out.set(pin.id, { sketch: null, reason });
  }
  return out;
}

/** Самая ранняя публикация среди копий скетча — от неё подклеивается пин (как у «Постов»). */
export const firstPublished = (s: Short): string | null =>
  [s, ...s.copies]
    .map((c) => c.published)
    .filter((d): d is string => !!d)
    .sort()[0] ?? null;

/**
 * Пин в формате записи топа: без просмотров (их у пинов нет). Пин-видео (video) «Контент» показывает официальным виджетом
 * пина в кадре ровно его размера (Player.astro, решение Тёмы 26.11), пин-картинку — карточкой 9:16 с обложкой (cover) и ссылкой (PinCard.astro).
 */
export function pinShort(pin: Pin): Short {
  return {
    platform: "pinterest",
    kind: "short",
    id: pin.id,
    title: pin.title || pin.description,
    caption: pin.description || pin.title,
    key: titleKey(pin.title || pin.description),
    tags: [],
    views: 0,
    likes: null,
    comments: null,
    shares: null,
    saved: null,
    published: pin.created_at,
    duration: null,
    url: pin.url || `https://www.pinterest.com/pin/${pin.id}/`,
    embed: "",
    video: !!pin.is_video,
    cover: pin.image?.src ?? null,
    score: 0,
    also: [],
    copies: [],
  };
}

/** Число пина для топа: видео-просмотры за окно аналитики (stats.days, 90 дней), без них — показы; null — цифр нет. */
export const pinScore = (p: Pin): number | null => p.stats?.video_views ?? p.stats?.impressions ?? null;

/**
 * Какой пин представляет Pinterest в топе: среди пинов-видео (а если видео нет — среди всех) сначала с обложкой на сайте, затем
 * по числу pinScore (видео-просмотры, без них — показы за 90 дней из аналитики воркера), а у пинов без цифр — самый свежий created_at.
 */
export function choosePin(boards: PinBoard[]): Pin | null {
  const all = boards.flatMap((b) => b.pins);
  const videos = all.filter((p) => p.is_video);
  // Пин с обложкой на сайте (fetch-feeds скачал картинку) — раньше пина без неё: карточке без обложки нечего показать
  const best = (list: Pin[]) =>
    [...list].sort(
      (a, b) =>
        Number(!!b.image?.src) - Number(!!a.image?.src) ||
        (pinScore(b) ?? -1) - (pinScore(a) ?? -1) ||
        (b.created_at ?? "").localeCompare(a.created_at ?? "") ||
        b.id.localeCompare(a.id),
    )[0] ?? null;
  return best(videos.length ? videos : all);
}

export interface TopConfig {
  limit: number;
  prefer_other_networks?: boolean;
  copy_min_share?: number;
  min_one_per_network?: boolean;
  min_one_share?: number;
  dedupe_days?: number;
}
export interface TopItem {
  item: Short; // что показываем (плеер)
  pin: string | null; // id пина Pinterest, если Pinterest представлен ссылкой у этого скетча
}

/**
 * Топ по одному скетчу, самые популярные первыми. unique — скетчи (лучшая копия + copies) по убыванию score, platforms —
 * сети с роликами. Pinterest (pins, если фид есть) — после правил сетей с просмотрами: см. комментарий у шага ниже.
 */
export function pickTop(unique: Short[], platforms: Platform[], cfg: TopConfig, pins: PinBoard[] = []): TopItem[] {
  const limit = cfg.limit;
  // Если у скетча есть почти такая же сильная копия в сети, которой в топе пока меньше, показываем её — так другие сети
  // видны, но слабые ролики не проходят
  type Choice = { anchor: Short; pick: Short; pin: string | null }; // anchor — лучшая копия (по ней место), pick — что показываем
  const choices: Choice[] = [];
  const shown: Partial<Record<Platform, number>> = {};
  const count = (p: Platform) => shown[p] ?? 0;
  const asPick = (anchor: Short, copy: Short): Short => {
    if (copy === anchor) return anchor;
    const rest = [anchor, ...anchor.copies.filter((c) => c !== copy)];
    return {
      ...copy,
      score: anchor.score,
      copies: rest,
      also: [...new Set(rest.map((c) => c.platform).filter((p) => p !== copy.platform))],
    };
  };
  for (const a of unique) {
    if (a.views <= 0) continue;
    if (choices.length >= limit) break;
    let pick = a;
    if (cfg.prefer_other_networks) {
      const alt = a.copies
        .filter((c) => c.views >= (cfg.copy_min_share ?? 0.5) * a.views && count(c.platform) < count(a.platform))
        .sort((x, y) => y.views - x.views)[0];
      if (alt) pick = asPick(a, alt);
    }
    shown[pick.platform] = count(pick.platform) + 1;
    choices.push({ anchor: a, pick, pin: null });
  }
  const dropLast = (): boolean => {
    for (let i = choices.length - 1; i >= 0; i--) {
      if (count(choices[i].pick.platform) > 1) {
        shown[choices[i].pick.platform] = count(choices[i].pick.platform) - 1;
        choices.splice(i, 1);
        return true;
      }
    }
    return false;
  };

  // Минимум одно место каждой сети, но только сильным роликом: если сети в топе нет, а её лучший ещё не показанный ролик
  // не слабее min_one_share от последнего места, он вытесняет с конца ролик сети, у которой мест больше одного
  if (cfg.min_one_per_network && limit > 0 && choices.length >= limit) {
    const floor = (cfg.min_one_share ?? 0.25) * choices[choices.length - 1].anchor.views;
    const taken = new Set(choices.map((c) => c.anchor));
    for (const p of platforms) {
      if (p === "pinterest" || count(p)) continue;
      const best = unique
        .filter((c) => !taken.has(c))
        .flatMap((c) =>
          [c, ...c.copies]
            .filter((x) => x.platform === p && x.views > 0)
            .map((x) => ({ anchor: c, pick: asPick(c, x), pin: null })),
        )
        .sort((x, y) => y.pick.views - x.pick.views)[0];
      if (!best || best.pick.views < floor) continue;
      if (!dropLast()) break;
      shown[p] = 1;
      taken.add(best.anchor);
      choices.push(best);
    }
    choices.sort((x, y) => y.anchor.score - x.anchor.score || y.anchor.views - x.anchor.views);
  }

  // Pinterest: просмотры пинов — аналитика за 90 дней, а не за всё время, как у сетей, поэтому min_one_share к нему неприменимо.
  // Пин выбирает choosePin (пин-видео с наибольшим числом, без цифр — самый свежий) среди пинов, чей скетч не в топе, и он занимает
  // последнее место сети, у которой мест больше одного (или свободное, если топ не полон). Все пины — копии скетчей из топа —
  // отдельного места нет: Pinterest представлен ссылкой у скетча лучшего пина.
  // Своё место — пину, чей скетч ещё не в топе (choosePin среди них: на «Контенте» пин-видео — виджет Pinterest, решение Тёмы
  // 26.11, №157); только если все пины — копии скетчей из топа, Pinterest — ссылкой у лучшего из них.
  if (cfg.min_one_per_network && limit > 0 && pins.some((b) => b.pins.length)) {
    const match = pinMatcher(pins, cfg.dedupe_days ?? 14);
    const hosted = new Set(choices.map((c) => match(c.anchor.key, firstPublished(c.anchor))?.id).filter(Boolean));
    const free = pins.map((b) => ({ ...b, pins: b.pins.filter((p) => !hosted.has(p.id)) }));
    const pin = choosePin(free.some((b) => b.pins.length) ? free : pins);
    if (pin) {
      const host = choices.find((c) => match(c.anchor.key, firstPublished(c.anchor))?.id === pin.id);
      if (host) host.pin = pin.id;
      else if (choices.length < limit || dropLast()) {
        const item = pinShort(pin);
        shown.pinterest = 1;
        choices.push({ anchor: item, pick: item, pin: null });
      }
    }
  }

  return choices.map((c) => ({ item: c.pick, pin: c.pin }));
}
