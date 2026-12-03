/** 为原型种子数据补地区编码；新数据直接使用账号绑定的组织编码。 */
export function tagSeedRegion<T extends { lib: string, city?: string, provinceCode?: string, cityCode?: string }>(item: T): T {
  const provinceCode = ({ 福建: "FJ", 蒙东: "MD", 江苏: "JS", 通用库: "HQ" } as Record<string, string>)[item.lib]
  const cityCode = item.city === "泉州" && provinceCode === "FJ" ? "FJ-QZ"
    : item.city === "赤峰" && provinceCode === "MD" ? "MD-CF" : undefined
  return { ...item, provinceCode: item.provinceCode || provinceCode, cityCode: item.cityCode || cityCode }
}
