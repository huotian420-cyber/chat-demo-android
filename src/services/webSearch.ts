import { createUnifiedSearchProvider } from '../websearch/lib/provider.js'
import { createSearchCache } from '../websearch/lib/cache.js'
import { exaBackend } from '../websearch/lib/backends/exa.js'
import { parallelBackend } from '../websearch/lib/backends/parallel.js'
import { ddgBackend } from '../websearch/lib/backends/ddg.js'
import { searxngBackend } from '../websearch/lib/backends/searxng.js'
import { braveBackend } from '../websearch/lib/backends/brave.js'
import { tavilyBackend } from '../websearch/lib/backends/tavily.js'
import { serperBackend } from '../websearch/lib/backends/serper.js'
import { mojeekBackend } from '../websearch/lib/backends/mojeek.js'
import { perplexityBackend } from '../websearch/lib/backends/perplexity.js'
import { deepseekApiBackend } from '../websearch/lib/backends/deepseek-api.js'
import type { DesktopBridge, DesktopSearchConfig, DesktopSearchSource } from './desktop.js'

/**
 * 安卓（WebView）里的本地聚合搜索。
 *
 * 与桌面版同一个插件内核（src/websearch/lib），区别只在传输层：
 * - 桌面版在 Electron 主进程里跑，走 node:http 与系统代理
 * - 这里在 WebView 里跑，走 fetch，被 CORS 挡下时由 CapacitorHttp 原生请求兜底
 *
 * 设置（后端开关 / Key / Base URL）存 localStorage，由设置页读写。
 */

const CONFIG_KEY = 'chat-demo:websearch-config'

const OPTIONAL_KEY_IDS = new Set(['searxng', 'exa', 'firecrawl', 'tinyfish'])

export const BACKENDS: Record<string, typeof exaBackend> = {
  exa: exaBackend,
  parallel: parallelBackend,
  ddg: ddgBackend,
  searxng: searxngBackend,
  brave: braveBackend,
  tavily: tavilyBackend,
  serper: serperBackend,
  mojeek: mojeekBackend,
  perplexity: perplexityBackend,
  deepseekApi: deepseekApiBackend,
}

const DEFAULT_KEY_ENV: Record<string, string> = {
  brave: 'BRAVE_API_KEY',
  tavily: 'TAVILY_API_KEY',
  serper: 'SERPER_API_KEY',
  mojeek: 'MOJEEK_API_KEY',
  perplexity: 'PERPLEXITY_API_KEY',
  deepseekApi: 'DEEPSEEK_API_KEY',
}

const DEFAULT_BASE_URLS: Record<string, string> = {
  exa: 'https://mcp.exa.ai/mcp',
  parallel: 'https://search.parallel.ai/mcp',
  ddg: 'https://html.duckduckgo.com/html/',
  searxng: 'https://searx.be',
  brave: 'https://api.search.brave.com/res/v1/web/search',
  tavily: 'https://api.tavily.com/search',
  serper: 'https://google.serper.dev/search',
  mojeek: 'https://api.mojeek.com/search',
  perplexity: 'https://api.perplexity.ai/search',
  deepseekApi: 'https://api.deepseek.com/v1/tools',
}

const LABELS: Record<string, string> = {
  exa: 'Exa（MCP，免 Key）',
  parallel: 'Parallel（MCP，免 Key）',
  ddg: 'DuckDuckGo（HTML，兜底）',
  searxng: 'SearXNG（元搜索，免 Key）',
  brave: 'Brave Search（需 Key）',
  tavily: 'Tavily（需 Key）',
  serper: 'Serper.dev（需 Key）',
  mojeek: 'Mojeek（需 Key）',
  perplexity: 'Perplexity（需 Key）',
  deepseekApi: 'DeepSeek 搜索 API（需 Key，按次计费）',
}

const DEFAULT_ENABLED = ['exa', 'parallel', 'ddg']

type StoredConfig = {
  enabledBackends: string[]
  numResults: number
  keys: Record<string, string>
  baseURLs: Record<string, string>
}

const readConfig = (): StoredConfig => {
  try {
    const raw = localStorage.getItem(CONFIG_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredConfig>
      return {
        enabledBackends:
          Array.isArray(parsed.enabledBackends) && parsed.enabledBackends.length > 0
            ? parsed.enabledBackends.filter((id) => Object.hasOwn(BACKENDS, id))
            : [...DEFAULT_ENABLED],
        numResults: Number(parsed.numResults) || 8,
        keys: parsed.keys ?? {},
        baseURLs: parsed.baseURLs ?? {},
      }
    }
  } catch {
    // 坏数据按默认处理
  }
  return { enabledBackends: [...DEFAULT_ENABLED], numResults: 8, keys: {}, baseURLs: {} }
}

const writeConfig = (config: StoredConfig) => {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(config))
  } catch {
    // 存储不可用时仅本次会话生效
  }
}

const cache = createSearchCache({ ttlMs: 900_000, maxEntries: 60 })

/** 某些旧版 WebView 没有 AbortSignal.any，做一个最小兼容实现 */
const ensureAbortSignalAny = () => {
  const Ctor = globalThis.AbortSignal as (typeof AbortSignal & { any?: (signals: AbortSignal[]) => AbortSignal }) | undefined
  if (!Ctor) {
    return
  }
  if (typeof Ctor.any !== 'function') {
    Ctor.any = (signals: AbortSignal[]): AbortSignal => {
      const controller = new AbortController()
      const abort = (signal: AbortSignal) => {
        if (!controller.signal.aborted) {
          controller.abort((signal as { reason?: unknown }).reason)
        }
      }
      for (const signal of signals) {
        if (signal.aborted) {
          abort(signal)
          return controller.signal
        }
        signal.addEventListener('abort', () => abort(signal), { once: true })
      }
      return controller.signal
    }
  }
  // 旧 WebView 也可能没有 AbortSignal.timeout（mcp-client 内部会用）
  if (typeof Ctor.timeout !== 'function') {
    ;(Ctor as typeof AbortSignal & { timeout?: (ms: number) => AbortSignal }).timeout = (
      ms: number
    ): AbortSignal => {
      const controller = new AbortController()
      const timer = setTimeout(
        () => controller.abort(new DOMException('timeout', 'TimeoutError')),
        ms
      )
      controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
      return controller.signal
    }
  }
}

