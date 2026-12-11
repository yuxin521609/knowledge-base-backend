import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { scopedRoleInfo, scopedUser } from "../auth.js"
import { tagSeedRegion } from "./seed-region.js"
import type { ApiResponseData, Candidate, DocumentFilters, DocumentView, Factor, KnowledgeDocument, KnowledgeType, KnowledgeUnit, LibrarySummary, OperationsData, PermissionData, PermissionRole, PermissionUser, QaAnswer, QaResult, RoleCode, SampleFile, TaxonomyActionInput, TodoItem, UnitAction, UnitFilters, UnitView, UploadDocumentInput } from "./types.js"

function knowledgeStatus(unit: KnowledgeUnit) { return unit.lv === 0 ? "草稿" : unit.lv === 1 ? ["c0", "c1"].includes(unit.stage) ? "地市认可" : "省公司认可" : unit.lv === 2 ? "专家认证" : "后验验证" }
function knowledgeSource(unit: KnowledgeUnit) {
  if (/智能问答|领导提问/.test(unit.src)) return "智能问答对"
  if (/成果库|【成果】/.test(unit.src)) return "经验成果同步"
  if (unit.how === "流程沉淀" || /复盘|八步法/.test(unit.src)) return "知识沉淀"
  return unit.how === "人工录入" ? "直接录入" : "本地上传"
}

const seed = JSON.parse(readFileSync(fileURLToPath(new URL("../../seed/full.json", import.meta.url)), "utf8"))
// 规则沿用前端原型；状态由每个请求独立加载，事务结束时统一写回 PostgreSQL。
const requestState = new AsyncLocalStorage<{ state: MockState, actor?: string }>()
/** 前端原型的业务校验错误，由路由统一转换为 HTTP 状态码。 */
export class BusinessError extends Error {}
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

const permissionItems = {
  funcs: ["智能问答", "知识", "文档库", "待办", "运营", "规则库", "分析工具箱", "分类与标签", "权限管理", "全平台查看"],
  libs: ["通用库·上传", "通用库·维护", "通用库·只读", "省知识库·上传", "省知识库·维护", "省知识库·只读"],
  orgs: ["总部", "省公司", "地市公司", "专家组"],
  flows: ["地市录入", "地市确认", "省级审核", "专家认证", "入省级库", "后验验证", "申请共享", "总部审核", "入通用库"]
} as const

const defaultPermissionRoles: PermissionRole[] = [
  { id: "hq_admin", name: "总部超级管理员", type: "内置", fixed: true, desc: "只负责权限管理，不参与业务流转；不可删除、不可停用", funcs: ["智能问答", "知识", "文档库", "待办", "运营", "权限管理"], libs: ["通用库·只读", "省知识库·只读"], orgs: ["总部"], flows: [] },
  { id: "hq_ops", name: "总部知识运营", type: "内置", desc: "维护通用库与统一分类，审核全网共享申请", funcs: ["智能问答", "知识", "文档库", "待办", "运营", "分类与标签", "权限管理"], libs: ["通用库·上传", "通用库·维护", "通用库·只读", "省知识库·只读"], orgs: ["总部"], flows: ["后验验证", "总部审核", "入通用库"] },
  { id: "prov", name: "省公司分析专责", type: "内置", desc: "维护本省库、审核地市提交、处理授权与共享申请", funcs: ["智能问答", "知识", "文档库", "待办", "运营"], libs: ["通用库·只读", "省知识库·上传", "省知识库·维护", "省知识库·只读"], orgs: ["省公司", "地市公司"], flows: ["省级审核", "入省级库", "申请共享"] },
  { id: "city", name: "地市公司分析专责", type: "内置", desc: "上传并确认本市知识，提交省级审核", funcs: ["智能问答", "知识", "文档库", "待办", "运营"], libs: ["通用库·只读", "省知识库·上传", "省知识库·只读"], orgs: ["地市公司"], flows: ["地市录入", "地市确认"] },
  { id: "expert", name: "柔性专家", type: "内置", desc: "认证知识、提修改意见、被 @ 后给出因素区间", funcs: ["智能问答", "待办"], libs: ["通用库·只读", "省知识库·只读"], orgs: ["专家组"], flows: ["专家认证"] }
]

const permissionRoleFor = (role: RoleCode) => role === "hq" ? "hq_ops" : role === "ex" ? "expert" : ["qz", "cf", "city"].includes(role) ? "city" : "prov"

function defaultPermissionData(): PermissionData {
  return { roles: structuredClone(defaultPermissionRoles), users: [], audit: [], revokedUsers: [] }
}

export interface MockState {
  units: KnowledgeUnit[]
  documents: KnowledgeDocument[]
  access: Record<string, { status: "pending" | "granted" | "denied", from: string, lib: string, unitId: string }>
  documentAccess: Record<string, "pending" | "granted" | "denied">
  documentAccessRequestedAt: Record<string, number>
  documentAccessRequestedBy: Record<string, string>
  expertQueue: string[]
  evaluationCount: number
  evaluated: string[]
  feedback: { question: string, helpful: boolean, at: string }[]
  supplements: { id: string, question: string, from: RoleCode, fromName?: string, assignee: RoleCode, assigneeName?: string, note?: string, content?: string }[]
  operationResults: Record<string, string>
  expertMention: { reply?: string, transfer?: string[] }
  extensions: OperationsData["extensions"]
  taxonomy: Record<string, string[]>
  typeTemplates: Record<string, KnowledgeType[]>
  taxonomyVersions: string[]
  typeRequests: { name: string, unit: string, status: string }[]
  permissions: PermissionData
}

export function initialState(): MockState {
  return {
    units: (structuredClone(seed.units) as KnowledgeUnit[]).map(tagSeedRegion),
    documents: (structuredClone(seed.documents) as KnowledgeDocument[]).map(tagSeedRegion),
    access: {},
    documentAccess: {},
    documentAccessRequestedAt: {},
    documentAccessRequestedBy: {},
    expertQueue: ["Q4"],
    evaluationCount: 103,
    evaluated: [],
    feedback: [],
    supplements: [],
    operationResults: {},
    expertMention: {},
    extensions: structuredClone(seed.extensions),
    taxonomy: structuredClone(seed.taxonomy),
    typeTemplates: { "常规报告": ["研判案例", "事实结论"], "专题报告": ["分析方法", "因素机理"], "领导问答": ["问答对"], "常态分析": ["因素机理"] },
    taxonomyVersions: ["v2.4 · 2026-11-08 · 统一分类与抽取模板更新"],
    typeRequests: [],
    permissions: defaultPermissionData(),
  }
}

export function withRequestState<T>(state: MockState, action: () => Promise<T>, actor?: string): Promise<T> {
  return requestState.run({ state, actor }, action)
}

function db(): MockState {
  const state = requestState.getStore()?.state
  if (!state) throw new Error("业务状态未加载")
  return state
}

function actorName(role: RoleCode) {
  return requestState.getStore()?.actor || roleInfo[role].name
}

function save() {
  // 请求事务负责统一持久化，这里保留调用点以对齐前端业务流程。
}

function result<T>(data: T): Promise<ApiResponseData<T>> {
  return Promise.resolve({ code: 0, data, message: "操作成功" })
}

function permissionsState() {
  const state = db()
  state.permissions ||= defaultPermissionData()
  state.permissions.revokedUsers ||= []
  return state.permissions
}

function permissionRoleLabel(role: RoleCode) {
  return permissionRoleFor(role) === "hq_ops" ? "国网总部·知识运营组" : permissionRoleFor(role) === "prov" ? "省公司·分析专责" : permissionRoleFor(role) === "city" ? "地市公司·分析专责" : "柔性专家"
}

function permissionUserForCurrentRole(role: RoleCode): PermissionUser {
  const user = scopedUser()
  return { id: user?.id || `role-${role}`, username: user?.username, name: user?.username || roleInfo[role].name, org: user?.organizationName || permissionRoleLabel(role), role: permissionRoleFor(role), until: "长期", status: "生效" }
}

