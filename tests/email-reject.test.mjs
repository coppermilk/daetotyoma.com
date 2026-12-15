// Mail to the board is off: the go worker rejects any email at once —
// without parsing and without writing to D1; notes that came by email earlier stay. Run: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import worker from "../workers/go/src/index.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "this Node version has no node:sqlite";

const mail = (to) => {
  const seen = { rejected: null, raw: 0 };
  return {
    seen,
    message: {
      to,
      from: "someone@example.com",
      rawSize: 120,
      headers: new Headers({ subject: "[task] hello" }),
      get raw() {
        seen.raw++;
        return new Response("Subject: [task] hello\r\n\r\ntext").body;
      },
      setReject(reason) {
        seen.rejected = reason;
      },
      forward() {
        throw new Error("forward is not expected");
      },
    },
  };
};

test(
  'mail to board@ → setReject("mailbox closed"), the mail is not read, 0 new rows in board_notes',
  { skip },
  async () => {
    const env = await migratedEnv();
    const count = () => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM board_notes").get().n;
    const before = count();
    for (const to of ["board@daetotyoma.com", "BOARD@daetotyoma.com", "other@daetotyoma.com"]) {
      const { message, seen } = mail(to);
      await worker.email(message, env, { waitUntil() {} });
      assert.equal(seen.rejected, "mailbox closed", to);
      assert.equal(seen.raw, 0, `${to}: the mail body is not parsed`);
    }
    assert.equal(count(), before);
  },
);

test("the worker parses no mail: neither handleEmail nor postal-mime", () => {
  const board = readFileSync(new URL("../workers/go/src/board.mjs", import.meta.url), "utf8");
  const index = readFileSync(new URL("../workers/go/src/index.mjs", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../workers/go/package.json", import.meta.url), "utf8"));
  assert.doesNotMatch(board + index, /handleEmail|postal-mime|htmlToText/);
  assert.equal(pkg.dependencies?.["postal-mime"], undefined);
});
