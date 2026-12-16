import { create } from 'zustand'
import { createId } from '../utils/id.js'

/**
 * 长期记忆：从对话摘要里提取的稳定信息（用户偏好、长期目标、已确认决策等）。
 * 存在 localStorage；每次请求把全部条目拼进 system prompt，压缩上下文后也不会丢。
 */

export type MemoryEntry = {
  id: string
  text: string
  createdAt: number
}

type MemoryState = {
  entries: MemoryEntry[]
}

const KEY = 'chat-demo:memories'
/** 记忆条目总数上限：超过后丢弃最旧的 */
const MAX_ENTRIES = 200

const readEntries = (): MemoryEntry[] => {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed
      .filter(
        (item): item is MemoryEntry =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as MemoryEntry).id === 'string' &&
          typeof (item as MemoryEntry).text === 'string'
      )
      .map((item) => ({
        id: item.id,
        text: item.text,
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      }))
  } catch {
    return []
  }
}

const writeEntries = (entries: MemoryEntry[]) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(entries))
  } catch {
    // 存储不可用时只保留内存中的状态
  }
}

export const useMemories = create<MemoryState>(() => ({ entries: readEntries() }))

export const addMemories = (texts: string[]) => {
  const existing = useMemories.getState().entries
  const known = new Set(existing.map((entry) => entry.text))
  const fresh = texts
    .map((text) => text.replace(/\s+/g, ' ').trim())
    .filter((text) => text.length > 0 && text.length <= 200 && !known.has(text))
    .map((text) => ({ id: createId(), text, createdAt: Date.now() }))
  if (fresh.length === 0) {
    return 0
  }
  const entries = [...fresh, ...existing].slice(0, MAX_ENTRIES)
  writeEntries(entries)
  useMemories.setState({ entries })
  return fresh.length
}

export const removeMemory = (id: string) => {
  const entries = useMemories.getState().entries.filter((entry) => entry.id !== id)
  writeEntries(entries)
  useMemories.setState({ entries })
}

export const clearMemories = () => {
  writeEntries([])
  useMemories.setState({ entries: [] })
}

/** 拼成 system prompt 的附加段；没有记忆时返回空串 */
export const formatMemories = (): string => {
  const entries = useMemories.getState().entries
  if (entries.length === 0) {
    return ''
  }
  return [
    '【长期记忆（来自之前对话的摘要，供参考）】',
    ...entries.map((entry) => `- ${entry.text}`),
  ].join('\n')
}
