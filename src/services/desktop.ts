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
}

export const getDesktopBridge = (): DesktopBridge | null => {
  const bridge = (globalThis as { desktopBridge?: DesktopBridge }).desktopBridge
  return bridge?.isDesktop ? bridge : null
}
