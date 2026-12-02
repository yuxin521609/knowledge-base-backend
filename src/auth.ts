import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import type { Pool } from "pg"

export type RoleCode = "fj" | "qz" | "md" | "cf" | "hq" | "ex"

export interface User {
  id: string
  username: string
  role: RoleCode
}

export class ApiError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

/** 密码只保存加盐后的 scrypt 摘要，不保存明文。 */
export function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex")
  return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`
}

export function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":")
  if (!salt || !hash) return false
  const expected = Buffer.from(hash, "hex")
  const actual = scryptSync(password, salt, expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex")
}

/** 登录后只把 Token 摘要写进数据库，原始 Token 仅返回给客户端。 */
export async function login(pool: Pool, username: string, password: string) {
  const { rows } = await pool.query<{ id: string, username: string, role: RoleCode, password_hash: string }>(
    "SELECT id, username, role, password_hash FROM users WHERE username = $1", [username]
  )
  const account = rows[0]
  if (!account || !verifyPassword(password, account.password_hash)) throw new ApiError(401, "用户名或密码错误")

  const token = randomBytes(32).toString("base64url")
  await pool.query(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '7 days')",
    [tokenHash(token), account.id]
  )
  return { token, user: { id: account.id, username: account.username, role: account.role } }
}

/** 每个业务请求都从 Bearer Token 查用户身份，忽略前端展示用的角色选择。 */
export async function authenticatedUser(pool: Pool, authorization?: string): Promise<User> {
  if (!authorization?.startsWith("Bearer ")) throw new ApiError(401, "请先登录")
  const token = authorization.slice(7)
  const { rows } = await pool.query<User>(
    "SELECT u.id, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()",
    [tokenHash(token)]
  )
  if (!rows[0]) throw new ApiError(401, "登录已过期")
  return rows[0]
}
