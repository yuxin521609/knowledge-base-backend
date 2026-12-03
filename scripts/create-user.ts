import "dotenv/config"
import { createPool } from "../src/db.js"
import { hashPassword, type RoleCode } from "../src/auth.js"

const [username, role, requestedOrganization] = process.argv.slice(2)
// 从环境变量读取密码，避免把明文密码写进命令参数和终端历史。
const password = process.env.KB_USER_PASSWORD
const legacyOrganizations: Record<string, string> = { fj: "FJ", qz: "FJ-QZ", md: "MD", cf: "MD-CF", hq: "HQ", ex: "EX" }
const organizationCode = requestedOrganization || legacyOrganizations[role]
const roles = ["fj", "qz", "md", "cf", "hq", "ex", "province", "city"]
if (!username || !roles.includes(role) || !password || password.length < 12) {
  console.error("Usage: set KB_USER_PASSWORD (12+ characters), then pnpm user:create <username> <province|city|hq|ex> <organization-code>")
  process.exit(1)
}

const pool = createPool()
try {
  const { rows } = await pool.query<{ kind: string, parent_code: string | null }>("SELECT kind, parent_code FROM organizations WHERE code = $1", [organizationCode])
  const kind = rows[0]?.kind
  const expected = role === "province" || role === "fj" || role === "md" ? "province" : role === "city" || role === "qz" || role === "cf" ? "city" : role === "hq" ? "headquarters" : "expert"
  if (kind !== expected || (kind === "city" && !rows[0].parent_code)) throw new Error("账号角色与行政区域不匹配")
  await pool.query("INSERT INTO users (username, password_hash, role, organization_code) VALUES ($1, $2, $3, $4)", [username, hashPassword(password), role as RoleCode, organizationCode])
  console.log(`Created user ${username} (${role}, ${organizationCode})`)
} finally {
  await pool.end()
}
