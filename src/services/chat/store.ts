import { create } from 'zustand'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { ApiError, streamMessage } from '../api/client.js'
import type { ChatModel, CreateMessageRequest } from '../api/types.js'
import {
  extractFileIds,
  getFileErrorCode,
  isContextLengthError,
  isRetryableApiError,
} from '../api/errors.js'
import {
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  uploadAttachment,
  useUploads,
} from '../attachments.js'
import { useSettings } from '../settings.js'
import { showToast } from '../../components/base/toastState.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import * as db from './db.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
} from './drafts.js'
import { createLatestReminder, locationName } from './latestReminder.js'
import {
  activeHistoryAfter,
  extractMemories,
  historyAfterMessage,
  localSummary,
  planCompaction,
  summarizeRounds,
  type ContextConfig,
} from './context.js'
import {
  addMemories,
  formatMemories,
  removeSessionSummary,
  saveSessionSummary,
} from '../memory.js'
import { getDesktopBridge } from '../desktop.js'
import { runLocalSearch } from '../localSearch.js'
import { describeImages, imageToDataUrl, LOCAL_VISION_ID, type VisionImage } from '../vision.js'
import { buildSearchQuery, needsWebSearch, SEARCH_GUIDANCE } from '../searchIntent.js'
import { DEFAULT_MODEL, isOfficialDeepseekModel } from '../model.js'
import {
  applyEvent,
  canContinueReply,
  getContextRounds,
  settleReply,
  toRequestMessages,
} from './reply.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionSummary,
  type UserMessage,
} from './types.js'

/** 默认模型；实际使用的模型由设置里的 model 决定（中转站可用同一个 Key 调很多模型） */
const MODEL: ChatModel = DEFAULT_MODEL
/** 当前选中的模型：设置里没选过就用默认 */
const selectedModel = (): ChatModel => useSettings.getState().model?.trim() || MODEL
/** 所有生成请求统一携带的助手身份说明 */
const SYSTEM_PROMPT = '该助手为DeepSeek，由深度求索公司创造。'
/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const SESSION_CACHE_LIMIT = 5
/** 安全审核固定开启，所有请求都走扩展模式 */
const SAFETY_CHECK = { level: 'high' } as const
/**
 * 服务端拒绝请求里的搜索工具（400）时返回 true。中转站报错文案五花八门，
 * 有的只说 "invalid request"；调用点已先排除了上下文超限和附件问题，这里只要 400 就当作
 * 工具被拒，降级重试一次不带 tools 的请求——重试还失败就把真实错误展示出来。
 */
const isToolRejectedError = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 400
/** 服务端判定 file_id 失效后，重新补传并重发的最多次数（不含首次请求） */
const FILE_RETRY_LIMIT = 2
/** 退避基数，第 n 次重试等待 2^n 倍；连续失败达到上限就放弃，把原始报错展示出来 */
const FILE_RETRY_BASE_DELAY = 1000
/** 流式增量提交到界面的最小间隔（毫秒）：合并高频 SSE 事件，避免每帧重解析整篇 Markdown */
const FLUSH_MIN_INTERVAL = 100
/** 自动压缩阈值：窗口的 60% 触发，保留最近 45% 原文（见 context.ts 顶部说明） */
const CONTEXT_THRESHOLD_RATIO = 0.6
const CONTEXT_RETAIN_RATIO = 0.45

const contextConfig = (): ContextConfig => ({
  windowTokens: useSettings.getState().contextWindow,
  thresholdRatio: CONTEXT_THRESHOLD_RATIO,
  retainRatio: CONTEXT_RETAIN_RATIO,
})

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

const sameSummary = (a: SessionSummary, b: SessionSummary) =>
  a.title === b.title && a.createdAt === b.createdAt && a.updatedAt === b.updatedAt

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

