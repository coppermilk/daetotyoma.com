// Почта на доску выключена (решение Тёмы 26.11.2026, #609, задача #613): воркер go отклоняет любое письмо сразу —
// без разбора и без записи в D1; заметки, пришедшие письмами раньше, остаются. Запуск: npm test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { migratedEnv } from "./setup/d1.mjs";
import worker from "../workers/go/src/index.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";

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
        throw new Error("forward не ждём");
      },
    },
  };
};

test(
  'письмо на board@ → setReject("mailbox closed"), письмо не читается, в board_notes 0 новых строк',
  { skip },
  async () => {
    const env = await migratedEnv();
    const count = () => env.DB.raw.prepare("SELECT COUNT(*) AS n FROM board_notes").get().n;
    const before = count();
    for (const to of ["board@daetotyoma.com", "BOARD@daetotyoma.com", "other@daetotyoma.com"]) {
      const { message, seen } = mail(to);
      await worker.email(message, env, { waitUntil() {} });
      assert.equal(seen.rejected, "mailbox closed", to);
      assert.equal(seen.raw, 0, `${to}: тело письма не разбирается`);
    }
    assert.equal(count(), before);
  },
);

test("разбора писем в воркере нет: ни handleEmail, ни postal-mime", () => {
  const board = readFileSync(new URL("../workers/go/src/board.mjs", import.meta.url), "utf8");
  const index = readFileSync(new URL("../workers/go/src/index.mjs", import.meta.url), "utf8");
  const pkg = JSON.parse(readFileSync(new URL("../workers/go/package.json", import.meta.url), "utf8"));
  assert.doesNotMatch(board + index, /handleEmail|postal-mime|htmlToText/);
  assert.equal(pkg.dependencies?.["postal-mime"], undefined);
});
