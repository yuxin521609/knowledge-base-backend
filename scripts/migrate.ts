import "dotenv/config"
import { readdir, readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { createPool } from "../src/db.js"

const pool = createPool()
const client = await pool.connect()
try {
  // 一次迁移和版本记录放在同一事务中，失败时不会留下半套表结构。
  await client.query("BEGIN")
  await client.query("SELECT pg_advisory_xact_lock(73421609)")
  await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
  for (const name of (await readdir(resolve("migrations"))).filter(file => file.endsWith(".sql")).sort()) {
    const done = await client.query("SELECT 1 FROM schema_migrations WHERE name = $1", [name])
    if (done.rowCount) continue
    await client.query(await readFile(resolve("migrations", name), "utf8"))
    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name])
    console.log(`Applied ${name}`)
  }
  await client.query("COMMIT")
} catch (error) {
  await client.query("ROLLBACK")
  throw error
} finally {
  client.release()
  await pool.end()
}
