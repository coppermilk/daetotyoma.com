// Refusals of the services are codes with parameters; the phrase is put together at the edge (docs/ARCHITECTURE.md, phase 3,
// step M4). This test keeps three things: the contract (shared/refusal.mjs, shared/phrases/refusals.mjs), the catalog and
// the code in step (every code a service names has a phrase with exactly those parameters, every phrase is named by a
// service, workers import no catalog), and the count of Russian text still left in the workers' code, which may only go down.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refuse, isRefusalCode, REFUSAL_CODE, Refused, refusalOf, asText, fromText } from "../shared/refusal.mjs";
import { REFUSALS, refusalPhrase, spoken, phraseOf, say } from "../shared/phrases/refusals.mjs";
import { placeholders, LOCALES } from "../shared/i18n.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const filesOf = (dir) =>
  fs
    .readdirSync(path.join(ROOT, dir))
    .filter((f) => f.endsWith(".mjs") && !f.endsWith(".gen.mjs"))
    .sort()
    .map((f) => `${dir}/${f}`);
/** Code that refuses: the workers and the rules they share with the site. */
const SERVICES = [...filesOf("workers/go/src"), ...filesOf("workers/social/src"), ...filesOf("shared")];
const WORKERS = SERVICES.filter((f) => f.startsWith("workers/"));

test("a refusal is a code of the form «area.name» plus params; the code sits in error", () => {
  assert.deepEqual(refuse("board.text_too_long", { max: 2000 }), {
    error: "board.text_too_long",
    params: { max: 2000 },
  });
  assert.deepEqual(refuse("board.no_role"), { error: "board.no_role", params: {} });
  for (const code of ["board.text_too_long", "tg.no_bot", "a1.b2_c3"]) assert.ok(isRefusalCode(code), code);
  // old errors in words do not count as codes: they have no dot or have spaces and capitals
  for (const text of [
    "too many attempts",
    "unauthorized",
    "method",
    "Нет такой роли",
    "Board.x",
    "board.",
    ".x",
    "a.b.c",
    "",
    null,
    5,
  ])
    assert.ok(!isRefusalCode(text), String(text));
});

test("a refusal thrown deep inside: Refused carries the code and params, refusalOf gives the response body; a foreign error stays words", () => {
  const thrown = new Refused("competitors.cards_full", { max: 200 });
  assert.ok(thrown instanceof Error);
  assert.deepEqual(refusalOf(thrown), { error: "competitors.cards_full", params: { max: 200 } });
  assert.deepEqual(refusalOf(new Error("HTTP 500 from a third party")), { error: "HTTP 500 from a third party" });
  assert.deepEqual(refusalOf("plain"), { error: "plain" });
});

test("phrase by code: substitutions, plural forms; a missing code or param gives null", () => {
  assert.equal(refusalPhrase("competitors.field_too_long", { field: "name", max: 80 }), "name: не длиннее 80 знаков");
  assert.equal(refusalPhrase("competitors.not_found"), "Такой карточки нет: список — команда competitors");
  assert.equal(refusalPhrase("competitors.no_such_code"), null);
  assert.equal(refusalPhrase("nowhere.not_found"), null);
  assert.equal(
    refusalPhrase("competitors.field_too_long", { field: "name" }),
    null,
    "a missing param means no phrase, not a hole in it",
  );
  assert.equal(refusalPhrase("competitors.constructor"), null, "prototype properties are not codes");
  assert.equal(refusalPhrase("too many attempts"), null);
});

