import cors from "@fastify/cors"
import Fastify from "fastify"
import type { Pool } from "pg"
import { ApiError, login } from "./auth.js"
import { registerKnowledgeRoutes } from "./knowledge/routes.js"

/** 保持与前端 api.ts 约定一致的响应结构。 */
function success<T>(data: T) {
  return { code: 0, data, message: "操作成功" }
}

export function buildApp(pool: Pool) {
  const app = Fastify({ logger: true })
  const origin = process.env.FRONTEND_ORIGIN
  app.register(cors, { origin: origin ? origin.split(",") : false, methods: ["GET", "HEAD", "POST", "PATCH"] })

  app.setErrorHandler((error, _request, reply) => {
    const builtInStatus = error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : 500
    const status = error instanceof ApiError ? error.statusCode : builtInStatus >= 400 && builtInStatus < 500 ? builtInStatus : 500
    if (status === 500) app.log.error(error)
    const message = error instanceof ApiError ? error.message : status === 413 ? "上传文件不能超过 20MB" : status === 400 ? "请求内容无效" : "服务器错误"
    reply.status(status).send({ code: status, data: null, message })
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

  registerKnowledgeRoutes(app, pool)

  return app
}
