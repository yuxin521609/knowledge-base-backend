import type { Pool, PoolClient } from "pg"
import { ApiError } from "../auth.js"
import { withRequestState, type MockState } from "./service.js"

type StoredState = Omit<MockState, "units"> & { unitOrder?: string[] }

/** 每次业务请求锁定一份状态，在同一事务里保存流程状态和知识单元。 */
export async function withBusinessState<T>(pool: Pool, action: (client: PoolClient) => Promise<T>, actor?: string): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query("BEGIN")
    const snapshot = await client.query<{ payload: StoredState }>("SELECT payload FROM knowledge_state WHERE id = 1 FOR UPDATE")
    if (!snapshot.rows[0]) throw new ApiError(503, "业务数据尚未初始化，请运行 seed")
    const stored = snapshot.rows[0].payload
    const units = await client.query<{ data: MockState["units"][number] }>("SELECT data FROM knowledge_units")
    const positions = new Map((stored.unitOrder || []).map((id, index) => [id, index]))
    const ordered = units.rows.map(row => row.data).sort((a, b) => (positions.get(a.id) ?? 999999) - (positions.get(b.id) ?? 999999))
    const state: MockState = { ...stored, units: ordered, documentAccessRequestedAt: stored.documentAccessRequestedAt || {}, documentAccessRequestedBy: stored.documentAccessRequestedBy || {} }
    const originalUnits = JSON.stringify(ordered)

    const result = await withRequestState(state, () => action(client), actor)
    const { units: changedUnits, ...payload } = state
    const nextState: StoredState = { ...payload, unitOrder: changedUnits.map(unit => unit.id) }
    await client.query("UPDATE knowledge_state SET payload = $1, updated_at = now() WHERE id = 1", [nextState])

    if (JSON.stringify(changedUnits) !== originalUnits) {
      const json = JSON.stringify(changedUnits)
      await client.query("DELETE FROM knowledge_units WHERE id NOT IN (SELECT item->>'id' FROM jsonb_array_elements($1::jsonb) AS item)", [json])
      await client.query("INSERT INTO knowledge_units (id, data) SELECT item->>'id', item FROM jsonb_array_elements($1::jsonb) AS item ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data", [json])
    }
    await client.query("COMMIT")
    return result
  } catch (error) {
    await client.query("ROLLBACK")
    throw error
  } finally {
    client.release()
  }
}
