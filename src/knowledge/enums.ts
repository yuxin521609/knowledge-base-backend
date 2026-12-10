import type { Pool, PoolClient } from "pg"
import { ApiError } from "../auth.js"

type Category = "unit_type" | "library_scope" | "quality_level" | "unit_source" | "unit_stage"
type EnumRow = { category: Category, code: string, label: string, stored_value: string }

async function rows(pool: Pool) {
  const result = await pool.query<EnumRow>("SELECT category, code, label, stored_value FROM knowledge_enum_options ORDER BY category, sort_order")
  return result.rows
}

export async function getUnitFilterOptions(pool: Pool) {
  const options = { unitType: [], libraryScope: [], qualityLevel: [], unitSource: [], unitStage: [] } as Record<"unitType" | "libraryScope" | "qualityLevel" | "unitSource" | "unitStage", { code: string, label: string, storedValue: string }[]>
  const keys: Record<Category, keyof typeof options> = { unit_type: "unitType", library_scope: "libraryScope", quality_level: "qualityLevel", unit_source: "unitSource", unit_stage: "unitStage" }
  for (const row of await rows(pool)) options[keys[row.category]].push({ code: row.code, label: row.label, storedValue: row.stored_value })
  return options
}

export async function decodeUnitFilters(pool: Pool, filters: Record<string, string>) {
  const fields = { type: "unit_type", lib: "library_scope", level: "quality_level", source: "unit_source" } as const
  const options = await rows(pool)
  const decoded = { ...filters }
  for (const [field, category] of Object.entries(fields)) {
    const code = filters[field]
    if (!code) continue
    const option = options.find(row => row.category === category && row.code === code)
    if (!option) throw new ApiError(400, `${field} 枚举值无效`)
    decoded[field] = option.stored_value
  }
  for (const field of ["knowledgeStatus", "knowledgeSource"]) {
    if (filters[field] && filters[field] !== "all") {
      const allowed = field === "knowledgeStatus" ? ["草稿", "地市认可", "省公司认可", "专家认证", "后验验证"] : ["直接录入", "本地上传", "经验成果同步", "智能问答对", "知识沉淀"]
      if (!allowed.includes(filters[field])) throw new ApiError(400, `${field} 筛选值无效`)
    }
  }
  return decoded
}

export async function decodeUnitType(pool: Pool | PoolClient, code: unknown) {
  const { rows } = await pool.query<Pick<EnumRow, "stored_value">>("SELECT stored_value FROM knowledge_enum_options WHERE category = 'unit_type' AND code = $1 AND code <> 'all'", [code])
  if (!rows[0]) throw new ApiError(400, "知识类型枚举值无效")
  return rows[0].stored_value
}