export function getPermissionsApi(role: RoleCode, knownUsers: PermissionUser[] = []) {
  const permissions = permissionsState()
  const ownRole = permissionRoleFor(role)
  const current = role === "hq" ? knownUsers : [permissionUserForCurrentRole(role)]
  const users = role === "hq" ? [...knownUsers, ...permissions.users] : current
  const uniqueUsers = [...new Map(users.map(user => [user.id, user])).values()].filter(user => !permissions.revokedUsers?.includes(user.id))
  const roles = role === "hq" ? permissions.roles : permissions.roles.filter(item => item.id === ownRole)
  return result({ roles: structuredClone(roles), users: structuredClone(uniqueUsers), audit: role === "hq" ? structuredClone(permissions.audit) : [], revokedUsers: structuredClone(permissions.revokedUsers || []) })
}

export function togglePermissionApi(role: RoleCode, roleId: string, group: keyof typeof permissionItems, label: string, knownUsers: PermissionUser[] = []) {
  if (role !== "hq") throw new BusinessError("仅总部可修改权限配置")
  const permissions = permissionsState()
  const target = permissions.roles.find(item => item.id === roleId)
  if (!target || !(group in permissionItems) || !(permissionItems[group] as readonly string[]).includes(label)) throw new BusinessError("角色或权限项不存在")
  const list = target[group]
  const index = list.indexOf(label)
  if (index >= 0) list.splice(index, 1)
  else list.push(label)
  permissions.audit.unshift({ time: new Date().toISOString().slice(0, 16).replace("T", " "), by: actorName(role), act: index >= 0 ? "取消权限项" : "勾选权限项", change: `${target.name} · ${label}`, reason: "角色模板调整" })
  return getPermissionsApi(role, knownUsers)
}

export function savePermissionUserApi(role: RoleCode, user: PermissionUser & { reason?: string }, knownUsers: PermissionUser[] = []) {
  if (role !== "hq") throw new BusinessError("仅总部可维护人员授权")
  if (!user.name?.trim() || !user.org?.trim() || !user.role || !["hq_ops", "prov", "city", "expert"].includes(user.role)) throw new BusinessError("人员授权参数无效")
  const permissions = permissionsState()
  const id = user.id?.trim() || `permission-${randomUUID()}`
  const row: PermissionUser = { id, username: user.username?.trim(), name: user.name.trim(), org: user.org.trim(), role: user.role, until: user.until?.trim() || "长期", status: "生效" }
  const index = permissions.users.findIndex(item => item.id === id)
  if (index >= 0) permissions.users[index] = row
  else permissions.users.unshift(row)
  permissions.revokedUsers = (permissions.revokedUsers || []).filter(item => item !== id)
  permissions.audit.unshift({ time: new Date().toISOString().slice(0, 16).replace("T", " "), by: actorName(role), act: index >= 0 ? "修改授权" : "分配角色", change: `${row.name} · ${row.role}`, reason: user.reason?.trim() || "—" })
  return getPermissionsApi(role, knownUsers)
}

