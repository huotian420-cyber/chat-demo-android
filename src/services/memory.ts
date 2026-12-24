import { create } from 'zustand'
import { createId } from '../utils/id.js'
import { getDesktopBridge } from './desktop.js'

/**
 * 长期记忆 + 上下文压缩摘要。
 *
 * 存储：localStorage 是缓存；真正的源是一份 Markdown 文件（memories.md）：
 * - 桌面端： userData/memories.md —— 启动时自动读取，文件改动后自动刷新进界面，删一行就删一条记忆
 * - 安卓：  用户在设置里挑一个 .md 文件（SAF 持久授权），之后每次启动自动读取、每次变动自动写回
 * 文件结构：
 *   # DeepSeek Chat 长期记忆
 *   - 每条长期记忆一行
 *   ## 对话摘要（自动压缩生成，仅供参考）
 *   ### 会话标题
 *   该会话被压缩的早期对话摘要
 * 没有文件桥时（浏览器）只走 localStorage。
 */

export type MemoryEntry = {
  id: string
  text: string
  createdAt: number
}

/** 自动压缩产生的会话摘要：按会话 id 存，写进同一个 Markdown 文件的「对话摘要」区 */
export type SummaryEntry = {
  id: string
  title: string
  updatedAt: number
  text: string
}

type MemoryState = {
  entries: MemoryEntry[]
  summaries: SummaryEntry[]
  /** 安卓：是否已绑定一个 .md 记忆文件（选过或新建过） */
  fileBound: boolean
}

const KEY = 'chat-demo:memories'
const SUMMARIES_KEY = 'chat-demo:context-summaries'
/** 记忆条目总数上限：超过后丢弃最旧的 */
const MAX_ENTRIES = 200
/** 摘要最多保留的会话数（按更新时间，最新的在前） */
const MAX_SUMMARIES = 50

export const MEMORY_FILE_NAME = 'memories.md'

const HEADER = [
  '# DeepSeek Chat 长期记忆',
  '',
  '> 每行一条，以「- 」开头；应用会自动读取并写回这个文件。删掉一行等于删掉这条记忆。',
  '',
  '',
].join('\n')

const SUMMARIES_HEADING = '## 对话摘要（自动压缩生成，仅供参考）'
const SUMMARY_ITEM_PREFIX = '### '

const LIST_PREFIX = /^(?:[-*+•·]|\d+[.、)])\s+/

/** 解析记忆 Markdown：列表行才算记忆；`## 对话摘要` 之后是各会话的压缩摘要 */
export const parseMemoriesMarkdown = (text: string): string[] => {
  const source = String(text ?? '')
  const cut = source.search(/^##\s+对话摘要/m)
  const memoryPart = cut >= 0 ? source.slice(0, cut) : source
  const out: string[] = []
  const loose: string[] = []
  for (const raw of memoryPart.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith('>') || line.startsWith('<!--') || line.startsWith('```')) {
      continue
    }
    if (LIST_PREFIX.test(line)) {
      const cleaned = line.replace(LIST_PREFIX, '').trim()
      if (cleaned && cleaned.length <= 200 && !out.includes(cleaned)) {
        out.push(cleaned)
      }
    } else {
      // 兼容旧格式（没有列表符号的一行一条）
      loose.push(line)
    }
  }
  if (out.length === 0 && loose.length > 0) {
    for (const line of loose) {
      if (line.length <= 200 && !out.includes(line)) {
        out.push(line)
      }
    }
  }
  return out.slice(0, MAX_ENTRIES)
}