ensureAbortSignalAny()

const resolveBackendOptions = (config: StoredConfig) => {
  const backends: Record<string, Record<string, unknown>> = {}
  for (const id of Object.keys(BACKENDS)) {
    const key = String(config.keys[id] ?? '').trim()
    const baseURL = String(config.baseURLs[id] ?? '').trim() || DEFAULT_BASE_URLS[id]
    backends[id] = {
      apiKeyEnv: DEFAULT_KEY_ENV[id],
      baseURL,
      resolveApiKey: async () => key || undefined,
      safeSearch: true,
      requiresKey: DEFAULT_KEY_ENV[id] !== undefined && !OPTIONAL_KEY_IDS.has(id),
      optionalKey: OPTIONAL_KEY_IDS.has(id),
    }
  }
  return backends
}

const buildProviderOptions = (config: StoredConfig) => {
  const backends = resolveBackendOptions(config)
  return {
    enabledBackends: config.enabledBackends,
    numResults: config.numResults,
    concurrency: 4,
    backendTimeoutMs: 15000,
    dedupStrategy: 'url',
    rerank: false,
    resultHeader: false,
    resultTelemetry: false,
    queryShaping: true,
    multiQueryEnabled: false,
    deepCoverage: false,
    cacheEnabled: true,
    cacheTtlS: 900,
    timeSensitiveCacheTtlS: 300,
    breakerEnabled: true,
    breakerThreshold: 3,
    breakerCooldownMs: 60000,
    historyEnabled: false,
    includeDomains: [],
    excludeDomains: [],
    filters: {},
    cacheKeyFields: {},
    backendCacheKeyFields: {},
    backends,
  }
}

const ctx = {
  logger: { debug() {}, warn() {} },
  get() {
    return undefined
  },
}

let provider: ReturnType<typeof createUnifiedSearchProvider> | null = null
let providerSignature = ''

const getProvider = (config: StoredConfig) => {
  const signature = JSON.stringify(config)
  if (!provider || signature !== providerSignature) {
    providerSignature = signature
    provider = createUnifiedSearchProvider({
      ctx,
      resolveOptions: () => buildProviderOptions(config),
      backends: BACKENDS,
      cache,
      history: { record() {} },
    })
  }
  return provider
}

const toSources = (sources: { url: string; title?: string; snippet?: string; publishedAt?: string | null; siteName?: string; siteIcon?: string | null }[]): DesktopSearchSource[] =>
  sources.map((source) => ({
    url: source.url,
    title: source.title || source.url,
    snippet: source.snippet ?? '',
    publishedAt: source.publishedAt ?? null,
    siteName: source.siteName ?? '',
    siteIcon: source.siteIcon ?? null,
  }))

/** 构造与桌面桥同形的对象；APK 里由 installNativeBridge 挂到 globalThis */
export const createWebSearchBridge = (): DesktopBridge => {
  return {
    isDesktop: true,
    platform: 'android',
    async search({ query, maxResults }) {
      const text = String(query ?? '').trim()
      if (!text) {
        return { sources: [] }
      }
      const config = readConfig()
      const limit = Math.max(1, Math.min(20, Number(maxResults) || config.numResults || 8))
      try {
        const result = await getProvider(config).search(
          { query: text, maxResults: limit },
          new AbortController().signal
        )
        return { sources: toSources(result.sources ?? []) }
      } catch (error) {
        return {
          sources: [],
          error: error instanceof Error ? error.message : String(error),
        }
      }
    },
    async getSearchConfig(): Promise<DesktopSearchConfig> {
      const config = readConfig()
      return {
        mode: 'local',
        enabledBackends: config.enabledBackends,
        numResults: config.numResults,
        keys: config.keys,
        baseURLs: config.baseURLs,
        backends: Object.keys(BACKENDS).map((id) => ({
          id,
          label: LABELS[id] ?? id,
          enabled: config.enabledBackends.includes(id),
          requiresKey: DEFAULT_KEY_ENV[id] !== undefined && !OPTIONAL_KEY_IDS.has(id),
          hasKey: Boolean(String(config.keys[id] ?? '').trim()),
          baseURL: config.baseURLs[id] ?? '',
          defaultBaseURL: DEFAULT_BASE_URLS[id] ?? '',
          optionalKey: OPTIONAL_KEY_IDS.has(id),
        })),
      }
    },
    async setSearchConfig(patch: Partial<DesktopSearchConfig>): Promise<DesktopSearchConfig> {
      const current = readConfig()
      const next: StoredConfig = {
        enabledBackends:
          Array.isArray(patch.enabledBackends) && patch.enabledBackends.length > 0
            ? patch.enabledBackends.filter((id) => Object.hasOwn(BACKENDS, id))
            : current.enabledBackends,
        numResults: Number(patch.numResults) || current.numResults,
        keys: { ...current.keys, ...(patch.keys ?? {}) },
        baseURLs: { ...current.baseURLs, ...(patch.baseURLs ?? {}) },
      }
      writeConfig(next)
      providerSignature = ''
      const bridgeInstance = createWebSearchBridge()
      return bridgeInstance.getSearchConfig()
    },
  }
}

