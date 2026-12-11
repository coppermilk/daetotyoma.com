import type { Short } from "./shorts";

/**
 * Какую копию скетча показывать — одна функция для «Контента» (склейка в src/lib/shorts.ts → cluster) и «Коллабораций»
 * (data/videos.json → collabs, src/lib/truth.ts): сеть с наибольшими просмотрами, при равенстве — с наибольшими лайками,
 * потом более свежая. Копия без просмотров (null или 0 — например, Instagram без insights) выбирается, только если цифр нет ни
 * у одной копии. Чистый модуль без JSON и фидов — его зовут тесты (tests/best.test.mjs).
 */
type Copy = Pick<Short, "views" | "likes" | "published">;
const time = (c: Copy) => (c.published ? Date.parse(c.published) || 0 : 0);

export function bestCopy<T extends Copy>(copies: T[]): T | undefined {
  const counted = copies.filter((c) => (c.views ?? 0) > 0);
  const pool = counted.length ? counted : copies;
  return [...pool].sort(
    (a, b) => (b.views ?? 0) - (a.views ?? 0) || (b.likes ?? 0) - (a.likes ?? 0) || time(b) - time(a),
  )[0];
}

/** Ключ скетча в data/videos.json → collabs: «ключ названия|ГГГГ-ММ-ДД» (key из склейки и день самой ранней публикации, UTC) —
 *  у рубрик название повторяется («если бы я учился в хогвартсе» — 28 скетчей), день отличает выпуск. */
export const sketchRef = (s: Pick<Short, "key" | "published" | "copies">): string => {
  const days = [s, ...s.copies]
    .map((c) => c.published)
    .filter((d): d is string => !!d)
    .map((d) => new Date(d).toISOString().slice(0, 10))
    .sort();
  return `${s.key}|${days[0] ?? ""}`;
};

/** Скетч по ключу «ключ|день»: тот, у кого совпадает ключ названия и день самой ранней публикации. Нет такого — undefined. */
export function findSketch<T extends Pick<Short, "key" | "published" | "copies" | "kind">>(
  sketches: T[],
  ref: string,
): T | undefined {
  return sketches.find((s) => s.kind === "short" && sketchRef(s) === ref);
}
