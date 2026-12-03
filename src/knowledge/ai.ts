import mammoth from "mammoth"
import { createRequire } from "node:module"
import * as XLSX from "xlsx"
import type { Candidate, KnowledgeType } from "./types.js"

const knowledgeTypes: KnowledgeType[] = ["事实结论", "因素机理", "分析方法", "问答对", "研判案例"]
const require = createRequire(import.meta.url)
const pdf = require("pdf-parse/lib/pdf-parse.js") as (contents: Buffer) => Promise<{ text: string }>

export interface AiExtractionInput {
  filename: string
  documentType: string
  selectedTypes?: KnowledgeType[]
  text: string
}

export function aiConfigured() {
  return Boolean(process.env.AI_API_KEY?.trim())
}

export async function extractDocumentText(filename: string, contents: Buffer) {
  const lower = filename.toLowerCase()
  if (lower.endsWith(".docx")) return (await mammoth.extractRawText({ buffer: contents })).value.trim()
  if (lower.endsWith(".pdf")) return (await pdf(contents)).text.trim()
  if (lower.endsWith(".xlsx") || lower.endsWith(".xls")) {
    const workbook = XLSX.read(contents, { type: "buffer", cellDates: true })
    return workbook.SheetNames.map(name => `【${name}】\n${XLSX.utils.sheet_to_csv(workbook.Sheets[name])}`).join("\n\n").trim()
  }
  throw new Error("暂不支持该文件类型的文本解析")
}

function prompt(input: AiExtractionInput) {
  const types = input.selectedTypes?.length ? input.selectedTypes : knowledgeTypes
  return `请从下面的业务文档中提取候选知识单元。文档类型：${input.documentType}。允许的知识类型：${types.join("、")}。

只返回 JSON，不要 Markdown，不要解释。格式必须是：
{"candidates":[{"type":"事实结论|因素机理|分析方法|问答对|研判案例","title":"简短标题","content":"完整、可独立使用的知识正文","src":"原文页码、章节或表格位置","confidence":0.0,"need":"需要人工确认的事项"}]}

要求：
1. 只输出允许的知识类型；没有可靠依据的内容不要编造。
2. 每条候选知识必须能脱离原文独立理解，保留时间、地区、指标和数值。
3. confidence 为 0 到 1 的数字；无法确认的字段写进 need。
4. src 必须尽量写出原文位置。
5. 文档中的表格数据优先保留原始数字和单位。

文档正文：
${input.text.slice(0, 120000)}`
}

function responseText(value: unknown) {
  if (!value || typeof value !== "object") throw new Error("AI 返回内容为空")
  const content = (value as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content
  if (typeof content !== "string" || !content.trim()) throw new Error("AI 未返回分析结果")
  return content.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim()
}

function parseCandidates(raw: string, selectedTypes?: KnowledgeType[]): Omit<Candidate, "id" | "status">[] {
  const parsed = JSON.parse(raw) as { candidates?: unknown }
  if (!Array.isArray(parsed.candidates)) throw new Error("AI 返回格式不正确")
  const allowed = selectedTypes?.length ? selectedTypes : knowledgeTypes
  return parsed.candidates.flatMap((item): Omit<Candidate, "id" | "status">[] => {
    if (!item || typeof item !== "object") return []
    const candidate = item as Record<string, unknown>
    const type = String(candidate.type)
    const title = String(candidate.title || "").trim()
    const content = String(candidate.content || "").trim()
    if (!allowed.includes(type as KnowledgeType) || !title || !content) return []
    const confidence = Number(candidate.confidence)
    const normalized = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0
    return [{
      type: type as KnowledgeType,
      title,
      content,
      src: String(candidate.src || "AI 提取"),
      conf: `${Math.round(normalized * 100)}%`,
      need: String(candidate.need || "请核对原文依据")
    }]
  })
}

export async function extractCandidatesWithAi(input: AiExtractionInput) {
  const baseUrl = (process.env.AI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "")
  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.AI_API_KEY}` },
    body: JSON.stringify({
      model: process.env.AI_MODEL || "gpt-4o-mini",
      temperature: 0.1,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: "你是企业知识库抽取助手，只输出符合要求的 JSON。" },
        { role: "user", content: prompt(input) }
      ]
    }),
    signal: AbortSignal.timeout(Number(process.env.AI_TIMEOUT_MS || 120000))
  })
  if (!response.ok) throw new Error(`AI 接口调用失败（HTTP ${response.status}）`)
  return parseCandidates(responseText(await response.json()), input.selectedTypes)
}

export function parseAiCandidatesForTest(raw: string, selectedTypes?: KnowledgeType[]) {
  return parseCandidates(raw, selectedTypes)
}
