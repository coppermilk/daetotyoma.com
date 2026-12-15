import { RESOURCES } from "../../functions/_lib/commands.mjs";

/**
 * Зеркала документации (решения Тёмы: один источник истины — markdown в репозитории и то, что отдаёт MCP; «все документы — зеркалом
 * на сайте»). Здесь документы только переводятся в HTML для страниц, руками ничего не пишется:
 * - /developers/ — открытые ресурсы MCP (mirrorDocs('public')) и таблица реестра;
 * - «Команда» → «Документы» → «Что получает агент» (/admin/team/docs/start/) — что получает агент команды: промпт, сигнал будильника, инструкция MCP, права по видам
 *   (codeDoc — тексты прямо из кода, которым их отдаёт сервер) и регламент команды (mirrorDocs('rules'): docs/TEAM.md, ресурс team://rules);
 * - «Команда» → «Документы» (/admin/team/docs/) — каждый markdown репозитория (mirrorAll), ресурсы MCP первыми: список с поиском
 *   (docGroups, searchIndex) и своя страница у каждого документа (/admin/team/docs/<ключ>/).
 * Страницы разведены по читателю (план рефакторинга админки, этап 6г): «Правила» — тому, кто ведёт команду; рабочие документы
 * (живой текст, эмодзи Telegram, субтитры и остальное) — в «Документации». Меняется документ или код — меняются страницы со следующей сборкой.
 */
export type Resource = {
  uri: string;
  key: string;
  file: string;
  title: string;
  description: string;
  internal?: boolean;
};
export type MirrorDoc = {
  key: string;
  file: string;
  title: string;
  uri?: string;
  via?: string;
  html: string;
  toc: { depth: number; slug: string; text: string }[];
};
type Md = {
  compiledContent: () => Promise<string>;
  getHeadings: () => { depth: number; slug: string; text: string }[];
};

/** Все markdown-документы репозитория: документация, README воркеров, правила для агентов в репозитории, README и скиллы ролей (skills/). */
const files = import.meta.glob<Md>([
  "../../docs/*.md",
  "../../workers/*/README.md",
  "../../AGENTS.md",
  "../../README.md",
  "../../skills/*/SKILL.md",
]);
const RES = RESOURCES as Resource[];

/** Какие ресурсы на какой странице: public — /developers/; rules — «Правила» админки: внутренние документы команды (адрес team://),
 *  остальные внутренние (docs://) читают в «Документации». */
export const PICK = {
  public: (r: Resource) => !r.internal,
  rules: (r: Resource) => !!r.internal && r.uri.startsWith("team://"),
} as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Один файл → HTML: заголовки на уровень ниже заголовка страницы, id с префиксом ключа (чтобы «Деплой» двух README не совпали),
 *  таблицы и код листаются вбок и доступны с клавиатуры. */
async function render(file: string, key: string, page: string) {
  const mod = files[`../../${file}`];
  if (!mod) throw new Error(`${page}: документа ${file} нет в репозитории`);
  const m = await mod();
  const headings = m.getHeadings();
  const html = (await m.compiledContent())
    .replace(/<h([1-5])([^>]*)\sid="([^"]*)"/g, (_, d, attrs, id) => `<h${Number(d) + 1}${attrs} id="${key}-${id}"`)
    .replace(/<h([1-5])>/g, (_, d) => `<h${Number(d) + 1}>`)
    .replace(/<\/h([1-5])>/g, (_, d) => `</h${Number(d) + 1}>`)
    .replace(/<table>/g, '<div class="scroll wide" tabindex="0"><table>')
    .replace(/<\/table>/g, "</table></div>")
    .replace(/<pre>/g, '<pre tabindex="0">');
  return {
    html,
    title: headings.find((h) => h.depth === 1)?.text || file,
    toc: headings.filter((h) => h.depth === 2).map((h) => ({ ...h, slug: `${key}-${h.slug}` })),
  };
}

