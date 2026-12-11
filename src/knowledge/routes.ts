import multipart from "@fastify/multipart"
import type { FastifyInstance, FastifyRequest } from "fastify"
import type { Pool, PoolClient } from "pg"
import { ApiError, authenticatedUser, scopedUser, withUserScope, type RoleCode } from "../auth.js"
import { listUnitsPage } from "../units.js"
import { listDocumentsPage } from "./documents.js"
import { decodeUnitFilters, decodeUnitType, getUnitFilterOptions } from "./enums.js"
import { aiConfigured, extractCandidatesWithAi, extractDocumentText } from "./ai.js"
import { paginate, parsePage } from "./pagination.js"
import * as service from "./service.js"
import { withBusinessState } from "./storage.js"
import type { ApiResponseData, CreateUnitInput, KnowledgeRule, KnowledgeType, PermissionUser, QaActionInput, TaxonomyActionInput, UnitActionInput } from "./types.js"

type Method = "GET" | "POST"
type Handler = (request: FastifyRequest, role: RoleCode, client: PoolClient) => Promise<ApiResponseData<unknown>>

function params(request: FastifyRequest) {
  return request.params as Record<string, string>
}

function requestFilters(request: FastifyRequest) {
  return Object.fromEntries(Object.entries(body(request)).map(([key, value]) => [key, String(value)]))
}

