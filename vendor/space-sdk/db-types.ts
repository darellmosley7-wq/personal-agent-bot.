import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

export type AppDatabase<TSchema extends Record<string, unknown>> = BunSQLiteDatabase<TSchema> & {
  batch: (queries: readonly unknown[]) => Promise<unknown[]>;
};
