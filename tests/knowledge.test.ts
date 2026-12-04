import assert from "node:assert/strict"
import test from "node:test"
import type { Pool } from "pg"
import { withUserScope, type User } from "../src/auth.js"
import * as XLSX from "xlsx"
import { buildApp } from "../src/app.js"
import { decodeUnitType } from "../src/knowledge/enums.js"
import { listDocumentsPage } from "../src/knowledge/documents.js"
import { listUnitsPage } from "../src/units.js"
import { extractCandidatesWithAi, extractDocumentText, parseAiCandidatesForTest } from "../src/knowledge/ai.js"

test("AI 结构化结果只保留允许的知识类型并规范置信度", () => {
  const candidates = parseAiCandidatesForTest(JSON.stringify({ candidates: [
    { type: "研判案例", title: "案例标题", content: "现象：用电下降", src: "第 3 页", confidence: 1.2, need: "核对数据" },
    { type: "未知类型", title: "不应入库", content: "内容", confidence: 0.9 },
    { type: "事实结论", title: "", content: "缺少标题", confidence: 0.8 }
  ] }), ["研判案例"])
  assert.deepEqual(candidates, [{
    type: "研判案例", title: "案例标题", content: "现象：用电下降", src: "第 3 页", conf: "100%", need: "核对数据"
  }])
})

test("Excel 原文可解析，并将其送入 AI 接口生成候选", async () => {
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["地区", "负荷"], ["泉州", 123]]), "月报")
  const text = await extractDocumentText("月报.xlsx", Buffer.from(XLSX.write(workbook, { type: "buffer", bookType: "xlsx" })))
  assert.match(text, /【月报】/)
  assert.match(text, /泉州,123/)
  const previousFetch = globalThis.fetch
  const previousKey = process.env.AI_API_KEY
  process.env.AI_API_KEY = "test-key"
  globalThis.fetch = async (_url, options) => {
    const request = JSON.parse(String(options?.body))
    assert.match(request.messages[1].content, /泉州,123/)
    assert.equal(options?.headers && (options.headers as Record<string, string>).Authorization, "Bearer test-key")
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ candidates: [
      { type: "事实结论", title: "泉州负荷", content: "泉州负荷为 123", confidence: 0.8 }
    ] }) } }] }), { status: 200 })
  }
  try {
    const candidates = await extractCandidatesWithAi({ filename: "月报.xlsx", documentType: "常规报告", selectedTypes: ["事实结论"], text })
    assert.equal(candidates[0]?.title, "泉州负荷")
    assert.equal(candidates[0]?.conf, "80%")
  } finally {
    globalThis.fetch = previousFetch
    if (previousKey === undefined) delete process.env.AI_API_KEY
    else process.env.AI_API_KEY = previousKey
  }
})
import { paginate, parsePage } from "../src/knowledge/pagination.js"
import { askQuestionApi, createKnowledgeUnitApi, decideDocumentAccessApi, getDocumentApi, getDocumentsApi, getExtractableDocumentApi, getKnowledgeUnitApi, getKnowledgeUnitsApi, getTodosApi, initialState, requestDocumentAccessApi, runKnowledgeActionApi, startExtractionApi, syncPublishedDocumentsApi, uploadDocumentApi, withRequestState } from "../src/knowledge/service.js"

test("文档抽取只允许所属库，AI 候选待人工确认", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    assert.throws(() => getExtractableDocumentApi("D2", "md"), /无权抽取/)
    assert.throws(() => startExtractionApi("D2", "md", undefined, [{ type: "事实结论", title: "测试", content: "内容", src: "原文", conf: "80%", need: "核对" }]), /无权抽取/)
    const extracted = (await startExtractionApi("D2", "fj", ["事实结论"], [{ type: "事实结论", title: "测试", content: "内容", src: "原文", conf: "80%", need: "核对" }])).data
    assert.equal(extracted.extractionMode, "ai")
    assert.equal(extracted.candidates[0]?.status, "pending")
  })
})

