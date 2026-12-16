import * as db from './db.js'
import { getVisibleMessages } from './branches.js'
import { useChatStore } from './store.js'
import type { Message, Session, SessionSummary } from './types.js'

/**
 * 搜索对话记录：会话标题 + 可见分支上的消息正文（用户提问、助手正文与思考）。
 *
 * 数据源是 IndexedDB：列表里的 sessionSummaries 用于标题匹配；正文要逐条读会话。
 * 同一次打开搜索面板期间，按 updatedAt 缓存已读会话，避免每敲一个字就重读全部记录。
 */

export type ConversationSearchHit = {
  /** 标题命中或会话内消息命中 */
  kind: 'title' | 'message'
  sessionId: string
  sessionTitle: string
  messageId?: string
  role?: 'user' | 'assistant'
  /** 命中消息的纯文本（去 markdown 符号前） */
  text: string
  /** 截取过的片段（含命中词） */
  snippet: string
  updatedAt: number
  /** 标题命中优先，其次按命中次数与更新时间 */
  score: number
}

const MAX_HITS = 60
const SNIPPET_LEN = 160
const sessionCache = new Map<string, { updatedAt: number; session: Session }>()

export const resetConversationSearchCache = () => sessionCache.clear()

const messageText = (message: Message): string => {
  if (message.role === 'user') {
    return message.content
  }
  const parts: string[] = []
  for (const block of message.blocks) {
    if (block.type === 'text') {
      parts.push(block.text)
    } else if (block.type === 'thinking') {
      parts.push(block.thinking)
    }
  }
  return parts.join('\n')
}

/** 纯文本化：去掉常见 markdown 控制符，保留可读内容 */
const plainText = (text: string): string =>
  text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/** 匹配所有关键词（不区分大小写）；返回命中次数 */
const countMatches = (text: string, terms: string[]): number => {
  const lower = text.toLowerCase()
  let count = 0
  for (const term of terms) {
    let index = 0
    while ((index = lower.indexOf(term, index)) >= 0) {
      count += 1
      index += term.length
    }
  }
  return count
}

/** 在原文里找第一个命中词，截取前后窗口作为片段 */
const makeSnippet = (text: string, terms: string[]): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  const lower = flat.toLowerCase()
  let pos = -1
  for (const term of terms) {
    const found = lower.indexOf(term)
    if (found >= 0 && (pos < 0 || found < pos)) {
      pos = found
    }
  }
  if (pos < 0) {
    return flat.length > SNIPPET_LEN ? `${flat.slice(0, SNIPPET_LEN)}…` : flat
  }
  const start = Math.max(0, pos - 40)
  const end = Math.min(flat.length, start + SNIPPET_LEN)
  return `${start > 0 ? '…' : ''}${flat.slice(start, end)}${end < flat.length ? '…' : ''}`
}

const loadCachedSession = async (summary: SessionSummary): Promise<Session | undefined> => {
  const cached = sessionCache.get(summary.id)
  if (cached && cached.updatedAt === summary.updatedAt) {
    return cached.session
  }
  const fromStore = useChatStore.getState().sessionCache[summary.id]
  const session = fromStore ?? (await db.loadSession(summary.id))
  if (session) {
    sessionCache.set(summary.id, { updatedAt: summary.updatedAt, session })
  }
  return session
}

export const searchConversations = async (rawQuery: string): Promise<ConversationSearchHit[]> => {
  const query = rawQuery.trim().toLowerCase()
  if (!query) {
    return []
  }
  const terms = query.split(/\s+/).filter(Boolean)
  if (terms.length === 0) {
    return []
  }
  const { sessions, sessionCache: openCache } = useChatStore.getState()
  const hits: ConversationSearchHit[] = []

  for (const summary of sessions) {
    const title = summary.title || ''
    const titleLower = title.toLowerCase()
    const titleMatched = terms.every((term) => titleLower.includes(term))

    // 已打开的会话直接用内存里的最新状态，避免 updatedAt 尚未落盘时读到旧数据
    let session = openCache[summary.id] ?? (await loadCachedSession(summary))
    if (session && openCache[summary.id] && sessionCache.get(summary.id)?.updatedAt !== summary.updatedAt) {
      sessionCache.set(summary.id, { updatedAt: summary.updatedAt, session })
    }

    let messageMatches: { messageId: string; role: 'user' | 'assistant'; text: string; count: number }[] = []
    if (session) {
      const visible = getVisibleMessages(session)
      messageMatches = visible
        .map((message) => {
          const text = plainText(messageText(message))
          const lower = text.toLowerCase()
          if (!terms.every((term) => lower.includes(term))) {
            return null
          }
          return {
            messageId: message.id,
            role: message.role,
            text,
            count: countMatches(lower, terms),
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== null)
    }

    if (titleMatched) {
      hits.push({
        kind: 'title',
        sessionId: summary.id,
        sessionTitle: title || '新对话',
        text: title,
        snippet: title,
        updatedAt: summary.updatedAt,
        score: 100 + messageMatches.length + (messageMatches[0]?.count ?? 0),
      })
    }
    for (const match of messageMatches) {
      // 标题已经命中的会话，仍把正文命中列在下面（同一会话可能多条）
      hits.push({
        kind: 'message',
        sessionId: summary.id,
        sessionTitle: title || '新对话',
        messageId: match.messageId,
        role: match.role,
        text: match.text,
        snippet: makeSnippet(match.text, terms),
        updatedAt: summary.updatedAt,
        score: match.count * 10 + (match.role === 'user' ? 2 : 0),
      })
    }
  }

  hits.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
  return hits.slice(0, MAX_HITS)
}
