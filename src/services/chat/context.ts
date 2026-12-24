import type { ChatModel } from '../api/types.js'
import { getVisibleMessages } from './branches.js'
import { getContextRounds, getReplyText } from './reply.js'
import type {
  AssistantMessage,
  CompactionState,
  Message,
  Session,
  UserMessage,
} from './types.js'

/**
 * 上下文预算与自动压缩。
 *
 * 官方窗口 1M token，但实际请求还要给系统提示、工具声明、输出和摘要请求留余量，
 * 所以默认按窗口的 60% 触发压缩、保留最近 45% 的原文（与 DSH 侧 initapi 中转站的
 * 经验值一致：中转站约 73 万开始拒收，60 万触发留 13 万缓冲）。
 */

export type { CompactionState }

export type ContextConfig = {
  windowTokens: number
  thresholdRatio: number
  retainRatio: number
}

const CJK_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/g
const CJK_TEST = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/

/** 粗略估算 token：CJK 每字约 1 token，其他字符约 4 个 1 token（偏保守，宁可早压缩） */
export const estimateTextTokens = (text: string): number => {
  if (!text) {
    return 0
  }
  const cjk = text.match(CJK_RE)?.length ?? 0
  const other = text.length - cjk
  return cjk + Math.ceil(other / 4)
}

export const estimateUserTokens = (user: UserMessage): number =>
  10 + estimateTextTokens(user.content) + user.files.length * 80

export const estimateReplyTokens = (reply: AssistantMessage): number => {
  let tokens = 16
  for (const block of reply.blocks) {
    if (block.type === 'text') {
      tokens += estimateTextTokens(block.text)
    } else if (block.type === 'thinking') {
      tokens += estimateTextTokens(block.thinking)
    } else if (block.type === 'server_tool_use') {
      tokens += estimateTextTokens(JSON.stringify(block.input))
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.content.type === 'web_fetch_result'
    ) {
      tokens += estimateTextTokens(block.content.content.source.data ?? '')
    }
  }
  return tokens
}

/** 估算一次请求的输入 token：历史 + 本轮提问 + 续写前缀 + 摘要，外加系统提示与工具声明的固定开销 */
export const estimateRequestTokens = (
  history: Message[],
  question?: UserMessage,
  prefix?: AssistantMessage,
  summary?: string
): number => {
  let tokens = 500
  for (const [user, reply] of getContextRounds(history)) {
    tokens += estimateUserTokens(user) + estimateReplyTokens(reply)
  }
  if (question) {
    tokens += estimateUserTokens(question)
  }
  if (prefix) {
    tokens += estimateReplyTokens(prefix)
  }
  if (summary) {
    tokens += estimateTextTokens(summary) + 20
  }
  return tokens
}

/** 去掉已被摘要覆盖的历史；throughMessageId 不在当前分支时视为没有压缩 */
export const activeHistoryAfter = (
  history: Message[],
  compaction?: CompactionState
): { history: Message[]; summary?: string } => {
  if (!compaction) {
    return { history }
  }
  const index = history.findIndex((message) => message.id === compaction.throughMessageId)
  if (index < 0) {
    return { history }
  }
  return { history: history.slice(index + 1), summary: compaction.summary }
}

export const historyAfterMessage = (history: Message[], messageId: string): Message[] => {
  const index = history.findIndex((message) => message.id === messageId)
  return index < 0 ? history : history.slice(index + 1)
}

export type CompactionPlan = {
  needed: boolean
  tokens: number
  rounds: [UserMessage, AssistantMessage][]
  throughMessageId?: string
}

/** 估算是否超阈值，并选出需要压缩的较早轮次；最近一轮始终保留原文 */
export const planCompaction = (
  history: Message[],
  question: UserMessage | undefined,
  prefix: AssistantMessage | undefined,
  summary: string | undefined,
  config: ContextConfig
): CompactionPlan => {
  const tokens = estimateRequestTokens(history, question, prefix, summary)
  if (tokens <= config.windowTokens * config.thresholdRatio) {
    return { needed: false, tokens, rounds: [] }
  }
  const rounds = getContextRounds(history)
  const retainTokens = config.windowTokens * config.retainRatio
  let keepFrom = rounds.length
  let kept = 0
  for (let i = rounds.length - 1; i >= 0; i -= 1) {
    const cost = estimateUserTokens(rounds[i][0]) + estimateReplyTokens(rounds[i][1])
    if (keepFrom < rounds.length && kept + cost > retainTokens) {
      break
    }
    kept += cost
    keepFrom = i
  }
  if (keepFrom === 0) {
    return { needed: false, tokens, rounds: [] }
  }
  const compactRounds = rounds.slice(0, keepFrom)
  const lastRound = compactRounds.at(-1)
  if (!lastRound) {
    return { needed: false, tokens, rounds: [] }
  }
  return {
    needed: true,
    tokens,
    rounds: compactRounds,
    throughMessageId: lastRound[1].id,
  }
}

