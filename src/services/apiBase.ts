/**
 * API 地址解析：默认官方地址；用户可在设置里填中转站/兼容服务地址。
 *
 * 约定：
 * - 默认 https://api.deepseek.com → Anthropic 路径 /anthropic/v1/messages，模型 /models，语音 /v1/tools
 * - 填到 /anthropic 结尾 → 自动补 /v1/messages
 * - 填到 /v1 结尾 → 视为 Anthropic 兼容根（/v1/messages、/v1/models）
 * - 其它（含子路径的网关）→ 按官方结构补 /anthropic/v1
 */

import { getDesktopBridge } from './desktop.js'

const KEY = 'chat-demo:api-base-url'

export const DEFAULT_API_ORIGIN = __API_ORIGIN__

export const normalizeApiBase = (value: string): string => value.trim().replace(/\/+$/, '')

/** 当前地址是否官方 DeepSeek（默认地址或 api.deepseek.com） */
export const isOfficialApi = (): boolean => {
  try {
    const base = readApiBase()
    const url = new URL(base)
    return url.hostname === 'api.deepseek.com' || url.hostname.endsWith('.deepseek.com')
  } catch {
    return true
  }
}

export const readApiBase = (): string => {
  // 桌面端主进程的 settings.json 优先
  const bridge = getDesktopBridge()
  if (bridge?.getSettings) {
    try {
      const main = bridge.getSettings()
      const value = main?.[KEY]
      if (typeof value === 'string' && value.trim()) {
        return normalizeApiBase(value)
      }
    } catch {
      // 退回 localStorage
    }
  }
  try {
    return normalizeApiBase(localStorage.getItem(KEY) ?? '') || DEFAULT_API_ORIGIN
  } catch {
    return DEFAULT_API_ORIGIN
  }
}

export const writeApiBase = (value: string) => {
  const normalized = normalizeApiBase(value)
  try {
    if (!normalized || normalized === DEFAULT_API_ORIGIN) {
      localStorage.removeItem(KEY)
    } else {
      localStorage.setItem(KEY, normalized)
    }
  } catch {
    // 存储不可用时仅本次会话生效
  }
  try {
    const bridge = getDesktopBridge()
    bridge?.setSetting?.(KEY, normalized || '')
  } catch {
    // 主进程写失败不影响本次会话
  }
  return normalized || DEFAULT_API_ORIGIN
}

export type ApiUrls = {
  anthropicBase: string
  modelsBase: string
  toolsBase: string
}

export const resolveApiUrls = (base = readApiBase()): ApiUrls => {
  const normalized = normalizeApiBase(base) || DEFAULT_API_ORIGIN
  let anthropicBase: string
  let modelsBase: string
  let toolsBase: string

  if (/\/v1$/.test(normalized)) {
    anthropicBase = normalized
    modelsBase = normalized
    toolsBase = `${normalized}/tools`
  } else if (/\/anthropic\/v1$/.test(normalized)) {
    anthropicBase = normalized
    modelsBase = normalized.replace(/\/anthropic\/v1$/, '')
    toolsBase = `${modelsBase}/v1/tools`
  } else if (/\/anthropic$/.test(normalized)) {
    anthropicBase = `${normalized}/v1`
    modelsBase = normalized.replace(/\/anthropic$/, '')
    toolsBase = `${modelsBase}/v1/tools`
  } else {
    anthropicBase = `${normalized}/anthropic/v1`
    modelsBase = normalized
    toolsBase = `${normalized}/v1/tools`
  }

  return { anthropicBase, modelsBase, toolsBase }
}
