import { Pool } from "pg"

/** 本地可用 DATABASE_URL 连 SSH 隧道；服务器上也可使用 PGHOST 等标准环境变量。 */
export function createPool() {
  return new Pool(process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : undefined)
}
