import "dotenv/config"
import { buildApp } from "./app.js"
import { createPool } from "./db.js"

const pool = createPool()
const app = buildApp(pool)
app.addHook("onClose", async () => pool.end())

try {
  await pool.query("SELECT 1")
  // 默认只监听本机，部署时由 Nginx 对外提供入口。
  await app.listen({ host: process.env.HOST || "127.0.0.1", port: Number(process.env.PORT || 3000) })
} catch (error) {
  app.log.error(error)
  await app.close()
  process.exitCode = 1
}
