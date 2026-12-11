import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto"
import { AsyncLocalStorage } from "node:async_hooks"
import type { Pool } from "pg"

export type RoleCode = "fj" | "qz" | "md" | "cf" | "hq" | "ex" | "province" | "city"

export interface User {
  id: string
  username: string
  role: RoleCode
  organizationCode: string
  organizationName: string
  provinceCode: string
  provinceName: string
  cityCode?: string
  cityName?: string
}

const userScope = new AsyncLocalStorage<User>()
export function scopedUser() { return userScope.getStore() }
export function withUserScope<T>(user: User, action: () => T): T { return userScope.run(user, action) }

export function scopedRoleInfo<T extends { lib: string, city?: string, name: string }>(role: RoleCode, fallback: T): T {
  const user = scopedUser()
  if (!user || user.role !== role || !user.provinceCode || !user.provinceName) return fallback
  return { ...fallback, lib: role === "hq" ? "通用库" : role === "ex" ? "" : user.provinceName,
    city: user.cityName, name: user.username, provinceCode: user.provinceCode, cityCode: user.cityCode } as T
}

const userColumns = "u.id, u.username, u.role, u.organization_code AS \"organizationCode\", o.name AS \"organizationName\", coalesce(p.code, o.code) AS \"provinceCode\", coalesce(p.name, o.name) AS \"provinceName\", CASE WHEN o.kind = 'city' THEN o.code END AS \"cityCode\", CASE WHEN o.kind = 'city' THEN o.name END AS \"cityName\""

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
  const { rows } = await pool.query<User & { password_hash: string }>(
    `SELECT ${userColumns}, u.password_hash, u.permission_status AS "permissionStatus", u.permission_until AS "permissionUntil" FROM users u JOIN organizations o ON o.code = u.organization_code LEFT JOIN organizations p ON p.code = o.parent_code WHERE u.username = $1`, [username]
  )
  const account = rows[0] as (User & { password_hash: string, permissionStatus?: string, permissionUntil?: string | null }) | undefined
  if (!account || account.permissionStatus === "停用" || (account.permissionUntil && new Date(account.permissionUntil) < new Date(new Date().toISOString().slice(0, 10))) || !verifyPassword(password, account.password_hash)) throw new ApiError(401, "用户未授权或用户名、密码错误")

  const token = randomBytes(32).toString("base64url")
  await pool.query(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + interval '7 days')",
    [tokenHash(token), account.id]
  )
  const { password_hash: _passwordHash, ...user } = account
  return { token, user }
}

/** 每个业务请求都从 Bearer Token 查用户身份，忽略前端展示用的角色选择。 */
export async function authenticatedUser(pool: Pool, authorization?: string): Promise<User> {
  if (!authorization?.startsWith("Bearer ")) throw new ApiError(401, "请先登录")
  const token = authorization.slice(7)
  const { rows } = await pool.query<User>(
    `SELECT ${userColumns} FROM sessions s JOIN users u ON u.id = s.user_id JOIN organizations o ON o.code = u.organization_code LEFT JOIN organizations p ON p.code = o.parent_code WHERE s.token_hash = $1 AND s.expires_at > now() AND u.permission_status = '生效' AND (u.permission_until IS NULL OR u.permission_until >= CURRENT_DATE)`,
    [tokenHash(token)]
  )
  if (!rows[0]) throw new ApiError(401, "登录已过期")
  return rows[0]
}
