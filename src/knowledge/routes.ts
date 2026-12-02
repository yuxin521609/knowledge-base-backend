import multipart from "@fastify/multipart"
import type { FastifyInstance, FastifyRequest } from "fastify"
import type { Pool, PoolClient } from "pg"
import { ApiError, authenticatedUser, type RoleCode } from "../auth.js"
import { listUnitsPage } from "../units.js"
import * as service from "./service.js"
import { withBusinessState } from "./storage.js"
import type { ApiResponseData, CreateUnitInput, DocumentFilters, KnowledgeType, QaActionInput, TaxonomyActionInput, UnitActionInput } from "./types.js"

type Method = "GET" | "POST" | "PATCH"
type Handler = (request: FastifyRequest, role: RoleCode) => Promise<ApiResponseData<unknown>>

function params(request: FastifyRequest) {
  return request.params as Record<string, string>
}

function query(request: FastifyRequest) {
  return request.query as Record<string, string>
}

function body(request: FastifyRequest) {
  return request.body && typeof request.body === "object" && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {}
}

/** 前端 Mock 的业务错误转换为统一 HTTP 错误，不向客户端暴露运行时异常。 */
async function callService<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action()
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof service.BusinessError) {
      const status = /不存在/.test(error.message) ? 404 : /无权|仅.*可|不能|不允许|需.*授权/.test(error.message) ? 403 : 400
      throw new ApiError(status, error.message)
    }
    if (error instanceof TypeError) throw new ApiError(400, "请求参数无效")
    throw error
  }
}

