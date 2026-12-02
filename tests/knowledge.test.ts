import assert from "node:assert/strict"
import test from "node:test"
import { paginate, parsePage } from "../src/knowledge/pagination.js"
import { createKnowledgeUnitApi, decideDocumentAccessApi, getDocumentApi, getDocumentsApi, initialState, requestDocumentAccessApi, syncPublishedDocumentsApi, withRequestState } from "../src/knowledge/service.js"

test("列表页码默认 1/10，越界参数拒绝，末页如实返回总数", () => {
  const items = Array.from({ length: 23 }, (_, index) => index + 1)
  assert.deepEqual(parsePage({}), { page: 1, pageSize: 10, offset: 0 })
  assert.deepEqual(paginate(items, { page: "3" }), { items: [21, 22, 23], total: 23, page: 3, pageSize: 10, hasMore: false })
  assert.throws(() => parsePage({ page: "0" }), /页码无效/)
  assert.throws(() => parsePage({ pageSize: "11" }), /每页最多查询 10 条/)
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
  }, "admin03")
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
    assert.equal(created.by, "admin01")
    assert.equal(created.log[0][1], "admin01")
  }, "admin01")
})
