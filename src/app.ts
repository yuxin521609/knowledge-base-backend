import cors from "@fastify/cors"
import Fastify from "fastify"
import type { Pool } from "pg"
import { ApiError, authenticatedUser, login } from "./auth.js"
import { createUnit, getUnit, listUnits } from "./units.js"

/** 保持与前端 api.ts 约定一致的响应结构。 */
function success<T>(data: T) {
  return { code: 0, data, message: "操作成功" }
}

export function buildApp(pool: Pool) {
  const app = Fastify({ logger: true })
  const origin = process.env.FRONTEND_ORIGIN
  app.register(cors, { origin: origin ? origin.split(",") : false })

  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof ApiError ? error.statusCode : 500
    if (status === 500) app.log.error(error)
    reply.status(status).send({ code: status, data: null, message: error instanceof ApiError ? error.message : "服务器错误" })
  })

  // 健康检查也访问数据库，避免服务进程存活但数据库不可用时误判为正常。
  app.get("/health", async () => {
    await pool.query("SELECT 1")
    return success({ status: "ok" })
  })

  app.post("/api/auth/login", async (request) => {
    const body = request.body as Record<string, unknown> | null
    if (typeof body?.username !== "string" || typeof body.password !== "string") throw new ApiError(400, "请输入用户名和密码")
    return success(await login(pool, body.username, body.password))
  })

  // 业务接口逐个验证登录态，角色由数据库中的用户记录决定。
  app.get("/api/knowledge/units", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    return success(await listUnits(pool, user.role, request.query as Record<string, string>))
  })

  app.get("/api/knowledge/units/:id", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    return success(await getUnit(pool, user.role, (request.params as { id: string }).id))
  })

  app.post("/api/knowledge/units", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    const body = request.body
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ApiError(400, "请求内容无效")
    return success(await createUnit(pool, user.role, body as Record<string, unknown>))
  })

  return app
}
