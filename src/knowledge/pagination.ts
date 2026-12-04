import { ApiError } from "../auth.js"
import type { Page } from "./types.js"

/** 统一校验所有列表的页码；默认每页 10 条，单次最多返回 50 条。 */
export function parsePage(filters: { page?: string | number, pageSize?: string | number }) {
  const page = filters.page === undefined ? 1 : Number(filters.page)
  const pageSize = filters.pageSize === undefined ? 10 : Number(filters.pageSize)
  if (!Number.isSafeInteger(page) || page < 1) throw new ApiError(400, "页码无效")
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) throw new ApiError(400, "每页最多查询 50 条")
  const offset = (page - 1) * pageSize
  if (!Number.isSafeInteger(offset)) throw new ApiError(400, "页码超出范围")
  return { page, pageSize, offset }
}

export function paginate<T>(items: T[], filters: { page?: string | number, pageSize?: string | number }): Page<T> {
  const { page, pageSize, offset } = parsePage(filters)
  return { items: items.slice(offset, offset + pageSize), total: items.length, page, pageSize, hasMore: offset + pageSize < items.length }
}
