// A refusal of a service is a code with parameters, not a phrase (docs/ARCHITECTURE.md, phase 3, step M4): the workers know
// no language. The phrase for a person is put together at the edge — the site's functions, which answer admin pages, the
// API and MCP — from the catalog of refusals (shared/phrases/refusals.mjs). A worker imports the catalog only where it
// writes for a person itself: a page it renders, a message it sends (the list is in tests/refusals.test.mjs).

/** A code is "<area>.<name>" in snake case: the dot tells it from the older errors in plain words. */
export const REFUSAL_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*\.[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
/** @param {unknown} value */
export const isRefusalCode = (value) => typeof value === "string" && REFUSAL_CODE.test(value);

/**
 * The body of a refusal: { error: code, params }. The code sits in `error`, where every reader of a worker's answer already
 * looks, so an older reader shows the code instead of nothing.
 * @param {string} code
 * @param {Record<string, string | number>} [params]
 */
export const refuse = (code, params = {}) => ({ error: code, params });

/** A refusal thrown deep inside a service; where it is caught, `refusalOf` turns it into the body of the answer. */
export class Refused extends Error {
  /**
   * @param {string} code
   * @param {Record<string, string | number>} [params]
   */
  constructor(code, params = {}) {
    super(code);
    this.name = "Refused";
    this.code = code;
    this.params = params;
  }
}
/**
 * The body for whatever was caught: the code and parameters of a Refused, the message of any other error as it is (a
 * third party's words, a crash).
 * @param {unknown} err
 * @returns {{ error: string, params?: Record<string, string | number> }}
 */
export const refusalOf = (err) =>
  err instanceof Refused
    ? refuse(err.code, err.params)
    : { error: String(/** @type {{ message?: unknown }} */ (err)?.message ?? err) };

/**
 * Coded words (a refusal, the reason in a journal, a warning) for a TEXT column of the database: the JSON of
 * { error, params }. Plain words and null stay as they are.
 * @param {unknown} said
 * @returns {string | null}
 */
export const asText = (said) => {
  if (said == null) return null;
  if (typeof said !== "object") return String(said);
  const { error, params } = /** @type {{ error?: unknown, params?: unknown }} */ (said);
  return isRefusalCode(error) ? JSON.stringify({ error, params: params ?? {} }) : String(error ?? "");
};

/**
 * Back from the column: the coded object when the text holds one (rows written since the codes), the text as it is
 * otherwise (rows from before, a third party's words).
 * @param {unknown} text
 */
export function fromText(text) {
  if (typeof text !== "string" || !text.startsWith("{")) return text;
  try {
    const o = JSON.parse(text);
    if (!o || !isRefusalCode(o.error)) return text;
    return refuse(o.error, o.params && typeof o.params === "object" ? o.params : {});
  } catch {
    return text;
  }
}
