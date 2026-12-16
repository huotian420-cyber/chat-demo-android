import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import { normalizeLocation, type UserLocation } from './location.js'
import { readApiBase, writeApiBase } from './apiBase.js'
import { getDesktopBridge } from './desktop.js'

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
  siderCollapsed: boolean
  /** 上下文窗口（token）：官方 Messages API 为 1,000,000，中转站可能更小 */
  contextWindow: number
  /** 是否自动压缩早期对话 */
  autoCompaction: boolean
  /** 自定义 API 地址（留空 = 官方 https://api.deepseek.com） */
  apiBaseUrl: string
  /** 搜索模式：local = 桌面端聚合搜索插件，builtin = DeepSeek 官方联网搜索 */
  searchMode: 'local' | 'builtin'
}
const KEYS = {
  apiKey: 'chat-demo:api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
  contextWindow: 'chat-demo:context-window',
  autoCompaction: 'chat-demo:auto-compaction',
  apiBaseUrl: 'chat-demo:api-base-url',
  searchMode: 'chat-demo:search-mode',
} as const

const read = (key: string) => {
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

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
  contextWindow: initialContextWindow(),
  autoCompaction: read(KEYS.autoCompaction) !== 'false',
  apiBaseUrl: readApiBase(),
  searchMode: initialSearchMode(),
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
