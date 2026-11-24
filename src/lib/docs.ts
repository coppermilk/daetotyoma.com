import { RESOURCES } from '../../functions/_lib/commands.mjs';

/**
 * Зеркало документации (решение Тёмы: один источник истины — markdown в репозитории). Документы — файлы из RESOURCES реестра в том
 * же порядке, что получают агенты MCP (`resources/read`); здесь они только переводятся в HTML для страниц, руками ничего не пишется.
 * Две страницы делят список ресурсов без остатка: открытые — /developers/ (src/pages/developers.astro), внутренние (internal: регламент
 * команды docs/TEAM.md) — «Команда» → «Регламент» под паролем админки (src/pages/admin/rules.astro). Меняется документ — меняются страницы.
 */
export type Resource = { uri: string; key: string; file: string; title: string; description: string; internal?: boolean };
export type MirrorDoc = Resource & { html: string; toc: { depth: number; slug: string; text: string }[] };
type Md = { compiledContent: () => Promise<string>; getHeadings: () => { depth: number; slug: string; text: string }[] };

const files = import.meta.glob<Md>(['../../docs/*.md', '../../workers/*/README.md']);

/** Какие ресурсы на какой странице: public — /developers/, internal — «Регламент» админки. */
export const PICK = { public: (r: Resource) => !r.internal, internal: (r: Resource) => !!r.internal } as const;

/** Документы ресурсов выбранной части как HTML с оглавлением второго уровня. page — для текста ошибки сборки. */
export async function mirrorDocs(part: keyof typeof PICK, page: string): Promise<MirrorDoc[]> {
  return Promise.all(
    (RESOURCES as Resource[]).filter(PICK[part]).map(async (r) => {
      const mod = files[`../../${r.file}`];
      if (!mod) throw new Error(`${page}: документа ${r.file} из RESOURCES нет в репозитории`);
      const m = await mod();
      const headings = m.getHeadings();
      const h1 = headings.find((h) => h.depth === 1);
      // Заголовки документа на уровень ниже заголовка страницы; id с префиксом ключа, чтобы «Деплой» двух README не совпали
      const html = (await m.compiledContent())
        .replace(/<h([1-5])([^>]*)\sid="([^"]*)"/g, (_, d, attrs, id) => `<h${Number(d) + 1}${attrs} id="${r.key}-${id}"`)
        .replace(/<h([1-5])>/g, (_, d) => `<h${Number(d) + 1}>`)
        .replace(/<\/h([1-5])>/g, (_, d) => `</h${Number(d) + 1}>`)
        .replace(/<table>/g, '<div class="scroll wide" tabindex="0"><table>')
        .replace(/<\/table>/g, '</table></div>')
        .replace(/<pre>/g, '<pre tabindex="0">'); // код и таблицы листаются вбок — доступны с клавиатуры
      return { ...r, html, title: h1?.text || r.title, toc: headings.filter((h) => h.depth === 2).map((h) => ({ ...h, slug: `${r.key}-${h.slug}` })) };
    }),
  );
}
