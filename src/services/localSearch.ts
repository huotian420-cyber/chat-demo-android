import { createId } from '../utils/id.js'
import type { ReplyBlock } from './chat/types.js'
import type { ServerToolUseBlock, WebSearchToolResultBlock } from './api/types.js'
import { getDesktopBridge } from './desktop.js'
import type { DesktopSearchSource } from './desktop.js'

/**
 * 桌面端的本地聚合联网搜索（desktop/websearch 插件在主进程里跑）。
 *
 * 不走 DeepSeek 官方 web_search：直接把结果注入系统提示词，并合成一对
 * server_tool_use / web_search_tool_result 块放进回复里，复用现有的
 * 「搜索步骤时间线 + 来源列表 + [citation:N] 角标」渲染。
 */

export type LocalSearchOutcome = {
  blocks: ReplyBlock[]
  prompt: string
  count: number
  error?: string
}

const MAX_RESULTS = 8
const MAX_SNIPPET = 320

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export const buildSearchPrompt = (query: string, sources: DesktopSearchSource[]): string => {
  if (sources.length === 0) {
    return ''
  }
  const lines = sources.map((source, index) => {
    const meta = [source.siteName, source.publishedAt].filter(Boolean).join(' · ')
    return `${index + 1}. ${source.title}${meta ? `（${meta}）` : ''}\n   URL: ${source.url}\n   ${clip(source.snippet, MAX_SNIPPET)}`
  })
  return [
    '【联网搜索结果（本地聚合搜索）】',
    `针对问题「${clip(query, 200)}」已检索到以下网页。请基于这些结果作答；`,
    '引用时在句末用 [citation:序号] 标注来源编号，不要编造结果之外的链接或事实。',
    '',
    ...lines,
  ].join('\n')
}

export const runLocalSearch = async (query: string): Promise<LocalSearchOutcome> => {
  const bridge = getDesktopBridge()
  const text = query.trim()
  if (!bridge || !text) {
    return { blocks: [], prompt: '', count: 0 }
  }
  const response = await bridge.search({ query: text, maxResults: MAX_RESULTS })
  const sources = (response.sources ?? []).slice(0, MAX_RESULTS)
  if (sources.length === 0) {
    return { blocks: [], prompt: '', count: 0, error: response.error }
  }

  const toolId = `local_search_${createId()}`
  const useBlock: ServerToolUseBlock = {
    type: 'server_tool_use',
    id: toolId,
    name: 'deepseek_web_search',
    input: { action: 'search', query: text, queries: [text] },
    caller: { type: 'direct' },
    kind: 'search',
    local: true,
  }
  const resultBlock: WebSearchToolResultBlock = {
    type: 'web_search_tool_result',
    tool_use_id: toolId,
    kind: 'search',
    local: true,
    content: sources.map((source) => ({
      type: 'web_search_result' as const,
      title: source.title || source.url,
      url: source.url,
      snippet: clip(source.snippet, MAX_SNIPPET),
      site_icon: source.siteIcon ?? null,
      site_name: source.siteName || null,
      encrypted_content: '',
      page_age: source.publishedAt ?? null,
    })),
  }
  return {
    blocks: [useBlock, resultBlock],
    prompt: buildSearchPrompt(text, sources),
    count: sources.length,
  }
}
