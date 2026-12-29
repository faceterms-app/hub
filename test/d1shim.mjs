// A small stand-in for Cloudflare D1, on Node's built-in SQLite, for tests only.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function makeD1() {
  const db = new DatabaseSync(":memory:");
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => stmt(sql), _db: db };
}

export function applyMigrations(d1, dir) {
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    d1._db.exec(readFileSync(join(dir, f), "utf8"));
  }
}
