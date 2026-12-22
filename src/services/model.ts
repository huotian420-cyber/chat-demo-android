import { isOfficialApi } from './apiBase.js'

/** 默认模型与模型名判定：官方模型固定，中转站可以用同一个 Key 调很多模型。 */

export const DEFAULT_MODEL = 'deepseek-flash'

/** 首次使用、尚未从接口拉取过模型列表时展示的候选 */
export const DEFAULT_MODELS = ['deepseek-flash', 'deepseek-v4-pro']

/**
 * DeepSeek 自家模型名：只有它们才支持 DeepSeek 的扩展协议（deepseek_web_search / thinking 等）。
 * deepseek-v4.1-flash-1214 这类带日期的快照名以及 deepseek-v* 系列都算在内。
 */
const DEEPSEEK_MODEL_PATTERN = /^deepseek-(?:flash|pro|v\d|chat|reasoner)/i

/** 是否 DeepSeek 自家模型（按模型名判断，不区分请求走官方还是中转站） */
export const isDeepseekModel = (model: string | null | undefined): boolean =>
  DEEPSEEK_MODEL_PATTERN.test((model ?? '').trim())

/**
 * 是否走完整的 DeepSeek 扩展协议（safety_check / thinking / deepseek_web_search / title / latest_reminder）。
 * 必须同时满足：用的是 DeepSeek 自家模型 + 请求发往官方地址；
 * 中转站里的其它模型（gpt-*、claude-*、gemini-* 等）按标准 Anthropic 协议发送。
 */
export const isOfficialDeepseekModel = (model: string | null | undefined): boolean =>
  isDeepseekModel(model) && isOfficialApi()

/** 解析 GET /models 的返回，兼容 OpenAI / Anthropic / 中转站的几种形状 */
export const parseModelIds = (payload: unknown): string[] => {
  const ids: string[] = []
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim() && !ids.includes(value.trim())) {
      ids.push(value.trim())
    }
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      if (typeof item === 'string') {
        push(item)
      } else if (item && typeof item === 'object') {
        push((item as { id?: unknown }).id)
        push((item as { model?: unknown }).model)
        push((item as { name?: unknown }).name)
      }
    }
  } else if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    for (const key of ['data', 'models', 'items']) {
      const value = record[key]
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string') {
            push(item)
          } else if (item && typeof item === 'object') {
            push((item as { id?: unknown }).id)
            push((item as { model?: unknown }).model)
            push((item as { name?: unknown }).name)
          }
        }
      }
    }
  }
  return ids
}