test("同名地市分属不同省，多个本省账号共享本省权限", async () => {
  const state = initialState()
  const cityA: User = { id: "a", username: "city-a", role: "city", organizationCode: "FJ-QZ", organizationName: "泉州", provinceCode: "FJ", provinceName: "福建", cityCode: "FJ-QZ", cityName: "泉州" }
  const cityB: User = { ...cityA, id: "b", username: "city-b", organizationCode: "GD-QZ", provinceCode: "GD", provinceName: "福建", cityCode: "GD-QZ" }
  const provinceA: User = { ...cityA, id: "c", username: "province-a", role: "province", organizationCode: "FJ", organizationName: "福建", cityCode: undefined, cityName: undefined }
  const provinceA2: User = { ...provinceA, id: "d", username: "province-a-2" }
  const provinceB: User = { ...provinceA, id: "e", username: "province-b", organizationCode: "GD", organizationName: "福建", provinceCode: "GD", provinceName: "福建" }
  const unit = await withUserScope(cityA, () => withRequestState(state, async () =>
    (await createKnowledgeUnitApi({ role: "city", type: "事实结论", title: "同名城市隔离", content: "泉州测试", src: "模拟", scope: "本市" })).data))
  assert.equal(unit.provinceCode, "FJ")
  assert.equal(unit.cityCode, "FJ-QZ")
  await withUserScope(cityB, () => withRequestState(state, async () => {
    assert.throws(() => getKnowledgeUnitApi(unit.id, "city"), /无权查看/)
  }))
  await withUserScope(cityA, () => withRequestState(state, async () => { await runKnowledgeActionApi({ id: unit.id, role: "city", action: "submit-province" }) }))
  await withUserScope(provinceB, () => withRequestState(state, async () => {
    assert.throws(() => getKnowledgeUnitApi(unit.id, "province"), /无权查看/)
    assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: "province", action: "approve-province" }), /不允许/)
  }))
  await withUserScope(provinceA2, () => withRequestState(state, async () => {
    assert((await getKnowledgeUnitApi(unit.id, "province")).data.actions.includes("approve-province"))
  }))
  await withUserScope(provinceB, () => withRequestState(state, async () => {
    assert(!(await getTodosApi("province")).data.some(todo => todo.sourceId === unit.id))
  }))
})

test("同省不同地市不能抽取对方上传的文档，省级账号可以处理", async () => {
  const state = initialState()
  const cityA: User = { id: "a", username: "city-a", role: "city", organizationCode: "FJ-QZ", organizationName: "泉州", provinceCode: "FJ", provinceName: "福建", cityCode: "FJ-QZ", cityName: "泉州" }
  const cityB: User = { ...cityA, id: "b", username: "city-b", organizationCode: "FJ-XM", organizationName: "厦门", cityCode: "FJ-XM", cityName: "厦门" }
  const cityA2: User = { ...cityA, id: "d", username: "city-a-2" }
  const province: User = { ...cityA, id: "c", username: "province-a", role: "province", organizationCode: "FJ", organizationName: "福建", cityCode: undefined, cityName: undefined }
  const doc = await withUserScope(cityA, () => withRequestState(state, async () =>
    (await uploadDocumentApi({ role: "city", name: "测试.docx", size: "1 MB", type: "常规报告", scene: "月度运行分析", tags: ["月度运行分析"] })).data))
  await withUserScope(cityB, () => withRequestState(state, async () => {
    assert.throws(() => getExtractableDocumentApi(doc.id, "city"), /无权抽取/)
  }))
  await withUserScope(cityA2, () => withRequestState(state, async () => {
    assert.equal((await getExtractableDocumentApi(doc.id, "city")).data.id, doc.id)
  }))
  await withUserScope(province, () => withRequestState(state, async () => {
    assert.equal((await getExtractableDocumentApi(doc.id, "province")).data.id, doc.id)
  }))
})

test("分页列表以账号所属省市编码筛选", async () => {
  const queries: { sql: string, values: unknown[] }[] = []
  const pool = { query: async (sql: string, values: unknown[] = []) => {
    queries.push({ sql, values })
    if (sql.includes("payload->'access'")) return { rows: [{ access: {}, expert_queue: [] }] }
    if (sql.includes("GROUP BY")) return { rows: [] }
    if (sql.includes("knowledge_enum_options")) return { rows: [] }
    if (sql.includes("SELECT data FROM knowledge_units")) return { rows: [] }
    throw new Error(`Unexpected query: ${sql}`)
  } } as unknown as Pool
  const province: User = { id: "p", username: "province-a", role: "province", organizationCode: "FJ", organizationName: "福建", provinceCode: "FJ", provinceName: "福建" }
  const city: User = { ...province, id: "c", username: "city-a", role: "city", organizationCode: "FJ-QZ", organizationName: "泉州", cityCode: "FJ-QZ", cityName: "泉州" }
  await withUserScope(province, () => listUnitsPage(pool, "province", { lib: "mine" }))
  assert(queries.some(query => query.sql.includes("data->>'provinceCode'") && query.values.includes("FJ")))
  queries.length = 0
  await withUserScope(city, () => listUnitsPage(pool, "city", { lib: "mine" }))
  assert(queries.some(query => query.sql.includes("data->>'cityCode'") && query.values.includes("FJ-QZ")))
})

