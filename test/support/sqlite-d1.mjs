import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
// Actual SQL runs against SQLite; this only adapts D1's binding/result interface.
export function sqliteD1(migrations) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const file of migrations) sqlite.exec(fs.readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
  let batchQueue = Promise.resolve();
  const database = {
    prepare: (sql) => ({
      bind: (...values) => ({
        first: async () => sqlite.prepare(sql).get(...values) || null,
        all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
        run: async () => {
          const result = sqlite.prepare(sql).run(...values);
          return {
            success: true,
            meta: {
              changes: Number(result.changes),
              last_row_id: Number(result.lastInsertRowid),
            },
          };
        },
      }),
    }),
    batch: (statements) => {
      const result = batchQueue.then(async () => {
        sqlite.exec("BEGIN");
        try {
          const results = [];
          for (const statement of statements)
            results.push(await statement.run());
          sqlite.exec("COMMIT");
          return results;
        } catch (error) {
          sqlite.exec("ROLLBACK");
          throw error;
        }
      });
      batchQueue = result.catch(() => {});
      return result;
    },
  };
  return { database, sqlite, close: () => sqlite.close() };
}
