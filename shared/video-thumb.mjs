// Обложка ролика для VideoObject.thumbnailUrl (Search Console: «Missing field thumbnailUrl»): только стабильный адрес.
// YouTube — i.ytimg.com по id; TikTok — своя копия на сайте (/images/tiktok/<id>.webp, scripts/fetch-feeds.mjs, поле thumb);
// временные ссылки сетей (cover_image_url, Instagram CDN) сюда не попадают. Нет обложки — null, и узла VideoObject нет.
const YT = /youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/;
const YT_URL = /[?&]v=([\w-]{11})|shorts\/([\w-]{11})/;

/** Своя обложка скетча: у самого ролика или у любой его копии в другой сети (тот же ролик). */
export function thumbOf(s) {
  return s.thumb ?? s.copies?.find((c) => c.thumb)?.thumb ?? null;
}

/** Абсолютный адрес обложки ролика { url, embed, platform, thumbnail } или null. site — URL сайта. */
export function videoThumbnail(site, v) {
  const yt =
    v.embed.match(YT)?.[1] ?? (v.platform === "youtube" ? v.url.match(YT_URL)?.slice(1).find(Boolean) : undefined);
  if (yt) return `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`;
  return v.thumbnail ? new URL(v.thumbnail, site).href : null;
}

/** Размеры обложки YouTube от лучшей к худшей: maxresdefault 1280×720, sddefault 640×480, hqdefault 480×360 (есть у каждого ролика).
 *  Пост канала с hqdefault выглядел «шакальным» (№608/№609): 480 px против цели ≥1280. maxres есть не у всех роликов — адрес проверяем. */
export const YT_COVER_SIZES = ["maxresdefault", "sddefault", "hqdefault"];
const ytCoverMemo = new Map();
export function youtubeCover(id, fetchFn = fetch) {
  const hit = ytCoverMemo.get(id);
  if (hit) return hit;
  const found = (async () => {
    for (const size of YT_COVER_SIZES.slice(0, -1)) {
      const url = `https://i.ytimg.com/vi/${id}/${size}.jpg`;
      try {
        const res = await fetchFn(url, { method: "HEAD", signal: AbortSignal.timeout(5_000) });
        if (res.ok) return url;
      } catch {
        /* сеть недоступна — берём следующий размер, в конце всегда hqdefault */
      }
    }
    return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  })();
  if (fetchFn === fetch) ytCoverMemo.set(id, found);
  return found;
}
