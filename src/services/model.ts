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

/** 模型厂商分类：模型列表按厂商分组/筛选（中转站常常把几十家模型混在一起） */
export type ModelProvider = 'deepseek' | 'claude' | 'gpt' | 'gemini' | 'other'

export const MODEL_PROVIDERS: ModelProvider[] = ['deepseek', 'claude', 'gpt', 'gemini', 'other']

export const modelProvider = (id: string): ModelProvider => {
  const s = (id ?? '').trim().toLowerCase()
  if (s.startsWith('deepseek')) {
    return 'deepseek'
  }
  if (s.includes('claude') || s.includes('sonnet') || s.includes('opus') || s.includes('haiku')) {
    return 'claude'
  }
  if (s.includes('gpt') || /^o\d/.test(s) || s.includes('chatgpt') || s.includes('codex')) {
    return 'gpt'
  }
  if (s.includes('gemini')) {
    return 'gemini'
  }
  return 'other'
}

const PROVIDER_RANK: Record<ModelProvider, number> = {
  deepseek: 0,
  claude: 1,
  gpt: 2,
  gemini: 3,
  other: 4,
}

/** DeepSeek 自家模型排最前，其余按厂商、名称排序 */
export const sortModelsByProvider = (ids: string[]): string[] =>
  [...ids].sort((a, b) => {
    const rank = PROVIDER_RANK[modelProvider(a)] - PROVIDER_RANK[modelProvider(b)]
    return rank !== 0 ? rank : a.localeCompare(b)
  })

/** 取列表项里的模型 ID：优先 id，其次 model，最后才是 name（name 常常是显示名，不能和 id 一起都当模型） */
const readModelId = (item: unknown): string | null => {
  if (typeof item === 'string') {
    return item
  }
  if (!item || typeof item !== 'object') {
    return null
  }
  const record = item as Record<string, unknown>
  for (const key of ['id', 'model', 'name']) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) {
      return value
    }
  }
  return null
}

/** 解析 GET /models 的返回，兼容 OpenAI / Anthropic / 中转站的几种形状 */
export const parseModelIds = (payload: unknown): string[] => {
  const ids: string[] = []
  const push = (value: unknown) => {
    const id = readModelId(value)?.trim()
    if (id && !ids.includes(id)) {
      ids.push(id)
    }
  }
  if (Array.isArray(payload)) {
    for (const item of payload) {
      push(item)
    }
  } else if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    for (const key of ['data', 'models', 'items']) {
      const value = record[key]
      if (Array.isArray(value)) {
        for (const item of value) {
          push(item)
        }
      }
    }
  }
  return ids
}
