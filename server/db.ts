import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "@shared/schema";

export type Database = NodePgDatabase<typeof schema>;

export function createDatabase(options: pg.PoolConfig = {}): { db: Database; pool: pg.Pool } {
  if (!options.connectionString && !process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL is not set. Ensure the database is provisioned.");
  }
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, ...options });
  // An idle client dropping must not crash the process.
  pool.on("error", () => console.error("Database connection error"));
  return { db: drizzle(pool, { schema }), pool };
}