test("跨省文档列表按申请组织显示已授权状态", async () => {
  const doc = initialState().documents.find(item => item.provinceCode === "FJ")!
  const user: User = { id: "p", username: "gd-a", role: "province", organizationCode: "GD", organizationName: "广东", provinceCode: "GD", provinceName: "广东" }
  const pool = { query: async (sql: string) => sql.includes("count(*)")
    ? { rows: [{ total: "1" }] }
    : { rows: [{ data: doc, access_status: "granted", has_file: true }] } } as unknown as Pool
  const page = await withUserScope(user, () => listDocumentsPage(pool, "province", {}))
  assert.equal(page.items[0].accessStatus, "granted")
  assert.equal(page.items[0].locked, false)
})

test("带筛选参数的列表只接受 POST，并从请求体读取分页条件", async () => {
  const queries: { sql: string, values: unknown[] }[] = []
  const sampleUnit = initialState().units.find(unit => unit.id === "F1")!
  const pool = { query: async (sql: string, values: unknown[] = []) => {
    queries.push({ sql, values })
    if (sql.includes("FROM sessions")) return { rows: [{ id: "u1", username: "admin02", role: "fj" }] }
    if (sql.includes("FROM knowledge_enum_options") && sql.includes("AND code = $1")) return { rows: values[0] === "case" ? [{ stored_value: "研判案例" }] : [] }
    if (sql.includes("FROM knowledge_enum_options")) return { rows: [
      { category: "unit_type", code: "fact", label: "事实结论", stored_value: "事实结论" },
      { category: "unit_source", code: "manual", label: "人工录入", stored_value: "人工录入" },
      { category: "unit_stage", code: "s", label: "总部审核中", stored_value: "s" }
    ] }
    if (sql.includes("payload->'access'")) return { rows: [{ access: {}, expert_queue: [] }] }
    if (sql.includes("GROUP BY data->>'type'")) return { rows: [{ type: "事实结论", count: "12" }] }
    if (sql.includes("SELECT data FROM knowledge_units")) return { rows: [{ data: sampleUnit }] }
    if (sql.includes("SELECT count(*) AS total")) return { rows: [{ total: "12" }] }
    if (sql.includes("SELECT d.data")) return { rows: [] }
    throw new Error(`Unexpected query: ${sql}`)
  } } as unknown as Pool
  const app = buildApp(pool)
  try {
    const headers = { authorization: "Bearer test-token" }
    const options = await app.inject({ method: "GET", url: "/api/knowledge/units/filter-options", headers })
    assert.equal(options.statusCode, 200)
    assert.deepEqual(options.json().data.unitType, [{ code: "fact", label: "事实结论", storedValue: "事实结论" }])
    assert.deepEqual(options.json().data.unitStage, [{ code: "s", label: "总部审核中", storedValue: "s" }])
    const units = await app.inject({ method: "POST", url: "/api/knowledge/units/list-page", headers, payload: { type: "fact", source: "manual", keyword: "测试02", page: 2, pageSize: 10 } })
    assert.equal(units.statusCode, 200)
    assert.equal(units.json().data.page, 2)
    assert.equal(units.json().data.total, 12)
    assert.equal(units.json().data.counts.fact, 12)
    assert.equal(units.json().data.items[0].flowStatus, "后验验证")
    assert(queries.some(query => query.sql.includes("strpos(") && query.values.includes("测试02")))
    assert(queries.some(query => query.sql.includes("GROUP BY data->>'type'") && query.values.includes("人工录入")))
    assert(queries.some(query => query.sql.includes("ORDER BY created_at") && query.values.includes(10)))
    assert(queries.some(query => query.sql.includes("ORDER BY created_at") && query.values.includes("事实结论")))
    assert.equal(await decodeUnitType(pool, "case"), "研判案例")
    await assert.rejects(decodeUnitType(pool, "研判案例"), /枚举值无效/)

    const documents = await app.inject({ method: "POST", url: "/api/knowledge/documents/list-page", headers, payload: { keyword: "测试02", page: 2, pageSize: 10 } })
    assert.equal(documents.statusCode, 200)
    assert.equal(documents.json().data.page, 2)
    assert(queries.some(query => query.sql.includes("jsonb_array_elements") && query.values.includes("测试02")))

    assert.equal((await app.inject({ method: "GET", url: "/api/knowledge/units?keyword=测试02", headers })).statusCode, 404)
    assert.equal((await app.inject({ method: "GET", url: "/api/knowledge/documents?keyword=测试02", headers })).statusCode, 404)
  } finally {
    await app.close()
  }
})