export function revokePermissionUserApi(role: RoleCode, id: string, knownUsers: PermissionUser[] = []) {
  if (role !== "hq") throw new BusinessError("仅总部可维护人员授权")
  const permissions = permissionsState()
  const user = [...permissions.users, ...knownUsers].find(item => item.id === id)
  if (!user) throw new BusinessError("授权记录不存在")
  permissions.users = permissions.users.filter(item => item.id !== id)
  permissions.revokedUsers = [...new Set([...(permissions.revokedUsers || []), id])]
  permissions.audit.unshift({ time: new Date().toISOString().slice(0, 16).replace("T", " "), by: actorName(role), act: "收回授权", change: `${user.name} · ${user.role}`, reason: "岗位调整" })
  return getPermissionsApi(role, knownUsers)
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

function requireUnit(id: string) {
  const unit = db().units.find(item => item.id === id)
  if (!unit) throw new BusinessError("知识单元不存在")
  return unit
}

function requireDocument(id: string) {
  const doc = db().documents.find(item => item.id === id)
  if (!doc) throw new BusinessError("文档不存在")
  return doc
}

function accessKey(role: RoleCode, id: string) {
  const user = scopedUser()
  return `${user?.role === role && (role === "province" || role === "city") ? user.organizationCode : role}:${id}`
}

function sameProvince(item: { lib: string, provinceCode?: string }, role: RoleCode) {
  const user = scopedUser()
  if (user?.role === role) return !!item.provinceCode && item.provinceCode === user.provinceCode
  return item.lib === roleInfo[role].lib
}

function sameCity(item: { lib: string, city?: string, provinceCode?: string, cityCode?: string }, role: RoleCode) {
  const user = scopedUser()
  if (user?.role === role) return sameProvince(item, role) && !!item.cityCode && item.cityCode === user.cityCode
  return sameProvince(item, role) && !!item.city && item.city === roleInfo[role].city
}

function canManageDocument(doc: KnowledgeDocument, role: RoleCode) {
  if (!sameProvince(doc, role)) return false
  const user = scopedUser()
  if (user?.role === role && user.cityCode) return doc.cityCode === user.cityCode
  return true
}

function visible(unit: KnowledgeUnit, role: RoleCode) {
  // 地市草稿仅本市可见；待省审核内容仅本市和对应省级可见。
  const own = roleInfo[role]
  if (unit.stage === "c0") return sameCity(unit, role) && !!own.city
  if (unit.stage === "c1") return sameCity(unit, role) || (sameProvince(unit, role) && !own.city)
  return true
}

type AccessState = Pick<MockState, "access" | "expertQueue">

// 兼容新流程上线前已完成专家认证、尚未由省公司认可的人工新增知识。
function awaitingProvinceExpertReview(unit: KnowledgeUnit) {
  return unit.expertReviewPending ?? (unit.id.startsWith("N") && unit.stage === "p" && unit.lv === 2 && unit.log.at(-1)?.[2] === "专家认证")
}

function locked(unit: KnowledgeUnit, role: RoleCode, state: AccessState = db()) {
  // 他省知识保留目录可见，获授权前隐藏正文、来源和流转记录。
  const own = roleInfo[role]
  return role !== "hq" && role !== "ex" && unit.lib !== "通用库" && !sameProvince(unit, role)
    && state.access[accessKey(role, unit.id)]?.status !== "granted"
}

function actionsFor(unit: KnowledgeUnit, role: RoleCode, state: AccessState = db()): UnitAction[] {
  // 操作按钮由角色、库别、流转阶段和知识等级共同决定。
  if (locked(unit, role, state)) return state.access[accessKey(role, unit.id)]?.status === "pending" ? [] : ["request-access"]
  const own = roleInfo[role]
  const actions: UnitAction[] = []
  if (own.city && sameCity(unit, role) && unit.stage === "c0") {
    if (unit.returnReason) actions.push("revise-return")
    else if (unit.lv === 0) actions.push("confirm-city", "discard-city")
    else actions.push("submit-province")
  }
  if (!own.city && role !== "hq" && role !== "ex" && sameProvince(unit, role)) {
    if (unit.stage === "c1") actions.push("approve-province", "approve-province-expert", "reject-city")
    if (unit.stage === "p" && unit.lv === 0) actions.push("recognize", "reject-draft")
    if (unit.stage === "p" && unit.lv === 1 && unit.returnReason) actions.push("revise-return")
    else if (unit.stage === "p" && unit.lv === 1 && !state.expertQueue.includes(unit.id)) actions.push("request-expert")
    if (unit.stage === "p" && unit.lv === 2) {
      if (awaitingProvinceExpertReview(unit)) actions.push("accept-expert", "return-expert")
      else actions.push("verify")
    }
    if (unit.stage === "p" && unit.lv === 3 && unit.type !== "事实结论") actions.push("request-share")
  }
  if (role === "ex" && state.expertQueue.includes(unit.id)) actions.push("certify", "reject-expert")
  if (role === "hq" && unit.stage === "s") actions.push("publish", "trial", "reject-share")
  if (unit.lv >= 1 && unit.stage !== "c0") actions.push("cite")
  return actions
}

function canAmend(unit: KnowledgeUnit, role: RoleCode, state: AccessState = db()) {
  const own = roleInfo[role]
  return role !== "ex" && role !== "hq" && !locked(unit, role, state) && own.lib === unit.lib
    && (!own.city || unit.city === own.city) && ["c0", "p", "g"].includes(unit.stage)
    && unit.lv >= 1 && !unit.returnReason && !unit.expertReviewPending && !state.expertQueue.includes(unit.id)
}

function flowStatus(unit: KnowledgeUnit) {
  const inProvince = ["p", "s", "g"].includes(unit.stage)
  const headquartersOrigin = unit.lib === "通用库" && !unit.origin
  const steps: [string, boolean][] = unit.city
    ? [["地市录入", true], ["地市确认", unit.lv >= 1 || unit.stage !== "c0"], ["省级审核", inProvince], ["入省级库", inProvince]]
    : headquartersOrigin ? [["总部录入", true], ["总部认可", unit.lv >= 1]]
      : [["省级录入", true], ["省级认可", unit.lv >= 1]]
  steps.push(["专家认证", unit.lv >= 2])
  if (!headquartersOrigin) steps.push(["省级认可专家认证", unit.lv >= 2 && !awaitingProvinceExpertReview(unit)])
  steps.push(["后验验证", unit.lv >= 3])
  if (!headquartersOrigin && unit.type !== "事实结论")
    steps.push(["申请共享", unit.stage === "s" || unit.stage === "g"], ["总部审核", unit.stage === "g"], ["入通用库", unit.stage === "g"])
  const current = steps.find(([_, done]) => !done)
  const last = steps.at(-1)!
  return unit.trial && (!current || current === last) ? `${last[0]}（试用）` : (current || last)[0]
}

/** 列表和详情共用同一套角色视图，避免分页查询遗漏授权或操作按钮。 */
export function viewUnit(unit: KnowledgeUnit, role: RoleCode, state: AccessState = db()): UnitView {
  // 向页面返回角色视图，集中处理内容脱敏和可执行动作。
  const isLocked = locked(unit, role, state)
  const accessStatus = state.access[accessKey(role, unit.id)]?.status
  return {
    ...structuredClone(unit),
    flowStatus: flowStatus(unit),
    expertReviewPending: awaitingProvinceExpertReview(unit),
    content: isLocked ? "" : unit.content,
    src: isLocked ? "" : unit.src,
    scope: isLocked ? "" : unit.scope,
    by: isLocked ? "" : unit.by,
    hit: isLocked ? "" : unit.hit,
    use: isLocked ? "" : unit.use,
    rule: isLocked ? undefined : unit.rule,
    returnReason: isLocked ? undefined : unit.returnReason,
    shareScope: isLocked ? undefined : unit.shareScope,
    versions: isLocked ? undefined : structuredClone(unit.versions),
    log: isLocked ? [] : structuredClone(unit.log),
    locked: isLocked,
    accessStatus: accessStatus || "none",
    actions: actionsFor(unit, role, state)
    , canAmend: canAmend(unit, role, state)
  }
}

export function getOverviewApi(role: RoleCode, provinceNames: string[] = []) {
  const own = roleInfo[role]
  const names = new Set(["通用库", ...provinceNames, ...db().units.map(item => item.lib), ...db().documents.map(item => item.lib)])
  names.delete("")
  const libraries: LibrarySummary[] = [...names].map(name => {
    const mine = name === own.lib
    const units = db().units.filter(item => item.lib === name && visible(item, role))
    const permission = role === "hq" ? mine ? "维护" : "运营查看"
      : role === "ex" ? "认证范围内可见" : name === "通用库" ? "只读调用"
      : mine ? own.city ? "本市上传 · 全省可读" : "维护" : "目录可见 · 内容需授权"
    return { name, description: name === "通用库" ? "总部建设 · 全网共用" : "省级库", mine, permission,
      documents: db().documents.filter(item => item.lib === name).length, units: units.length, verified: units.filter(item => item.lv === 3).length }
  })
  return result({
    libraries,
    unitCount: db().units.length,
    documentCount: db().documents.length,
    todoCount: makeTodos(role).filter(item => item.actions.length).length,
    scope: own.city || own.lib || "专家认证"
  })
}

export function getQuestionsApi() {
  return result(seed.questions)
}

export function getSampleFilesApi() {
  return result(seed.sampleFiles as SampleFile[])
}

export function getTaxonomyApi() {
  return result(structuredClone(db().taxonomy))
}

export function getDocumentTypeTemplatesApi() {
  return result(structuredClone(db().typeTemplates))
}

export function manageTaxonomyApi(input: TaxonomyActionInput) {
  // 统一体系由总部维护；省市可申请类型和维护本省扩展标签。
  const own = roleInfo[input.role]
  const data = db()
  const name = input.name.trim()
  if (!["add-unified", "rename-unified", "merge-unified", "add-extension", "request-type", "approve-type", "reject-type", "request-unified", "confirm-extension", "include-unified", "keep-provincial"].includes(input.action)) throw new BusinessError("操作无效")
  if (!name) throw new BusinessError("请填写名称")
  const unified = data.taxonomy[input.group || ""]
  if (["add-unified", "rename-unified", "merge-unified", "include-unified", "keep-provincial", "approve-type", "reject-type"].includes(input.action) && input.role !== "hq") throw new BusinessError("仅总部可维护统一体系")
  if (["add-unified", "rename-unified", "merge-unified"].includes(input.action) && !unified) throw new BusinessError("请选择统一分类")
  if (input.action === "add-unified") {
    if (unified.includes(name)) throw new BusinessError("该分类已存在")
    if (input.group === "文档类型" && !input.templates?.length) throw new BusinessError("请选择抽取模板")
    unified.push(name)
    if (input.group === "文档类型") data.typeTemplates[name] = input.templates!.slice()
  } else if (input.action === "rename-unified" || input.action === "merge-unified") {
    const target = input.target?.trim() || ""
    if (!unified.includes(name) || !target || target === name) throw new BusinessError("请选择有效目标")
    if (input.action === "merge-unified" && !unified.includes(target)) throw new BusinessError("请选择已有分类")
    if (input.action === "rename-unified" && unified.includes(target)) throw new BusinessError("新名称已存在")
    data.taxonomy[input.group || ""] = unified.map(item => item === name ? target : item).filter((item, index, all) => all.indexOf(item) === index)
    if (input.group === "文档类型" && data.typeTemplates[name]) {
      data.typeTemplates[target] ||= data.typeTemplates[name]
      delete data.typeTemplates[name]
    }
  } else if (input.action === "add-extension") {
    if (input.role === "hq" || input.role === "ex" || !own.lib) throw new BusinessError("仅省市用户可添加扩展标签")
    if (![...data.taxonomy["场景"], ...data.taxonomy["九大类因素"]].includes(input.group || "")) throw new BusinessError("请选择有效的场景或因素分类")
    if (data.extensions.some(item => item.t === name && item.prov === own.lib)) throw new BusinessError("该标签已存在")
    data.extensions.push({ t: name, parent: input.group || "气象气候", unit: own.city || own.lib, prov: own.lib, n: 0, st: own.city ? "待省确认" : "本省可用" })
  } else if (input.action === "request-type") {
    if (input.role === "hq" || input.role === "ex" || own.city) throw new BusinessError("仅省级可申请")
    if (data.typeRequests.some(item => item.name === name && !item.status)) throw new BusinessError("该类型已申请")
    data.typeRequests.push({ name, unit: own.lib, status: "" })
  } else if (input.action === "approve-type" || input.action === "reject-type") {
    const request = data.typeRequests.find(item => item.name === name && !item.status)
    if (!request) throw new BusinessError("申请不存在")
    request.status = input.action === "approve-type" ? "已上线" : "已归入现有类型"
    if (input.action === "approve-type" && !data.taxonomy["文档类型"].includes(name)) {
      data.taxonomy["文档类型"].push(name)
      data.typeTemplates[name] = input.templates?.length ? input.templates.slice() : ["研判案例", "事实结论"]
    }
  } else {
    if (["request-unified", "confirm-extension"].includes(input.action) && (input.role === "hq" || input.role === "ex" || own.city || !own.lib)) throw new BusinessError("仅省级用户可处理本省标签")
    const province = input.role === "hq" ? input.province?.trim() : own.lib
    if (input.role !== "hq" && input.province?.trim() && input.province.trim() !== own.lib) throw new BusinessError("无权处理其他省份标签")
    const matches = data.extensions.filter(item => item.t === name && (!province || item.prov === province))
    if (!matches.length) throw new BusinessError("本省标签不存在或无权处理")
    if (matches.length > 1) throw new BusinessError("同名标签存在于多个省份，请指定省份")
    const extension = matches[0]
    if (input.action === "request-unified" && (own.city || extension.prov !== own.lib || extension.st !== "本省可用")) throw new BusinessError("仅本省可用标签可申请")
    if (input.action === "confirm-extension" && (own.city || extension.prov !== own.lib || extension.st !== "待省确认")) throw new BusinessError("仅省级可确认")
    if (input.action === "include-unified" && extension.st !== "申请纳入统一" && !(extension.st === "本省可用" && extension.n >= 20)) throw new BusinessError("标签未达到纳入条件")
    if (input.action === "keep-provincial" && extension.st !== "申请纳入统一") throw new BusinessError("申请状态已变化")
    extension.st = ({ "request-unified": "申请纳入统一", "confirm-extension": "本省可用", "include-unified": "已纳入统一", "keep-provincial": "本省可用" } as Record<string, string>)[input.action]
    if (input.action === "include-unified" && !data.taxonomy["场景"].includes(name)) data.taxonomy["场景"].push(name)
  }
  if (["add-unified", "rename-unified", "merge-unified", "include-unified", "approve-type"].includes(input.action)) data.taxonomyVersions.unshift(`v2.${data.taxonomyVersions.length + 4} · ${today()} · ${input.group || "场景"} ${name} ${input.action === "rename-unified" ? `改名为 ${input.target}` : input.action === "merge-unified" ? `合并到 ${input.target}` : "更新"}`)
  save()
  return result(structuredClone(data.taxonomy))
}

export function getKnowledgeUnitsApi(filters: UnitFilters) {
  // 先按可见性与筛选条件取列表，再转换为当前角色可见的内容。
  const units = db().units.filter(unit => {
    if (!visible(unit, filters.role)) return false
    if (filters.lib === "pub" && unit.lib !== "通用库") return false
    if (filters.lib === "mine" && !sameProvince(unit, filters.role)) return false
    if (filters.lib === "other" && (unit.lib === "通用库" || sameProvince(unit, filters.role))) return false
    if (filters.type && filters.type !== "all" && unit.type !== filters.type) return false
    if (filters.level && filters.level !== "all" && unit.lv !== Number(filters.level)) return false
    if (filters.source && filters.source !== "all" && unit.how !== filters.source) return false
    if (filters.knowledgeStatus && filters.knowledgeStatus !== "all" && knowledgeStatus(unit) !== filters.knowledgeStatus) return false
    if (filters.knowledgeSource && filters.knowledgeSource !== "all" && knowledgeSource(unit) !== filters.knowledgeSource) return false
    if (filters.knowledgeStatus && filters.knowledgeStatus !== "all" && knowledgeStatus(unit) !== filters.knowledgeStatus) return false
    if (filters.knowledgeSource && filters.knowledgeSource !== "all" && knowledgeSource(unit) !== filters.knowledgeSource) return false
    if (filters.keyword && !(unit.title + (locked(unit, filters.role) ? "" : unit.content)).includes(filters.keyword.trim())) return false
    return true
  }).map(unit => viewUnit(unit, filters.role))
  return result(units)
}

export function getKnowledgeUnitApi(id: string, role: RoleCode) {
  const unit = requireUnit(id)
  if (!visible(unit, role)) throw new BusinessError("无权查看该知识单元")
  return result(viewUnit(unit, role))
}

export function createKnowledgeUnitApi(input: { role: RoleCode, type: KnowledgeType, title: string, content: string, src: string, scope: string, attachmentName?: string }) {
  if (input.role === "ex") throw new BusinessError("专家贡献需总部授权")
  if (!input.title.trim() || !input.content.trim()) throw new BusinessError("请填写标题和内容")
  const own = roleInfo[input.role]
  const unit: KnowledgeUnit = {
    id: `N${randomUUID()}`,
    type: input.type,
    title: input.title.trim(),
    content: input.content.trim() + (input.attachmentName ? `\n补充材料：${input.attachmentName}` : ""),
    src: input.src.trim() || "人工录入",
    scope: `${own.city || (own.lib === "通用库" ? "全网" : own.lib)}${input.scope.trim() ? ` · ${input.scope.trim()}` : ""}`,
    until: "2028-12",
    by: actorName(input.role),
    lib: own.lib || "通用库",
    city: own.city,
    provinceCode: scopedUser()?.provinceCode,
    cityCode: scopedUser()?.cityCode,
    lv: 1,
    stage: own.city ? "c0" : own.lib === "通用库" ? "g" : "p",
    cites: 0,
    hit: "—",
    how: "人工录入",
    use: ({ "事实结论": "智能问答 · 八步法 6 报告", "分析方法": "八步法 2 模型调度 · 动态图研判", "问答对": "智能问答 · 评测集", "研判案例": "八步法 5 会商相似案例" } as Partial<Record<KnowledgeType, string>>)[input.type],
    log: [[today(), actorName(input.role), "人工录入", ""], [today(), own.city ? `${own.city}市公司` : own.lib === "通用库" ? "总部 知识运营组" : `${own.lib}省公司`, own.city ? "地市确认" : "本单位认可", ""]]
  }
  db().units.unshift(unit)
  save()
  return result(viewUnit(unit, input.role))
}

export function runKnowledgeActionApi(input: { id: string, role: RoleCode, action: UnitAction | "amend", reason?: string, shareScope?: string, experts?: string[] }) {
  // 统一处理知识流转、等级变化、授权申请和审计日志。
  const unit = requireUnit(input.id)
  if (input.action === "amend") {
    if (!canAmend(unit, input.role) || !input.reason?.trim()) throw new BusinessError("当前角色或状态不允许修改")
    unit.versions ||= []
    unit.versions.push({ version: unit.version || 1, content: unit.content, at: today() })
    unit.version = (unit.version || 1) + 1
    unit.content = input.reason.trim(); unit.lv = 1; unit.stage = roleInfo[input.role].city ? "c0" : "p"
    unit.returnReason = ""; unit.expertReviewPending = false; unit.shareScope = ""; unit.hit = "—"
    // 省级库知识修改后自动重新提请专家认证，直接进入专家审核待办；地市知识回到地市确认。
    if (!unit.city && !db().expertQueue.includes(unit.id)) db().expertQueue.push(unit.id)
    unit.log.push([today(), actorName(input.role), "修改后重新审核", unit.city ? "回到地市确认" : "重新提请专家认证"])
    save(); return result(viewUnit(unit, input.role))
  }
  if (!visible(unit, input.role) || !actionsFor(unit, input.role).includes(input.action)) throw new BusinessError("当前角色或状态不允许此操作")
  const own = roleInfo[input.role]
  if (["reject-city", "reject-share", "certify", "reject-expert", "return-expert", "verify"].includes(input.action) && !input.reason?.trim()) throw new BusinessError("请填写处理意见或验证结果")
  const label: Record<UnitAction, string> = {
    "confirm-city": "地市确认", "revise-return": "修改后重新确认", "discard-city": "丢弃", "submit-province": "提交省级", "approve-province": "省级审核通过", "approve-province-expert": "省级审核通过并提请专家认证", "reject-city": "退回地市",
    "recognize": "省级认可", "reject-draft": "退回修改", "request-expert": "提请专家认证", "certify": "专家认证", "reject-expert": "提修改意见", "accept-expert": "省级认可专家认证", "return-expert": "退回专家修改", "verify": "后验验证",
    "request-share": "申请全网共享", "publish": "发布通用库", "trial": "通用库试用", "reject-share": "退回省级库", "cite": "引用", "request-access": "申请查看"
  }
  switch (input.action) {
    case "confirm-city": unit.lv = 1; unit.returnReason = ""; break
    case "revise-return":
      if (!input.reason?.trim()) throw new BusinessError("修改内容不能为空")
      unit.content = input.reason.trim(); unit.lv = 1; unit.returnReason = ""; break
    case "discard-city": db().units = db().units.filter(item => item.id !== unit.id); break
    case "submit-province": unit.stage = "c1"; break
    case "approve-province": unit.stage = "p"; unit.lv = Math.max(unit.lv, 1) as KnowledgeUnit["lv"]; break
    case "approve-province-expert": unit.stage = "p"; unit.lv = Math.max(unit.lv, 1) as KnowledgeUnit["lv"]; db().expertQueue.push(unit.id); break
    case "reject-city": unit.stage = "c0"; unit.returnReason = input.reason?.trim(); break
    case "recognize": unit.lv = 1; break
    case "reject-draft": db().units = db().units.filter(item => item.id !== unit.id); break
    case "request-expert": db().expertQueue.push(unit.id); break
    case "certify": unit.lv = 2; unit.expertReviewPending = unit.stage === "p"; db().expertQueue = db().expertQueue.filter(id => id !== unit.id); break
    case "reject-expert":
      db().expertQueue = db().expertQueue.filter(id => id !== unit.id)
      unit.returnReason = input.reason!.trim()
      if (unit.city) unit.stage = "c0"
      break
    case "accept-expert": unit.expertReviewPending = false; break
    case "return-expert": unit.lv = 1; unit.expertReviewPending = false; db().expertQueue.push(unit.id); break
    case "verify": unit.lv = 3; unit.hit = input.reason!.trim(); break
    case "request-share":
      if (!input.shareScope) throw new BusinessError("请选择共享范围")
      unit.stage = "s"; unit.shareScope = input.shareScope; break
    case "publish":
    case "trial": {
      const origin = unit.lib
      unit.origin = origin
      unit.lib = "通用库"
      unit.provinceCode = "HQ"
      unit.stage = "g"
      unit.trial = input.action === "trial"
      unit.scope = input.action === "trial" ? `试用：吉林、黑龙江（源自${origin}）` : `${input.shareScope || unit.shareScope || "全网"}（源自${origin}）`
      break
    }
    case "reject-share": unit.stage = "p"; break
    case "cite": unit.cites += 1; break
    case "request-access":
      db().access[accessKey(input.role, unit.id)] = { status: "pending", from: own.lib, lib: unit.lib, unitId: unit.id }
      break
  }
  if (input.action !== "discard-city" && input.action !== "reject-draft") unit.log.push([today(), actorName(input.role), label[input.action], input.experts?.length ? `发送给 ${input.experts.join("、")} 专家认证` : input.reason || input.shareScope || ""])
  save()
  return result(viewUnit(unit, input.role))
}

export function getDocumentsApi(filters: DocumentFilters) {
  const docs: DocumentView[] = db().documents.filter(doc => {
    if (filters.lib === "pub" && doc.lib !== "通用库") return false
    if (filters.lib === "mine" && !sameProvince(doc, filters.role)) return false
    if (filters.lib === "other" && (doc.lib === "通用库" || sameProvince(doc, filters.role))) return false
    return (!filters.type || filters.type === "all" || doc.type === filters.type)
      && (!filters.source || filters.source === "all" || doc.source === filters.source)
      && (!filters.keyword || [doc.name, doc.type, doc.lib, doc.scene, doc.by, doc.status, doc.source, doc.uploadedAt || ""].join(" ").toLowerCase().includes(filters.keyword.trim().toLowerCase()))
  }).map(doc => viewDocument(doc, filters.role))
  return result(docs)
}

export function getDocumentStatisticsApi(role: RoleCode) {
  const docs = db().documents.filter(doc => !viewDocument(doc, role).locked)
  const units = db().units.filter(unit => visible(unit, role))
  const byType = [...new Set(units.map(unit => unit.type))].map(type => ({ type, count: units.filter(unit => unit.type === type).length }))
  return result({ documents: docs.filter(doc => doc.source === "经验成果库").length, extracted: units.length, citations: units.reduce((sum, unit) => sum + unit.cites, 0), byType })
}

/** 文档列表的角色视图供业务快照和数据库分页复用。 */
export function viewDocument(doc: KnowledgeDocument, role: RoleCode, documentAccess: MockState["documentAccess"] = db().documentAccess): DocumentView {
  const own = roleInfo[role]
  const accessStatus = documentAccess[accessKey(role, doc.id)] || "none"
  const isLocked = role !== "hq" && role !== "ex" && doc.lib !== "通用库" && !sameProvince(doc, role) && accessStatus !== "granted"
  const templates = seed.candidateTemplates as Record<string, Omit<Candidate, "id" | "status">[]>
  const preview = doc.status === "已抽取" && !doc.candidates.length ? (templates[doc.type] || []).slice(0, 3).map((item, index) => ({ ...item, id: `${doc.id}-preview-${index}`, status: "confirmed" as const })) : doc.candidates
  return { ...structuredClone(doc), candidates: isLocked ? [] : structuredClone(preview), locked: isLocked, canExtract: canManageDocument(doc, role), accessStatus }
}

export function getDocumentApi(id: string, role: RoleCode) {
  const doc = requireDocument(id)
  const own = roleInfo[role]
  const granted = db().documentAccess[accessKey(role, id)] === "granted"
  if (role !== "hq" && role !== "ex" && doc.lib !== "通用库" && !sameProvince(doc, role) && !granted) throw new BusinessError("无权查看该文档")
  return result(structuredClone(doc))
}

export function requestDocumentAccessApi(id: string, role: RoleCode) {
  const doc = requireDocument(id)
  if (role === "hq" || role === "ex" || sameProvince(doc, role) || doc.lib === "通用库") throw new BusinessError("该文档无需授权")
  const key = accessKey(role, id)
  if (db().documentAccess[key] === "granted") return result("该文档已授权")
  if (db().documentAccess[key] === "pending") return result("授权申请已提交")
  db().documentAccess[key] = "pending"
  db().documentAccessRequestedAt[key] = Date.now()
  db().documentAccessRequestedBy[key] = actorName(role)
  save()
  return result("已申请授权")
}

export function decideDocumentAccessApi(input: { id: string, role: RoleCode, requester: string, granted: boolean, reason?: string }) {
  const doc = requireDocument(input.id)
  const own = roleInfo[input.role]
  const key = `${input.requester}:${input.id}`
  if (own.city || !sameProvince(doc, input.role) || db().documentAccess[key] !== "pending") throw new BusinessError("无权处理该文档授权申请")
  if (!input.granted && !input.reason?.trim()) throw new BusinessError("拒绝时请填写原因")
  db().documentAccess[key] = input.granted ? "granted" : "denied"
  save()
  return result(db().documentAccess[key])
}

export function uploadDocumentApi(input: UploadDocumentInput) {
  const own = roleInfo[input.role]
  if (input.role === "ex") throw new BusinessError("专家贡献需总部授权")
  if (!input.name.trim() || !input.type || !input.tags.length) throw new BusinessError("请选择文件、类型和标签")
  const doc: KnowledgeDocument = {
    id: `D${randomUUID()}`, name: input.name.trim(), size: input.size || "—", type: input.type,
    lib: own.lib, provinceCode: scopedUser()?.provinceCode, cityCode: scopedUser()?.cityCode, scene: input.scene || input.tags[0], by: actorName(input.role), uploadedAt: today(),
    extractedCount: 0, status: "待抽取", source: "本库上传", tags: input.tags, candidates: []
  }
  db().documents.unshift(doc)
  save()
  return result(doc)
}

export function syncPublishedDocumentsApi(role: RoleCode) {
  if (role === "ex") throw new BusinessError("当前角色不能同步成果")
  const lib = roleInfo[role].lib
  const code = scopedUser()?.provinceCode || (lib === "福建" ? "FJ" : lib === "蒙东" ? "MD" : "HQ")
  // 同步记录按库判断；其他库已经同步，不影响当前库首次同步。
  if (db().documents.some(doc => doc.id === `CG-${code}-0`)) return result(0)
  const prefix = lib === "通用库" ? "全网" : lib
  const entries = [
    [`【成果】2026 年三季度${prefix}用电形势分析（优秀成果）.pdf`, "常规报告", "月度运行分析", "3.0 MB", "044"],
    [`【成果】${prefix}迎峰度夏负荷预测工作经验.docx`, "专题报告", "迎峰度夏", "1.6 MB", "051"],
    ["【成果】高载能企业用电监测方法.pdf", "专题报告", "高载能", "2.2 MB", "058"]
  ]
  entries.forEach(([name, type, scene, size, number], index) => db().documents.unshift({
    id: `CG-${code}-${index}`, name, type, lib, provinceCode: code, cityCode: scopedUser()?.cityCode, scene, size,
    by: `成果库同步 · CG-${code}-2026-${number}`, uploadedAt: "2026-11-28", extractedCount: 0,
    status: "待抽取", source: "经验成果库", tags: [scene], candidates: []
  }))
  save()
  return result(entries.length)
}

export function getExtractableDocumentApi(id: string, role: RoleCode) {
  const doc = requireDocument(id)
  if (!canManageDocument(doc, role)) throw new BusinessError("无权抽取该文档")
  return result(structuredClone(doc))
}

export function startExtractionApi(id: string, role: RoleCode, selectedTypes?: KnowledgeType[], aiCandidates?: Omit<Candidate, "id" | "status">[]) {
  // 按文档类型或用户勾选的知识类型生成待校核候选项。
  const doc = requireDocument(id)
  if (!canManageDocument(doc, role)) throw new BusinessError("无权抽取该文档")
  let candidates = aiCandidates
  if (!candidates) {
    const templates = seed.candidateTemplates as Record<string, Omit<Candidate, "id" | "status">[]>
    const defaults = templates[doc.type]
    const configuredTypes = selectedTypes?.length ? selectedTypes : db().typeTemplates[doc.type]
    candidates = selectedTypes?.length || !defaults
      ? Object.values(templates).flat().filter((item, index, all) => configuredTypes?.includes(item.type) && all.findIndex(candidate => candidate.type === item.type && candidate.title === item.title) === index)
      : defaults
  }
  if (!candidates.length) throw new BusinessError("所选模板没有可抽取的知识类型")
  doc.candidates = candidates.map((item, index) => ({ ...item, id: `${doc.id}-C${index + 1}`, status: "pending" }))
  doc.extractionMode = aiCandidates ? "ai" : "template"
  doc.status = "待逐条校核"
  save()
  return result(structuredClone(doc))
}

export function reviewCandidateApi(input: { documentId: string, candidateId: string, role: RoleCode, action: "confirm" | "discard" | "undo", content?: string, reason?: string }) {
  // 校核只修改候选状态；正式知识单元在完成抽取时统一创建。
  const doc = requireDocument(input.documentId)
  if (!canManageDocument(doc, input.role)) throw new BusinessError("无权校核该文档")
  if (doc.status !== "待逐条校核") throw new BusinessError("文档当前不在校核阶段")
  if (!["confirm", "discard", "undo"].includes(input.action)) throw new BusinessError("操作无效")
  const candidate = doc.candidates.find(item => item.id === input.candidateId)
  if (!candidate || (input.action === "undo" ? candidate.status === "pending" : candidate.status !== "pending")) throw new BusinessError("候选知识当前状态不可处理")
  if (input.action === "undo") {
    candidate.status = "pending"
    candidate.discardReason = undefined
    save()
    return result(structuredClone(doc))
  }
  if (input.action === "discard" && !input.reason?.trim()) throw new BusinessError("丢弃候选知识时请填写原因")
  if (input.action === "confirm" && !(input.content ?? candidate.content).trim()) throw new BusinessError("候选知识正文不能为空")
  if (input.action === "confirm" && input.content !== undefined) candidate.content = input.content
  candidate.status = input.action === "confirm" ? "confirmed" : "discarded"
  if (input.action === "discard") candidate.discardReason = input.reason!.trim()
  save()
  return result(structuredClone(doc))
}

export function completeExtractionApi(id: string, role: RoleCode) {
  // 仅将已确认的候选项入库，并更新文档抽取数量与状态。
  const doc = requireDocument(id)
  if (!canManageDocument(doc, role)) throw new BusinessError("无权完成该文档入库")
  if (doc.status !== "待逐条校核") throw new BusinessError("文档当前不在校核阶段")
  const confirmed = doc.candidates.filter(item => item.status === "confirmed")
  if (!confirmed.length) throw new BusinessError("请至少确认一条候选知识")
  const own = roleInfo[role]
  confirmed.forEach((candidate, index) => {
    const unit: KnowledgeUnit = {
      id: `N${randomUUID()}-${index}`, type: candidate.type, title: candidate.title, content: candidate.content,
      src: `${doc.name} · ${candidate.src}`, scope: `${own.city || own.lib} · ${doc.tags.join("、")}`,
      until: "2028-12", by: actorName(role), lib: doc.lib, city: own.city,
      provinceCode: doc.provinceCode, cityCode: scopedUser()?.cityCode,
      lv: 1, stage: own.city ? "c0" : doc.lib === "通用库" ? "g" : "p",
      cites: 0, hit: "—", how: "文档抽取", use: "待调用",
      log: [[today(), actorName(role), "抽取确认", `来自${doc.name}，置信度 ${candidate.conf}`]]
    }
    db().units.unshift(unit)
  })
  doc.extractedCount += confirmed.length
  doc.status = "已抽取"
  save()
  return result(confirmed.length)
}

export function askQuestionApi(question: string, role: RoleCode) {
  // 根据原型样例关键词返回相似问答、生成回答或无匹配结果。
  const text = question.trim()
  if (!text) throw new BusinessError("请输入问题")
  const key = /关税/.test(text) ? "a2"
    : /农排|灌溉/.test(text) ? "a4"
    : /空调|度夏/.test(text) ? "a3"
    : /高载能|限产/.test(text) ? "a5"
    : /机井|提水|井灌/.test(text) ? "a6"
    : /鞋服|复工|减产/.test(text) ? "a7"
    : /回落|增速|为什么/.test(text) ? "a1" : ""
  const query = text.toLowerCase()
  const matches = db().units
    .filter(unit => visible(unit, role) && (unit.title.toLowerCase().includes(query) || (!locked(unit, role) && unit.content.toLowerCase().includes(query))))
    .sort((a, b) => Number(b.title.toLowerCase() === query) - Number(a.title.toLowerCase() === query) || Number(locked(a, role)) - Number(locked(b, role)))
    .slice(0, 5)
    .map(unit => viewUnit(unit, role))
  if (matches.length && !seed.questions.includes(text)) return result<QaResult>({ kind: "similar", question: text, matchedUnit: matches[0], matchedUnits: matches, references: [] })
  if (!key) return result<QaResult>({ kind: "none", question: text, references: [] })
  const answer = (seed.answers as unknown as Record<string, QaAnswer>)[key]
  const matchedId = ({ a2: "Q1", a3: "Q2", a4: "Q3", a5: "Q4", a6: "M3", a7: "Z1" } as Record<string, string>)[key]
  if (key === "a4" && !db().units.some(item => item.id === "Q3SIM76")) {
    db().units.push({ ...structuredClone(requireUnit("Q3")), id: "Q3SIM76", title: "赤峰农排用电提前开机是什么原因？", content: "标准回答：赤峰 4 月降水偏少、墒情低于 55% 的天数比常年多约 5 天，机井提前开机；赤峰复盘显示干旱年份灌溉持续约 9 天，高于规则默认 7 天。\n所用：农排开机规则、墒情站数据、赤峰 5 月复盘", cites: 1 })
    save()
  }
  return result<QaResult>({
    kind: matchedId ? "similar" : "generated", question: text, answer,
    matchedUnit: matchedId ? viewUnit(requireUnit(matchedId), role) : undefined,
    matchedUnits: matchedId ? [viewUnit(requireUnit(matchedId), role), ...(key === "a4" ? [viewUnit(requireUnit("Q3SIM76"), role)] : [])] : undefined,
    references: answer.refs.map(id => viewUnit(requireUnit(id), role))
  })
}

export function runQaActionApi(input: { role: RoleCode, question: string, action: "adopt" | "revise" | "confirm" | "good" | "bad" | "evaluate" | "delegate", unitId?: string, content?: string, referenceIds?: string[], assignee?: RoleCode, assignees?: RoleCode[], assigneeNames?: string[], recipients?: { name: string, role: RoleCode }[] }) {
  // 问答动作会更新知识版本、调用量、评测集或生成补充待办。
  const own = roleInfo[input.role]
  if (!["adopt", "revise", "confirm", "good", "bad", "evaluate", "delegate"].includes(input.action)) throw new BusinessError("操作无效")
  if (input.action === "adopt" || input.action === "revise") {
    const unit = requireUnit(input.unitId || "")
    if (unit.type !== "问答对" || !visible(unit, input.role) || locked(unit, input.role)) throw new BusinessError("不能采用该问答")
    if (input.action === "revise") {
      if (!input.content?.trim()) throw new BusinessError("请填写修改后的回答")
      unit.versions ||= []
      unit.versions.push({ version: unit.version || 1, content: unit.content, at: today() })
      unit.version = (unit.version || 1) + 1
      unit.content = input.content.trim()
    }
    unit.cites += 1
    unit.log.push([today(), actorName(input.role), input.action === "adopt" ? "采用问答" : "修订并采用", `问题：${input.question}`])
  } else if (input.action === "confirm") {
    if (input.role === "ex") throw new BusinessError("专家贡献需总部授权")
    if (!input.content?.trim()) throw new BusinessError("请填写确认后的回答")
    const unit: KnowledgeUnit = {
      id: `N${randomUUID()}`, type: "问答对", title: input.question, content: input.content.trim(),
      src: `智能问答 · ${actorName(input.role)}`, scope: own.city || own.lib || "全网", until: "2028-12",
      by: actorName(input.role), lib: own.lib || "通用库", city: own.city, provinceCode: scopedUser()?.provinceCode, cityCode: scopedUser()?.cityCode, lv: 1,
      stage: own.city ? "c0" : own.lib === "通用库" ? "g" : "p", cites: 0, hit: "—",
      how: "流程沉淀", use: "智能问答 · 评测集", log: [[today(), actorName(input.role), "问答确认入库", ""]]
    }
    db().units.unshift(unit)
    db().evaluationCount += 1
  } else if (input.action === "good" || input.action === "bad") {
    const refs = input.action === "good" ? [...new Set(input.referenceIds || (input.unitId ? [input.unitId] : []))].map(requireUnit) : []
    if (refs.some(unit => !visible(unit, input.role) || locked(unit, input.role))) throw new BusinessError("无权引用该知识")
    db().feedback.push({ question: input.question, helpful: input.action === "good", at: today() })
    refs.forEach(unit => { unit.cites += 1 })
  } else if (input.action === "evaluate") {
    if (!db().evaluated.includes(input.question)) {
      db().evaluated.push(input.question)
      db().evaluationCount += 1
    }
  } else if (input.action === "delegate") {
    const targets = input.recipients?.length ? input.recipients : (input.assignees?.length ? input.assignees : input.assignee ? [input.assignee] : []).map(role => ({ name: role === "ex" ? input.assigneeNames?.join("、") || "王教授" : roleInfo[role].name, role }))
    if (!targets.length) throw new BusinessError("请选择补充人")
    targets.forEach((recipient, index) => db().supplements.push({ id: `SUP-${randomUUID()}-${index}`, question: input.question, from: input.role, fromName: actorName(input.role), assignee: recipient.role, assigneeName: recipient.name, note: input.content?.trim() }))
  }
  save()
  return result({ evaluationCount: db().evaluationCount })
}

function makeTodos(role: RoleCode): TodoItem[] {
  // 将各业务域中的待处理事项整理为当前身份可见的待办列表。
  const own = roleInfo[role]
  const unitTasks: TodoItem[] = db().units.filter(unit => visible(unit, role)).flatMap(unit => {
    const pendingExpertReview = awaitingProvinceExpertReview(unit)
    const actions = actionsFor(unit, role).filter(action => !["cite", "request-share", "request-access", "verify", "request-expert"].includes(action))
    return actions.length ? [{
      id: `unit-${unit.id}`, title: unit.title, category: unit.stage === "s" ? "共享申请" : pendingExpertReview ? "专家认证复核" : unit.returnReason ? "退回修改" : "知识审核",
      sourceId: unit.id, actions, status: pendingExpertReview ? "待省认可" : unit.returnReason ? "待修改" : unit.stage, owner: unit.by, content: unit.content,
      note: unit.stage === "s" ? `申请范围：${unit.shareScope || "同类省份"} · 质量：${unit.lv} · 被引用 ${unit.cites} 次` : pendingExpertReview ? `专家意见：${unit.log.at(-1)?.[3] || "—"}` : unit.returnReason ? `退回意见：${unit.returnReason}` : role === "ex" && unit.log.at(-1)?.[2] === "退回专家修改" ? `省级退回意见：${unit.log.at(-1)?.[3]}` : `出处：${unit.src} · 贡献：${unit.by}`,
      checks: unit.stage === "s" ? ["去重：通用库无相同知识", "口径：与总部规范一致", `后验：${unit.hit}`, `适用范围：${unit.shareScope || "同类省份"}，需标注`] : undefined
    }] : []
  })
  const accessTasks: TodoItem[] = Object.entries(db().access).filter(([, request]) => request.status === "pending" && !own.city && sameProvince(requireUnit(request.unitId), role)).map(([key, request]) => ({
    id: `access-${key}`, title: `${request.from}申请查看「${requireUnit(request.unitId).title}」`, category: "授权申请",
    sourceId: key, actions: ["grant-access", "deny-access"], status: "待处理", owner: request.from
  }))
  const documentAccessTasks: TodoItem[] = own.city || role === "ex" ? [] : Object.entries(db().documentAccess)
    .filter(([key, status]) => status === "pending" && db().documents.some(doc => doc.id === key.slice(key.indexOf(":") + 1) && sameProvince(doc, role)))
    .map(([key]) => {
      const requester = key.slice(0, key.indexOf(":"))
      const doc = requireDocument(key.slice(key.indexOf(":") + 1))
      const requesterName = db().documentAccessRequestedBy[key] || requester
      return {
        id: `document-access-${key}`, title: `${requesterName}申请查看文档「${doc.name}」`,
        category: "文档授权", sourceId: key, actions: ["grant-document-access", "deny-document-access"] as ("grant-document-access" | "deny-document-access")[],
        status: "待处理", owner: requesterName
      }
    })
  const supplementTasks: TodoItem[] = db().supplements.filter(item => item.content ? item.from === role : item.assignee === role).map(item => ({
    id: item.id, title: `${item.content ? "确认补充" : "补充回答"}：${item.question}${item.assigneeName ? `（${item.assigneeName}）` : ""}`, category: "问答补充", sourceId: item.id,
    actions: item.content ? ["confirm-supplement"] : ["complete-supplement"], status: item.content ? "待提问人确认" : "待补充", owner: item.fromName || roleInfo[item.from].name, content: item.content, note: item.note
  }))
  const tagTasks: TodoItem[] = own.city || role === "hq" || role === "ex" ? [] : db().extensions.filter(item => item.prov === own.lib && item.st === "待省确认").map(item => ({
    id: `tag-${item.prov}:${item.t}`, title: `${item.unit}市新建标签「${item.t}」（挂在 ${item.parent}）`, category: "标签", sourceId: item.t,
    actions: ["confirm-tag", "merge-tag"], status: "待省确认", owner: item.unit, province: item.prov
  }))
  const headquartersTasks: TodoItem[] = role === "hq" ? [
    ...db().extensions.filter(item => item.st === "申请纳入统一").map(item => ({
      id: `unified-${item.prov}:${item.t}`, title: `${item.unit}申请将「${item.t}」纳入统一体系（挂在 ${item.parent}）`, category: "标签",
      sourceId: item.t, actions: ["approve-tag", "keep-tag"] as ("approve-tag" | "keep-tag")[], status: "待审核", owner: item.unit, province: item.prov,
      content: `已使用 ${item.n} 次；另有省份使用相近标签。`
    })),
    ...db().typeRequests.filter(item => !item.status).map(item => ({
      id: `type-${item.name}`, title: `${item.unit}申请新增文档类型「${item.name}」`, category: "文档类型",
      sourceId: item.name, actions: ["approve-type", "reject-type"] as ("approve-type" | "reject-type")[], status: "待审核", owner: item.unit,
      content: "新增类型需要配套抽取模板（抽什么、抽成哪类知识单元）。"
    }))
  ] : []
  const expertMention = db().expertMention
  const mentionTasks: TodoItem[] = role === "ex" ? [{
    id: "expert-mention", sourceId: "expert-mention", category: "被 @",
    title: "福建 @ 你：关税从 10% 加到 25%，纺织用电弹性区间？",
    content: "专题报告抽取值：约 −0.7（区间 −0.9 ~ −0.5），置信度 78%。请给出你的判断区间。",
    note: "回填去向：福建会商室（八步法 5.2 因素区间）+ 关税传导模板 D-TARIFF 修订草稿",
    actions: expertMention.reply || expertMention.transfer ? [] : ["transfer-expert", "submit-reply"],
    status: expertMention.reply ? `✓ 已回复：${expertMention.reply}` : expertMention.transfer ? `✓ 已转交给 ${expertMention.transfer.join("、")}` : "待回复",
    owner: "福建"
  }] : []
  return [...unitTasks, ...accessTasks, ...documentAccessTasks, ...supplementTasks, ...tagTasks, ...headquartersTasks, ...mentionTasks]
}

export function handleExpertMentionApi(input: { role: RoleCode, reply?: string, transfer?: string[] }) {
  if (input.role !== "ex") throw new BusinessError("仅被邀请的专家可处理")
  if (db().expertMention.reply || db().expertMention.transfer) throw new BusinessError("该任务已处理")
  if (input.transfer?.length) db().expertMention.transfer = input.transfer
  else if (input.reply?.trim()) db().expertMention.reply = input.reply.trim()
  else throw new BusinessError("请先填写回复内容或选择转交专家")
  save()
  return result(db().expertMention)
}

export function resolveTagApi(input: { role: RoleCode, name: string, action: "confirm" | "merge", target?: string }) {
  const own = roleInfo[input.role]
  if (!["confirm", "merge"].includes(input.action)) throw new BusinessError("操作无效")
  if (input.role === "hq" || input.role === "ex" || own.city || !own.lib) throw new BusinessError("仅省级用户可处理本省标签")
  const tag = db().extensions.find(item => item.t === input.name && item.prov === own.lib && item.st === "待省确认")
  if (!tag || own.city) throw new BusinessError("无权处理该标签")
  if (input.action === "merge") {
    const target = db().extensions.find(item => item.t === input.target?.trim() && item.prov === own.lib && item.st === "本省可用")
    if (!target) throw new BusinessError("请选择已有的本省标签")
    tag.st = "已合并"
    tag.mergedInto = target.t
    target.n += tag.n
    db().documents.filter(doc => sameProvince(doc, input.role) && doc.tags.includes(input.name)).forEach(doc => {
      doc.tags = [...new Set(doc.tags.map(value => value === input.name ? target.t : value))]
    })
    db().units.filter(unit => sameProvince(unit, input.role)).forEach(unit => {
      unit.scope = unit.scope.split(/(?<=[、·，,；;])|(?=[、·，,；;])/).map(part => part.trim() === input.name ? part.replace(input.name, target.t) : part).join("")
    })
  } else tag.st = "本省可用"
  save()
  return result(tag.st)
}

export async function completeSupplementApi(input: { id: string, role: RoleCode, content: string }) {
  const item = db().supplements.find(task => task.id === input.id && task.assignee === input.role)
  if (!item) throw new BusinessError("无权处理该补充任务")
  if (!input.content.trim()) throw new BusinessError("请填写补充回答")
  item.content = input.content.trim()
  save()
  return result("已提交提问人确认")
}

export async function confirmSupplementApi(input: { id: string, role: RoleCode, content: string }) {
  const item = db().supplements.find(task => task.id === input.id && task.from === input.role && task.content)
  if (!item) throw new BusinessError("无权确认该补充回答")
  await runQaActionApi({ role: input.role, question: item.question, action: "confirm", content: `标准回答：${input.content.trim()}` })
  db().supplements = db().supplements.filter(task => task.id !== input.id)
  save()
  return result("已确认入库")
}

export function getTodosApi(role: RoleCode) {
  return result(makeTodos(role))
}

export function handleAccessApi(input: { role: RoleCode, key: string, granted: boolean, reason?: string }) {
  const request = db().access[input.key]
  if (!request || request.status !== "pending" || !sameProvince(requireUnit(request.unitId), input.role) || roleInfo[input.role].city) throw new BusinessError("无权处理该申请")
  if (!input.granted && !input.reason?.trim()) throw new BusinessError("拒绝时请填写原因")
  request.status = input.granted ? "granted" : "denied"
  requireUnit(request.unitId).log.push([today(), actorName(input.role), input.granted ? "同意授权" : "拒绝授权", input.reason || ""])
  save()
  return result(request.status)
}

function averageHit(units: KnowledgeUnit[]) {
  const values = units.map(unit => Number(unit.hit.match(/(\d+(?:\.\d+)?)\s*[%％]/)?.[1] ?? NaN)).filter(value => Number.isFinite(value) && value >= 0 && value <= 100)
  return values.length ? `${Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)}%` : "—"
}

export function getOperationsApi(role: RoleCode, ruleCount = 0) {
  const units = db().units
  const own = roleInfo[role]
  const visibleUnits = units.filter(unit => visible(unit, role))
  const verified = units.filter(unit => unit.lv === 3)
  const groups = new Map<string, KnowledgeUnit[]>()
  visibleUnits.forEach(unit => groups.set(unit.by, [...(groups.get(unit.by) || []), unit]))
  const rank = [...groups].map(([name, items]) => ({ name: name || "未署名", unit: items[0].lib,
    count: items.length, cites: items.reduce((sum, item) => sum + item.cites, 0), hit: averageHit(items) }))
    .sort((a, b) => b.cites * (parseFloat(b.hit) || 0) - a.cites * (parseFloat(a.hit) || 0) || a.name.localeCompare(b.name))
  const reminders: OperationsData["reminders"] = makeTodos(role).filter(item => item.actions.length).map(item => ({
    id: item.id, title: item.title, action: "todos", label: role === "ex" ? "去处理" : "去审核", sourceId: item.sourceId
  }))
  const shared = visibleUnits.find(unit => actionsFor(unit, role).includes("request-share"))
  if (shared) reminders.push({ id: `share-${shared.id}`, title: `「${shared.title}」已后验验证（${shared.hit}），可申请全网共享`, action: "share", label: "去申请", sourceId: shared.id })
  if (own.city) units.filter(unit => sameCity(unit, role) && unit.stage === "c1").forEach(unit => reminders.push({ id: `submitted-${unit.id}`, title: `「${unit.title}」省级审核中`, action: "unit", label: "查看", sourceId: unit.id }))
  if (role === "hq" && Object.keys(db().operationResults).length < 4) reminders.push({ id: "governance", title: "本月运营任务待处理", action: "contribution", label: "去处理", sourceId: "" })
  const tasks = [
    { id: "dup", title: "疑似重复 3 组（同一气温弹性在 3 个省重复录入）", action: "合并", done: "✓ 已合并，保留最高等级版本" },
    { id: "exp", title: "12 条知识将于 30 天内过期", action: "通知贡献人", done: "✓ 已通知 9 位贡献人" },
    { id: "cls", title: "九大类因素分类核对：27 条未打类别", action: "自动补标", done: "✓ 已补标，待人工抽查" },
    { id: "rep", title: "生成 10 月运营月报（贡献、调用、命中率）", action: "生成", done: "✓ 月报已生成" }
  ]
  const data: OperationsData = {
    home: {
      title: role === "hq" ? "总部 · 知识运营视角" : role === "ex" ? `柔性专家 · ${actorName(role)}` : own.city ? `${own.city}市公司 · ${own.lib}省级库房（地市）` : `${own.lib}省公司 · 我的库房`,
      documentCount: db().documents.length, unitCount: visibleUnits.length, ruleCount
    },
    reminders,
    kpis: [
      { label: "知识单元（全平台）", value: String(units.length), note: "已保存的知识单元总数" },
      { label: "问答评测集", value: `${db().evaluationCount} 题`, note: "已加入评测集的问题" },
      { label: "后验验证占比", value: units.length ? `${Math.round(verified.length * 100 / units.length)}%` : "0%", note: `已验证 ${verified.length} / 总数 ${units.length}` },
      { label: "研判后验命中率", value: averageHit(verified), note: "已填写百分比验证结果的平均值" }
    ],
    rank,
    tasks: tasks.map(task => ({ ...task, done: db().operationResults[task.id] || (role === "hq" ? "" : "总部运营组负责") })),
    taxonomy: structuredClone(db().taxonomy),
    extensions: structuredClone(db().extensions),
    taxonomyVersions: structuredClone(db().taxonomyVersions),
    typeRequests: structuredClone(db().typeRequests)
  }
  return result(data)
}

export function runOperationTaskApi(id: string, role: RoleCode) {
  if (role !== "hq") throw new BusinessError("仅总部知识运营组可处理")
  const task = ["dup", "exp", "cls", "rep"].find(item => item === id)
  if (!task) throw new BusinessError("运营任务不存在")
  db().operationResults[id] = { dup: "✓ 已合并，保留最高等级版本", exp: "✓ 已通知 9 位贡献人", cls: "✓ 已补标，待人工抽查", rep: "✓ 月报已生成" }[id] || "已处理"
  save()
  return result(db().operationResults[id])
}

export function getFactorsApi() {
  return result(structuredClone(seed.factors) as Factor[])
}
