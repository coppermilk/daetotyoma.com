// Субтитры роликов (docs/SUBTITLES.md): порт нарезки на Node даёт те же файлы, что эталон scripts/reference/build_subtitles.py
// (fixtures/subtitles/whisper.json — синтетические транскрипции Whisper и выход эталона), разбор .vtt сборки сходится с индексом,
// привязка новых роликов к фидам работает на реальных подписях, а data/subtitles/ проходит проверку. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { cuesFromWhisper, vttText, srtText, parseSrt, wrapTwoLines, joinWords, tsVtt, normTitle, matchFeedItem, check, wordCount } from '../scripts/subtitles.mjs';
import { parseVtt, transcriptText } from '../src/lib/vtt.ts';

const root = new URL('../', import.meta.url);
const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/subtitles/whisper.json', import.meta.url), 'utf8'));
const OUT = path.join(root.pathname, 'data', 'subtitles');
const index = JSON.parse(fs.readFileSync(path.join(OUT, 'index.json'), 'utf8'));

test('нарезка Whisper → реплики совпадает с эталоном байт в байт (vtt и srt), флаги и качество — те же', () => {
  for (const [name, c] of Object.entries(fixture.cases)) {
    const { cues, flags } = cuesFromWhisper(c.transcript);
    assert.equal(cues.length, c.cues, `${name}: число реплик`);
    assert.equal(wordCount(cues), c.words, `${name}: число слов`);
    if (c.vtt) {
      assert.equal(vttText(cues), c.vtt, `${name}: .vtt`);
      assert.equal(srtText(cues), c.srt, `${name}: .srt`);
    } else assert.equal(cues.length, 0, `${name}: эталон без файла — реплик быть не должно`);
    // «empty» и «sensitive:» ставит запись целиком (buildEntry), а не нарезка
    const own = (f) => f !== 'empty' && !f.startsWith('sensitive:');
    assert.deepEqual(flags.filter(own), c.flags.filter(own), `${name}: флаги`);
    if (c.flags.includes('empty')) assert.equal(cues.length, 0, `${name}: эталон пометил пустым`);
  }
  assert.ok(Object.keys(fixture.cases).length >= 8);
});

test('мелкие правила: перенос двух строк по середине, склейка «-ля», таймкод, округление половины к чётному', () => {
  assert.equal(wrapTwoLines('короткая строка'), 'короткая строка');
  assert.equal(wrapTwoLines('Тёма. Да, я научил эту сироту манерами не оскорблять'), 'Тёма. Да, я научил эту сироту\nманерами не оскорблять');
  assert.equal(joinWords(['О', '-ля', '-ля', 'и', 'всё']), 'О-ля-ля и всё');
  assert.equal(tsVtt(3661.5), '01:01:01.500');
  assert.equal(tsVtt(0.0005), '00:00:00.000'); // 0.5 мс → к чётному, как round() в Python
  assert.equal(tsVtt(0.0015), '00:00:00.002');
});

test('все .vtt сборки читаются и сходятся с индексом; текст ролика — одна строка без переносов', () => {
  const withText = index.entries.filter((e) => e.subtitles);
  assert.ok(withText.length >= 170, 'в бекфиле больше 170 роликов с текстом');
  for (const e of withText) {
    const raw = fs.readFileSync(path.join(OUT, e.subtitles.ru.vtt), 'utf8');
    const cues = parseVtt(raw);
    assert.equal(cues.length, e.cues, `${e.id}: реплик в файле и в индексе`);
    assert.deepEqual(cues.map((c) => c.text), parseSrt(raw.replace(/^WEBVTT[\s\S]*?\n\n/, '')).map((c) => c.text.replace(/ /g, ' ')).map((t, i) => cues[i].text.includes('\n') ? cues[i].text : t), `${e.id}: разбор сайта и скрипта согласны`);
    for (let i = 1; i < cues.length; i++) assert.ok(cues[i].start >= cues[i - 1].end - 1e-6, `${e.id}: реплики ${i} и ${i + 1} пересекаются`);
    const text = transcriptText(cues);
    assert.ok(!text.includes('\n') && text.split(/\s+/).length === e.words, `${e.id}: слов в тексте ${text.split(/\s+/).length}, в индексе ${e.words}`);
  }
  assert.ok(index.entries.every((e) => e.public && !('stats' in e) && !('video_file' in e)), 'публичный индекс: только публичные записи, без цифр и файлов NAS');
});

test('проверка data/subtitles/ (как npm run subs -- --check) без проблем', () => {
  const r = check(OUT);
  assert.deepEqual(r.problems, []);
  assert.equal(r.entries, index.count);
});

test('привязка к фидам: подпись из имени .mp4 находит ролик по ключу и дате, чужие и далёкие — нет', () => {
  const feed = [
    { id: '7709914477419924758', key: normTitle('Драко всё ещё ходит на кружок #волдеморт #гарриПоттер #скетч #комедия'), date: '2026-11-19T16:05:57.000Z' },
    { id: '7706186049112722710', key: normTitle('Дедушка тоже начинал с плана 👍 #мотивация #дедушка #скетч #комедия'), date: '2026-11-09T16:13:00.000Z' },
    { id: '1', key: normTitle('Дедушка тоже начинал с плана'), date: '2025-11-09T16:13:00.000Z' }, // год назад — не он
  ];
  assert.equal(matchFeedItem(feed, ['Драко всё ещё ходит на кружок #волдеморт #гарриПоттер #скетч #комедия', 'Драко всё ещё ходит на кружок'], '2026-11-14')?.id, '7709914477419924758');
  assert.equal(matchFeedItem(feed, ['Дедушка тоже начинал с плана 👍 #мотивация #дедушка #скетч #комедия', 'Лопату, кстати, так и не нашли'], '2026-11-07')?.id, '7706186049112722710');
  assert.equal(matchFeedItem(feed, ['Маньяк всё ещё ждёт вторую галочку'], '2026-11-12'), null);
  assert.equal(matchFeedItem(feed, ['Драко всё ещё ходит на кружок'], '2026-12-20'), null, 'ролик вышел задолго до папки — не он');
  assert.equal(normTitle('Через год Гарри пришёл заранее. #дамблдор #гарриПоттер'), 'через год гарри пришел заранее');
  assert.equal(normTitle('Через год Гарри пришeл заранее'), 'через год гарри пришел заранее', 'латинская e внутри русского слова');
  assert.equal(normTitle('feat. ГАНС'), 'feat ганс', 'латинские слова не трогаем');
});
