// Условия сотрудничества (data/offer.json → src/lib/offer.ts): пока Тёма ничего не заполнил — нигде ничего нет; заполненное
// выходит на трёх языках, а немецкого поля нет — берётся английское. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const offerJson = JSON.parse(fs.readFileSync(new URL("../data/offer.json", import.meta.url), "utf8"));

test("data/offer.json: поля на трёх языках, по умолчанию пусто — ни цен, ни сроков мы не придумываем", () => {
  const keys = Object.keys(offerJson).filter((k) => !k.startsWith("_") && !k.endsWith("_help"));
  for (const base of [
    "price_from",
    "availability",
    "response_time",
    "rights",
    "languages",
    "brand_categories",
    "exclusions",
  ]) {
    for (const k of [base, `${base}_en`, `${base}_de`]) assert.ok(keys.includes(k), `нет поля ${k}`);
  }
  for (const k of keys) {
    const v = offerJson[k];
    assert.ok(Array.isArray(v) ? v.length === 0 : v === "", `${k}: пока не заполнено Тёмой — пусто`);
  }
});

test("src/lib/offer.ts: пустое не выводится, заполненное — только по языкам, de падает на en", () => {
  const src = fs.readFileSync(new URL("../src/lib/offer.ts", import.meta.url), "utf8");
  assert.match(src, /return Object\.keys\(out\)\.length \? out : null/, "нет условий — null, а не пустой объект");
  assert.match(
    src,
    /lang !== ['"]de['"]\s*\? raw\[key\(k\)\]\s*: raw\[`\$\{k\}_en`\]/,
    "немецкий падает на английский по каждому полю",
  );
  for (const page of ["src/pages/llms.txt.ts", "src/lib/mediakit.ts"])
    assert.match(
      fs.readFileSync(new URL(`../${page}`, import.meta.url), "utf8"),
      /offer(Lines|Of)\(/,
      `${page} читает условия через offer.ts`,
    );
});