test("edge: every coded refusal in a worker's answer gets a phrase, the code stays in code", () => {
  const body = refuse("competitors.cards_full", { max: 200 });
  assert.deepEqual(spoken(body), {
    error: "Карточек уже 200: сначала дополните существующие",
    code: "competitors.cards_full",
    params: { max: 200 },
  });
  assert.deepEqual(spoken(spoken(body)), spoken(body), "a second pass changes nothing");
  // a refusal inside an answer: in a list, in a nested field
  const nested = {
    ok: true,
    items: [{ id: 1 }, { id: 2, ...refuse("competitors.not_found") }, body],
    last: { result: body, status: { ok: false, at: "2026-12-14", ...body } },
  };
  const out = spoken(nested);
  assert.equal(out.items[1].error, "Такой карточки нет: список — команда competitors");
  assert.equal(out.items[1].code, "competitors.not_found");
  assert.equal(out.items[2].code, "competitors.cards_full", "coded words in a list stay an object");
  assert.equal(out.items[0], nested.items[0], "what is not a refusal stays the same object");
  // words with a code under their own field (a warning, a reason in a log) — a string, as before codes, and the code next to it
  assert.equal(out.last.result, "Карточек уже 200: сначала дополните существующие");
  assert.equal(out.last.result_code, "competitors.cards_full");
  // a record with its own fields and a code among them (network status) stays an object
  assert.equal(out.last.status.code, "competitors.cards_full");
  assert.equal(out.last.status.at, "2026-12-14");
  // the answer already has a <name>_code field — the edge does not overwrite it, the words stay an object
  const own = spoken({ result: body, result_code: 7 });
  assert.equal(own.result_code, 7);
  assert.equal(own.result.code, "competitors.cards_full");
  // what the catalog lacks stays as it came: an old error in words, a code newer than the site, not an object
  for (const same of [
    { error: "too many attempts" },
    { error: "competitors.newer_than_site", params: {} },
    { cards: [] },
    null,
    "text",
    5,
  ])
    assert.equal(spoken(same), same);
  // the edge does not overwrite the answer's own code field (a number, a status)
  assert.equal(spoken({ ...body, code: 400 }).code, 400);
  // a refusal with a list of reasons: its phrase holds the reasons' phrases joined by "; ", not their codes
  const problems = [refuse("tgtext.arrow_down"), refuse("tgtext.too_many_emoji", { max: 12, now: 13 })];
  const listed = spoken({
    ...refuse("tgposts.text_rules", { problems: problems.map((p) => p.error).join("; ") }),
    problems,
  });
  assert.equal(
    listed.error,
    "text: стрелки вниз (⬇️) в строке автора нет: её под названием ставит сайт; эмодзи в тексте автора не больше 12, сейчас 13",
  );
  assert.equal(listed.code, "tgposts.text_rules");
  assert.deepEqual(
    listed.problems.map((p) => p.code),
    ["tgtext.arrow_down", "tgtext.too_many_emoji"],
  );
});

test("refusal words for a worker that writes to a person itself: the code's phrase, old text as is", () => {
  assert.equal(
    phraseOf(refuse("competitors.cards_full", { max: 200 })),
    "Карточек уже 200: сначала дополните существующие",
  );
  assert.equal(phraseOf({ error: "HTTP 500 from a third party" }), "HTTP 500 from a third party");
  assert.equal(phraseOf("plain"), "plain");
  assert.equal(phraseOf(null), null);
  assert.equal(say("competitors.cards_full", { max: 200 }), "Карточек уже 200: сначала дополните существующие");
  assert.equal(
    say("competitors.no_such_code"),
    "competitors.no_such_code",
    "no phrase: the code itself, not emptiness",
  );
});

test("coded words in a text database column: JSON of code and params in, the refusal back out; old text as is", () => {
  const said = refuse("competitors.cards_full", { max: 200 });
  const text = asText(said);
  assert.equal(text, '{"error":"competitors.cards_full","params":{"max":200}}');
  assert.deepEqual(fromText(text), said);
  assert.deepEqual(spoken({ detail: fromText(text) }), {
    detail: "Карточек уже 200: сначала дополните существующие",
    detail_code: "competitors.cards_full",
  });
  for (const old of ["будильник выключен", "", null, "{не json", '{"error":"Слова, а не код"}'])
    assert.equal(fromText(old), old, `a pre-code row: ${old}`);
  assert.equal(asText("слова"), "слова");
  assert.equal(asText(null), null);
  assert.equal(asText({ error: "HTTP 500 from a third party" }), "HTTP 500 from a third party");
});

