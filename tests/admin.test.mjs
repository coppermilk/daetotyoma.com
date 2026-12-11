// Формы админки принимаются только со своих страниц, но без ложных отказов: при Referrer-Policy: no-referrer браузеры шлют
// Origin: null даже на свою форму (23.11.2026 «Обновить» отвечало голым «origin»), главный признак — Sec-Fetch-Site. Запуск: npm test.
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
