import { mkdirSync } from "node:fs";
import path from "node:path";
import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import type { AppDatabase } from "../../vendor/space-sdk/db-types";
import * as schema from "./schema";

export type BotDb = AppDatabase<typeof schema>;

type QueryLike = {
  config?: { returning?: unknown };
  all?: () => unknown;
  run?: () => unknown;
};

function runQuery(query: QueryLike): unknown {
  if (query.config?.returning && query.all) return query.all();
  if (query.run) return query.run();
  if (query.all) return query.all();
  throw new Error("That database statement can't be run.");
}

export function openDatabase(dataDir: string): { db: BotDb; close: () => void } {
  mkdirSync(dataDir, { recursive: true });
  const sqlite = new Database(path.join(dataDir, "personal-agent.db"), { create: true });
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec("PRAGMA journal_mode = WAL");
  const raw = drizzle(sqlite, { schema });
  const db = new Proxy(raw, {
    get(target, prop) {
      if (prop === "batch") {
        return (queries: readonly QueryLike[]) =>
          Promise.resolve(target.transaction(() => queries.map((query) => runQuery(query))));
      }
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  }) as unknown as BotDb;
  migrate(raw, { migrationsFolder: path.resolve(import.meta.dir, "../../drizzle") });
  return {
    db,
    close() {
      sqlite.close();
    },
  };
}