// ---------- the catalog and the code ----------

/** Index just past a string or template literal that starts at `i`. */
function skipString(src, i) {
  const quote = src[i];
  for (i++; i < src.length; i++) {
    if (src[i] === "\\") i++;
    else if (src[i] === quote) return i + 1;
    else if (quote === "`" && src[i] === "$" && src[i + 1] === "{") i = closing(src, i + 1);
  }
  return i;
}
/** Index of the bracket that closes the one at `open`. */
function closing(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i) - 1;
    else if ("{([".includes(c)) depth++;
    else if ("})]".includes(c) && --depth === 0) return i;
  }
  return src.length;
}
/** Top-level arguments of the call whose `(` is at `open`: their source text. */
function argsOf(src, open) {
  const end = closing(src, open);
  const args = [];
  let start = open + 1;
  for (let i = open + 1; i < end; i++) {
    const c = src[i];
    if (c === '"' || c === "'" || c === "`") i = skipString(src, i) - 1;
    else if ("{([".includes(c)) i = closing(src, i);
    else if (c === ",") {
      args.push(src.slice(start, i).trim());
      start = i + 1;
    }
  }
  const last = src.slice(start, end).trim();
  if (last) args.push(last);
  return args;
}
/** Top-level keys of an object literal given as source text ("{ a, b: 1 }"), or null when it is not a literal. */
function keysOf(text) {
  if (!text.startsWith("{")) return null;
  return argsOf(text, 0)
    .map((entry) => entry.match(/^['"]?(\w+)/)?.[1] ?? entry)
    .sort();
}
const lineOf = (src, index) => src.slice(0, index).split("\n").length;
/** Placeholders of a phrase or of the forms of a plural (which also take the number `n`). */
const needs = (phrase) =>
  typeof phrase === "string"
    ? placeholders(phrase)
    : [...new Set(["n", ...Object.values(phrase).flatMap((form) => placeholders(form))])].sort();
const LITERAL = /["']([a-z][a-z0-9_]*\.[a-z][a-z0-9_]*)["']/g;

/** Every call refuse(code, params) in the services — and of say(code, params), and of a module's own shorthand with the
 *  same two first arguments, bad(code, params, status): the codes its first argument can be and the keys of the parameters. */
function calls() {
  const found = [];
  for (const file of SERVICES) {
    const src = read(file);
    for (const m of src.matchAll(/\b(?:refuse|bad|say)\(/g)) {
      const [first = "", second] = argsOf(src, m.index + m[0].length - 1);
      const codes = [...first.matchAll(LITERAL)].map((c) => c[1]);
      if (!codes.length) continue; // a refusal passed on: refuse(v.error, v.params)
      found.push({ where: `${file}:${lineOf(src, m.index)}`, codes, keys: second === undefined ? [] : keysOf(second) });
    }
  }
  return found;
}

test("catalog and code: every named code has a phrase with exactly these params, every phrase has a place in the code", () => {
  const ru = REFUSALS.ru;
  const used = new Set();
  const problems = [];
  for (const { where, codes, keys } of calls()) {
    for (const code of codes) {
      used.add(code);
      const [area, name] = code.split(".");
      const phrase = ru[area] && Object.hasOwn(ru[area], name) ? ru[area][name] : undefined;
      if (phrase === undefined)
        problems.push(`${where}: code ${code} has no phrase in shared/phrases/ru/refusals/${area}.mjs`);
      else if (keys === null)
        problems.push(`${where}: the params of code ${code} are not a list of fields, the test cannot check them`);
      else if (needs(phrase).join() !== keys.join())
        problems.push(`${where}: ${code} expects {${needs(phrase).join(", ")}} but gets {${keys.join(", ")}}`);
    }
  }
  // a code outside a refuse() call (a comparison, a table) must be in the catalog too
  for (const file of SERVICES) {
    const src = read(file);
    for (const m of src.matchAll(LITERAL)) {
      const [area, name] = m[1].split(".");
      if (!ru[area]) continue; // not an area of the catalog: a file name, a host
      used.add(m[1]);
      if (!Object.hasOwn(ru[area], name)) problems.push(`${file}:${lineOf(src, m.index)}: no phrase for ${m[1]}`);
    }
  }
  for (const [area, catalog] of Object.entries(ru))
    for (const name of Object.keys(catalog))
      if (!used.has(`${area}.${name}`))
        problems.push(`shared/phrases/ru/refusals/${area}.mjs: nobody names the phrase ${name}`);
  assert.deepEqual(problems, []);
});

test("the catalog holds phrases only: a string or plural forms; codes in snake_case; locales carry the same codes and substitutions", () => {
  for (const [area, catalog] of Object.entries(REFUSALS.ru)) {
    assert.ok(fs.existsSync(path.join(ROOT, `shared/phrases/ru/refusals/${area}.mjs`)), `area file ${area}`);
    for (const [name, phrase] of Object.entries(catalog)) {
      const code = `${area}.${name}`;
      assert.match(code, REFUSAL_CODE, code);
      if (typeof phrase === "string") assert.ok(phrase.trim(), `${code}: empty phrase`);
      else {
        assert.ok(
          phrase && typeof phrase === "object" && typeof phrase.other === "string",
          `${code}: a string or plural forms`,
        );
        for (const [form, text] of Object.entries(phrase)) {
          assert.match(form, /^(zero|one|two|few|many|other)$/, `${code}: form ${form}`);
          assert.ok(typeof text === "string" && text.trim(), `${code}.${form}: empty phrase`);
        }
      }
    }
  }
  for (const locale of Object.keys(REFUSALS)) {
    assert.ok(LOCALES.includes(locale), `locale ${locale}`);
    for (const [area, catalog] of Object.entries(REFUSALS.ru)) {
      const other = REFUSALS[locale][area];
      assert.deepEqual(
        Object.keys(other ?? {}).sort(),
        Object.keys(catalog).sort(),
        `${locale}/${area}: the same codes`,
      );
      for (const name of Object.keys(catalog))
        assert.deepEqual(needs(other[name]), needs(catalog[name]), `${locale}/${area}.${name}: the same substitutions`);
    }
  }
});

// A worker is also an edge where it writes for a person itself: a page it renders, a message it sends, a note it posts.
// There — and only there — it may turn a code into a phrase. Each such file is named here with what it writes.
/** @type {Record<string, string>} */
const WORKER_EDGES = {
  "workers/go/src/brief.mjs":
    "the answer of the public brief form (a visitor and a brand's agent read it as it comes) and the task for Tyoma it posts on the board",
  "workers/go/src/collab.mjs":
    "the task for Tyoma about a brand agent's request from the public MCP entry: its head, the labels of the fields, expectation and estimate",
  "workers/go/src/connections.mjs":
    "the task for Tyoma when a connection breaks: the reason of the failed sync of the worker social is in its text, its author and estimate are phrases",
  "workers/go/src/events.mjs":
    "the note of an event rule that hit its cap, signed by the board, for Tyoma and the role",
  "workers/go/src/hiring.mjs": "the task for Tyoma when a role is hired: its text, expectation and estimate",
  "workers/go/src/limit.mjs": "the task for Tyoma when launches stop: what stopped them and when they come back",
  "workers/go/src/team.mjs":
    "the task for Tyoma when the model of a role changes: where to switch it, expectation and estimate",
  "workers/go/src/index.mjs":
    "the fallback 404 page of an unknown short link and the plain text of a 503 a visitor reads outside /api",
  "workers/go/src/grants.mjs": "the note to the boss of a role about a right given or taken away, signed by the board",
  "workers/go/src/tgedits.mjs":
    "the line «why» of a package of a channel edit in /tgedit.json: whose edit it is and on what basis",
  "workers/go/src/tgposts.mjs":
    "the notes on the board for the one who decides on a post: built and waiting, stuck in the userbot, «yes» revoked",
  "workers/go/src/tgreact.mjs":
    "the note on the board about a post of the channel with no reactions a day after it came out",
  "workers/social/src/autocomment.mjs": "the line of the journal about a decision of the autocomment, with its reason",
  "workers/social/src/autopost.mjs":
    "the summary of a Drive check: one line «file: reason; …» for the queue page and the journal, and the line about the Drive right on the page of a Google login",
  "workers/social/src/index.mjs":
    "the pages of a login, the message of the Refresh button, the lines of the journal it composes from several reasons and the warning of a sync it composes from several warnings",
  "workers/social/src/lib.mjs":
    "the warning of an Instagram sync about views, when the list of errors it quotes holds words of the worker",
  "workers/social/src/publish.mjs":
    "the summary of a failed record of the queue («network: reason; …») and the lines of a run for the journal",
  "workers/go/src/team.mjs":
    "the board note on a change of a role's model: was → now and the reason, read by the team as it is",
};

test("workers know no phrases: only a worker that writes to a person imports the catalog, and it is named in the list", () => {
  for (const file of WORKERS) {
    const speaks = /shared\/phrases\//.test(read(file));
    assert.equal(speaks, file in WORKER_EDGES, `${file}: the edge builds the phrase in an API answer, not the worker`);
  }
  for (const [file, what] of Object.entries(WORKER_EDGES))
    assert.ok(what.trim(), `${file}: what it writes to a person`);
});

// Lines of worker code with Cyrillic letters outside comments, per file. Step M4 moved every word for a person out (refusals,
// warnings, journals, notes, pages); what stays is not said to anyone: SQL scan comments, logs, board tags, the grammar of
// input and values stored in data (docs/ARCHITECTURE.md, the last pass of step M4). The number of a file may only go down:
// lower it here when a line leaves, never raise it.
const RUSSIAN_LEFT = {
  "workers/go/src/ask.mjs": 4,
  "workers/go/src/behavior.mjs": 1,
  "workers/go/src/board.mjs": 13,
  "workers/go/src/brief.mjs": 1,
  "workers/go/src/catchup.mjs": 1,
  "workers/go/src/competitors.mjs": 2,
  "workers/go/src/connections.mjs": 3,
  "workers/go/src/events.mjs": 3,
  "workers/go/src/flow.mjs": 1,
  "workers/go/src/grants.mjs": 1,
  "workers/go/src/hiring.mjs": 5,
  "workers/go/src/inbox.mjs": 1,
  "workers/go/src/index.mjs": 32,
  "workers/go/src/names.mjs": 1,
  "workers/go/src/oauth.mjs": 8,
  "workers/go/src/postreview.mjs": 1,
  "workers/go/src/retention.mjs": 1,
  "workers/go/src/schema.mjs": 1,
  "workers/go/src/team.mjs": 4,
  "workers/go/src/tgposts.mjs": 9,
  "workers/go/src/tgreact.mjs": 3,
  "workers/go/src/wake.mjs": 2,
  "workers/social/src/autopost.mjs": 1,
  "workers/social/src/lib.mjs": 3,
  "workers/social/src/publish.mjs": 2,
};
const russianLines = (file) =>
  read(file)
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .map((line) => line.replace(/\s+\/\/\s.*$/, ""))
    .filter((line) => /[А-Яа-яЁё]/.test(line)).length;

test("Russian text in workers' code does not grow: the per-file count may only go down", () => {
  const now = Object.fromEntries(WORKERS.map((f) => [f, russianLines(f)]).filter(([, n]) => n > 0));
  assert.deepEqual(
    now,
    RUSSIAN_LEFT,
    "fewer: lower the number in the table; more: the phrase must move to the catalog",
  );
});
