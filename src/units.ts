import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { ApiError, scopedRoleInfo, scopedUser, type RoleCode } from "./auth.js"
import { parsePage } from "./knowledge/pagination.js"
import { viewUnit, type MockState } from "./knowledge/service.js"

/** 第一版沿用前端 Mock 的组织范围；正式接入组织系统时替换这里。 */
const defaultRoleInfo: Record<RoleCode, { lib: string, city?: string, name: string }> = {
  fj: { lib: "福建", name: "福建 林工" },
  qz: { lib: "福建", city: "泉州", name: "泉州 郑工" },
  md: { lib: "蒙东", name: "蒙东 赵工" },
  cf: { lib: "蒙东", city: "赤峰", name: "赤峰 孙工" },
  hq: { lib: "通用库", name: "总部 知识运营组" },
  ex: { lib: "", name: "王教授" },
  province: { lib: "", name: "省级账号" },
  city: { lib: "", name: "地市账号" }
}
const roleInfo = new Proxy(defaultRoleInfo as Record<RoleCode, { lib: string, city?: string, name: string }>, {
  get(target, role: string) { return scopedRoleInfo(role as RoleCode, target[role as RoleCode]) }
})

const knowledgeTypes = ["事实结论", "因素机理", "分析方法", "问答对", "研判案例", "流程知识"] as const

export interface Unit {
  id: string
  type: typeof knowledgeTypes[number]
  title: string
  content: string
  src: string
  scope: string
  until: string
  by: string
  lib: string
  city?: string
  provinceCode?: string
  cityCode?: string
  lv: 0 | 1 | 2 | 3
  stage: "c0" | "c1" | "p" | "s" | "g"
  cites: number
  hit: string
  how?: string
  use?: string
  log: [string, string, string, string][]
  [key: string]: unknown
}

interface UnitFilters {
  lib?: string
  type?: string
  level?: string
  source?: string
  knowledgeStatus?: string
  knowledgeSource?: string
  keyword?: string
  page?: string
  pageSize?: string
}

function visible(unit: Unit, role: RoleCode) {
  const own = roleInfo[role]
  if (unit.stage === "c0") return !!own.city && unit.city === own.city
  if (unit.stage === "c1") return unit.city === own.city || (unit.lib === own.lib && !own.city)
  return true
}

/** 跨省知识只展示目录信息，正文和出处由后端清空。 */
function locked(unit: Unit, role: RoleCode) {
  return role !== "hq" && role !== "ex" && unit.lib !== "通用库" && unit.lib !== roleInfo[role].lib
}

function view(unit: Unit, role: RoleCode) {
  const isLocked = locked(unit, role)
  return {
    ...unit,
    content: isLocked ? "" : unit.content,
    src: isLocked ? "" : unit.src,
    use: isLocked ? "" : unit.use,
    log: isLocked ? [] : unit.log,
    locked: isLocked,
    accessStatus: "none",
    // 审核和授权接口尚未实现，不能向前端提供可点击但无法处理的动作。
    actions: []
  }
}

