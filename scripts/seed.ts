import "dotenv/config"
import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { createPool } from "../src/db.js"
import type { Unit } from "../src/units.js"
import { initialState } from "../src/knowledge/service.js"
import { tagSeedRegion } from "../src/knowledge/seed-region.js"

const units = (JSON.parse(await readFile(resolve("seed", "units.json"), "utf8")) as Unit[]).map(tagSeedRegion)
const pool = createPool()
try {
  // 保留已经由用户修改过的知识；重复导入只补缺失的初始记录。
  for (const unit of units) {
    await pool.query("INSERT INTO knowledge_units (id, data) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [unit.id, unit])
  }
  const state = initialState()
  const { units: _units, ...payload } = state
  await pool.query("INSERT INTO knowledge_state (id, payload) VALUES (1, $1) ON CONFLICT (id) DO NOTHING", [{ ...payload, unitOrder: units.map(unit => unit.id) }])
  console.log(`Seed checked: ${units.length} knowledge units`)
} finally {
  await pool.end()
}