test("列表页码默认 1/10，支持 20 和 50 条，越界参数拒绝，末页如实返回总数", () => {
  const items = Array.from({ length: 23 }, (_, index) => index + 1)
  assert.deepEqual(parsePage({}), { page: 1, pageSize: 10, offset: 0 })
  assert.deepEqual(parsePage({ page: "2", pageSize: "20" }), { page: 2, pageSize: 20, offset: 20 })
  assert.deepEqual(parsePage({ pageSize: "50" }), { page: 1, pageSize: 50, offset: 0 })
  assert.deepEqual(paginate(items, { page: "3" }), { items: [21, 22, 23], total: 23, page: 3, pageSize: 10, hasMore: false })
  assert.deepEqual(paginate(items, { page: "2", pageSize: "20" }), { items: [21, 22, 23], total: 23, page: 2, pageSize: 20, hasMore: false })
  assert.throws(() => parsePage({ page: "0" }), /页码无效/)
  assert.throws(() => parsePage({ pageSize: "51" }), /每页最多查询 50 条/)
})

test("跨库文档保持待审批，只有所属省能授权", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    assert.throws(() => getDocumentApi("D2", "md"), /无权查看/)
    await requestDocumentAccessApi("D2", "md")
    state.documentAccessRequestedAt["md:D2"] = Date.now() - 60_000
    const pending = (await getDocumentsApi({ role: "md" })).data.find(doc => doc.id === "D2")
    assert.equal(pending?.accessStatus, "pending")
    assert.equal(pending?.locked, true)
    assert.throws(() => decideDocumentAccessApi({ id: "D2", role: "cf", requester: "md", granted: true }), /无权处理/)
    await decideDocumentAccessApi({ id: "D2", role: "fj", requester: "md", granted: true })
    assert.equal((await getDocumentsApi({ role: "md" })).data.find(doc => doc.id === "D2")?.locked, false)
    assert.equal((await getDocumentApi("D2", "md")).data.id, "D2")
  }, "admin04")
})

test("地市提交的知识只由所属省审核，跨省授权查看也不授予审核权", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    for (const { city, owner, other } of [
      { city: "qz", owner: "fj", other: "md" },
      { city: "cf", owner: "md", other: "fj" }
    ] as const) {
      const unit = (await createKnowledgeUnitApi({ role: city, type: "研判案例", title: "跨省审核隔离", content: "测试内容", src: "人工录入", scope: "本市" })).data
      await runKnowledgeActionApi({ id: unit.id, role: city, action: "submit-province" })
      assert.equal((await getKnowledgeUnitsApi({ role: other })).data.some(item => item.id === unit.id), false)
      assert.equal((await getTodosApi(other)).data.some(item => item.sourceId === unit.id), false)
      assert.deepEqual((await getKnowledgeUnitApi(unit.id, owner)).data.actions.filter(action => action.startsWith("approve-province")), ["approve-province", "approve-province-expert"])
      assert.throws(() => getKnowledgeUnitApi(unit.id, other), /无权查看/)
      assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: other, action: "approve-province" }), /不允许/)

      await runKnowledgeActionApi({ id: unit.id, role: owner, action: "approve-province" })
      const stored = state.units.find(item => item.id === unit.id)!
      stored.versions = [{ version: 1, content: "历史正文", at: "2026-12-02" }]
      stored.returnReason = "内部退回意见"
      stored.rule = "内部规则"
      stored.shareScope = "指定省份"
      const lockedView = (await getKnowledgeUnitApi(unit.id, other)).data
      assert.equal(lockedView.locked, true)
      assert.equal(lockedView.content, "")
      assert.equal(lockedView.scope, "")
      assert.equal(lockedView.by, "")
      assert.equal(lockedView.hit, "")
      assert.equal(lockedView.rule, undefined)
      assert.equal(lockedView.returnReason, undefined)
      assert.equal(lockedView.shareScope, undefined)
      assert.equal(lockedView.versions, undefined)
      assert.deepEqual(lockedView.log, [])
      state.access[`${other}:${unit.id}`] = { status: "granted", from: other === "fj" ? "福建" : "蒙东", lib: owner === "fj" ? "福建" : "蒙东", unitId: unit.id }
      const otherView = (await getKnowledgeUnitApi(unit.id, other)).data
      assert.equal(otherView.locked, false)
      assert.equal(otherView.versions?.[0].content, "历史正文")
      assert.equal(otherView.actions.some(action => action === "request-expert" || action.startsWith("approve-province")), false)
      assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: other, action: "request-expert" }), /不允许/)
    }
  })
})

