// Справочник премиум-эмодзи: карточки и указатель «намерение → номера» в docs/TG-EMOJI.md собираются из
// data/tg-emoji/core.json (между метками tg-emoji:start/end). Запуск: npm run emoji; --check — только сверка (её же делает npm test).
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const DATA = new URL('data/tg-emoji/core.json', root);
export const DOC = new URL('docs/TG-EMOJI.md', root);
const START = '<!-- tg-emoji:start -->';
const END = '<!-- tg-emoji:end -->';

/** Намерение → номера эмодзи, по алфавиту намерений; номера по возрастанию. */
export function intentIndex(core) {
  const map = new Map();
  for (const e of core.emoji) for (const i of e.intents) map.set(i, [...(map.get(i) || []), e.n]);
  return new Map([...map].sort(([a], [b]) => a.localeCompare(b)).map(([i, ns]) => [i, ns.sort((a, b) => a - b)]));
}

const multiline = (s) => s.split('\n').join('\n  ');

export function renderBlock(core) {
  const out = [START, '', '## Указатель: намерение → номера', '', 'Собран из поля `intents` каждого эмодзи.', '', '| Намерение | Номера |', '| --- | --- |'];
  for (const [i, ns] of intentIndex(core)) out.push(`| \`${i}\` | ${ns.join(', ')} |`);
  out.push('', '## Карточки', '', 'В примерах `{e}` — место, куда встаёт эмодзи.');
  for (const e of core.emoji) {
    out.push('', `### ${e.n} · ${e.name_ru}`, '',
      `\`${e.id}\` · глиф ${e.fallback} · категория \`${e.category}\` · тон ${e.tone ? `\`${e.tone}\`` : '—'}`, '',
      `- **Вид:** ${e.visual}`,
      `- **Намерения:** ${e.intents.join(', ')}`,
      `- **Когда ставить:** ${e.best_use}`,
      `- **Не ставить:** ${e.avoid_when}`,
      `- **Пример:** ${multiline(e.example)}`);
  }
  out.push('', END);
  return out.join('\n');
}

export function renderDoc(doc, core) {
  const a = doc.indexOf(START), b = doc.indexOf(END);
  if (a < 0 || b < a) throw new Error('docs/TG-EMOJI.md: нет меток tg-emoji:start/end');
  return doc.slice(0, a) + renderBlock(core) + doc.slice(b + END.length);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const core = JSON.parse(fs.readFileSync(DATA, 'utf8'));
  const doc = fs.readFileSync(DOC, 'utf8');
  const next = renderDoc(doc, core);
  if (process.argv.includes('--check')) {
    if (next !== doc) { console.error('docs/TG-EMOJI.md отстал от data/tg-emoji/core.json: npm run emoji'); process.exit(1); }
    console.log('docs/TG-EMOJI.md совпадает с данными');
  } else {
    fs.writeFileSync(DOC, next);
    console.log(`docs/TG-EMOJI.md: ${core.emoji.length} карточек, ${intentIndex(core).size} намерений`);
  }
}
