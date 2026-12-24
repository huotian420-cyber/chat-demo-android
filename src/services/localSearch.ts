import { createId } from '../utils/id.js'
import type { ReplyBlock } from './chat/types.js'
import type { ServerToolUseBlock, WebSearchToolResultBlock } from './api/types.js'
import { getDesktopBridge } from './desktop.js'
import type { DesktopSearchSource } from './desktop.js'
import { readPage, type PageReadResult } from './pageReader.js'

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
  /** 成功读到正文的网页数 */
  pagesRead?: number
  error?: string
}

const MAX_RESULTS = 8
const MAX_SNIPPET = 320
/** 最多读前几条结果的正文（并行，单页超时 12 秒） */
const MAX_PAGES = 4

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export const buildSearchPrompt = (
  query: string,
  sources: DesktopSearchSource[],
  pages: PageReadResult[] = []
): string => {
  if (sources.length === 0) {
    return ''
  }
  const lines = sources.map((source, index) => {
    const meta = [source.siteName, source.publishedAt].filter(Boolean).join(' · ')
    return `${index + 1}. ${source.title}${meta ? `（${meta}）` : ''}\n   URL: ${source.url}\n   ${clip(source.snippet, MAX_SNIPPET)}`
  })
  const fullText = pages
    .map((page, index) => ({ page, index }))
    .filter(({ page }) => page.text.trim().length > 0)
    .map(
      ({ page, index }) =>
        `[${index + 1}] ${page.title || sources[index]?.title || page.url}\n${page.url}\n${page.text.trim()}`
    )
  return [
    '【联网搜索结果（本地聚合搜索）】',
    `针对问题「${clip(query, 200)}」已检索到以下网页。请基于这些结果作答；`,
    '引用时在句末用 [citation:序号] 标注来源编号，不要编造结果之外的链接或事实。',
    '',
    '【搜索摘要】',
    ...lines,
    ...(fullText.length > 0
      ? [
          '',
          '【网页正文】（已读取的结果页全文；摘要只是片段，请以正文为准，回答要具体、完整）',
          ...fullText,
        ]
      : []),
  ].join('\n')
}

export const runLocalSearch = async (
  query: string,
  options: { readPages?: boolean } = {}
): Promise<LocalSearchOutcome> => {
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

  // 搜索接口只返回一两句摘要；把前几条结果页的正文抓回来，模型才能给出完整答案
  let pages: PageReadResult[] = []
  if (options.readPages !== false) {
    const targets = sources.slice(0, MAX_PAGES)
    const results = await Promise.allSettled(targets.map((source) => readPage(source.url)))
    pages = results.map((result, index) =>
      result.status === 'fulfilled'
        ? result.value
        : { url: targets[index].url, title: '', text: '', error: String(result.reason) }
    )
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
    prompt: buildSearchPrompt(text, sources, pages),
    count: sources.length,
    pagesRead: pages.filter((page) => page.text.trim().length > 0).length,
  }
}
