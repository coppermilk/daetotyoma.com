import { loadTikTok } from './tiktok';
import { loadInstagram, loadPinterest } from './social';
import { cachedYouTube, fetchLongAll, fetchShorts } from './youtube';
import { formatViews, roundStat } from './format';

/**
 * Реальные охваты из лент соцсетей вместо ручного снимка data/audience.json (он остаётся запасным и источником
 * демографии, которой в API нет). «За год» — ролики, вышедшие за последние 365 дней: их просмотры, лайки, репосты.
 * Считается при сборке; без ленты TikTok возвращает null.
 */
export interface Reach {
  asOf: string | null;                 // дата ленты TikTok
  platforms: string[];                 // откуда есть данные: tiktok, youtube, instagram, pinterest
  year: { views: number; likes: number; shares: number; comments: number };
  followers: { total: number; by: Record<string, number> };
  tiktokAllTimeLikes: number | null;
}

const YEAR = 365 * 86_400_000;

export async function computeReach(): Promise<Reach | null> {
  const tt = loadTikTok();
  if (!tt) return null;
  // Ленты YouTube подгружаются (и кэшируются) один раз за сборку — ждём их, чтобы главная и «Коллаборации» считали одинаково
  const [ytLong, ytShorts] = await Promise.all([fetchLongAll(), fetchShorts()]);
  const since = Date.now() - YEAR;
  const recent = (iso: string | null | undefined) => !!iso && Date.parse(iso) >= since;
  const year = { views: 0, likes: 0, shares: 0, comments: 0 };
  const by: Record<string, number> = {};
  const platforms: string[] = ['tiktok'];

  for (const v of tt.videos) {
    if (!recent(v.created_at)) continue;
    year.views += v.views ?? 0;
    year.likes += v.likes ?? 0;
    year.shares += v.shares ?? 0;
    year.comments += v.comments ?? 0;
  }
  if (tt.user?.followers != null) by.tiktok = tt.user.followers;

  const yt = cachedYouTube();
  const ytVideos = [...ytLong, ...ytShorts];
  if (ytVideos.length) {
    platforms.push('youtube');
    for (const v of ytVideos) if (recent(v.published)) year.views += v.views ?? 0;
    if (yt.channel?.subscribers != null) by.youtube = yt.channel.subscribers;
  }

  const ig = loadInstagram();
  if (ig && ig.items.length) {
    platforms.push('instagram');
    for (const i of ig.items) {
      if (!recent(i.timestamp)) continue;
      year.views += i.views ?? 0;
      year.likes += i.likes ?? 0;
      year.comments += i.comments ?? 0;
      year.shares += i.shares ?? 0;
    }
    if (ig.user?.followers != null) by.instagram = ig.user.followers;
  }

  const pin = loadPinterest();
  if (pin?.user?.followers != null) {
    platforms.push('pinterest');
    by.pinterest = pin.user.followers;
  }

  return {
    asOf: tt.fetched_at,
    platforms,
    year,
    followers: { total: Object.values(by).reduce((s, n) => s + n, 0), by },
    tiktokAllTimeLikes: tt.user?.likes ?? null,
  };
}

/** 6 412 345 → «6,4 млн», 781 234 → «781 тыс.» — как округлены цифры эталона. */
export const fmtStat = (n: number) => roundStat(formatViews(n));
