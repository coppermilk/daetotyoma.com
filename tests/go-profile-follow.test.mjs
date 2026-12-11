// Профильная короткая ссылка следует PROFILES (shared/site.mjs ← data/links.json), даже если в базе записан другой адрес (№248):
// 27.11.2026 профиль pinterest сменили в links.json, а короткая pinterest осталась бы на at.pinterest.com без ручного create_link.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../workers/go/src/index.mjs";
import { PROFILES } from "../shared/site.mjs";
import { migratedEnv } from "./setup/d1.mjs";

const sqlite = await import("node:sqlite").catch(() => null);
const skip = sqlite ? false : "в этой версии Node нет node:sqlite";
const OLD = "https://at.pinterest.com/da_eto_tyoma/";
const CREATED = "2026-11-21T10:00:00.000Z";

async function envWithStaleProfile(slug, url) {
  const env = await migratedEnv();
  env.DB.raw
    .prepare("INSERT INTO links (slug, url, note, created_at, source) VALUES (?,?,?,?,?)")
    .run(slug, url, "Профиль: свой текст", CREATED, `url:${url}`);
  for (let i = 0; i < 3; i++)
    env.DB.raw
      .prepare("INSERT INTO clicks (ts, slug, bot) VALUES (?,?,0)")
      .run(`2026-11-2${i + 1}T12:00:00.000Z`, slug);
  return env;
}
async function visit(env, href) {
  const pending = [];
  const res = await worker.fetch(
    new Request(href, { headers: { "user-agent": "Mozilla/5.0 (iPhone)", "accept-language": "ru" } }),
    env,
    { waitUntil: (p) => pending.push(p) },
  );
  await Promise.all(pending);
  return res;
}

test(
  "сменили адрес в PROFILES → редирект и строка новые; имя, заметка, дата и переходы сохранены",
  { skip },
  async () => {
    assert.ok(PROFILES.pinterest && PROFILES.pinterest !== OLD, "в PROFILES профиль pinterest не на старом адресе");
    const env = await envWithStaleProfile("pinterest", OLD);
    const res = await visit(env, "https://go.daetotyoma.com/pinterest?s=home");
    assert.equal(res.status, 302);
    assert.equal(res.headers.get("location"), `${new URL(PROFILES.pinterest).href}?s=home`);
    const row = env.DB.raw.prepare("SELECT * FROM links WHERE slug = ?").get("pinterest");
    assert.equal(row.url, new URL(PROFILES.pinterest).href);
    assert.equal(row.note, "Профиль: свой текст");
    assert.equal(row.created_at, CREATED);
    assert.equal(env.DB.raw.prepare("SELECT COUNT(*) n FROM links").get().n, 1, "новой строки не появилось");
    // новый переход тест не пишет (в node нет Cache API для счётчика частоты) — важно, что старые остались на том же имени
    assert.equal(
      env.DB.raw.prepare("SELECT COUNT(*) n FROM clicks WHERE slug = ?").get("pinterest").n,
      3,
      "переходы на месте",
    );
  },
);

test("корень поддомена профиля (pinterest.daetotyoma.com/) тоже ведёт на адрес из PROFILES", { skip }, async () => {
  const env = await envWithStaleProfile("pinterest", OLD);
  const res = await visit(env, "https://pinterest.daetotyoma.com/");
  assert.equal(res.headers.get("location"), new URL(PROFILES.pinterest).href);
});

test(
  "адрес совпадает с PROFILES → строка не переписывается; своё имя вне PROFILES ведёт туда, куда записано",
  { skip },
  async () => {
    const env = await envWithStaleProfile("tiktok", new URL(PROFILES.tiktok).href);
    env.DB.raw
      .prepare("INSERT INTO links (slug, url, note, created_at) VALUES (?,?,?,?)")
      .run("revolut", "https://revolut.me/x", "своя", CREATED);
    const writes = [];
    const real = env.DB.prepare;
    env.DB.prepare = (sql) => {
      if (/^\s*UPDATE links/i.test(sql)) writes.push(sql);
      return real(sql);
    };
    assert.equal(
      (await visit(env, "https://go.daetotyoma.com/tiktok")).headers.get("location"),
      new URL(PROFILES.tiktok).href,
    );
    assert.equal(
      (await visit(env, "https://go.daetotyoma.com/revolut")).headers.get("location"),
      "https://revolut.me/x",
    );
    assert.deepEqual(writes, []);
  },
);

test(
  "запись в базу не удалась → всё равно 302 на адрес из PROFILES, а строку обновит следующий переход",
  { skip },
  async () => {
    const env = await envWithStaleProfile("pinterest", OLD);
    env.DB.batch = async () => {
      throw new Error("D1_ERROR: database is locked");
    };
    const errors = [];
    const realError = console.error;
    console.error = (msg) => errors.push(String(msg));
    try {
      const res = await visit(env, "https://pinterest.daetotyoma.com/");
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), new URL(PROFILES.pinterest).href);
    } finally {
      console.error = realError;
    }
    assert.ok(
      errors.some((e) => e.includes("pinterest") && e.includes("database is locked")),
      "сбой записи в логе с именем и причиной",
    );
    assert.equal(
      env.DB.raw.prepare("SELECT url FROM links WHERE slug = ?").get("pinterest").url,
      OLD,
      "строка не тронута",
    );
  },
);
