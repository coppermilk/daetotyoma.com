// Справочник премиум-эмодзи (docs/TG-EMOJI.md, ресурс docs://tg-emoji, задача №174): данные — data/tg-emoji/core.json,
// документ — их зеркало. Номер, id, смысл и тон в таблице документа должны совпадать с данными. Запуск: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { RESOURCES } from '../functions/_lib/commands.mjs';

const root = new URL('../', import.meta.url);
const core = JSON.parse(fs.readFileSync(new URL('data/tg-emoji/core.json', root), 'utf8'));
const doc = fs.readFileSync(new URL('docs/TG-EMOJI.md', root), 'utf8');
const TONES = ['warm', 'funny_ironic', 'cute', 'sad', 'decor', 'functional'];

test('core.json: 69 эмодзи по порядку, id уникальны, у каждого смысл и «когда ставить»', () => {
  assert.equal(core.emoji.length, 69);
  assert.equal(core.count, core.emoji.length);
  assert.deepEqual(core.emoji.map((e) => e.n), Array.from({ length: 69 }, (_, i) => i + 1));
  assert.equal(new Set(core.emoji.map((e) => e.id)).size, 69, 'id не повторяются');
  for (const e of core.emoji) {
    assert.match(e.id, /^\d{18,20}$/, `№${e.n}: custom_emoji_id — число`);
    assert.ok(e.fallback && e.name_ru && e.best_use, `№${e.n}: нужны fallback, name_ru и best_use`);
    assert.ok(e.tone === null || TONES.includes(e.tone), `№${e.n}: тон из правил набора или null`);
    assert.ok('category' in e, `№${e.n}: поле category есть (null, пока набор не размечен)`);
  }
});

test('docs/TG-EMOJI.md — зеркало core.json и ресурс MCP docs://tg-emoji', () => {
  const rows = [...doc.matchAll(/^\| (\d+) \| `(\d+)` \| (.+?) \| (.+?) \| (.+?) \| (.+?) \|$/gm)];
  assert.equal(rows.length, core.emoji.length, 'в таблице документа по строке на эмодзи');
  for (const [, n, id, fallback, name, use, tone] of rows) {
    const e = core.emoji[Number(n) - 1];
    assert.deepEqual([id, fallback, name, use, tone], [e.id, e.fallback, e.name_ru, e.best_use, e.tone || '—'], `№${n}: документ и данные разошлись`);
  }
  for (const t of TONES) {
    const line = doc.match(new RegExp(`^\\| \`${t}\` — .+? \\| (.+) \\|$`, 'm'));
    assert.ok(line, `в документе есть тон ${t}`);
    assert.deepEqual(line[1].split(', ').map(Number).sort((a, b) => a - b), core.emoji.filter((e) => e.tone === t).map((e) => e.n), `тон ${t}: номера совпадают`);
  }
  assert.ok(doc.includes('<tg-emoji emoji-id="'), 'документ показывает вставку');
  assert.ok(RESOURCES.some((r) => r.uri === 'docs://tg-emoji' && r.file === 'docs/TG-EMOJI.md'));
});
