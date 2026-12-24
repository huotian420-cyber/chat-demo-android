import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'
import { readApiBase, writeApiBase } from './apiBase.js'
import { getDesktopBridge } from './desktop.js'
import { DEFAULT_MODEL, DEFAULT_MODELS } from './model.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/** 本机设置，存 localStorage：API Key、语言、主题、位置、朗读音色、深度思考与智能搜索开关、侧边栏收起状态 */
type Settings = {
  apiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  /** 识图：附件里有图片时把图片直接发给视觉模型（不走 Files API，中转也能用） */
  vision: boolean
  /** 识图用的模型；官方文档：deepseek-flash 支持图片输入 */
  visionModel: string
  siderCollapsed: boolean
  /** 上下文窗口（token）：官方 Messages API 为 1,000,000，中转站可能更小 */
  contextWindow: number
  /** 是否自动压缩早期对话 */
  autoCompaction: boolean
  /** 自定义 API 地址（留空 = 官方 https://api.deepseek.com） */
  apiBaseUrl: string
  /** 搜索模式：local = 桌面端聚合搜索插件，builtin = DeepSeek 官方联网搜索 */
  searchMode: 'local' | 'builtin'
  /** 当前聊天模型：官方固定两种，中转站可填任意模型名 */
  model: string
  /** 从 GET /models 拉到的可选模型（含官方默认） */
  models: string[]
  /** 用户隐藏的模型：刷新列表时不再出现，可一键恢复 */
  hiddenModels: string[]
}
const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  vision: 'chat-demo:vision',
  visionModel: 'chat-demo:vision-model',
  siderCollapsed: 'chat-demo:sider-collapsed',
  contextWindow: 'chat-demo:context-window',
  autoCompaction: 'chat-demo:auto-compaction',
  apiBaseUrl: 'chat-demo:api-base-url',
  searchMode: 'chat-demo:search-mode',
  model: 'chat-demo:model',
  models: 'chat-demo:models',
  hiddenModels: 'chat-demo:hidden-models',
} as const

const read = (key: string) => {
  // 桌面端以主进程 settings.json 为准（它才保证跨启动持久化，API Key 加密存）
  const bridge = getDesktopBridge()
  if (bridge?.getSettings) {
    try {
      const main = bridge.getSettings()
      if (main && main[key] !== undefined && main[key] !== null) {
        return main[key]
      }
    } catch {
      // 主进程读失败时退回 localStorage
    }
  }
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
  try {
    getDesktopBridge()?.setSetting?.(key, value)
  } catch {
    // 主进程写失败不影响本次会话
  }
}

/**
 * 迁移：老版本只把设置写在 localStorage 里。桌面端启动时把本地已有、主进程还没有的键补写过去。
 * 在 main.tsx 里调用（此时 preload 的桌面桥已就绪）。
 */
export const migrateSettingsToDesktop = () => {
  const bridge = getDesktopBridge()
  if (!bridge?.getSettings || !bridge.setSetting) {
    return
  }
  let main: Record<string, string | null>
  try {
    main = bridge.getSettings() ?? {}
  } catch {
    return
  }
  const keys = [...Object.values(KEYS), 'chat-demo:api-base-url']
  for (const key of keys) {
    if (main[key] !== undefined) {
      continue
    }
    try {
      const value = localStorage.getItem(key)
      if (value !== null) {
        bridge.setSetting(key, value)
      }
    } catch {
      // 忽略单个键的迁移失败
    }
  }
}

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

/** 官方 Messages API 的上下文窗口为 1M token；允许用户按中转站能力调小 */
export const DEFAULT_CONTEXT_WINDOW = 1_000_000

const initialContextWindow = (): number => {
  const saved = Number(read(KEYS.contextWindow))
  return Number.isFinite(saved) && saved >= 32_000 ? saved : DEFAULT_CONTEXT_WINDOW
}

/** 桌面端默认用本地聚合搜索（修复后的搜索插件）；网页/安卓默认走官方联网搜索 */
const initialSearchMode = (): 'local' | 'builtin' => {
  const saved = read(KEYS.searchMode)
  if (saved === 'local' || saved === 'builtin') {
    return saved
  }
  return getDesktopBridge() ? 'local' : 'builtin'
}

const initialModel = (): string => read(KEYS.model)?.trim() || DEFAULT_MODEL

const readHiddenModels = (): string[] => {
  try {
    const saved: unknown = JSON.parse(read(KEYS.hiddenModels) ?? '[]')
    if (Array.isArray(saved)) {
      return [
        ...new Set(
          saved
            .filter((item): item is string => typeof item === 'string' && !!item.trim())
            .map((item) => item.trim())
        ),
      ]
    }
  } catch {
    // 坏数据按空处理
  }
  return []
}