/** 整个会话下一次请求的估算上下文大小（界面显示用） */
export const estimateSessionTokens = (session: Session): number => {
  const visible = getVisibleMessages(session)
  const { history, summary } = activeHistoryAfter(visible, session.compaction)
  return estimateRequestTokens(history, undefined, undefined, summary)
}

export const formatTokens = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(2)}M`
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(1)}k`
  }
  return String(Math.round(tokens))
}

// ---------- 摘要与记忆提取 ----------

const SUMMARY_SYSTEM = `你是一个对话压缩助手。请把给定的对话历史压缩成一份结构化摘要，供后续对话继续使用。
要求：
- 保留：用户的目标与偏好、已确认的事实与结论、做出的决定、未完成的任务、重要名称/路径/数字/链接、尚未解决的问题。
- 省略：寒暄、重复内容、已被推翻的中间过程。
- 用简体中文输出，使用简短的分点列表，不要编造。
- 只输出摘要正文，不要加任何前缀或解释。`

const MEMORY_SYSTEM = `你从对话摘要中提取值得长期记住的信息，供以后的对话使用。
只提取稳定的、跨对话有用的内容：用户的偏好与习惯、长期目标、重要身份/项目背景、已确认的决策、常用约束。
不要提取一次性的琐事、临时状态、寒暄。
输出一个 JSON 字符串数组（简体中文），每条不超过 100 字；没有值得记住的内容就输出 []。
不要输出任何解释或代码块标记。`

/** 走一次流式接口并收集正文（摘要/记忆提取共用） */
const runCompletion = async (
  apiKey: string,
  model: ChatModel,
  system: string,
  prompt: string,
  signal: AbortSignal
): Promise<string> => {
  // 延迟导入：token 估算与压缩计划是纯函数，不该因为加载网络客户端而依赖浏览器全局
  const { streamMessage } = await import('../api/client.js')
  const { isOfficialDeepseekModel } = await import('../model.js')
  const deepseek = isOfficialDeepseekModel(model)
  const events = streamMessage(
    apiKey,
    {
      model,
      system,
      messages: [{ role: 'user', content: prompt }],
      // 非 DeepSeek 模型按标准 Anthropic 协议：只带 model / system / messages / max_tokens
      ...(deepseek
        ? {
            thinking: { type: 'disabled' as const },
            safety_check: { level: 'high' as const },
            tools: [],
          }
        : { max_tokens: 4096 }),
    },
    signal
  )
  let text = ''
  for await (const event of events) {
    if (event.type === 'content_block_start' && event.content_block.type === 'text') {
      text += event.content_block.text
    } else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      text += event.delta.text
    }
  }
  return text.trim()
}

const MAX_CHUNK_TOKENS = 100_000
const MAX_ROUND_CHARS = 200_000

const truncate = (text: string, maxChars: number) =>
  text.length > maxChars ? `${text.slice(0, maxChars)}\n…（已截断）` : text

const formatRound = ([user, reply]: [UserMessage, AssistantMessage]): string => {
  const files =
    user.files.length > 0 ? `\n（附件：${user.files.map((file) => file.name).join('、')}）` : ''
  const vision = user.visionText ? `\n（图片内容：${user.visionText}）` : ''
  return `用户：${user.content || '（无文字）'}${files}${vision}\n助手：${getReplyText(reply) || '（无文本回答）'}`
}

const chunkRounds = (
  rounds: [UserMessage, AssistantMessage][],
  maxChunkTokens = MAX_CHUNK_TOKENS
): string[] => {
  const chunks: string[] = []
  let current = ''
  let currentTokens = 0
  for (const round of rounds) {
    const text = truncate(formatRound(round), MAX_ROUND_CHARS)
    const cost = estimateTextTokens(text)
    if (current && currentTokens + cost > maxChunkTokens) {
      chunks.push(current)
      current = ''
      currentTokens = 0
    }
    current += (current ? '\n\n' : '') + text
    currentTokens += cost
  }
  if (current) {
    chunks.push(current)
  }
  return chunks
}

export type SummarizeOptions = {
  apiKey: string
  model: ChatModel
  previousSummary?: string
  rounds: [UserMessage, AssistantMessage][]
  signal: AbortSignal
  /** 单次摘要请求的目标 token 上限；撞上下文上限时会在内部对半拆小重试 */
  maxChunkTokens?: number
}

/**
 * 摘要请求撞上上下文上限（或其它失败）时，把这一块对半拆开分别摘要再合并。
 * 上下文已经爆掉时，整段摘要请求本身就发不出去 —— 必须能自动縮小到可发送的粒度。
 */