/** 数据库先筛选再分页，响应包含当前页码、总数和分类计数。 */
export async function listUnitsPage(pool: Pool, role: RoleCode, filters: UnitFilters) {
  const { page, pageSize, offset } = parsePage(filters)

  const snapshot = await pool.query<{ access: MockState["access"], expert_queue: string[] }>(
    "SELECT payload->'access' AS access, payload->'expertQueue' AS expert_queue FROM knowledge_state WHERE id = 1"
  )
  if (!snapshot.rows[0]) throw new ApiError(503, "业务数据尚未初始化，请运行 seed")
  const state = { access: snapshot.rows[0].access || {}, expertQueue: snapshot.rows[0].expert_queue || [] }

  const values: unknown[] = []
  const param = (value: unknown) => { values.push(value); return `$${values.length}` }
  const where: string[] = []
  const own = roleInfo[role]
  const user = scopedUser()
  const stage = "data->>'stage'"
  if (own.city) {
    const city = param(user?.role === role && user.cityCode ? user.cityCode : own.city)
    const field = user?.role === role && user.cityCode ? "data->>'cityCode'" : "data->>'city'"
    where.push(`(${stage} NOT IN ('c0', 'c1') OR (${field} = ${city} AND ${stage} IN ('c0', 'c1')))`)
  } else {
    const lib = param(user?.role === role && user.provinceCode ? user.provinceCode : own.lib)
    const field = user?.role === role && user.provinceCode ? "data->>'provinceCode'" : "data->>'lib'"
    where.push(`(${stage} NOT IN ('c0', 'c1') OR (${stage} = 'c1' AND ${field} = ${lib}))`)
  }
  const ownField = user?.role === role && user.provinceCode && role !== "hq" && role !== "ex" ? "data->>'provinceCode'" : "data->>'lib'"
  const ownValue = ownField === "data->>'provinceCode'" ? user!.provinceCode : own.lib
  if (filters.lib === "pub") where.push("data->>'lib' = '通用库'")
  if (filters.lib === "mine") where.push(`${ownField} = ${param(ownValue)}`)
  if (filters.lib === "other") where.push(`data->>'lib' <> '通用库' AND ${ownField} <> ${param(ownValue)}`)
  if (filters.level && filters.level !== "all") where.push(`data->>'lv' = ${param(filters.level)}`)
  if (filters.source && filters.source !== "all") where.push(`data->>'how' = ${param(filters.source)}`)
  if (filters.knowledgeStatus && filters.knowledgeStatus !== "all") {
    const status = filters.knowledgeStatus
    const expression = "CASE WHEN data->>'lv' = '0' THEN '草稿' WHEN data->>'lv' = '1' AND data->>'stage' IN ('c0','c1') THEN '地市认可' WHEN data->>'lv' = '1' THEN '省公司认可' WHEN data->>'lv' = '2' THEN '专家认证' ELSE '后验验证' END"
    where.push(`${expression} = ${param(status)}`)
  }
  if (filters.knowledgeSource && filters.knowledgeSource !== "all") {
    const source = filters.knowledgeSource
    const expression = "CASE WHEN data->>'src' ~ '(智能问答|领导提问)' THEN '智能问答对' WHEN data->>'src' ~ '(成果库|【成果】)' THEN '经验成果同步' WHEN data->>'how' = '流程沉淀' OR data->>'src' ~ '(复盘|八步法)' THEN '知识沉淀' WHEN data->>'how' = '人工录入' THEN '直接录入' ELSE '本地上传' END"
    where.push(`${expression} = ${param(source)}`)
  }
  const keyword = filters.keyword?.trim()
  if (keyword) {
    const accessPrefix = user?.role === role && (role === "province" || role === "city") ? user.organizationCode : role
    const grantedIds = Object.entries(state.access).filter(([key, request]) => key.startsWith(`${accessPrefix}:`) && request.status === "granted").map(([, request]) => request.unitId)
    const content = role === "hq" || role === "ex"
      ? "coalesce(data->>'content', '')"
      : `CASE WHEN data->>'lib' <> '通用库' AND ${ownField} <> ${param(ownValue)} AND NOT (id = ANY(${param(grantedIds)}::text[])) THEN '' ELSE coalesce(data->>'content', '') END`
    where.push(`strpos(coalesce(data->>'title', '') || ${content}, ${param(keyword)}) > 0`)
  }
  const baseWhere = where.join(" AND ")
  const counts = await pool.query<{ type: string, count: string }>(
    `SELECT data->>'type' AS type, count(*) AS count FROM knowledge_units WHERE ${baseWhere} GROUP BY data->>'type'`, values
  )
  const typeCounts = Object.fromEntries(counts.rows.map(row => [row.type, Number(row.count)]))
  const typeOptions = await pool.query<{ code: string, stored_value: string }>("SELECT code, stored_value FROM knowledge_enum_options WHERE category = 'unit_type'")
  const typeCode = new Map(typeOptions.rows.map(row => [row.stored_value, row.code]))
  const codeCounts = Object.fromEntries(counts.rows.map(row => [typeCode.get(row.type) || row.type, Number(row.count)]))
  const total = filters.type && filters.type !== "all"
    ? typeCounts[filters.type] || 0
    : counts.rows.reduce((sum, row) => sum + Number(row.count), 0)

  if (filters.type && filters.type !== "all") where.push(`data->>'type' = ${param(filters.type)}`)
  const limit = param(pageSize)
  const skip = param(offset)
  const { rows } = await pool.query<{ data: Unit }>(
    `SELECT data FROM knowledge_units WHERE ${where.join(" AND ")} ORDER BY created_at DESC, id LIMIT ${limit} OFFSET ${skip}`, values
  )
  return {
    items: rows.map(row => viewUnit(row.data, role, state)),
    total,
    counts: codeCounts,
    page,
    pageSize,
    hasMore: offset + rows.length < total
  }
}

export async function getUnit(pool: Pool, role: RoleCode, id: string) {
  const { rows } = await pool.query<{ data: Unit }>("SELECT data FROM knowledge_units WHERE id = $1", [id])
  const unit = rows[0]?.data
  if (!unit) throw new ApiError(404, "知识单元不存在")
  if (!visible(unit, role)) throw new ApiError(403, "无权查看该知识单元")
  return view(unit, role)
}

/** 人工录入的作者、所属库和阶段由登录角色确定，不能由请求体指定。 */
export async function createUnit(pool: Pool, role: RoleCode, input: Record<string, unknown>) {
  if (role === "ex") throw new ApiError(403, "专家贡献需总部授权")
  const { type, title, content, src, scope } = input
  if (!knowledgeTypes.includes(type as Unit["type"]) || typeof title !== "string" || !title.trim() || typeof content !== "string" || !content.trim()) {
    throw new ApiError(400, "请填写有效的类型、标题和内容")
  }
  const own = roleInfo[role]
  const today = new Date().toISOString().slice(0, 10)
  const unit: Unit = {
    id: `N${randomUUID()}`,
    type: type as Unit["type"],
    title: title.trim(),
    content: content.trim(),
    src: typeof src === "string" && src.trim() ? src.trim() : "人工录入",
    scope: `${own.city || (own.lib === "通用库" ? "全网" : own.lib)}${typeof scope === "string" && scope.trim() ? ` · ${scope.trim()}` : ""}`,
    until: "2028-12",
    by: own.name,
    lib: own.lib,
    city: own.city,
    provinceCode: scopedUser()?.provinceCode,
    cityCode: scopedUser()?.cityCode,
    lv: 1,
    stage: own.city ? "c0" : own.lib === "通用库" ? "g" : "p",
    cites: 0,
    hit: "—",
    how: "人工录入",
    log: [[today, own.name, "人工录入", ""]]
  }
  await pool.query("INSERT INTO knowledge_units (id, data) VALUES ($1, $2)", [unit.id, unit])
  return view(unit, role)
}
