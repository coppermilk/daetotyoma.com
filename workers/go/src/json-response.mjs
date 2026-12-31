// The JSON answers of the go worker, one builder per header set. Every answer is private: never cached.
// Modules import the variant they need under the local name `json`.

const PRIVATE_JSON = Object.freeze({
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
});

const respond = (body, status, headers) => new Response(body, { status, headers });

/** Indented JSON: answers a person may open and read. */
export const prettyJson = (data, status = 200) => respond(JSON.stringify(data, null, 1), status, PRIVATE_JSON);

/** Compact JSON: answers only code reads. */
export const compactJson = (data, status = 200) => respond(JSON.stringify(data), status, PRIVATE_JSON);

/** Indented JSON that a browser must not sniff into another type. */
export const nosniffJson = (data, status = 200) =>
  respond(JSON.stringify(data, null, 1), status, { ...PRIVATE_JSON, "X-Content-Type-Options": "nosniff" });
