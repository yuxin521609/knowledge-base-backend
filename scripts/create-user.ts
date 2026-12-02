import "dotenv/config"
import { createPool } from "../src/db.js"
import { hashPassword, type RoleCode } from "../src/auth.js"

const [username, role] = process.argv.slice(2)
// 从环境变量读取密码，避免把明文密码写进命令参数和终端历史。
const password = process.env.KB_USER_PASSWORD
const roles = ["fj", "qz", "md", "cf", "hq", "ex"]
if (!username || !roles.includes(role) || !password || password.length < 12) {
  console.error("Usage: set KB_USER_PASSWORD (12+ characters), then pnpm user:create <username> <role>")
  process.exit(1)
}

const pool = createPool()
try {
  await pool.query("INSERT INTO users (username, password_hash, role) VALUES ($1, $2, $3)", [username, hashPassword(password), role as RoleCode])
  console.log(`Created user ${username} (${role})`)
} finally {
  await pool.end()
}
