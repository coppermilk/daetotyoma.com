// The D1 read guard for npm test (loaded in package.json through --import). Every SQL that worker and function code
// (workers/, functions/) runs on the node:sqlite test database goes through EXPLAIN QUERY PLAN; a full scan of a growing
// table fails the query — and the test with it — with a message saying where and what. This would have caught a subquery
// counting replies that read the whole board_notes for each list row and used up the daily D1 reads.
// A skip only in the SQL itself, with a reason: /* scan: why a full scan is cheap here */. The tests' own queries are not checked.
import sqlite from "node:sqlite";

/** Tables that do not grow with traffic and the board: team members, departments, service records, a day — one row. */
export const SMALL_TABLES = new Set(["team_roles", "team_depts", "meta", "traffic_days", "auth_fail"]);
const SKIP = /^\s*(CREATE|ALTER|DROP|PRAGMA|EXPLAIN|BEGIN|COMMIT|ROLLBACK|INSERT\s+INTO\s+\w+\s*\([^)]*\)\s*VALUES)/i;
const KEYWORDS = new Set([
  "WHERE",
  "ON",
  "JOIN",
  "LEFT",
  "INNER",
  "CROSS",
  "GROUP",
  "ORDER",
  "LIMIT",
  "SET",
  "VALUES",
  "USING",
  "AS",
  "SELECT",
  "UNION",
  "WINDOW",
]);

/** A name or alias in the plan → the real table: "FROM board_notes r" gives r → board_notes. */
function aliases(sql) {
  const map = new Map();
  for (const m of sql.matchAll(/\b(?:FROM|JOIN|UPDATE|INTO)\s+(\w+)(?:\s+(?:AS\s+)?(\w+))?/gi)) {
    map.set(m[1], m[1]);
    if (m[2] && !KEYWORDS.has(m[2].toUpperCase())) map.set(m[2], m[1]);
  }
  return map;
}

/** Plan rows with a full scan of a growing table (empty — the query reads only what it needs). */
export function fullScans(db, sql) {
  if (SKIP.test(sql) || /\/\*\s*scan:/i.test(sql)) return [];
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN ${sql}`)
    .all()
    .map((p) => p.detail);
  const names = aliases(sql);
  return plan.filter((line) => {
    const m = /^SCAN (\w+)/.exec(line);
    if (!m) return false;
    const table = names.get(m[1]) ?? m[1];
    return !SMALL_TABLES.has(table) && table !== "CONSTANT";
  });
}

const fromProductCode = () => /[\\/](workers|functions)[\\/]/.test(new Error().stack.split("\n").slice(3).join("\n"));

const prepare = sqlite.DatabaseSync.prototype.prepare;
const checked = new WeakMap(); // database → SQL that already passed the check
sqlite.DatabaseSync.prototype.prepare = function (sql) {
  if (fromProductCode()) {
    const seen = checked.get(this) ?? checked.set(this, new Set()).get(this);
    if (!seen.has(sql)) {
      let scans = [];
      try {
        scans = fullScans(this, sql);
      } catch {
        /* the plan cannot be built (no table etc.) — the query itself will show the error */
      }
      if (scans.length) {
        const err = new Error(
          `d1-guard: полный проход по растущей таблице (${scans.join("; ")}) — нужен индекс или /* scan: причина */ в SQL:\n${sql}`,
        );
        console.error(err.message); // worker code sometimes swallows errors (the wake writes "error") — it is still visible in the test output
        throw err;
      }
      seen.add(sql);
    }
  }
  return prepare.call(this, sql);
};