const trimSessionCache = () => {
  const state = get()
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= SESSION_CACHE_LIMIT) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - SESSION_CACHE_LIMIT))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', save)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', save)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model: selectedModel(),
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(m, 'stopped', session.updatedAt)
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const settled = settleInterrupted(normalizeSession(stored))
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    removeSessionSummary(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  const prepared = prepareDraftMessage(getDraft(targetSessionId), useUploads.getState().tasks)
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const session: Session = {
      id: createId(),
      title: '',
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      // 草稿附件已上传成功，每张图片都在上传前检查过长边，超限的已缩小。
      imageSizeChecked: isImage,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply()
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const reply = createReply()
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用当前模型和开关。
    model: previous.model ?? selectedModel(),
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index - 1), question })
}

type Request = { history: Message[]; question: UserMessage; prefix?: AssistantMessage }

/**
 * 将 serverId 写回所有引用同一附件的消息。传入 null 会清除超限旧图的 ID，触发补传。
 * 尺寸标记随有效 ID 保存，因为本地保留的是原图，刷新后可以直接复用已检查的上传副本。
 */
const saveServerIds = (sessionId: string, serverIds: ReadonlyMap<string, string | null>) => {
  if (serverIds.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => serverIds.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) => {
              const serverId = serverIds.get(file.id)
              return serverId === undefined
                ? file
                : { ...file, serverId, imageSizeChecked: file.isImage && serverId !== null }
            }),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件的服务端 id：已有直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (apiKey: string, file: FileAttachment): Promise<string | null> => {
  if (file.serverId) {
    return file.serverId
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done') {
    return task.serverId
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
  }
}

/**
 * 发送前补齐附件的 serverId。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有 serverId 的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试。
 */
