import { playlistSizes, videoById, cases } from './data';
import { fmtStat } from './format';
import type { Truth } from './truth';

/**
 * Общие блоки медиакита: одни данные для /media-kit.json (formats, cases) и для «Коллабораций» (блоки «Форматы» и «Кейс»),
 * чтобы на странице и в JSON не было двух копий текста. Числа — только из единого источника истины (src/lib/truth.ts).
 */
export interface Format { title: string; text: string }

/**
 * Голос текста: 'third' — для машин (/media-kit.json, llms.txt), 'first' — на странице «Коллаборации», от первого лица
 * (AGENTS.md, голос сайта). Одни данные и числа — два голоса (задача #224).
 */
export type Voice = 'first' | 'third';

/** Форматы сотрудничества; число ролика-примера — из truth.videos.featured (сверяет scripts/truth-check.mjs). */
export function mediaKitFormats(t: Truth, voice: Voice = 'third'): Format[] {
  const hunger = videoById('7634568393722498326');
  const hungerViews = t.videos.featured[hunger.tiktok_id]?.views ?? null;
  const series = playlistSizes['Если бы я учился в Хогвартсе'];
  return [
    { title: 'Кино и стриминг — пересказ к премьере', text: `${voice === 'first' ? 'Пересказываю фильм или сериал за минуту в своём стиле, все роли играю сам.' : 'Пересказывает фильм или сериал за минуту в своём стиле, все роли — его.'} Так появились «Дьявол носит Prada» и «Голодные игры»${hungerViews != null ? ` (${fmtStat(hungerViews)} просмотров)` : ''}.` },
    { title: 'Фандомный скетч с интеграцией', text: 'Продукт попадает в Хогвартс, к Воланду или к Миранде Пристли — и становится частью шутки, а не рекламной паузой.' },
    { title: 'Серия «Если бы я…»', text: `Сериальный формат: «Если бы я учился в Хогвартсе» — уже ${series} выпусков. Бренд может жить в нескольких эпизодах подряд.` },
    { title: 'Книги, косплей, настолки и мерч', text: `${voice === 'first' ? 'Зрители находят меня по запросам «гарри поттер» и «снейп», а я сам косплеер' : 'Зрители находят его по запросам «гарри поттер» и «снейп», а он сам косплеер'} — естественная пара для книжных, издательств, настольных игр и фанатского мерча.` },
  ];
}

/** Кейсы для машин: суть в третьем лице (data/cases.json → fact). На странице — тот же кейс, текст от первого лица (text). */
export const mediaKitCases = () => cases.map((c) => ({ partner: c.partner, project: c.project, year: c.year, summary: c.fact }));