test("智能问答检索已入库的非样例知识，并遵守省市可见范围", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    const unit = (await createKnowledgeUnitApi({ role: "fj", type: "研判案例", title: "测试02", content: "现象：2222；原因：222", src: "人工录入", scope: "泉州" })).data
    const found = (await askQuestionApi("测试02", "fj")).data
    assert.equal(found.kind, "similar")
    assert.equal(found.matchedUnit?.id, unit.id)
    assert.equal(found.matchedUnit?.content, unit.content)
    assert.equal((await askQuestionApi("测试0", "fj")).data.matchedUnit?.id, unit.id)
    assert.equal((await askQuestionApi("2222", "fj")).data.matchedUnit?.id, unit.id)
    assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: "md", action: "cite" }), /不允许/)
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "cite" })
    assert.equal((await getKnowledgeUnitApi(unit.id, "fj")).data.cites, 1)
    const keywordUnit = (await createKnowledgeUnitApi({ role: "fj", type: "研判案例", title: "关税测试02", content: "专项记录", src: "人工录入", scope: "福建" })).data
    assert.equal((await askQuestionApi("关税测试", "fj")).data.matchedUnit?.id, keywordUnit.id)

    const other = (await askQuestionApi("测试02", "md")).data
    assert.equal(other.matchedUnit?.locked, true)
    assert.equal(other.matchedUnit?.content, "")
    assert.equal((await askQuestionApi("2222", "md")).data.kind, "none")

    const city = (await createKnowledgeUnitApi({ role: "qz", type: "研判案例", title: "泉州未提交", content: "地市草稿", src: "人工录入", scope: "泉州" })).data
    assert.equal((await askQuestionApi(city.title, "fj")).data.kind, "none")
  })
})

test("拒绝文档授权后仍保持锁定，并允许重新申请", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    await requestDocumentAccessApi("D2", "md")
    await decideDocumentAccessApi({ id: "D2", role: "fj", requester: "md", granted: false, reason: "暂不共享" })
    const denied = (await getDocumentsApi({ role: "md" })).data.find(doc => doc.id === "D2")
    assert.equal(denied?.accessStatus, "denied")
    assert.equal(denied?.locked, true)
    await requestDocumentAccessApi("D2", "md")
    assert.equal(state.documentAccess["md:D2"], "pending")
  })
})

test("同步成果按库去重，新建知识记录登录账号", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    assert.equal((await syncPublishedDocumentsApi("fj")).data, 3)
    assert.equal((await syncPublishedDocumentsApi("md")).data, 3)
    assert.equal((await syncPublishedDocumentsApi("fj")).data, 0)
    const created = (await createKnowledgeUnitApi({ role: "fj", type: "事实结论", title: "测试知识", content: "测试内容", src: "人工录入", scope: "测试" })).data
    assert.equal(created.by, "admin02")
    assert.equal(created.log[0][1], "admin02")
  }, "admin02")
})

