import { RESOURCES } from "../../functions/_lib/commands.mjs";
import { namesHider, secretNames } from "../../shared/secret-names.mjs";
import { TEAM_TEXT_KEYS } from "../../shared/team-texts.mjs";
import secretsMarkdown from "../../docs/SECRETS.md?raw";

/**
 * Documentation mirrors (one source of truth — the markdown in the repository and what MCP serves; every document is mirrored
 * on the site). Here documents are only converted to HTML for pages, nothing is written by hand:
 * - /developers/ — public MCP resources (mirrorDocs('public')) and the registry table;
 * - «Команда» → «Документы» → «Что получает агент» (/admin/team/docs/start/) — what a team agent receives: the prompt, the wake
 *   signal, the MCP instructions, rights per kind (codeDoc — texts straight from the code that serves them) and the team rules
 *   (mirrorDocs('rules'): docs/TEAM.md, the team://rules resource);
 * - «Команда» → «Документы» (/admin/team/docs/) — every markdown file of the repository (mirrorAll), MCP resources first: a list
 *   with search (docGroups, searchIndex) and a page of its own for each document (/admin/team/docs/<key>/).
 * The pages are split by reader: «Правила» — for whoever runs the team; working documents (live text, Telegram emoji,
 * subtitles and the rest) — in «Документация». When a document or code changes, the pages change with the next build.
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
  /**
   * Roles get this text from its file on Google Drive — the team's texts' folder (shared/team-texts.mjs) or the role skills' one
   * (functions/_lib/role-skills.mjs); the page shows the repository's snapshot of it (npm run texts).
   */
  drive?: "texts" | "skills";
  html: string;
  toc: { depth: number; slug: string; text: string }[];
};
type Md = {
  compiledContent: () => Promise<string>;
  getHeadings: () => { depth: number; slug: string; text: string }[];
};

/** All markdown documents of the repository: docs, worker READMEs, the agent rules in the repository, the README and role skills (skills/). */
const files = import.meta.glob<Md>([
  "../../docs/*.md",
  "../../workers/*/README.md",
  "../../AGENTS.md",
  "../../README.md",
  "../../skills/*/SKILL.md",
]);
const RES = RESOURCES as Resource[];

/** Hides the names from docs/SECRETS.md in text for public pages (AGENTS.md, rule 9); the documents themselves stay whole. */
export const hidePublicNames: (text: string) => string = namesHider(secretNames(secretsMarkdown));

/** Which resources go on which page: public — /developers/; rules — the admin «Правила»: internal team documents (team://
 *  addresses); the other internal ones (docs://) are read in «Документация». */
export const PICK = {
  public: (r: Resource) => !r.internal,
  rules: (r: Resource) => !!r.internal && r.uri.startsWith("team://"),
} as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const onDrive = (key: string) => (TEAM_TEXT_KEYS as string[]).includes(key);

/** One file → HTML: headings one level below the page heading, ids prefixed with the key (so «Деплой» in two READMEs do not
 *  clash), tables and code scroll sideways and are keyboard accessible. */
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

/** MCP resources of the chosen part as HTML with a second-level table of contents. page — for the build error text.
 *  The public part (/developers/) comes out with the secret names hidden: in the HTML and in the table of contents. */
export async function mirrorDocs(part: keyof typeof PICK, page: string): Promise<MirrorDoc[]> {
  return Promise.all(
    RES.filter(PICK[part]).map(async (r) => {
      const doc = await render(r.file, r.key, page);
      return {
        key: r.key,
        file: r.file,
        uri: r.uri,
        ...(part !== "public" && onDrive(r.key) ? { drive: "texts" as const } : {}),
        ...(part === "public"
          ? {
              ...doc,
              html: hidePublicNames(doc.html),
              title: hidePublicNames(doc.title),
              toc: doc.toc.map((t) => ({ ...t, text: hidePublicNames(t.text) })),
            }
          : doc),
      };
    }),
  );
}

/** All markdown documents of the repository: MCP resources first in registry order, then the rest by file name. */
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
    ...RES.map(async (r) => ({
      key: r.key,
      file: r.file,
      uri: r.uri,
      ...(onDrive(r.key) ? { drive: "texts" as const } : {}),
      ...(await render(r.file, r.key, page)),
    })),
    ...rest.map(async (f) => ({
      key: keyOf(f),
      file: f,
      via: /^skills\//.test(f)
        ? "скилл роли: MCP отдаёт его только ролям, которым он назначен в карточке (team_skills)"
        : "только в репозитории: агентам команды MCP его не отдаёт",
      ...(/^skills\//.test(f) ? { drive: "skills" as const } : {}),
      ...(await render(f, keyOf(f), page)),
    })),
  ]);
}

/** Text the agent receives straight from code (prompt, signal, server instructions) — as is, in a monospace block. */
export function codeDoc(key: string, title: string, file: string, via: string, text: string): MirrorDoc {
  return { key, file, via, title, html: `<h2>${esc(title)}</h2><pre tabindex="0">${esc(text)}</pre>`, toc: [] };
}

/** Address of a document's page in «Документация». */
export const docHref = (key: string) => `/admin/team/docs/${key}/`;

/** «Документация» documents by reader: what MCP serves to agents, role skills, the rest — repository only. Order as in mirrorAll.
 *  Group names are words of the admin page (the `docs` catalog, src/pages/admin/team/docs/index.astro). */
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
 * Search index of the documents: each document has sections by heading (anchor id, heading, text without markup). Built from
 * the same HTML as the pages, so the anchors match. Served by the build behind the password (/admin/docs-index.json), loaded on
 * the first search.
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
