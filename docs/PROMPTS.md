# Промпты для Nano Banana Pro

Переписанные промпты №1–№16 из `docs/PLAN.md` (там они под Photoshop). Nano Banana Pro работает иначе: нет слоёв и «генеративной заливки», вместо этого прикладываете фото и описываете словами, что изменить и что оставить. Поэтому у каждого промпта два правила: приложить референсы и явно сказать «keep … exactly as in the reference».

## Как работать

- Где: приложение Gemini (режим создания изображений, модель Pro) или Google AI Studio.
- Лицо: к каждому промпту с Тёмой прикладывайте 3–5 его фото (разный свет, анфас и три четверти) и пишите `keep the face, hair and body exactly as in the reference photos`. Без референсов модель рисует «похожего человека».
- Размер: просите пропорцию словами (`square 1:1`, `16:9`, `9:16`) и `2K`. Для OG 1200×630 генерируйте 16:9 и обрезайте по высоте.
- Цвета бренда в промпте: кремовый `#F6F1E9`, красный `#C8202A`, чёрный `#1C1517`.
- Текст на картинках не генерируем: логотип, подписи и кириллицу кладём сверху сами (скрипты `npm run og`, Canva, Figma). Модель умеет рисовать буквы, но шрифт будет не Unbounded и не Caveat.
- На каждый промпт 3–4 варианта, выбираем лучший. Готовый файл кладём в `assets/photos/` и вписываем в слот (`src="assets/photos/файл.jpg"`).

## Что генерировать нельзя

Площадка фильма, показ, зрители, фан-фесты, кадры из «Голодных игр», кейсы брендов. Это страницы-доказательства, и правило проекта «ничего не выдумывать» касается их напрямую: сгенерированный «показ фильма» для бренда равен обману. Такие слоты ждут настоящих фото.

## Что уже закрыто без генерации

| № | Что | Чем закрыто |
| --- | --- | --- |
| 1 | Логотип | SVG маски + текст в `src/components/Logo.astro` |
| 3, 5, 6 | Полосы «За кадром», «События», «Коллаборации» | настоящие фото из Immich; бренды ждут интеграций |
| 7 | Обложки видео | настоящие кадры, поле `cover` в `data/videos.json` |
| 11 | Кнопки-ссылки | CSS в `src/components/LinkButton.astro` |
| 12 | Конверт и записка | CSS в `Envelope.astro` и `Note.astro` |
| 14 | OG-картинка | `npm run og` собирает из логотипа (можно заменить фото-версией, см. ниже) |
| 16 | Фавикон и иконки | `npm run icons`: favicon.svg/.ico, apple-touch-icon, PNG для Android, манифест |

## Промпты

### №9 Фото-аватар для TikTok, YouTube, Instagram (1:1)

Приложить фото Тёмы в чёрной рубашке с маской у лица (Immich, запрос №2).

```text
Edit the attached photo. Replace the background with a solid vivid red (#C8202A) studio backdrop, smooth even lighting, a subtle soft shadow behind the person, no texture and no objects. Keep the person, face, hair, black shirt and the black masquerade mask exactly as in the photo. Square 1:1, head and shoulders centered with a little space above the head, 2K.
```

Проверка: уменьшить до кружка 110px, лицо и маска должны читаться.

### №2 Круглый портрет на главной (1:1)

Сейчас на главной нарисованный аватар. Фото-версия:

```text
Edit the attached photo. Keep the person exactly as in the photo. Replace the background with warm cinematic bokeh of floating candles in a dark gothic castle great hall, deep red and amber light, shallow depth of field, magical atmosphere. Square 1:1, 2K.
```

Файл в `assets/photos/portrait.jpg`, на главной заменить `assets/avatar.jpg` в `src/pages/index.astro`. Красное кольцо дорисует CSS. Для «Ссылок» лучше второй, другой портрет.

### №10 Аватар Telegram-канала «подvал Тёмы» (1:1)

```text
Flat vector illustration, sticker style: a small cozy basement door with warm red (#C8202A) light glowing through the gap, a black masquerade mask hanging on the door handle, cream (#F6F1E9) background, bold simple shapes, centered, no text. Square 1:1.
```

Слово «подvал» набрать Caveat поверх.

### №4 Фон под образы (реальные костюмы, «похожее место»)

Фото с зелёным экраном (`bs-miranda.jpg`, `cover-exam.jpg`, `cover-woland-begemot.jpg`) можно пересадить в декорации. Один промпт на кадр:

```text
Edit the attached photo. Keep the person, costume, wig and pose exactly as in the photo. Replace the green screen background with: modern fashion magazine editor office, floor-to-ceiling windows with a Manhattan skyline, white desk, cold daylight. Match the lighting on the person to the new scene. Same framing, 9:16.
```

Варианты фона из плана: «Голодные игры» — `dense forest arena at dusk, mist between tall pine trees, cinematic teal and orange grading`; «Мастер и Маргарита» — `Moscow park alley by a pond at night in the 1930s, old cast-iron street lamps, linden trees, moody yellow light, light fog`.

### №13 Коллаж ролей для шоурила (16:9)

Приложить 5–6 фото образов (`bs-snape-wig.jpg`, `bs-dumbledore-beard.jpg`, `bs-miranda.jpg`, `pr-woland.jpg`, `ac-film.jpg`, `cover-hippogriff.jpg`).

```text
Make a 16:9 scrapbook collage from the attached photos: cream paper (#F6F1E9) background with torn edges, strips of beige tape holding the photos, small hand-drawn red (#C8202A) and black four-point sparkles, photos slightly rotated and overlapping, every face exactly as in the originals, no text, 2K.
```

Файл в `assets/photos/ac-showreel.jpg`, слот «Шоурил» в `src/pages/acting.astro`. Тот же коллаж можно собрать без генерации скриптом из этих же фото, если нужны точные кадры без правок модели.

### №14 Превью ссылки с фото (1200×630)

```text
Edit the attached portrait. Keep the person exactly as in the photo, place them in the left third of a 16:9 frame. The remaining two thirds: clean warm cream paper (#F6F1E9) with a few small red (#C8202A) and black four-point sparkles, nothing else, empty space for a logo. 2K.
```

Обрезать до 1200×630, логотип справа добавить поверх (можно доработать `scripts/og.mjs`, чтобы он накладывал логотип на фото).

### №15 Шапка YouTube 2560×1440 (16:9)

Приложить 6–8 обложек из `assets/photos/cover-*.jpg`.

```text
16:9 banner. Along the top and bottom edges a film strip made of the attached photos, slightly tilted, keep each photo exactly as given. The central horizontal band is clean warm cream paper (#F6F1E9) with a few small red (#C8202A) and black four-point sparkles, empty for a logo and a line of text. 2K.
```

Центральная безопасная зона YouTube 1546×423: логотип и «скетчи два раза в неделю» (Caveat) добавить поверх.

### №8 Фон-текстура сайта (необязательно)

Сайт сейчас на ровном кремовом фоне, как в эталоне. Если захочется бумаги:

```text
Subtle warm cream paper texture, very fine grain and soft fibers, flat even lighting, seamless tile, no objects, no text. Square 1:1, 2K.
```

Осветлить до `#F6F1E9`, наложить с непрозрачностью 30–50%.

### №16 Иконки для «Актуального» в Instagram (1:1)

```text
Set of five simple line icons, each on its own red (#C8202A) circle: wizard hat, film clapperboard, theatre mask, envelope, popcorn bucket. Thick black (#1C1517) lines, flat, consistent style, cream (#F6F1E9) background, evenly spaced in one row, no text.
```
