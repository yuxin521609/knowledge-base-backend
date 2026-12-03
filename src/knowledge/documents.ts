import type { Pool } from "pg"
import { scopedUser, type RoleCode } from "../auth.js"
import { parsePage } from "./pagination.js"
import { viewDocument, type MockState } from "./service.js"
import type { DocumentView, KnowledgeDocument, Page } from "./types.js"

/** 只从业务状态的文档 JSON 中取当前页，原文件标志由文件表一并查询。 */
export async function listDocumentsPage(pool: Pool, role: RoleCode, filters: Record<string, string>): Promise<Page<DocumentView>> {
  const { page, pageSize, offset } = parsePage(filters)
  const ownLib = scopedUser()?.provinceName || ({ fj: "福建", qz: "福建", md: "蒙东", cf: "蒙东", hq: "通用库", ex: "" } as Record<string, string>)[role]
  const ownCode = scopedUser()?.provinceCode
  const values: unknown[] = []
  const param = (value: unknown) => { values.push(value); return `$${values.length}` }
  const where = ["s.id = 1"]
  if (filters.lib === "pub") where.push("d.data->>'lib' = '通用库'")
  if (filters.lib === "mine") where.push(ownCode && role !== "hq" && role !== "ex" ? `d.data->>'provinceCode' = ${param(ownCode)}` : `d.data->>'lib' = ${param(ownLib)}`)
  if (filters.lib === "other") where.push(ownCode && role !== "hq" && role !== "ex" ? `d.data->>'lib' <> '通用库' AND d.data->>'provinceCode' <> ${param(ownCode)}` : `d.data->>'lib' NOT IN ('通用库', ${param(ownLib)})`)
  if (filters.type && filters.type !== "all") where.push(`d.data->>'type' = ${param(filters.type)}`)
  if (filters.source && filters.source !== "all") where.push(`d.data->>'source' = ${param(filters.source)}`)
  if (filters.keyword?.trim()) {
    const fields = ["name", "type", "lib", "scene", "by", "status", "source", "uploadedAt"].map(field => `coalesce(d.data->>'${field}', '')`).join(", ")
    where.push(`strpos(lower(concat_ws(' ', ${fields})), lower(${param(filters.keyword.trim())})) > 0`)
  }
  const from = "FROM knowledge_state s CROSS JOIN LATERAL jsonb_array_elements(coalesce(s.payload->'documents', '[]'::jsonb)) WITH ORDINALITY AS d(data, position) LEFT JOIN document_files f ON f.document_id = (d.data->>'id')"
  const condition = `WHERE ${where.join(" AND ")}`
  const count = await pool.query<{ total: string }>(`SELECT count(*) AS total ${from} ${condition}`, values)
  const total = Number(count.rows[0]?.total || 0)
  const statusParam = param(role === "province" || role === "city" ? scopedUser()?.organizationCode || role : role)
  const limit = param(pageSize)
  const skip = param(offset)
  const { rows } = await pool.query<{ data: KnowledgeDocument, access_status: MockState["documentAccess"][string] | null, has_file: boolean }>(
    `SELECT d.data, (s.payload->'documentAccess')->>(${statusParam} || ':' || (d.data->>'id')) AS access_status, f.document_id IS NOT NULL AS has_file ${from} ${condition} ORDER BY d.position LIMIT ${limit} OFFSET ${skip}`,
    values
  )
  const items = rows.map((row) => {
    const accessKey = role === "province" || role === "city" ? scopedUser()?.organizationCode || role : role
    const access: MockState["documentAccess"] = row.access_status ? { [`${accessKey}:${row.data.id}`]: row.access_status } : {}
    const doc = viewDocument(row.data, role, access)
    return { ...doc, hasFile: !doc.locked && row.has_file }
  })
  return { items, total, page, pageSize, hasMore: offset + rows.length < total }
}
