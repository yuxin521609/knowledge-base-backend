import { randomUUID } from "node:crypto"
import type { Pool } from "pg"
import { ApiError, type RoleCode } from "./auth.js"

/** 第一版沿用前端 Mock 的组织范围；正式接入组织系统时替换这里。 */
const roleInfo: Record<RoleCode, { lib: string, city?: string, name: string }> = {
  fj: { lib: "福建", name: "福建 林工" },
  qz: { lib: "福建", city: "泉州", name: "泉州 郑工" },
  md: { lib: "蒙东", name: "蒙东 赵工" },
  cf: { lib: "蒙东", city: "赤峰", name: "赤峰 孙工" },
  hq: { lib: "通用库", name: "总部 知识运营组" },
  ex: { lib: "", name: "王教授" }
}

const knowledgeTypes = ["事实结论", "因素机理", "分析方法", "问答对", "研判案例"] as const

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
  keyword?: string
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

/** 初始数据量很小，先读取后按现有页面规则过滤；数据增长后再下推到 SQL。 */
export async function listUnits(pool: Pool, role: RoleCode, filters: UnitFilters) {
  const { rows } = await pool.query<{ data: Unit }>("SELECT data FROM knowledge_units ORDER BY created_at DESC, id")
  return rows.map(row => row.data).filter(unit => {
    if (!visible(unit, role)) return false
    if (filters.lib === "pub" && unit.lib !== "通用库") return false
    if (filters.lib === "mine" && unit.lib !== roleInfo[role].lib) return false
    if (filters.lib === "other" && (unit.lib === "通用库" || unit.lib === roleInfo[role].lib)) return false
    if (filters.type && filters.type !== "all" && unit.type !== filters.type) return false
    if (filters.level && filters.level !== "all" && unit.lv !== Number(filters.level)) return false
    if (filters.source && filters.source !== "all" && unit.how !== filters.source) return false
    if (filters.keyword && !(unit.title + (locked(unit, role) ? "" : unit.content)).includes(filters.keyword.trim())) return false
    return true
  }).map(unit => view(unit, role))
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
