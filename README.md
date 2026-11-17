# daetotyoma.com

Сайт-визитка автора скетчей Тёмы (@da_eto_tyoma): 9 страниц на Astro, статика, из клиентского JS только плеер TikTok на «Скетчах».

## Команды

```bash
npm install          # один раз, нужен Node 22.23.4+ (см. .nvmrc)
npm run dev          # http://localhost:4321
npm run build        # собрать сайт в dist/
npm run preview      # посмотреть собранный dist/
npm run check        # проверка типов и разметки (astro check)
npm run shots        # снимки сайта и эталона на 1440/390 + проверки (нужен Playwright)
npm run todo         # собрать docs/TODO.md: что осталось заполнить
npm run og           # пересобрать public/og.jpg из логотипа
```

## Где что

- `src/pages/` — 9 страниц, тексты дословно из эталона; `src/components/` — компоненты; `src/layouts/BaseLayout.astro` — head, шапка, футер.
- `src/lib/` — доступ к данным (`data.ts`), форматирование цифр (`format.ts`), картинки из `assets/` (`images.ts`), меню (`nav.ts`); `src/data/sketches.ts` — порядок плейлистов.
- `data/*.json` — единственный источник цифр и фактов: аудитория, видео, фильм, ссылки.
- `assets/` — картинки; новые фото Тёмы кладутся в `assets/photos/` и подставляются полем `src` у `<PhotoSlot>`.
- `design/preview/` — утверждённый дизайн (эталон), `design/source/` — исходник холста. В сборку не входят.
- `docs/PLAN.md` — план проекта, `docs/TODO.md` — что осталось заполнить, `docs/DEPLOY.md` — как выложить.

Правила проекта — в `CLAUDE.md`.