function pageResponse<T>(items: T[], filters: Record<string, string>) {
  return { code: 0, data: paginate(items, filters), message: "操作成功" }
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
      const status = /不存在/.test(error.message) ? 404 : /无权|仅.*可|不能(?!为空)|不允许|需.*授权/.test(error.message) ? 403 : 400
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
      return withUserScope(user, () => withBusinessState(pool, client => callService(() => handler(request, user.role, client)), user.username))
    } })
  }

  async function permissionUsers(client: PoolClient): Promise<PermissionUser[]> {
    const { rows } = await client.query<{ id: string, username: string, role: RoleCode, organizationName: string, permissionStatus: string, permissionUntil: string | null }>(`SELECT u.id::text, u.username, u.role, o.name AS "organizationName", u.permission_status AS "permissionStatus", u.permission_until::text AS "permissionUntil" FROM users u JOIN organizations o ON o.code = u.organization_code ORDER BY u.created_at, u.id`)
    return rows.map(row => ({ id: row.id, username: row.username, name: row.username, org: row.organizationName, role: row.role === "hq" ? "hq_ops" : row.role === "ex" ? "expert" : ["qz", "cf", "city"].includes(row.role) ? "city" : "prov", until: row.permissionUntil || "长期", status: row.permissionStatus || "生效" }))
  }

  add("GET", "knowledge/overview", async (_request, role) => {
    const { libraries: _libraries, ...overview } = (await service.getOverviewApi(role)).data
    return { code: 0, data: overview, message: "操作成功" }
  })
  add("POST", "knowledge/libraries/list-page", async (request, role, client) => {
    const { rows } = await client.query<{ name: string }>("SELECT name FROM organizations WHERE kind = 'province' ORDER BY code")
    return pageResponse((await service.getOverviewApi(role, rows.map(row => row.name))).data.libraries, requestFilters(request))
  })
  add("POST", "knowledge/questions/samples/list-page", async request => pageResponse((await service.getQuestionsApi()).data, requestFilters(request)))
  add("POST", "knowledge/documents/sample-files/list-page", async request => pageResponse((await service.getSampleFilesApi()).data, requestFilters(request)))
  add("GET", "knowledge/taxonomy", () => service.getTaxonomyApi())
  add("GET", "knowledge/taxonomy/document-templates", () => service.getDocumentTypeTemplatesApi())
  add("POST", "knowledge/taxonomy/actions", (request, role) => service.manageTaxonomyApi({ ...body(request), role } as TaxonomyActionInput))

  app.get("/api/knowledge/units/filter-options", async (request) => {
    await authenticatedUser(pool, request.headers.authorization)
    return { code: 0, data: await getUnitFilterOptions(pool), message: "操作成功" }
  })

  // 列表直接由 SQL 过滤和分页，避免事务快照加载全部知识单元。
  app.post("/api/knowledge/units/list-page", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    return withUserScope(user, async () => {
      const filters = await decodeUnitFilters(pool, requestFilters(request))
      return { code: 0, data: await listUnitsPage(pool, user.role, filters), message: "操作成功" }
    })
  })
  add("POST", "knowledge/units/:id/detail", (request, role) => service.getKnowledgeUnitApi(params(request).id, role))
  add("POST", "knowledge/units/add", async (request, role, client) => {
    const input = body(request)
    if (["title", "content", "src", "scope"].some(key => typeof input[key] !== "string")) throw new ApiError(400, "知识单元参数无效")
    const type = await decodeUnitType(client, input.type)
    return service.createKnowledgeUnitApi({ ...input, type, role } as CreateUnitInput)
  })
  add("POST", "knowledge/units/:id/actions", (request, role) => service.runKnowledgeActionApi({ ...body(request), id: params(request).id, role } as UnitActionInput))

  // 文档目录在 PostgreSQL 内筛选分页，不通过业务快照加载全部文档和知识。
  app.post("/api/knowledge/documents/list-page", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    return withUserScope(user, async () => ({ code: 0, data: await listDocumentsPage(pool, user.role, requestFilters(request)), message: "操作成功" }))
  })
  add("GET", "knowledge/documents/statistics", (_request, role) => service.getDocumentStatisticsApi(role))
  add("POST", "knowledge/documents/:id/detail", (request, role) => service.getDocumentApi(params(request).id, role))
  add("POST", "knowledge/documents/:id/access-requests", (request, role) => service.requestDocumentAccessApi(params(request).id, role))
  add("POST", "knowledge/documents/:id/access-requests/:requester/decision", (request, role) => {
    const input = body(request)
    if (typeof input.granted !== "boolean" || !/^[a-zA-Z0-9-]{2,64}$/.test(params(request).requester)) throw new ApiError(400, "文档授权参数无效")
    return service.decideDocumentAccessApi({ id: params(request).id, requester: params(request).requester, role, granted: input.granted, reason: input.reason as string | undefined })
  })
  add("POST", "knowledge/documents/sync-published", (_request, role) => service.syncPublishedDocumentsApi(role))
  app.post("/api/knowledge/documents/:id/extractions", async (request) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    const id = params(request).id
    const requestedTypes = body(request).selectedTypes
    const allowedTypes: KnowledgeType[] = ["事实结论", "因素机理", "分析方法", "问答对", "研判案例", "流程知识"]
    if (requestedTypes !== undefined && (!Array.isArray(requestedTypes) || requestedTypes.some(type => !allowedTypes.includes(type)))) throw new ApiError(400, "知识类型参数无效")
    const selectedTypes = requestedTypes as KnowledgeType[] | undefined
    const doc = await withUserScope(user, () => withBusinessState(pool, () => callService(async () => service.getExtractableDocumentApi(id, user.role)), user.username))
    let aiCandidates: Awaited<ReturnType<typeof extractCandidatesWithAi>> | undefined
    if (aiConfigured()) {
      const { rows } = await pool.query<{ filename: string, contents: Buffer }>("SELECT filename, contents FROM document_files WHERE document_id = $1", [id])
      if (!rows[0]) throw new ApiError(400, "该文档没有可解析的原文件")
      let text: string
      try {
        text = await extractDocumentText(rows[0].filename, rows[0].contents)
      } catch (error) {
        throw new ApiError(400, error instanceof Error ? error.message : "文档解析失败")
      }
      if (!text) throw new ApiError(400, "文档没有可提取的文字，请上传可复制文字的文件")
      try {
        aiCandidates = await extractCandidatesWithAi({ filename: rows[0].filename, documentType: doc.data.type, selectedTypes, text })
        if (!aiCandidates.length) throw new ApiError(422, "AI 未提取出符合条件的候选知识，请调整类型或文档内容")
      } catch (error) {
        if (error instanceof ApiError) throw error
        throw new ApiError(502, error instanceof Error ? error.message : "AI 提取失败")
      }
    }
    return withUserScope(user, () => withBusinessState(pool, () => callService(async () => service.startExtractionApi(id, user.role, selectedTypes, aiCandidates)), user.username))
  })
  add("POST", "knowledge/documents/:documentId/candidates/:candidateId", (request, role) => service.reviewCandidateApi({ ...body(request), documentId: params(request).documentId, candidateId: params(request).candidateId, role } as Parameters<typeof service.reviewCandidateApi>[0]))
  add("POST", "knowledge/documents/:id/complete", (request, role) => service.completeExtractionApi(params(request).id, role))

  add("POST", "knowledge/qa/ask", (request, role) => service.askQuestionApi(body(request).question as string, role))
  add("POST", "knowledge/qa/actions", (request, role) => service.runQaActionApi({ ...body(request), role } as QaActionInput))
  add("POST", "knowledge/qa/supplements/:id/complete", (request, role) => service.completeSupplementApi({ ...body(request), id: params(request).id, role } as Parameters<typeof service.completeSupplementApi>[0]))
  add("POST", "knowledge/qa/supplements/:id/confirm", (request, role) => service.confirmSupplementApi({ ...body(request), id: params(request).id, role } as Parameters<typeof service.confirmSupplementApi>[0]))

  add("POST", "knowledge/todos/list-page", async (request, role) => pageResponse((await service.getTodosApi(role)).data, requestFilters(request)))
  add("POST", "knowledge/todos/expert-mention", (request, role) => service.handleExpertMentionApi({ ...body(request), role } as Parameters<typeof service.handleExpertMentionApi>[0]))
  add("POST", "knowledge/taxonomy/tags/:name/decision", (request, role) => service.resolveTagApi({ ...body(request), name: params(request).name, role } as Parameters<typeof service.resolveTagApi>[0]))
  add("POST", "knowledge/access-requests/:key/decision", (request, role) => service.handleAccessApi({ ...body(request), key: params(request).key, role } as Parameters<typeof service.handleAccessApi>[0]))
  add("GET", "knowledge/operations", async (_request, role, client) => {
    const { rows } = await client.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM knowledge_rules")
    const { kpis, taxonomy, home } = (await service.getOperationsApi(role, rows[0].count)).data
    return { code: 0, data: { kpis, taxonomy, home }, message: "操作成功" }
  })
  add("POST", "knowledge/operations/:list/list-page", async (request, role, client) => {
    const list = params(request).list
    const filters = requestFilters(request)
    if (list === "rules") {
      const { page, pageSize, offset } = parsePage(filters)
      const { rows: counts } = await client.query<{ count: number }>("SELECT COUNT(*)::int AS count FROM knowledge_rules")
      const { rows } = await client.query<{ data: KnowledgeRule }>("SELECT data FROM knowledge_rules ORDER BY id LIMIT $1 OFFSET $2", [pageSize, offset])
      return { code: 0, data: { items: rows.map(row => row.data), total: counts[0].count, page, pageSize, hasMore: offset + pageSize < counts[0].count }, message: "操作成功" }
    }
    if (list === "reminders") return pageResponse((await service.getOperationsApi(role)).data.reminders, filters)
    if (!["rank", "tasks", "extensions", "taxonomyVersions", "typeRequests"].includes(list)) throw new ApiError(404, "运营列表不存在")
    const data = (await service.getOperationsApi(role)).data
    const ownLib = scopedUser()?.provinceName || ({ fj: "福建", qz: "福建", md: "蒙东", cf: "蒙东", hq: "通用库", ex: "" } as Record<string, string>)[role] || ""
    const items: unknown[] = list === "extensions"
      ? data.extensions.filter(item => (role === "hq" || role === "ex" || item.prov === ownLib)
          && (!filters.status || item.st === filters.status)
          && (!filters.exclude || item.t !== filters.exclude))
      : data[list as "rank" | "tasks" | "extensions" | "taxonomyVersions" | "typeRequests"] || []
    return pageResponse(items, filters)
  })
  add("POST", "knowledge/operations/tasks/:id/run", (request, role) => service.runOperationTaskApi(params(request).id, role))
  add("POST", "knowledge/factors/list-page", async request => pageResponse((await service.getFactorsApi()).data, requestFilters(request)))

  add("GET", "knowledge/permissions", async (_request, role, client) => service.getPermissionsApi(role, await permissionUsers(client)))
  add("POST", "knowledge/permissions/toggle", async (request, role, client) => {
    const input = body(request)
    if (typeof input.roleId !== "string" || typeof input.group !== "string" || typeof input.label !== "string") throw new ApiError(400, "权限变更参数无效")
    return service.togglePermissionApi(role, input.roleId, input.group as "funcs" | "libs" | "orgs" | "flows", input.label, await permissionUsers(client))
  })
  add("POST", "knowledge/permissions/users/save", async (request, role, client) => {
    const input = body(request)
    const result = await service.savePermissionUserApi(role, input as never, await permissionUsers(client))
    if (typeof input.id === "string" && /^\d+$/.test(input.id)) {
      const until = typeof input.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(input.until) ? input.until : null
      await client.query("UPDATE users SET permission_status = '生效', permission_until = $1 WHERE id = $2", [until, input.id])
    }
    return result
  })
  add("POST", "knowledge/permissions/users/revoke", async (request, role, client) => {
    const id = body(request).id
    if (typeof id !== "string" || !id) throw new ApiError(400, "授权记录参数无效")
    const result = await service.revokePermissionUserApi(role, id, await permissionUsers(client))
    if (/^\d+$/.test(id)) {
      await client.query("UPDATE users SET permission_status = '停用' WHERE id = $1", [id])
      await client.query("DELETE FROM sessions WHERE user_id = $1", [id])
    }
    return result
  })

  // 真正的上传内容与文档元数据在同一数据库事务提交。
  app.post("/api/knowledge/documents/upload", async (request) => {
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
    if (!/\.(pdf|docx|xls|xlsx)$/i.test(file.name)) throw new ApiError(400, "只支持 PDF、DOCX 和 Excel 文件")
    return withUserScope(user, () => withBusinessState(pool, async (client: PoolClient) => {
      const result = await callService(() => service.uploadDocumentApi({
        role: user.role, name: file.name, size: `${(file.contents.length / 1024 / 1024).toFixed(1)} MB`,
        type: fields.type, scene: fields.scene, tags
      }))
      await client.query("INSERT INTO document_files (document_id, filename, media_type, contents) VALUES ($1, $2, $3, $4)", [result.data.id, file.name, file.mediaType, file.contents])
      return result
    }, user.username))
  })

  app.post("/api/knowledge/documents/:id/file/download", async (request, reply) => {
    const user = await authenticatedUser(pool, request.headers.authorization)
    const id = params(request).id
    const file = await withUserScope(user, () => withBusinessState(pool, async (client) => {
      const documents = await service.getDocumentsApi({ role: user.role })
      if (!documents.data.some(doc => doc.id === id && !doc.locked)) throw new ApiError(403, "无权下载该文档")
      const { rows } = await client.query<{ filename: string, contents: Buffer }>("SELECT filename, contents FROM document_files WHERE document_id = $1", [id])
      if (!rows[0]) throw new ApiError(404, "文件不存在")
      return rows[0]
    }, user.username))
    reply.header("Content-Type", "application/octet-stream")
    reply.header("X-Content-Type-Options", "nosniff")
    reply.header("Content-Disposition", `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
    return reply.send(file.contents)
  })
}