/** 解析 `## 对话摘要` 区：每个 `### 标题` 起一段，后面是摘要正文 */
export const parseSummariesMarkdown = (text: string): SummaryEntry[] => {
  const source = String(text ?? '')
  const cut = source.search(/^##\s+对话摘要/m)
  if (cut < 0) {
    return []
  }
  const body = source.slice(cut)
  const lines = body.split(/\r?\n/)
  const out: SummaryEntry[] = []
  let current: { title: string; id: string | null; lines: string[] } | null = null
  const flush = () => {
    if (!current) {
      return
    }
    const summary = current.lines.join('\n').trim()
    if (summary) {
      out.push({
        id: current.id ?? `summary-${out.length}-${current.title}`,
        title: current.title || '对话',
        updatedAt: Date.now(),
        text: summary,
      })
    }
    current = null
  }
  for (const raw of lines.slice(1)) {
    if (raw.startsWith(SUMMARY_ITEM_PREFIX)) {
      flush()
      current = { title: raw.slice(SUMMARY_ITEM_PREFIX.length).trim(), id: null, lines: [] }
    } else if (current) {
      const idMatch = /^<!--\s*id:\s*([^\s>]+)\s*-->$/.exec(raw.trim())
      if (idMatch) {
        current.id = idMatch[1]
      } else {
        current.lines.push(raw)
      }
    }
  }
  flush()
  return out
}

const summariesToMarkdown = (summaries: SummaryEntry[]): string => {
  if (summaries.length === 0) {
    return ''
  }
  const blocks = summaries.map(
    (item) =>
      `${SUMMARY_ITEM_PREFIX}${item.title || '对话'}\n\n<!-- id: ${item.id} -->\n\n${item.text.trim()}\n`
  )
  return `\n${SUMMARIES_HEADING}\n\n${blocks.join('\n')}`
}

export const memoriesToMarkdown = (entries: MemoryEntry[], summaries: SummaryEntry[] = []): string => {
  const base =
    entries.length === 0 ? `${HEADER}` : `${HEADER}${entries.map((entry) => `- ${entry.text}`).join('\n')}\n`
  return `${base}${summariesToMarkdown(summaries)}`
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

const readSummaries = (): SummaryEntry[] => {
  try {
    const raw = localStorage.getItem(SUMMARIES_KEY)
    if (!raw) {
      return []
    }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed
      .filter(
        (item): item is SummaryEntry =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as SummaryEntry).id === 'string' &&
          typeof (item as SummaryEntry).text === 'string'
      )
      .map((item) => ({
        id: item.id,
        title: typeof item.title === 'string' ? item.title : '',
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : Date.now(),
        text: item.text,
      }))
  } catch {
    return []
  }
}

const writeSummaries = (summaries: SummaryEntry[]) => {
  try {
    localStorage.setItem(SUMMARIES_KEY, JSON.stringify(summaries))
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
  create?: (options: { text: string }) => Promise<{ text?: string | null; name?: string | null }>
  write?: (options: { text: string }) => Promise<void>
  clear?: () => Promise<void>
}

/** 安卓：在用户选的位置新建 memories.md，写入当前记忆，并绑定为自动读写的文件 */
export const createMemoryFile = async (): Promise<boolean> => {
  try {
    const api = nativeMemoryFile()
    if (!api?.create) {
      return false
    }
    const text = memoriesToMarkdown(useMemories.getState().entries, useMemories.getState().summaries)
    await api.create({ text })
    useMemories.setState({ fileBound: true })
    return true
  } catch {
    return false
  }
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

const writeMemoryFile = (entries: MemoryEntry[], summaries: SummaryEntry[]) => {
  const text = memoriesToMarkdown(entries, summaries)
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

/** 首次创建 store：桌面端优先从 memories.md 读；文件里没有任何内容时退回 localStorage 里的旧数据 */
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

const initialSummaries = (): SummaryEntry[] => {
  const bridge = getDesktopBridge()
  if (bridge?.getMemoryMarkdown) {
    try {
      const text = bridge.getMemoryMarkdown()
      const fromFile = parseSummariesMarkdown(text)
      if (fromFile.length > 0) {
        return fromFile
      }
    } catch {
      // 退回 localStorage
    }
  }
  return readSummaries()
}

export const useMemories = create<MemoryState>(() => ({
  entries: initialEntries(),
  summaries: initialSummaries(),
  fileBound: false,
}))

const commit = (
  entries: MemoryEntry[],
  summaries: SummaryEntry[] = useMemories.getState().summaries,
  persistFile = true
) => {
  writeEntries(entries)
  writeSummaries(summaries)
  useMemories.setState({ entries, summaries })
  if (persistFile) {
    writeMemoryFile(entries, summaries)
  }
}

// 桌面端：文件是源。没有文件但有旧记忆时把旧记忆搬进文件；文件被外部修改时刷新进界面
const desktopBridge = getDesktopBridge()
if (desktopBridge?.setMemoryMarkdown) {
  try {
    const fileText = desktopBridge.getMemoryMarkdown?.()
    // 文件还没有条目（空文件/只有标题）而 localStorage 里有旧记忆：迁移进文件
    if (parseMemoriesMarkdown(fileText ?? '').length === 0 && useMemories.getState().entries.length > 0) {
      desktopBridge.setMemoryMarkdown(
        memoriesToMarkdown(useMemories.getState().entries, useMemories.getState().summaries)
      )
    }
    desktopBridge.onMemoryChanged?.((text) => {
      const entries = toEntries(parseMemoriesMarkdown(text), useMemories.getState().entries)
      const summaries = parseSummariesMarkdown(text)
      commit(entries, summaries, false)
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
  const summaries = parseSummariesMarkdown(text)
  commit(entries, summaries)
  return entries.length
}

export const getMemoriesMarkdown = (): string =>
  memoriesToMarkdown(useMemories.getState().entries, useMemories.getState().summaries)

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

/**
 * 自动压缩后记录该会话的摘要：写进 memories.md 的「对话摘要」区。
 * 只做存档（方便用户查看/手工整理），不会作为长期记忆注入 system prompt。
 */
export const saveSessionSummary = (sessionId: string, title: string, text: string): void => {
  const trimmed = text.trim()
  if (!trimmed) {
    return
  }
  const existing = useMemories.getState().summaries.filter((item) => item.id !== sessionId)
  const next: SummaryEntry = {
    id: sessionId,
    title: title.trim() || '对话',
    updatedAt: Date.now(),
    text: trimmed,
  }
  commit(useMemories.getState().entries, [next, ...existing].slice(0, MAX_SUMMARIES))
}

/** 清除压缩状态时一并删掉存档的摘要 */
export const removeSessionSummary = (sessionId: string): void => {
  const existing = useMemories.getState().summaries
  if (!existing.some((item) => item.id === sessionId)) {
    return
  }
  commit(
    useMemories.getState().entries,
    existing.filter((item) => item.id !== sessionId)
  )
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
    if (typeof result?.text === 'string') {
      useMemories.setState({ fileBound: true })
      return result.text
    }
    return null
  } catch {
    return null
  }
}

const syncAndroidFile = async (initial: boolean) => {
  if (memoryFileKind() !== 'android') {
    return
  }
  let text: string | null = null
  try {
    const result = await nativeMemoryFile()?.read?.()
    if (result && typeof result.text === 'string') {
      text = result.text
    }
  } catch {
    text = null
  }
  if (text !== null) {
    // 已绑定文件
    useMemories.setState({ fileBound: true })
    if (text.trim()) {
      const current = memoriesToMarkdown(useMemories.getState().entries, useMemories.getState().summaries)
      // 只有内容真的变了才替换，避免每次切回前台都重建条目
      if (text.trim() !== current.trim()) {
        replaceMemoriesFromMarkdown(text)
      }
    } else {
      // 文件是空的（用户清了内容）：保持为空，不把旧记忆写回去
    }
    return
  }
  // 还没绑定文件：首次启动且本地已有记忆时，把内容写出去？不——没有绑定目标，只能等用户选或新建文件
  if (initial) {
    useMemories.setState({ fileBound: false })
  }
}

/** 安卓：绑定文件后从文件读一次 */
export const reloadBoundMemoryFile = async (): Promise<void> => {
  await syncAndroidFile(false)
}

/** 启动时把记忆文件读进内存（安卓异步读；桌面端在 store 初始化时已同步读过） */
export const initMemoryFromFile = async (): Promise<void> => {
  if (memoryFileKind() !== 'android') {
    return
  }
  await syncAndroidFile(true)
  // 用户用别的编辑器改了 memories.md，切回应用时自动刷新
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void syncAndroidFile(false)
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
  useMemories.setState({ fileBound: false })
}