const prepareFiles = async (sessionId: string, request: Request, signal: AbortSignal) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = useSettings.getState().apiKey ?? ''
  const serverIds = new Map<string, string>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回 serverId
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(getAbortReason(signal)), { once: true })
  })
  // 旧图片超限时先清除 ID，交给下方已有的附件补传流程。
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ]
  const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
  if (checked.size > 0) {
    saveServerIds(sessionId, checked)
    request = refreshRequest(sessionId, request)
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const serverId = await ensureServerId(apiKey, file)
      if (serverId && serverId !== file.serverId) {
        serverIds.set(file.id, serverId)
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveServerIds(sessionId, serverIds)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).reverse()) {
    for (const file of user.files) {
      if (!file.serverId && !serverIds.has(file.id) && !pending.has(file.id)) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    throwIfAborted(signal)
    try {
      const serverId = await Promise.race([ensureServerId(apiKey, file), aborted])
      if (serverId) {
        serverIds.set(file.id, serverId)
        saveServerIds(sessionId, new Map([[file.id, serverId]]))
      }
    } catch {
      throwIfAborted(signal)
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是 serverId
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
  }
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || file.serverId === LOCAL_VISION_ID || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/**
 * 上下文压缩：估算当前请求会超出阈值时，把较早的轮次交给模型压成摘要，
 * 写入 session.compaction；之后请求只带摘要 + 最近轮次原文。
 * 摘要同时提取长期记忆条目（memory.ts），压缩后关键信息不会丢。
 * 返回本次请求实际要发送的历史与摘要；压缩失败时原样返回，不阻断对话。
 */
const compactIfNeeded = async (
  sessionId: string,
  history: Message[],
  question: UserMessage,
  prefix: AssistantMessage | undefined,
  signal: AbortSignal
): Promise<{ history: Message[]; summary?: string; compacted: boolean }> => {
  const settings = useSettings.getState()
  const { summary: previousSummary, history: active } = activeHistoryAfter(
    history,
    getSession(sessionId)?.compaction
  )
  if (!settings.autoCompaction) {
    return { history: active, summary: previousSummary, compacted: false }
  }
  const plan = planCompaction(active, question, prefix, previousSummary, contextConfig())
  if (!plan.needed || plan.rounds.length === 0 || !plan.throughMessageId) {
    return { history: active, summary: previousSummary, compacted: false }
  }
  const apiKey = settings.apiKey ?? ''
  // 摘要用会话当前回答的模型；没有前缀时用设置里选中的模型
  const model = prefix?.model ?? selectedModel()
  try {
    const summary = await summarizeRounds({
      apiKey,
      model,
      previousSummary,
      rounds: plan.rounds,
      signal,
    })
    const throughMessageId = plan.throughMessageId
    updateSession(sessionId, (session) => ({
      ...session,
      compaction: {
        summary,
        throughMessageId,
        compactedRounds: plan.rounds.length,
        compactedAt: Date.now(),
      },
    }))
    persist(sessionId)
    // 自动压缩的摘要同步写进 memories.md 的「对话摘要」区（存档，方便查看/整理）
    saveSessionSummary(sessionId, getSession(sessionId)?.title ?? '', summary)
    // 从摘要提取长期记忆；失败不影响对话
    const memories = await extractMemories(summary, apiKey, model, signal)
    if (memories.length > 0) {
      addMemories(memories)
    }
    showToast({
      key: 'contextCompacted',
      params: { rounds: plan.rounds.length, memories: memories.length },
    })
    return {
      history: historyAfterMessage(active, throughMessageId),
      summary,
      compacted: true,
    }
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    // 模型摘要失败（含上下文已超窗口、请求发不出去）：退回本地截断，保证本轮能发出去
    const throughMessageId = plan.throughMessageId
    const summary = localSummary(plan.rounds, previousSummary)
    updateSession(sessionId, (current) => ({
      ...current,
      compaction: {
        summary,
        throughMessageId,
        compactedRounds: plan.rounds.length,
        compactedAt: Date.now(),
      },
    }))
    persist(sessionId)
    saveSessionSummary(sessionId, getSession(sessionId)?.title ?? '', summary)
    showToast({
      key: 'contextCompactedLocal',
      params: { rounds: plan.rounds.length },
    })
    return {
      history: historyAfterMessage(active, throughMessageId),
      summary,
      compacted: true,
    }
  }
}

/** 手动压缩：把当前会话较早的轮次压成摘要（设置页或上下文条按钮触发） */
export const compactSession = async (
  sessionId: string,
  options: { retainRatio?: number; preferLocal?: boolean } = {}
): Promise<boolean> => {
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId) || get().importingHistory) {
    return false
  }
  const visible = getVisibleMessages(session)
  const settings = useSettings.getState()
  const { summary: previousSummary, history: active } = activeHistoryAfter(
    visible,
    session.compaction
  )
  const config = contextConfig()
  // 手动压缩：默认保留最近 25% 窗口的原文，其余全部压掉
  const plan = planCompaction(active, undefined, undefined, previousSummary, {
    ...config,
    thresholdRatio: 0,
    retainRatio: options.retainRatio ?? 0.25,
  })
  if (plan.rounds.length === 0 || !plan.throughMessageId) {
    return false
  }
  const throughMessageId = plan.throughMessageId
  const apply = (summary: string) => {
    updateSession(sessionId, (current) => ({
      ...current,
      compaction: {
        summary,
        throughMessageId,
        compactedRounds: plan.rounds.length,
        compactedAt: Date.now(),
      },
    }))
    persist(sessionId)
    saveSessionSummary(sessionId, getSession(sessionId)?.title ?? '', summary)
  }
  // 本地兜底：不发任何请求，纯截断。上下文已爆时这是唯一一定能成功的路径。
  if (options.preferLocal) {
    const summary = localSummary(plan.rounds, previousSummary)
    apply(summary)
    showToast({
      key: 'contextCompactedLocal',
      params: { rounds: plan.rounds.length },
    })
    return true
  }
  const controller = new AbortController()
  try {
    const summary = await summarizeRounds({
      apiKey: settings.apiKey ?? '',
      model: selectedModel(),
      previousSummary,
      rounds: plan.rounds,
      signal: controller.signal,
    })
    apply(summary)
    const memories = await extractMemories(
      summary,
      settings.apiKey ?? '',
      selectedModel(),
      controller.signal
    )
    if (memories.length > 0) {
      addMemories(memories)
    }
    showToast({
      key: 'contextCompacted',
      params: { rounds: plan.rounds.length, memories: memories.length },
    })
    return true
  } catch {
    // 模型摘要失败（含上下文已超窗口、请求发不出去）：退回本地截断，保证压缩总能完成
    apply(localSummary(plan.rounds, previousSummary))
    showToast({
      key: 'contextCompactedLocal',
      params: { rounds: plan.rounds.length },
    })
    return true
  }
}

