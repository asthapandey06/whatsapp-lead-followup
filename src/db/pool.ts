import { readFileSync } from "node:fs";
import pg from "pg";

export function createPool(databaseUrl: string): pg.Pool {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  pool.on("error", (err) => console.error("[db] idle client error:", err.message));
  return pool;
}

/** Apply schema.sql (idempotent). */
export async function migrate(pool: pg.Pool): Promise<void> {
  const sql = readFileSync(new URL("./schema.sql", import.meta.url), "utf8");
  await pool.query(sql);
}
