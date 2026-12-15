// Admin forms are accepted only from their own pages, but without false refusals: with Referrer-Policy: no-referrer browsers send
// Origin: null even for their own form; the main signal is Sec-Fetch-Site. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { foreignForm } from "../functions/_lib/html.mjs";

const url = new URL("https://daetotyoma.com/admin/refresh");
const req = (headers) => new Request(url, { method: "POST", headers });

test("своя форма: Sec-Fetch-Site same-origin принимается даже с Origin null", () => {
  assert.equal(foreignForm(req({ "sec-fetch-site": "same-origin", origin: "null" }), url), null);
  assert.equal(foreignForm(req({ "sec-fetch-site": "same-origin", origin: "https://daetotyoma.com" }), url), null);
  assert.equal(foreignForm(req({ "sec-fetch-site": "none" }), url), null, "адрес набран руками");
});

test("чужая форма: cross-site и same-site (другой поддомен) отклоняются словами", () => {
  assert.match(
    foreignForm(req({ "sec-fetch-site": "cross-site", origin: "https://evil.example" }), url),
    /другого сайта/,
  );
  assert.match(
    foreignForm(req({ "sec-fetch-site": "same-site", origin: "https://go.daetotyoma.com" }), url),
    /другого сайта/,
  );
});

test("без Fetch Metadata: Origin должен совпасть с адресом сайта, без Origin — как раньше, принимается", () => {
  assert.equal(foreignForm(req({ origin: "https://daetotyoma.com" }), url), null);
  assert.match(foreignForm(req({ origin: "https://evil.example" }), url), /другого адреса/);
  assert.match(foreignForm(req({ origin: "null" }), url), /другого адреса/);
  assert.equal(foreignForm(req({}), url), null);
});
