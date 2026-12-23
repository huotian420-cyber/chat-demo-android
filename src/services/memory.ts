import { create } from 'zustand'
import { createId } from '../utils/id.js'
import { getDesktopBridge } from './desktop.js'

/**
 * 长期记忆：从对话摘要里提取的稳定信息（用户偏好、长期目标、已确认决策等）。
 *
 * 存储：localStorage 是缓存；真正的源是一份 Markdown 文件（memories.md）：
 * - 桌面端： userData/memories.md —— 启动时自动读取，文件改动后自动刷新进界面，删一行就删一条记忆
 * - 安卓：  用户在设置里挑一个 .md 文件（SAF 持久授权），之后每次启动自动读取、每次变动自动写回
 * 没有文件桥时（浏览器）只走 localStorage。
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

export const MEMORY_FILE_NAME = 'memories.md'

const HEADER = [
  '# DeepSeek Chat 长期记忆',
  '',
  '> 每行一条，以「- 」开头；应用会自动读取并写回这个文件。删掉一行等于删掉这条记忆。',
  '',
  '',
].join('\n')

const LIST_PREFIX = /^(?:[-*+•·]|\d+[.、)])\s*/

/** 解析记忆 Markdown：跳过注释/标题/代码块行，一行一条 */
export const parseMemoriesMarkdown = (text: string): string[] => {
  const out: string[] = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('>') || line.startsWith('<!--') || line.startsWith('```')) {
      continue
    }
    const cleaned = line.replace(LIST_PREFIX, '').trim()
    if (!cleaned || cleaned.length > 200) {
      continue
    }
    if (!out.includes(cleaned)) {
      out.push(cleaned)
    }
  }
  return out.slice(0, MAX_ENTRIES)
}

export const memoriesToMarkdown = (entries: MemoryEntry[]): string => {
  if (entries.length === 0) {
    return `${HEADER}`
  }
  return `${HEADER}${entries.map((entry) => `- ${entry.text}`).join('\n')}\n`
}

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

/** 文本列表 → 条目：已有条目保留原来的 id 与时间，新的用当前时间 */
const toEntries = (texts: string[], previous: MemoryEntry[]): MemoryEntry[] => {
  const known = new Map(previous.map((entry) => [entry.text, entry]))
  const now = Date.now()
  return texts.slice(0, MAX_ENTRIES).map((text) => {
    const existed = known.get(text)
    return existed ?? { id: createId(), text, createdAt: now }
  })
}

type NativeMemoryFile = {
  read?: () => Promise<{ text?: string | null; name?: string | null }>
  pick?: () => Promise<{ text?: string | null; name?: string | null }>
  write?: (options: { text: string }) => Promise<void>
  clear?: () => Promise<void>
}

const nativeMemoryFile = (): NativeMemoryFile | undefined =>
  (globalThis as { CapacitorNative?: { MemoryFile?: NativeMemoryFile } }).CapacitorNative?.MemoryFile

/** 当前平台上的记忆文件能力：desktop = 自动读写的固定文件；android = 用户指定的文件；null = 无 */
export const memoryFileKind = (): 'desktop' | 'android' | null => {
  const bridge = getDesktopBridge()
  if (bridge?.setMemoryMarkdown) {
    return 'desktop'
  }
  return nativeMemoryFile() ? 'android' : null
}

const writeMemoryFile = (entries: MemoryEntry[]) => {
  const text = memoriesToMarkdown(entries)
  try {
    const bridge = getDesktopBridge()
    if (bridge?.setMemoryMarkdown) {
      bridge.setMemoryMarkdown(text)
      return
    }
    void nativeMemoryFile()?.write?.({ text }).catch(() => {})
  } catch {
    // 写文件失败不影响内存里的记忆
  }
}