test("专家认证后由所属省认可，退回后可重新认证", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    const unit = (await createKnowledgeUnitApi({ role: "fj", type: "研判案例", title: "省级复核测试", content: "测试内容", src: "人工录入", scope: "福建" })).data
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "request-expert" })
    await runKnowledgeActionApi({ id: unit.id, role: "ex", action: "certify", reason: "数据可信" })
    assert.equal((await getTodosApi("ex")).data.some(todo => todo.sourceId === unit.id), false)
    const review = (await getTodosApi("fj")).data.find(todo => todo.sourceId === unit.id)
    assert.equal(review?.category, "专家认证复核")
    assert.deepEqual(review?.actions, ["accept-expert", "return-expert"])
    assert.equal(review?.note, "专家意见：数据可信")
    assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: "fj", action: "verify", reason: "已验证" }), /不允许/)
    assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: "md", action: "accept-expert" }), /不允许/)

    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "return-expert", reason: "请补充依据" })
    assert.match((await getTodosApi("ex")).data.find(todo => todo.sourceId === unit.id)?.note || "", /请补充依据/)
    await runKnowledgeActionApi({ id: unit.id, role: "ex", action: "certify", reason: "已补充依据" })
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "accept-expert" })
    assert.equal((await getTodosApi("fj")).data.some(todo => todo.sourceId === unit.id), false)
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "verify", reason: "命中率达标" })
    assert.equal(state.units.find(item => item.id === unit.id)?.lv, 3)

    // 总部通用库知识没有所属省，认证后不生成省级待办。
    await runKnowledgeActionApi({ id: "Q4", role: "ex", action: "certify", reason: "总部知识已认证" })
    assert.equal(state.units.find(item => item.id === "Q4")?.expertReviewPending, false)
  })
})

test("地市申请与专家意见退回后必须修改，再次提交省级", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    const unit = (await createKnowledgeUnitApi({ role: "qz", type: "研判案例", title: "地市往返测试", content: "初稿", src: "人工录入", scope: "泉州" })).data
    await runKnowledgeActionApi({ id: unit.id, role: "qz", action: "submit-province" })
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "reject-city", reason: "补充样本期" })
    const cityTask = (await getTodosApi("qz")).data.find(todo => todo.sourceId === unit.id)
    assert.equal(cityTask?.category, "退回修改")
    assert.deepEqual(cityTask?.actions, ["revise-return"])
    assert.match(cityTask?.note || "", /补充样本期/)
    assert.throws(() => runKnowledgeActionApi({ id: unit.id, role: "qz", action: "submit-province" }), /不允许/)
    await runKnowledgeActionApi({ id: unit.id, role: "qz", action: "revise-return", reason: "初稿，样本期为 2026 年" })
    await runKnowledgeActionApi({ id: unit.id, role: "qz", action: "submit-province" })
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "approve-province-expert" })
    await runKnowledgeActionApi({ id: unit.id, role: "ex", action: "reject-expert", reason: "请补充计算依据" })
    const expertReturn = (await getTodosApi("qz")).data.find(todo => todo.sourceId === unit.id)
    assert.equal(expertReturn?.category, "退回修改")
    assert.match(expertReturn?.note || "", /计算依据/)
    assert.equal(state.units.find(item => item.id === unit.id)?.stage, "c0")
    await runKnowledgeActionApi({ id: unit.id, role: "qz", action: "revise-return", reason: "补充计算依据后的内容" })
    await runKnowledgeActionApi({ id: unit.id, role: "qz", action: "submit-province" })
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "approve-province-expert" })
    assert.equal((await getTodosApi("ex")).data.some(todo => todo.sourceId === unit.id), true)
  })
})

test("旧版已认证的人工知识进入省级复核，认可后不重复出现", async () => {
  const state = initialState()
  await withRequestState(state, async () => {
    const created = (await createKnowledgeUnitApi({ role: "fj", type: "研判案例", title: "旧版认证", content: "测试内容", src: "人工录入", scope: "福建" })).data
    const unit = state.units.find(item => item.id === created.id)!
    unit.lv = 2
    unit.log.push(["2026-12-02", "admin06", "专家认证", "同意认证"])
    assert.equal((await getTodosApi("fj")).data.find(todo => todo.sourceId === unit.id)?.status, "待省认可")
    await runKnowledgeActionApi({ id: unit.id, role: "fj", action: "accept-expert" })
    assert.equal((await getTodosApi("fj")).data.some(todo => todo.sourceId === unit.id), false)
  })
})
