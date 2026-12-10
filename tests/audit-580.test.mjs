// Аудит №580 (задачи №602–№604): кнопка «Написать мне» везде к форме брифа, письмо — второй ссылкой; адреса почты не меньше 40px в высоту.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('призыв в конце страниц: кнопка — к форме брифа, письмо — второй ссылкой', () => {
  for (const f of ['content', 'backstage', 'about', 'acting', 'events', 'premieres']) {
    const cta = (read(`src/pages/${f}.astro`).match(/<Cta\b[^>]*>/) || [''])[0];
    assert.match(cta, /href=\{BRIEF_HREF\}/, `${f}: кнопка ведёт к форме брифа`);
    assert.match(cta, /\bmail\b/, `${f}: письмо — второй ссылкой`);
  }
});

test('адреса почты в тексте страниц — область нажатия не меньше 40px', () => {
  const rules = [
    ['src/pages/acting.astro', /\.rep a \{[^}]*min-height: 44px/],
    ['src/pages/contact.astro', /\.reps a \{[^}]*min-height: 44px/],
    ['src/pages/contact.astro', /\.address \{[^}]*min-height: 44px/],
    ['src/pages/collabs.astro', /\.pitch a \{[^}]*min-height: 44px/],
  ];
  for (const [f, re] of rules) assert.match(read(f), re, `${f}: ${re}`);
});