/** 清除压缩状态，恢复完整历史（下次请求会重新带上全部轮次） */
export const clearCompaction = (sessionId: string) => {
  const session = getSession(sessionId)
  if (!session?.compaction) {
    return
  }
  updateSession(sessionId, (current) => {
    const next: Session = { ...current }
    delete next.compaction
    return next
  })
  persist(sessionId)
  removeSessionSummary(sessionId)
}

/**
 * 上下文已经超窗口、自动压缩也没能触发时（例如用户关了自动压缩、或估算偏小低估了 token）
 * 的应急压缩：不再调用模型（请求本身发不出去），直接本地截断早期轮次。
 * 只保留最近 15% 窗口的原文，返回压缩后要发送的历史与摘要。
 */
const emergencyCompact = (
  sessionId: string,
  history: Message[],
  previousSummary: string | undefined
): { history: Message[]; summary?: string; compacted: boolean } => {
  const active = activeHistoryAfter(history, getSession(sessionId)?.compaction).history
  const plan = planCompaction(active, undefined, undefined, previousSummary, {
    ...contextConfig(),
    thresholdRatio: 0,
    retainRatio: 0.15,
  })
  if (plan.rounds.length === 0 || !plan.throughMessageId) {
    return { history: active, summary: previousSummary, compacted: false }
  }
  const summary = localSummary(plan.rounds, previousSummary)
  const throughMessageId = plan.throughMessageId
  updateSession(sessionId, (session) => ({
    ...session,
    compaction: {
      summary,
      throughMessageId,
      compactedRounds: plan.rounds.length,
      compactedAt: Date.now(),
    },
  }))
  persist(sessionId)
  saveSessionSummary(sessionId, getSession(sessionId)?.title ?? '', summary)
  showToast({
    key: 'contextCompactedLocal',
    params: { rounds: plan.rounds.length },
  })
  return { history: historyAfterMessage(active, throughMessageId), summary, compacted: true }
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      FILE_RETRY_BASE_DELAY * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量按动画帧刷新内存，完成、失败或停止后落盘。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  let frame = 0
  // 上次提交界面/落盘的时间：流式增量按帧合并，但最多 FLUSH_MIN_INTERVAL 一次，
  // 长回答时不至于每帧都重新解析整篇 Markdown。
  let lastFlush = 0
  const flush = () => {
    cancelAnimationFrame(frame)
    frame = 0
    lastFlush = performance.now()
    updateReply(sessionId, reply)
  }
  const scheduleFlush = () => {
    const wait = FLUSH_MIN_INTERVAL - (performance.now() - lastFlush)
    if (wait <= 0) {
      flush()
      return
    }
    frame ||= requestAnimationFrame(() => {
      frame = 0
      setTimeout(flush, Math.max(0, FLUSH_MIN_INTERVAL - (performance.now() - lastFlush)))
    })
  }
  streamFlushes.set(sessionId, flush)

  try {
    let emergencyTried = false
    // 中转站拒绝 DeepSeek 官方搜索工具后，改走本地聚合搜索；没有桥时退回不带工具回答
    let searchToolsRejected = false
    let localFallbackTried = false
    let searchToolsOn = false
    // 是否真的需要联网搜索：不再「只要开关开着每条都搜」。
    // 角色扮演/续写/闲聊不搜；只有明确要求搜索或问题依赖时效信息才搜（见 searchIntent.ts）。
    const wantsSearch = initial.search === true && needsWebSearch(request.question.content)
    // 本地聚合搜索不一定用原话当搜索词：提炼成短查询（天气带城市和日期）
    const localSearchQuery = wantsSearch
      ? buildSearchQuery(
          request.question.content,
          locationName(useSettings.getState().location, useSettings.getState().locale)
        )
      : ''
    // 桌面端/安卓本地聚合搜索：本轮要搜且存在桥时，用本地插件搜索结果替代官方 web_search。
    // 「官方联网搜索」声明的 deepseek_web_search 是 DeepSeek 服务端工具——**只有发到官方地址才会被执行**。
    // 实测 initapi 中转（deepseek-v4.1-flash-1214 / deepseek-flash）会把该工具转成标准的客户端
    // tool_use（input 为空或仅 query），由调用方自己执行；我们没有客户端工具执行器，结果就是模型
    // 停在「该搜一下」的思考里、永远不出搜索结果。所以中转模型（无论是否 DeepSeek 家族）统一走本地聚合。
    const desktop = getDesktopBridge()
    const searchMode = useSettings.getState().searchMode
    const requestedModel = initial.model ?? selectedModel()
    let useLocalSearch =
      !!desktop &&
      wantsSearch &&
      (searchMode === 'local' || !isOfficialDeepseekModel(requestedModel))
    let localSearchPrompt = ''
    let localSearchDone = false
    for (let attempt = 0; ; attempt += 1) {
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      let deepseek = false
      let webSearch = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal)
        preparing = false
        // 识图模式：带图片的提问先把图片交给视觉模型看图，拿到的文字描述挂到用户消息上，
        // 后面的请求（含重试/重发）都带上它；不进入界面展示，也不重复调视觉模型。
        if (useSettings.getState().vision && !prepared.question.visionText) {
          const images = prepared.question.files.filter(
            (file) => file.isImage && file.serverId === LOCAL_VISION_ID
          )
          if (images.length > 0) {
            const visionModel = useSettings.getState().visionModel
            const payload: VisionImage[] = []
            for (const image of images) {
              const blob = await db.loadFile(image.id)
              if (blob) {
                payload.push({ name: image.name, dataUrl: await imageToDataUrl(blob) })
              }
            }
            if (payload.length > 0) {
              showToast({ key: 'visionReading', params: { count: payload.length } })
              const outcome = await describeImages(
                useSettings.getState().apiKey ?? '',
                visionModel,
                payload,
                prepared.question.content,
                controller.signal
              )
              if (controller.signal.aborted) {
                reply = settleReply(reply, 'stopped', Date.now())
                break
              }
              if (outcome.error) {
                showToast({
                  key: 'visionFailed',
                  params: { model: visionModel, message: outcome.error.slice(0, 80) },
                })
              } else {
                const visionText = outcome.text
                updateSession(sessionId, (session) => ({
                  ...session,
                  messages: session.messages.map((message) =>
                    message.id === prepared.question.id && message.role === 'user'
                      ? { ...message, visionText }
                      : message
                  ),
                }))
                persist(sessionId)
                prepared.question = { ...prepared.question, visionText }
              }
            }
          }
        }
        // 超阈值时先把较早轮次压成摘要（失败不阻断，退回原历史）
        const compacted = await compactIfNeeded(
          sessionId,
          prepared.history,
          prepared.question,
          prepared.prefix,
          controller.signal
        )
        if (useLocalSearch && !localSearchDone) {
          localSearchDone = true
          try {
            const outcome = await runLocalSearch(localSearchQuery)
            if (outcome.blocks.length > 0) {
              localSearchPrompt = outcome.prompt
              // 把合成的搜索步骤块放到回复开头，复用现有的搜索时间线与来源渲染
              reply = { ...reply, blocks: [...reply.blocks, ...outcome.blocks] }
              updateReply(sessionId, reply)
            } else if (outcome.error) {
              showToast({ key: 'localSearchFailed', params: { message: outcome.error.slice(0, 80) } })
            }
          } catch (error) {
            // 本地搜索失败不阻断对话，但要让用户知道搜索没跑起来（而不是悄悄回答）
            showToast({
              key: 'localSearchFailed',
              params: { message: error instanceof Error ? error.message.slice(0, 80) : String(error) },
            })
          }
        }
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)
        const messages = toRequestMessages(
          compacted.history,
          prepared.question,
          prepared.prefix,
          initial.thinking ?? false,
          latestReminder,
          !isOfficialDeepseekModel(initial.model ?? selectedModel())
        )
        const memoryText = formatMemories()
        const summaryText = compacted.summary
          ? `【更早对话的摘要】\n${compacted.summary}`
          : ''
        // 官方联网搜索时给模型的规则：别每条都搜、别在角色扮演里搜、搜一次就够
        const searchGuide = wantsSearch && !useLocalSearch ? SEARCH_GUIDANCE : ''
        const system = [SYSTEM_PROMPT, summaryText, memoryText, localSearchPrompt, searchGuide]
          .filter(Boolean)
          .join('\n\n')
        const model = initial.model ?? selectedModel()
        // DeepSeek 扩展协议（thinking / safety_check / title / latest_reminder）只在官方地址上发；
        // 中转站里的 DeepSeek 模型（如 deepseek-v4.1-flash-1214）仍可带上官方 web_search 工具，
        // 由中转站转发给上游执行——否则「官方联网搜索」在手机中转模型上永远不会触发。
        deepseek = isOfficialDeepseekModel(model)
        webSearch = wantsSearch && !useLocalSearch
        // DeepSeek 服务端工具只在官方地址上发（中转会把它们当客户端工具，见上面的说明）。
        // 非官方地址如果连本地聚合也用不了（浏览器、没有桥），就干脆不带工具，只做普通回答。
        searchToolsOn = deepseek && webSearch && !searchToolsRejected
        const events = streamMessage(
          useSettings.getState().apiKey ?? '',
          {
            model,
            system,
            messages,
            // 标准 Anthropic 协议必填 max_tokens；DeepSeek 扩展接口不要求，保持原样不传
            ...(deepseek ? {} : { max_tokens: 8192 }),
            ...(deepseek ? { thinking: { type: initial.thinking ? 'enabled' : 'disabled' } } : {}),
            ...(deepseek ? { safety_check: SAFETY_CHECK } : {}),
            ...(deepseek || searchToolsOn ? { tools: serverTools(searchToolsOn) } : {}),
            ...(deepseek && titleRequests.has(controller) ? { title: { enabled: true } } : {}),
          },
          controller.signal
        )
        const blockIndexes = new Map<number, number>()
        for await (const event of events) {
          receivedContent ||= event.type === 'content_block_start'
          if (
            event.type === 'message_delta' &&
            (event.delta.stop_reason === 'end_turn' || event.delta.stop_reason === 'max_tokens') &&
            event.delta.title?.trim() &&
            titleRequests.has(controller) &&
            !controller.signal.aborted &&
            !get().importingHistory
          ) {
            const title = event.delta.title.trim()
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
            titleRequests.delete(controller)
          }
          reply = applyEvent(reply, event, Date.now(), blockIndexes)
          if (document.visibilityState === 'hidden') {
            flush()
          } else {
            scheduleFlush()
          }
        }
        reply = settleReply(reply, 'done', Date.now())
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        if (
          attempt < FILE_RETRY_LIMIT &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        // 上下文超限（400/413）：本地截断早期轮次后重发一次。用户可能关了自动压缩，
        // 或估算比服务端实际计费小，所以这里不依赖估算，服务端说了算。
        if (
          isContextLengthError(error) &&
          !emergencyTried &&
          !receivedContent &&
          !controller.signal.aborted
        ) {
          emergencyTried = true
          const session = getSession(sessionId)
          if (session) {
            const visible = getVisibleMessages(session)
            const previous = session.compaction?.summary
            const next = emergencyCompact(sessionId, visible, previous)
            if (next.compacted) {
              reply = { ...reply, status: 'pending', error: undefined, blocks: reply.blocks }
              updateReply(sessionId, reply)
              continue
            }
          }
        }
        // 中转站不认识 searchToolsOn 下发的 tools（报错文案各异，如 tools not supported / unknown tool），
        // 先不带工具重试一次，避免整轮直接失败；教训是搜索工具只在中转显式支持时才生效。
        if (
          searchToolsOn &&
          !searchToolsRejected &&
          !receivedContent &&
          isToolRejectedError(error)
        ) {
          searchToolsRejected = true
          // 有桥就改用本地聚合搜索（更容易拿到真实结果），没有再退回不带工具回答
          if (desktop && !localSearchDone && !localFallbackTried) {
            localFallbackTried = true
            useLocalSearch = true
            localSearchDone = false
            showToast({ key: 'searchToolsRejectedFallback' })
            continue
          }
          await waitForRetry(attempt, controller.signal)
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          showToast({ key: 'searchToolsRejected' })
          continue
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    cancelAnimationFrame(frame)
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
  }
}