const initialModels = (): string[] => {
  const hidden = new Set(readHiddenModels())
  try {
    const saved: unknown = JSON.parse(read(KEYS.models) ?? 'null')
    if (Array.isArray(saved)) {
      const ids = saved
        .filter((item): item is string => typeof item === 'string' && !!item.trim())
        .filter((item) => !hidden.has(item))
      if (ids.length > 0) {
        return ids
      }
    }
  } catch {
    // 坏数据按默认处理
  }
  const defaults = DEFAULT_MODELS.filter((item) => !hidden.has(item))
  return defaults.length > 0 ? defaults : [DEFAULT_MODEL]
}

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  search: read(KEYS.search) === 'true',
  /** 识图：默认关闭，按官方 App 的做法作为可选模式（输入框「识图」开关） */
  vision: read(KEYS.vision) === 'true',
  visionModel: read(KEYS.visionModel)?.trim() || 'deepseek-flash',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  contextWindow: initialContextWindow(),
  autoCompaction: read(KEYS.autoCompaction) !== 'false',
  apiBaseUrl: readApiBase(),
  searchMode: initialSearchMode(),
  model: initialModel(),
  models: initialModels(),
  hiddenModels: readHiddenModels(),
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

export const setApiKey = (apiKey: string | null) => {
  write(KEYS.apiKey, apiKey)
  useSettings.setState({ apiKey })
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}

export const setContextWindow = (contextWindow: number) => {
  const value = Math.max(32_000, Math.round(contextWindow))
  write(KEYS.contextWindow, String(value))
  useSettings.setState({ contextWindow: value })
}

export const setAutoCompaction = (autoCompaction: boolean) => {
  write(KEYS.autoCompaction, String(autoCompaction))
  useSettings.setState({ autoCompaction })
}

/** 自定义 API 基址：去掉末尾斜杠，留空表示官方地址 */
export const setApiBaseUrl = (apiBaseUrl: string) => {
  const apiBase = writeApiBase(apiBaseUrl)
  useSettings.setState({ apiBaseUrl: apiBase })
}

export const setSearchMode = (searchMode: 'local' | 'builtin') => {
  write(KEYS.searchMode, searchMode)
  useSettings.setState({ searchMode })
}

export const setVision = (vision: boolean) => {
  write(KEYS.vision, String(vision))
  useSettings.setState({ vision })
}

export const setVisionModel = (visionModel: string) => {
  const value = visionModel.trim() || 'deepseek-flash'
  write(KEYS.visionModel, value)
  useSettings.setState({ visionModel: value })
}

/** 当前聊天模型；传空串回到默认模型 */
export const setModel = (model: string) => {
  const value = model.trim() || DEFAULT_MODEL
  const state = useSettings.getState()
  const models = state.models.includes(value) ? state.models : [value, ...state.models]
  const hiddenModels = state.hiddenModels.filter((item) => item !== value)
  write(KEYS.model, value)
  write(KEYS.models, JSON.stringify(models))
  if (hiddenModels.length !== state.hiddenModels.length) {
    write(KEYS.hiddenModels, JSON.stringify(hiddenModels))
  }
  useSettings.setState({ model: value, models, hiddenModels })
}

/** 记录从接口拉到的模型列表（去重，保留顺序），并确保当前模型在列表里 */
export const setModels = (models: string[]) => {
  const state = useSettings.getState()
  const hidden = new Set(state.hiddenModels)
  const ids: string[] = []
  for (const item of models) {
    const id = item.trim()
    if (id && !ids.includes(id) && !hidden.has(id)) {
      ids.push(id)
    }
  }
  const current = state.model
  if (current && !hidden.has(current) && !ids.includes(current)) {
    ids.unshift(current)
  }
  write(KEYS.models, JSON.stringify(ids))
  useSettings.setState({ models: ids })
}

/** 从模型列表里隐藏一个模型；最后一个模型不允许隐藏。当前模型被隐藏时自动切到剩余的第一个 */
export const hideModel = (model: string): boolean => {
  const id = model.trim()
  const state = useSettings.getState()
  if (!id || !state.models.includes(id) || state.models.length <= 1) {
    return false
  }
  const models = state.models.filter((item) => item !== id)
  const hiddenModels = state.hiddenModels.includes(id)
    ? state.hiddenModels
    : [...state.hiddenModels, id]
  const nextModel = state.model === id ? models[0] : state.model
  write(KEYS.models, JSON.stringify(models))
  write(KEYS.hiddenModels, JSON.stringify(hiddenModels))
  if (nextModel !== state.model) {
    write(KEYS.model, nextModel)
  }
  useSettings.setState({ models, hiddenModels, model: nextModel })
  return true
}

/** 恢复所有被隐藏的模型（追加到当前列表末尾） */
export const restoreHiddenModels = () => {
  const state = useSettings.getState()
  if (state.hiddenModels.length === 0) {
    return
  }
  const models = [...state.models, ...state.hiddenModels.filter((id) => !state.models.includes(id))]
  write(KEYS.hiddenModels, '[]')
  write(KEYS.models, JSON.stringify(models))
  useSettings.setState({ hiddenModels: [], models })
}
