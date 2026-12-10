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
  const yt = v.embed.match(YT)?.[1] ?? (v.platform === 'youtube' ? v.url.match(YT_URL)?.slice(1).find(Boolean) : undefined);
  if (yt) return `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`;
  return v.thumbnail ? new URL(v.thumbnail, site).href : null;
}
