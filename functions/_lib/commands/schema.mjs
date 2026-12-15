// A command's input schema is described once — zod in the command's schema field. The JSON Schema (field input: shown by tools/list
// in MCP, the command form in the admin and the /developers/ table) is derived from it, never written by hand. Arguments are not yet
// rejected by the schema: commands coerce what agents send themselves (numbers as strings — days: "7"); strict checking is a
// separate step after measuring.
import * as z from "zod";
import { DEFAULT_LOCALE, fill, placeholders } from "../../../shared/i18n.mjs";
import { ADMIN, t } from "../../../shared/phrases/admin.mjs";

// The words of a schema (docs/ARCHITECTURE.md, phase 3, step M5). The hint of an input field is a phrase of the catalog
// `fields` (shared/phrases/<language>/admin/fields.mjs), given to zod as .describe(t("fields.<key>")) when the module loads,
// that is in the default language: the schema is MCP's tool description and the table of /developers/, and the language of
// those is a decision of its own. The admin's form shows the same hint in the language of the request: fieldHint finds the
// phrase by the text the schema carries (one text — one key, tests/admin-i18n.test.mjs) and reads it again.

/** Signs a text phrase cannot hold, because a phrase goes into a page as it is: < > & " and a literal {word}. A phrase that
 *  is read as text (a description for agents, a hint) writes them {lt} {gt} {amp} {quot} {lb} {rb}, and its reader fills them. */
export const SIGNS = Object.freeze({ lt: "<", gt: ">", amp: "&", quot: '"', lb: "{", rb: "}" });

/** @type {{ exact: Map<string, string>, patterns: Array<[string, RegExp, string[]]> } | null} */
let hints = null;
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** The hints of the default language by their text: a phrase with values of its own (a limit) matches as a pattern. */
function hintIndex() {
  /** @type {Map<string, string>} */
  const exact = new Map();
  /** @type {Array<[string, RegExp, string[]]>} */
  const patterns = [];
  for (const [key, phrase] of Object.entries(ADMIN[DEFAULT_LOCALE].fields)) {
    if (typeof phrase !== "string") continue;
    const names = placeholders(phrase).filter((n) => !Object.hasOwn(SIGNS, n));
    if (!names.length) {
      exact.set(fill(phrase, SIGNS), key);
      continue;
    }
    /** @type {string[]} */
    const order = [];
    const source = phrase
      .split(/\{(\w+)\}/)
      .map((part, i) => {
        if (i % 2 === 0) return literal(part);
        if (Object.hasOwn(SIGNS, part)) return literal(SIGNS[part]);
        order.push(part);
        return "(.+?)";
      })
      .join("");
    patterns.push([key, new RegExp(`^${source}$`), order]);
  }
  return { exact, patterns };
}
/**
 * The phrase of a hint the schema carries: its key in `fields` and the values it was filled with; null — not a phrase.
 * @param {string} text
 * @returns {{ key: string, params: Record<string, string> } | null}
 */
export function fieldKey(text) {
  hints ??= hintIndex();
  const key = hints.exact.get(text);
  if (key) return { key, params: {} };
  for (const [k, re, order] of hints.patterns) {
    const m = re.exec(text);
    if (m) return { key: k, params: Object.fromEntries(order.map((name, i) => [name, m[i + 1]])) };
  }
  return null;
}
/** The hint of a field in the language of the request; a text that is not a phrase stays as it is. */
export function fieldHint(text) {
  const found = text ? fieldKey(text) : null;
  return found ? t(`fields.${found.key}`, { ...SIGNS, ...found.params }) : text;
}

const SAFE = Number.MAX_SAFE_INTEGER;
// Key order in the output — as it was written by hand: type and description first.
const ORDER = [
  "type",
  "description",
  "enum",
  "items",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "default",
  "properties",
  "required",
  "additionalProperties",
];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Remove from zod's output what restricts nothing, and put the keys in order. */
function tidy(node) {
  if (Array.isArray(node)) return node.map(tidy);
  if (!node || typeof node !== "object") return node;
  const s = { ...node };
  delete s.$schema;
  // z.int() is a «safe integer»: the ±2^53 bounds tell an agent nothing
  if (s.minimum === -SAFE) delete s.minimum;
  if (s.maximum === SAFE) delete s.maximum;
  // z.literal([7, 30]) is a list of numbers: integers are called integers
  if (s.type === "number" && Array.isArray(s.enum) && s.enum.every(Number.isInteger)) s.type = "integer";
  // z.record(z.string(), …): JSON object keys are strings anyway, «any value» is the default anyway
  if (same(s.propertyNames, { type: "string" })) delete s.propertyNames;
  if (same(s.additionalProperties, {})) delete s.additionalProperties;
  const out = {};
  for (const k of [...ORDER.filter((k) => k in s), ...Object.keys(s).filter((k) => !ORDER.includes(k))])
    out[k] =
      k === "properties"
        ? Object.fromEntries(Object.entries(s[k]).map(([name, v]) => [name, tidy(v)]))
        : k === "items" || k === "additionalProperties"
          ? tidy(s[k])
          : s[k];
  return out;
}

/** The JSON Schema of a command's input from its zod schema (what the command accepts: a field with a default is optional). */
export const jsonSchema = (schema) => tidy(z.toJSONSchema(schema, { io: "input" }));
