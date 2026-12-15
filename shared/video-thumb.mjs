// Video thumbnail for VideoObject.thumbnailUrl (Search Console: "Missing field thumbnailUrl"): only a stable address.
// YouTube — i.ytimg.com by id; TikTok — our own copy on the site (/images/tiktok/<id>.webp, scripts/fetch-feeds.mjs, field
// thumb); temporary network links (cover_image_url, Instagram CDN) never get here. No thumbnail — null, and no VideoObject node.
const YT = /youtube(?:-nocookie)?\.com\/embed\/([\w-]{11})/;
const YT_URL = /[?&]v=([\w-]{11})|shorts\/([\w-]{11})/;

/** Our own thumbnail of a sketch: on the video itself or on any of its copies on another network (the same video). */
export function thumbOf(s) {
  return s.thumb ?? s.copies?.find((c) => c.thumb)?.thumb ?? null;
}

/** Absolute thumbnail URL of a video { url, embed, platform, thumbnail }, or null. site — the site URL. */
export function videoThumbnail(site, v) {
  const yt =
    v.embed.match(YT)?.[1] ?? (v.platform === "youtube" ? v.url.match(YT_URL)?.slice(1).find(Boolean) : undefined);
  if (yt) return `https://i.ytimg.com/vi/${yt}/hqdefault.jpg`;
  return v.thumbnail ? new URL(v.thumbnail, site).href : null;
}

/** YouTube thumbnail sizes from best to worst: maxresdefault 1280×720, sddefault 640×480, hqdefault 480×360 (every video has
 *  it). A channel post with hqdefault looked blurry: 480 px against a target of ≥1280. Not every video has maxres — so the
 *  address is checked. */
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
        /* network unavailable — try the next size; hqdefault is always last */
      }
    }
    return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  })();
  if (fetchFn === fetch) ytCoverMemo.set(id, found);
  return found;
}
