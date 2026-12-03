import "dotenv/config"
import { createPool } from "../src/db.js"

const [code, name, kind, parentCode] = process.argv.slice(2)
if (!code || !/^[A-Z0-9-]{2,32}$/.test(code) || !name?.trim() || !["province", "city"].includes(kind) || (kind === "city" && !parentCode) || (kind === "province" && parentCode)) {
  console.error("Usage: pnpm org:create <CODE> <name> <province|city> [province-code]")
  process.exit(1)
}

const pool = createPool()
try {
  if (kind === "city") {
    const { rows } = await pool.query<{ kind: string }>("SELECT kind FROM organizations WHERE code = $1", [parentCode])
    if (rows[0]?.kind !== "province") throw new Error("地市必须归属已有省级组织")
  }
  await pool.query("INSERT INTO organizations (code, name, kind, parent_code) VALUES ($1, $2, $3, $4)", [code, name.trim(), kind, parentCode || null])
  console.log(`Created organization ${code} (${name})`)
} finally {
  await pool.end()
}
