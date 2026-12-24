/**
 * Windows 桌面壳（Electron）暴露的能力。
 * 浏览器 / APK 里没有这个对象，所有调用都要先判断。
 */

export type DesktopSearchSource = {
  url: string
  title: string
  snippet: string
  publishedAt: string | null
  siteName: string
  siteIcon: string | null
}

export type DesktopSearchBackend = {
  id: string
  label: string
  enabled: boolean
  requiresKey: boolean
  hasKey: boolean
  baseURL: string
  defaultBaseURL: string
  optionalKey: boolean
}

export type DesktopSearchConfig = {
  mode: 'local' | 'builtin'
  enabledBackends: string[]
  numResults: number
  keys: Record<string, string>
  baseURLs: Record<string, string>
  backends: DesktopSearchBackend[]
}

export type DesktopBridge = {
  isDesktop: true
  platform: string
  search: (request: { query: string; maxResults?: number }) => Promise<{
    sources: DesktopSearchSource[]
    error?: string
  }>
  getSearchConfig: () => Promise<DesktopSearchConfig>
  setSearchConfig: (config: Partial<DesktopSearchConfig>) => Promise<DesktopSearchConfig>
  /** 读取一个网页的原始内容（主进程不受 CORS 限制）；正文提炼在渲染进程做 */
  readPage?: (url: string) => Promise<{ contentType?: string; body?: string; error?: string }>
  /** 桌面主进程持久化的设置（启动时同步读取；API Key 用系统安全存储加密） */
  getSettings?: () => Record<string, string | null>
  setSetting?: (key: string, value: string | null) => void
  /** 长期记忆的 Markdown 源文件（userData/memories.md）：同步读、异步写、外部改动推送 */
  getMemoryMarkdown?: () => string
  setMemoryMarkdown?: (text: string) => void
  onMemoryChanged?: (listener: (text: string) => void) => void
}

export const getDesktopBridge = (): DesktopBridge | null => {
  const bridge = (globalThis as { desktopBridge?: DesktopBridge }).desktopBridge
  return bridge?.isDesktop ? bridge : null
}
