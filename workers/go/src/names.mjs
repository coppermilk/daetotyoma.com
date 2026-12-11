// Закреплённые читаемые имена роликов (№321, приёмка 01.12.2026): tiktok.daetotyoma.com/chernyy-pidzhak.
// Адрес из поста канала живёт годами, поэтому имя выдаётся один раз и хранится здесь: правка подписи, удаление более раннего
// ролика или пустой фид его не меняют и не передают другому ролику. Формула (shared/linknames.mjs) только предлагает имя
// новому ролику; занятые здесь имена заняты навсегда. Строка — сеть/имя → source и адрес ролика: переход по имени пишется
// на хешевую ссылку ролика (links), счёт со старым адресом общий; адрес нужен, чтобы имя работало и без фида.

import { assignNames } from "../../../shared/linknames.mjs";

export const NAMES_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS link_names (net TEXT NOT NULL, name TEXT NOT NULL, source TEXT NOT NULL UNIQUE, url TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (net, name))",
];

/** Все выданные имена: Map(source → имя). */
export async function pinnedNames(env) {
  const rows = (
    await env.DB.prepare(
      "SELECT source, name FROM link_names /* scan: строка на ролик (сотни), читается целиком для выдачи имён */",
    ).all()
  ).results;
  return new Map(rows.map((r) => [r.source, r.name]));
}

/**
 * Выдать имена роликам фида, у которых их ещё нет, и вернуть все выданные. items — ролики фида ({ source, url, titles, published }).
 * Пустой фид (social не ответил) ничего не выдаёт и ничего не отнимает. Гонка двух запросов решается базой: INSERT OR IGNORE по
 * (сеть, имя) и по source, затем перечитывание — побеждает записанное первым.
 */
export async function pinNames(env, items) {
  const fixed = await pinnedNames(env);
  if (!items.length) return fixed;
  const names = assignNames(items, fixed);
  const at = new Date().toISOString();
  const fresh = items.filter((it) => names.has(it.source) && !fixed.has(it.source));
  if (!fresh.length) return fixed;
  const stmts = fresh.map((it) =>
    env.DB.prepare("INSERT OR IGNORE INTO link_names (net, name, source, url, created_at) VALUES (?, ?, ?, ?, ?)").bind(
      it.source.split(":")[0],
      names.get(it.source),
      it.source,
      it.url,
      at,
    ),
  );
  for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100));
  return pinnedNames(env);
}

/** Ролик по имени в сети: { source, url } или null — такого имени не выдавали. */
export const nameTarget = (env, net, name) =>
  env.DB.prepare("SELECT source, url FROM link_names WHERE net = ? AND name = ?").bind(net, name).first();