const summarizeChunk = async (
  apiKey: string,
  model: ChatModel,
  chunk: string,
  signal: AbortSignal,
  depth = 0
): Promise<string> => {
  try {
    return await runCompletion(apiKey, model, SUMMARY_SYSTEM, `【需要压缩的对话】\n${chunk}`, signal)
  } catch (error) {
    if (signal.aborted || depth >= 4) {
      throw error
    }
    // 鉴权/余额类错误拆小也没用，直接抛给上层走本地压缩
    const status = (error as { status?: number }).status
    if (status === 401 || status === 402 || status === 403) {
      throw error
    }
    // 对半拆：按行切，避免切断某一条消息的中间
    const lines = chunk.split('\n')
    if (lines.length < 4) {
      throw error
    }
    const mid = Math.floor(lines.length / 2)
    const [head, tail] = [
      await summarizeChunk(apiKey, model, lines.slice(0, mid).join('\n'), signal, depth + 1),
      await summarizeChunk(apiKey, model, lines.slice(mid).join('\n'), signal, depth + 1),
    ]
    return runCompletion(
      apiKey,
      model,
      SUMMARY_SYSTEM,
      `【摘要 A】\n${head}\n\n【摘要 B】\n${tail}\n\n请把以上两段合并成一份完整摘要。`,
      signal
    )
  }
}

/** 把较早的对话轮次压成摘要；超长时按 10 万 token 分段再合并 */
export const summarizeRounds = async ({
  apiKey,
  model,
  previousSummary,
  rounds,
  signal,
  maxChunkTokens = MAX_CHUNK_TOKENS,
}: SummarizeOptions): Promise<string> => {
  const chunks = chunkRounds(rounds, maxChunkTokens)
  const parts: string[] = []
  for (const chunk of chunks) {
    parts.push(await summarizeChunk(apiKey, model, chunk, signal))
  }
  if (parts.length === 1 && !previousSummary) {
    return parts[0]
  }
  const mergePrompt = [
    previousSummary ? `【此前摘要】\n${previousSummary}` : '',
    `【新的摘要】\n${parts.join('\n\n')}`,
    '请把以上内容合并成一份完整的摘要。',
  ]
    .filter(Boolean)
    .join('\n\n')
  return runCompletion(apiKey, model, SUMMARY_SYSTEM, mergePrompt, signal)
}

/**
 * 本地兜底摘要：不调用模型，纯文本截断。
 * 上下文已经超出窗口时，连摘要请求都可能发不出去；这时至少给出一份可用的骨架，
 * 保证「压缩」永远能成功，不会把用户卡死。
 */
export const localSummary = (
  rounds: [UserMessage, AssistantMessage][],
  previousSummary?: string
): string => {
  const MAX_USER_CHARS = 300
  const MAX_REPLY_CHARS = 200
  const MAX_TOTAL_CHARS = 20_000
  const lines: string[] = []
  if (previousSummary) {
    lines.push('【此前摘要】', truncate(previousSummary, 4000), '')
  }
  lines.push('【更早对话（本地压缩，未经模型总结）】')
  for (const [user, reply] of rounds) {
    const question = truncate((user.content || '（无文字）').replace(/\s+/g, ' '), MAX_USER_CHARS)
    const answer = truncate(getReplyText(reply).replace(/\s+/g, ' '), MAX_REPLY_CHARS)
    lines.push(`- 用户：${question}`)
    if (answer) {
      lines.push(`  助手：${answer}`)
    }
    if (lines.join('\n').length > MAX_TOTAL_CHARS) {
      lines.push('…（更早内容已省略）')
      break
    }
  }
  return lines.join('\n')
}

/** 从摘要里提取长期记忆条目；解析失败返回空数组，不影响对话 */export const extractMemories = async (
  summary: string,
  apiKey: string,
  model: ChatModel,
  signal: AbortSignal
): Promise<string[]> => {
  try {
    const text = await runCompletion(apiKey, model, MEMORY_SYSTEM, summary, signal)
    const clean = text
      .replace(/```json/gi, '')
      .replace(/```/g, '')
      .trim()
    const start = clean.indexOf('[')
    const end = clean.lastIndexOf(']')
    if (start < 0 || end <= start) {
      return []
    }
    const parsed: unknown = JSON.parse(clean.slice(start, end + 1))
    if (!Array.isArray(parsed)) {
      return []
    }
    return [
      ...new Set(
        parsed
          .filter((item): item is string => typeof item === 'string')
          .map((item) => item.replace(/\s+/g, ' ').trim())
          .filter((item) => item.length > 0 && item.length <= 200)
      ),
    ].slice(0, 8)
  } catch {
    return []
  }
}

/** 让 CJK 检测正则不因全局标志的 lastIndex 产生干扰（仅用于需要逐字判断的场景） */
export const isCjkChar = (char: string): boolean => CJK_TEST.test(char)
