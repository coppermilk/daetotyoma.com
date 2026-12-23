// The placement tag (workers/go/src/campaign.mjs): junk from a message template does not turn one source into two.
import { test } from "node:test";
import assert from "node:assert/strict";
import { campaignOf, cleanTag } from "../workers/go/src/campaign.mjs";

const of = (qs) => campaignOf(new URL(`https://daetotyoma.com/contact/${qs}`));

test("?s=tg-dm with a backtick from Telegram — the same tag as without it", () => {
  assert.equal(of("?s=tg-dm"), "tg-dm");
  assert.equal(of("?s=tg-dm`"), "tg-dm");
  assert.equal(of("?s=tg-dm%60"), "tg-dm");
  assert.equal(of("?s=%60tg-dm%60"), "tg-dm");
});

test("utm_* and short keys as before; a space and parentheses in a value do not break the separator", () => {
  assert.equal(of("?utm_source=telegram&utm_medium=dm"), "source=telegram medium=dm");
  assert.equal(of("?s=tg-post&c=hogwarts"), "tg-post c=hogwarts");
  assert.equal(of("?utm_campaign=a%20b(1)"), "campaign=ab1");
  assert.equal(of("?utm_content=Привет"), "content=Привет");
  assert.equal(of("?s=%60%20"), null, "only stray characters — no tag");
  assert.equal(of(""), null);
});

test("the value is cut to 40 characters, the whole string to 120", () => {
  assert.equal(cleanTag("x".repeat(100)).length, 40);
  assert.ok(
    of(`?utm_source=${"a".repeat(40)}&utm_medium=${"b".repeat(40)}&utm_campaign=${"c".repeat(40)}&utm_content=d`)
      .length <= 120,
  );
});