/** 首次创建 store：桌面端优先从 memories.md 读；文件还没有条目时退回 localStorage 里的旧记忆 */
const initialEntries = (): MemoryEntry[] => {
  const bridge = getDesktopBridge()
  if (bridge?.getMemoryMarkdown) {
    try {
      const text = bridge.getMemoryMarkdown()
      if (typeof text === 'string' && text.trim()) {
        const fromFile = toEntries(parseMemoriesMarkdown(text), [])
        if (fromFile.length > 0) {
          return fromFile
        }
      }
    } catch {
      // 读文件失败时退回 localStorage
    }
  }
  return readEntries()
}

export const useMemories = create<MemoryState>(() => ({ entries: initialEntries() }))

const commit = (entries: MemoryEntry[], persistFile = true) => {
  writeEntries(entries)
  useMemories.setState({ entries })
  if (persistFile) {
    writeMemoryFile(entries)
  }
}

// 桌面端：文件是源。没有文件但有旧记忆时把旧记忆搬进文件；文件被外部修改时刷新进界面
const desktopBridge = getDesktopBridge()
if (desktopBridge?.setMemoryMarkdown) {
  try {
    const fileText = desktopBridge.getMemoryMarkdown?.()
    // 文件还没有条目（空文件/只有标题）而 localStorage 里有旧记忆：迁移进文件
    if (parseMemoriesMarkdown(fileText ?? '').length === 0 && useMemories.getState().entries.length > 0) {
      desktopBridge.setMemoryMarkdown(memoriesToMarkdown(useMemories.getState().entries))
    }
    desktopBridge.onMemoryChanged?.((text) => {
      const entries = toEntries(parseMemoriesMarkdown(text), useMemories.getState().entries)
      commit(entries, false)
    })
  } catch {
    // 桥不可用时忽略
  }
}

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
  commit([...fresh, ...existing].slice(0, MAX_ENTRIES))
  return fresh.length
}

export const removeMemory = (id: string) => {
  commit(useMemories.getState().entries.filter((entry) => entry.id !== id))
}

export const clearMemories = () => {
  commit([])
}

/** 用一份 Markdown 替换全部记忆（导入 / 安卓选文件 / 外部修改） */
export const replaceMemoriesFromMarkdown = (text: string): number => {
  const entries = toEntries(parseMemoriesMarkdown(text), useMemories.getState().entries)
  commit(entries)
  return entries.length
}

export const getMemoriesMarkdown = (): string =>
  memoriesToMarkdown(useMemories.getState().entries)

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

/** 安卓：读取用户选过的记忆文件（没选过返回 null） */
export const readMemoryFile = async (): Promise<string | null> => {
  try {
    const result = await nativeMemoryFile()?.read?.()
    return typeof result?.text === 'string' ? result.text : null
  } catch {
    return null
  }
}

/** 安卓：让用户挑一个 .md 记忆文件，返回其内容（选过之后会记住） */
export const pickMemoryFile = async (): Promise<string | null> => {
  try {
    const result = await nativeMemoryFile()?.pick?.()
    return typeof result?.text === 'string' ? result.text : null
  } catch {
    return null
  }
}

/** 启动时把记忆文件读进内存（安卓异步读；桌面端在 store 初始化时已同步读过） */
export const initMemoryFromFile = async (): Promise<void> => {
  if (memoryFileKind() !== 'android') {
    return
  }
  const sync = async () => {
    const text = await readMemoryFile()
    if (typeof text === 'string' && text.trim()) {
      const current = memoriesToMarkdown(useMemories.getState().entries)
      // 只有内容真的变了才替换，避免每次切回前台都重建条目
      if (text.trim() !== current.trim()) {
        replaceMemoriesFromMarkdown(text)
      }
    } else {
      // 没选过文件（或文件为空）：把本地已有的记忆写出去，方便用户之后在文件里整理
      const existing = useMemories.getState().entries
      if (existing.length > 0) {
        writeMemoryFile(existing)
      }
    }
  }
  await sync()
  // 用户用别的编辑器改了 memories.md，切回应用时自动刷新
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void sync()
    }
  })
}

/** 安卓：解绑记忆文件（之后记忆只存在本地） */
export const unbindMemoryFile = async (): Promise<void> => {
  try {
    await nativeMemoryFile()?.clear?.()
  } catch {
    // 忽略
  }
}