export function registerKnowledgeRoutes(app: FastifyInstance, pool: Pool) {
  app.register(multipart, { limits: { files: 1, fileSize: 20 * 1024 * 1024 } })

  /** 所有业务路由共用 Token 身份和 PostgreSQL 事务。 */
  function add(method: Method, url: string, handler: Handler) {
    app.route({ method, url: `/api/${url}`, handler: async (request) => {
      const user = await authenticatedUser(pool, request.headers.authorization)
      return withBusinessState(pool, () => callService(() => handler(request, user.role)), user.username)
    } })
  }

  add("GET", "knowledge/overview", (_request, role) => service.getOverviewApi(role))
  add("GET", "knowledge/questions/samples", () => service.getQuestionsApi())
  add("GET", "knowledge/documents/sample-files", () => service.getSampleFilesApi())
  add("GET", "knowledge/taxonomy", () => service.getTaxonomyApi())
  add("GET", "knowledge/taxonomy/document-templates", () => service.getDocumentTypeTemplatesApi())
  add("POST", "knowledge/taxonomy/actions", (request, role) => service.manageTaxonomyApi({ ...body(request), role } as TaxonomyActionInput))

  // 列表直接由 SQL 过滤和分页，避免事务快照加载全部知识单元。
  app.get("/api/knowledge/units", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    return { code: 0, data: await listUnitsPage(pool, user.role, query(request)), message: "操作成功" }
  })
  add("GET", "knowledge/units/:id", (request, role) => service.getKnowledgeUnitApi(params(request).id, role))
  add("POST", "knowledge/units", (request, role) => {
    const input = body(request)
    if (!["事实结论", "因素机理", "分析方法", "问答对", "研判案例"].includes(String(input.type))
      || ["title", "content", "src", "scope"].some(key => typeof input[key] !== "string")) throw new ApiError(400, "知识单元参数无效")
    return service.createKnowledgeUnitApi({ ...input, role } as CreateUnitInput)
  })
  add("POST", "knowledge/units/:id/actions", (request, role) => service.runKnowledgeActionApi({ ...body(request), id: params(request).id, role } as UnitActionInput))

  add("GET", "knowledge/documents", async (request, role) => {
    const result = await service.getDocumentsApi({ ...query(request), role } as DocumentFilters)
    const ids = result.data.map(doc => doc.id)
    const files = await pool.query<{ document_id: string }>("SELECT document_id FROM document_files WHERE document_id = ANY($1::text[])", [ids])
    const fileIds = new Set(files.rows.map(row => row.document_id))
    return { ...result, data: result.data.map(doc => ({ ...doc, hasFile: !doc.locked && fileIds.has(doc.id) })) }
  })
  add("GET", "knowledge/documents/:id", (request, role) => service.getDocumentApi(params(request).id, role))
  add("POST", "knowledge/documents/:id/access-requests", (request, role) => service.requestDocumentAccessApi(params(request).id, role))
  add("POST", "knowledge/documents/:id/access-requests/:requester/decision", (request, role) => {
    const input = body(request)
    if (typeof input.granted !== "boolean" || !["fj", "qz", "md", "cf", "hq", "ex"].includes(params(request).requester)) throw new ApiError(400, "文档授权参数无效")
    return service.decideDocumentAccessApi({ id: params(request).id, requester: params(request).requester as RoleCode, role, granted: input.granted, reason: input.reason as string | undefined })
  })
  add("POST", "knowledge/documents/sync-published", (_request, role) => service.syncPublishedDocumentsApi(role))
  add("POST", "knowledge/documents/:id/extractions", (request, role) => service.startExtractionApi(params(request).id, role, body(request).selectedTypes as KnowledgeType[] | undefined))
  add("PATCH", "knowledge/documents/:documentId/candidates/:candidateId", (request, role) => service.reviewCandidateApi({ ...body(request), documentId: params(request).documentId, candidateId: params(request).candidateId, role } as Parameters<typeof service.reviewCandidateApi>[0]))
  add("POST", "knowledge/documents/:id/complete", (request, role) => service.completeExtractionApi(params(request).id, role))

  add("POST", "knowledge/qa/ask", (request, role) => service.askQuestionApi(body(request).question as string, role))
  add("POST", "knowledge/qa/actions", (request, role) => service.runQaActionApi({ ...body(request), role } as QaActionInput))
  add("POST", "knowledge/qa/supplements/:id/complete", (request, role) => service.completeSupplementApi({ ...body(request), id: params(request).id, role } as Parameters<typeof service.completeSupplementApi>[0]))
  add("POST", "knowledge/qa/supplements/:id/confirm", (request, role) => service.confirmSupplementApi({ ...body(request), id: params(request).id, role } as Parameters<typeof service.confirmSupplementApi>[0]))

  add("GET", "knowledge/todos", (_request, role) => service.getTodosApi(role))
  add("POST", "knowledge/todos/expert-mention", (request, role) => service.handleExpertMentionApi({ ...body(request), role } as Parameters<typeof service.handleExpertMentionApi>[0]))
  add("POST", "knowledge/taxonomy/tags/:name/decision", (request, role) => service.resolveTagApi({ ...body(request), name: params(request).name, role } as Parameters<typeof service.resolveTagApi>[0]))
  add("POST", "knowledge/access-requests/:key/decision", (request, role) => service.handleAccessApi({ ...body(request), key: params(request).key, role } as Parameters<typeof service.handleAccessApi>[0]))
  add("GET", "knowledge/operations", (_request, role) => service.getOperationsApi(role))
  add("POST", "knowledge/operations/tasks/:id/run", (request, role) => service.runOperationTaskApi(params(request).id, role))
  add("GET", "knowledge/factors", () => service.getFactorsApi())

  // 真正的上传内容与文档元数据在同一数据库事务提交。
  app.post("/api/knowledge/documents", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    const fields: Record<string, string> = {}
    const tags: string[] = []
    let file: { name: string, mediaType: string, contents: Buffer } | undefined
    for await (const part of request.parts()) {
      if (part.type === "file") {
        if (part.fieldname !== "file") throw new ApiError(400, "文件字段无效")
        file = { name: part.filename, mediaType: part.mimetype, contents: await part.toBuffer() }
      } else if (part.fieldname === "tags") tags.push(String(part.value))
      else fields[part.fieldname] = String(part.value)
    }
    if (!file) throw new ApiError(400, "请选择要上传的文件")
    if (!/\.(pdf|doc|docx|xls|xlsx)$/i.test(file.name)) throw new ApiError(400, "只支持 PDF、Word 和 Excel 文件")
    return withBusinessState(pool, async (client: PoolClient) => {
      const result = await callService(() => service.uploadDocumentApi({
        role: user.role, name: file.name, size: `${(file.contents.length / 1024 / 1024).toFixed(1)} MB`,
        type: fields.type, scene: fields.scene, tags
      }))
      await client.query("INSERT INTO document_files (document_id, filename, media_type, contents) VALUES ($1, $2, $3, $4)", [result.data.id, file.name, file.mediaType, file.contents])
      return result
    }, user.username)
  })

  app.get("/api/knowledge/documents/:id/file", async (request, reply) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    const id = params(request).id
    const file = await withBusinessState(pool, async (client) => {
      const documents = await service.getDocumentsApi({ role: user.role })
      if (!documents.data.some(doc => doc.id === id && !doc.locked)) throw new ApiError(403, "无权下载该文档")
      const { rows } = await client.query<{ filename: string, contents: Buffer }>("SELECT filename, contents FROM document_files WHERE document_id = $1", [id])
      if (!rows[0]) throw new ApiError(404, "文件不存在")
      return rows[0]
    })
    reply.header("Content-Type", "application/octet-stream")
    reply.header("X-Content-Type-Options", "nosniff")
    reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
    return reply.send(file.contents)
  })
}