/** Ресурсы MCP выбранной части как HTML с оглавлением второго уровня. page — для текста ошибки сборки. */
export async function mirrorDocs(part: keyof typeof PICK, page: string): Promise<MirrorDoc[]> {
  return Promise.all(
    RES.filter(PICK[part]).map(async (r) => ({
      key: r.key,
      file: r.file,
      uri: r.uri,
      ...(await render(r.file, r.key, page)),
    })),
  );
}

/** Все markdown-документы репозитория: сначала ресурсы MCP в порядке реестра, затем остальные по имени файла. */
export async function mirrorAll(page: string): Promise<MirrorDoc[]> {
  const inRes = new Map(RES.map((r) => [r.file, r]));
  const rest = Object.keys(files)
    .map((k) => k.replace(/^\.\.\/\.\.\//, ""))
    .filter((f) => !inRes.has(f))
    .sort((a, b) => a.localeCompare(b));
  const keyOf = (f: string) =>
    f
      .replace(/\.md$/i, "")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .toLowerCase();
  return Promise.all([
    ...RES.map(async (r) => ({ key: r.key, file: r.file, uri: r.uri, ...(await render(r.file, r.key, page)) })),
    ...rest.map(async (f) => ({
      key: keyOf(f),
      file: f,
      via: /^skills\//.test(f)
        ? "скилл роли: MCP отдаёт его только ролям, которым он назначен в карточке (team_skills)"
        : "только в репозитории: агентам команды MCP его не отдаёт",
      ...(await render(f, keyOf(f), page)),
    })),
  ]);
}

/** Текст, который агент получает прямо из кода (промпт, сигнал, инструкция сервера), — как есть, моноширинным блоком. */
export function codeDoc(key: string, title: string, file: string, via: string, text: string): MirrorDoc {
  return { key, file, via, title, html: `<h2>${esc(title)}</h2><pre tabindex="0">${esc(text)}</pre>`, toc: [] };
}

/** Адрес страницы документа в «Документации». */
export const docHref = (key: string) => `/admin/team/docs/${key}/`;

/** Документы «Документации» по читателю: что MCP отдаёт агентам, скиллы ролей, остальное — только в репозитории. Порядок — как в mirrorAll.
 *  Названия групп — слова страницы админки (каталог `docs`, src/pages/admin/team/docs/index.astro). */
export function docGroups(docs: MirrorDoc[], titles: { mcp: string; skills: string; repo: string }) {
  const groups = [
    { id: "mcp", title: titles.mcp, docs: docs.filter((d) => !!d.uri) },
    { id: "skills", title: titles.skills, docs: docs.filter((d) => !d.uri && /^skills\//.test(d.file)) },
    { id: "repo", title: titles.repo, docs: docs.filter((d) => !d.uri && !/^skills\//.test(d.file)) },
  ];
  return groups.filter((g) => g.docs.length);
}

const plain = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Указатель для поиска по документам: у каждого документа — разделы по заголовкам (id якоря, заголовок, текст без разметки). Строится из
 * того же HTML, что и страницы, поэтому якоря совпадают. Отдаётся сборкой под паролем (/admin/docs-index.json), грузится при первом поиске.
 */
export function searchIndex(docs: MirrorDoc[]) {
  return docs.map((d) => {
    const sections: { id: string; title: string; text: string }[] = [];
    const re = /<h([2-6])[^>]*?(?:\sid="([^"]*)")?[^>]*>([\s\S]*?)<\/h\1>/g;
    let last = 0,
      cur = { id: "", title: d.title, text: "" },
      m: RegExpExecArray | null;
    while ((m = re.exec(d.html))) {
      cur.text = plain(d.html.slice(last, m.index));
      if (cur.text || cur.id) sections.push(cur);
      cur = { id: m[2] || "", title: plain(m[3]), text: "" };
      last = re.lastIndex;
    }
    cur.text = plain(d.html.slice(last));
    if (cur.text || cur.id) sections.push(cur);
    return { key: d.key, title: d.title, file: d.file, sections };
  });
}
