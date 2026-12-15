// How phase 7 measures the Russian left in the developer layer (docs/ARCHITECTURE.md, «Перевод репозитория», step P2;
// tests/cyrillic.test.mjs and scripts/cyrillic-left.mjs count the same way). Every tracked code file outside the allowed
// paths is split by the TypeScript scanner into comments and code; a line counts once per kind if it holds a Cyrillic
// letter there. The numbers per area may only go down.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const CYR = /[А-Яа-яЁё]/;

/** Russian is content here, not developer text: phrase catalogs, data, fixtures, generated files, role skills. */
export const ALLOWED = [
  /^shared\/phrases\//,
  /^src\/i18n\//,
  /^data\//,
  /^skills\//,
  /(^|\/)fixtures\//,
  /\.gen\.mjs$/,
  /^scripts\/reference\//,
];
const CODE = /\.(m?js|ts|astro)$/;

/** The area a file is counted in: the top folder, two levels for workers/ and src/. */
export const areaOf = (file) => {
  const parts = file.split("/");
  if (parts.length === 1) return "(root)";
  return ["workers", "src"].includes(parts[0]) && parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
};

export const codeFiles = (root) =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((f) => CODE.test(f) && !ALLOWED.some((re) => re.test(f)))
    .sort();

/** Comment spans [start, end) of a script by the TypeScript scanner: strings, templates and regexes are not comments. */
function scriptComments(text) {
  const spans = [];
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  const K = ts.SyntaxKind;
  // After these a slash divides; elsewhere it starts a regex.
  const operand = new Set([
    K.Identifier,
    K.NumericLiteral,
    K.BigIntLiteral,
    K.StringLiteral,
    K.RegularExpressionLiteral,
    K.NoSubstitutionTemplateLiteral,
    K.TemplateTail,
    K.CloseParenToken,
    K.CloseBracketToken,
    K.CloseBraceToken,
    K.ThisKeyword,
    K.TrueKeyword,
    K.FalseKeyword,
    K.NullKeyword,
    K.PlusPlusToken,
    K.MinusMinusToken,
  ]);
  const templates = []; // brace depth at each open ${ … }
  let depth = 0,
    prev = K.Unknown;
  for (let kind = scanner.scan(); kind !== K.EndOfFileToken; kind = scanner.scan()) {
    if (kind === K.SingleLineCommentTrivia || kind === K.MultiLineCommentTrivia) {
      spans.push([scanner.getTokenStart(), scanner.getTokenEnd()]);
      continue;
    }
    if (kind === K.NewLineTrivia || kind === K.WhitespaceTrivia) continue;
    if (kind === K.OpenBraceToken) depth++;
    else if (kind === K.CloseBraceToken) {
      if (templates.length && templates.at(-1) === depth) {
        templates.pop();
        kind = scanner.reScanTemplateToken(false);
        if (kind === K.TemplateMiddle) templates.push(depth);
      } else depth--;
    } else if (kind === K.TemplateHead) templates.push(depth);
    else if ((kind === K.SlashToken || kind === K.SlashEqualsToken) && !operand.has(prev))
      kind = scanner.reScanSlashToken();
    prev = kind;
  }
  return spans;
}

/** Comment spans of an .astro file: the script parts by the scanner, the template's <!-- -->, {/* *\/} and CSS comments. */
function astroComments(text) {
  const spans = [];
  const scripts = [/^---\n([\s\S]*?)\n---/g, /<script[^>]*>([\s\S]*?)<\/script>/g];
  const covered = [];
  for (const re of scripts)
    for (const m of text.matchAll(re)) {
      const start = m.index + m[0].indexOf(m[1]);
      covered.push([start, start + m[1].length]);
      for (const [a, b] of scriptComments(m[1])) spans.push([start + a, start + b]);
    }
  const inside = (i) => covered.some(([a, b]) => i >= a && i < b);
  for (const re of [/<!--[\s\S]*?-->/g, /\/\*[\s\S]*?\*\//g])
    for (const m of text.matchAll(re)) if (!inside(m.index)) spans.push([m.index, m.index + m[0].length]);
  return spans;
}

/** Comment spans [start, end) of a code file. */
export const commentSpans = (file, text) => (file.endsWith(".astro") ? astroComments(text) : scriptComments(text));

/** Lines with Cyrillic in comments and lines with Cyrillic in code of one file. */
export function countFile(file, text) {
  const spans = commentSpans(file, text);
  const mask = new Uint8Array(text.length);
  for (const [a, b] of spans) mask.fill(1, a, b);
  const comments = new Set(),
    code = new Set();
  let line = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\n") line++;
    else if (CYR.test(ch)) (mask[i] ? comments : code).add(line);
  }
  return { comments: comments.size, code: code.size };
}

/** { area: { comments, code } } over the repository, areas with nothing left omitted. */
export function measure(root) {
  const out = {};
  for (const f of codeFiles(root)) {
    const n = countFile(f, fs.readFileSync(path.join(root, f), "utf8"));
    if (!n.comments && !n.code) continue;
    const a = (out[areaOf(f)] ??= { comments: 0, code: 0 });
    a.comments += n.comments;
    a.code += n.code;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

/** What grew against the recorded table: `area kind before → now`; an area missing from the table is allowed zero. */
export function grown(now, before) {
  const out = [];
  for (const [area, n] of Object.entries(now))
    for (const kind of ["comments", "code"])
      if (n[kind] > (before[area]?.[kind] ?? 0)) out.push(`${area} ${kind} ${before[area]?.[kind] ?? 0} → ${n[kind]}`);
  return out;
}
