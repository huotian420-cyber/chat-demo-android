// Search service for the Windows desktop build.
// Wraps the unified search provider from the patched @240xu/dsh-websearch
// (desktop/websearch/lib) so it can run inside the Electron main process
// without the DSH host.

import path from 'node:path'
import fs from 'node:fs'
import { createUnifiedSearchProvider } from './websearch/lib/provider.js'
import { createSearchCache } from './websearch/lib/cache.js'
import { exaBackend } from './websearch/lib/backends/exa.js'
import { parallelBackend } from './websearch/lib/backends/parallel.js'
import { ddgBackend } from './websearch/lib/backends/ddg.js'
import { searxngBackend } from './websearch/lib/backends/searxng.js'
import { braveBackend } from './websearch/lib/backends/brave.js'
import { tavilyBackend } from './websearch/lib/backends/tavily.js'
import { serperBackend } from './websearch/lib/backends/serper.js'
import { mojeekBackend } from './websearch/lib/backends/mojeek.js'
import { deepseekBackend, anthropicBackend } from './websearch/lib/backends/anthropic-like.js'
import { openaiBackend } from './websearch/lib/backends/openai.js'
import { arkBackend } from './websearch/lib/backends/ark.js'
import { firecrawlBackend } from './websearch/lib/backends/firecrawl.js'
import { tinyfishBackend } from './websearch/lib/backends/tinyfish.js'
import { perplexityBackend } from './websearch/lib/backends/perplexity.js'
import { deepseekApiBackend } from './websearch/lib/backends/deepseek-api.js'

export const BACKENDS = {
  exa: exaBackend,
  parallel: parallelBackend,
  ddg: ddgBackend,
  searxng: searxngBackend,
  brave: braveBackend,
  tavily: tavilyBackend,
  serper: serperBackend,
  mojeek: mojeekBackend,
  deepseek: deepseekBackend,
  anthropic: anthropicBackend,
  openai: openaiBackend,
  ark: arkBackend,
  firecrawl: firecrawlBackend,
  tinyfish: tinyfishBackend,
  perplexity: perplexityBackend,
  deepseekApi: deepseekApiBackend,
}

export const DEFAULT_ENABLED = ['exa', 'parallel', 'ddg', 'searxng']

export const DEFAULT_KEY_ENV = {
  deepseek: 'DEEPSEEK_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
  ark: 'ARK_API_KEY',
  brave: 'BRAVE_API_KEY',
  tavily: 'TAVILY_API_KEY',
  serper: 'SERPER_API_KEY',
  mojeek: 'MOJEEK_API_KEY',
  exa: 'EXA_API_KEY',
  firecrawl: 'FIRECRAWL_API_KEY',
  tinyfish: 'TINYFISH_API_KEY',
  perplexity: 'PERPLEXITY_API_KEY',
  searxng: 'SEARXNG_API_KEY',
}

export const DEFAULT_BASE_URLS = {
  exa: 'https://mcp.exa.ai/mcp',
  parallel: 'https://search.parallel.ai/mcp',
  ddg: 'https://html.duckduckgo.com/html/',
  searxng: 'https://searx.be',
  brave: 'https://api.search.brave.com/res/v1/web/search',
  tavily: 'https://api.tavily.com/search',
  serper: 'https://google.serper.dev/search',
  mojeek: 'https://api.mojeek.com/search',
  deepseek: 'https://api.deepseek.com/anthropic/v1',
  anthropic: 'https://api.anthropic.com/v1',
  openai: 'https://api.openai.com/v1',
  ark: 'https://ark.cn-beijing.volces.com/api/v3',
  firecrawl: 'https://mcp.firecrawl.dev/v2/mcp',
  tinyfish: 'https://agent.tinyfish.ai/mcp',
  perplexity: 'https://api.perplexity.ai/search',
  deepseekApi: 'https://api.deepseek.com/v1/tools',
}

export const DEFAULT_MODELS = {
  deepseek: 'deepseek-v4-flash',
  anthropic: 'claude-sonnet-4-6',
  openai: 'gpt-4o',
  ark: 'doubao-seed-2.1-pro',
}

export const DEFAULT_LABELS = {
  exa: 'Exa (MCP, 免费无 Key)',
  parallel: 'Parallel (MCP, 免费无 Key)',
  ddg: 'DuckDuckGo (HTML 抓取, 兜底)',
  searxng: 'SearXNG (元搜索, 免费无 Key)',
  brave: 'Brave Search (独立索引, 2000/月免费)',
  tavily: 'Tavily (AI 专用, 含答案摘要)',
  serper: 'Serper.dev (Google 抓取, 2500/月免费)',
  mojeek: 'Mojeek (独立索引, 1000/天免费)',
  deepseek: 'DeepSeek (原生 web_search, 需 Key)',
  anthropic: 'Anthropic (Claude 原生 web_search, 需 Key)',
  openai: 'OpenAI (Responses API web_search, 需 Key)',
  ark: '火山方舟 Ark (Responses API web_search, 需 Key)',
  firecrawl: 'Firecrawl (MCP, keyless with quota, off by default)',
  tinyfish: 'TinyFish (MCP, keyless 30/min and 50/day, off by default)',
  perplexity: 'Perplexity Search (ranked pages, API key required)',
  deepseekApi: 'DeepSeek Search API (直连聚合, 按次计费, 需账号或 Key)',
}

const OPTIONAL_KEY_IDS = new Set(['searxng', 'exa', 'firecrawl', 'tinyfish'])
const METERED_IDS = new Set(['firecrawl', 'tinyfish', 'deepseekApi'])

export const DEFAULT_CONFIG = {
  enabledBackends: [...DEFAULT_ENABLED],
  numResults: 8,
  concurrency: 6,
  backendTimeoutMs: 20000,
  keys: {},
  baseURLs: {},
  models: {},
}

export function mergeConfig(config) {
  const source = config && typeof config === 'object' ? config : {}
  const enabledBackends = Array.isArray(source.enabledBackends)
    ? source.enabledBackends.filter((id) => Object.hasOwn(BACKENDS, id))
    : [...DEFAULT_ENABLED]
  return {
    ...DEFAULT_CONFIG,
    ...source,
    enabledBackends: enabledBackends.length > 0 ? [...new Set(enabledBackends)] : [...DEFAULT_ENABLED],
    keys: { ...(DEFAULT_CONFIG.keys || {}), ...(source.keys || {}) },
    baseURLs: { ...(DEFAULT_CONFIG.baseURLs || {}), ...(source.baseURLs || {}) },
    models: { ...(DEFAULT_CONFIG.models || {}), ...(source.models || {}) },
  }
}

function resolveOptions(config) {
  const backends = {}
  for (const id of Object.keys(BACKENDS)) {
    const key = String(config.keys?.[id] ?? process.env[DEFAULT_KEY_ENV[id]] ?? '').trim()
    const baseURL = config.baseURLs?.[id] || DEFAULT_BASE_URLS[id]
    const opts = {
      apiKeyEnv: DEFAULT_KEY_ENV[id],
      baseURL,
      model: config.models?.[id] || DEFAULT_MODELS[id],
      resolveApiKey: async () => key || undefined,
      includeDomains: [],
      excludeDomains: [],
      safeSearch: true,
      label: DEFAULT_LABELS[id],
      requiresKey:
        id === 'deepseekApi' ? true : DEFAULT_KEY_ENV[id] !== undefined && !OPTIONAL_KEY_IDS.has(id),
      optionalKey: OPTIONAL_KEY_IDS.has(id),
      metered: METERED_IDS.has(id),
      deepseekAuthorize: async ({ url }) =>
        key
          ? { endpoint: url || DEFAULT_BASE_URLS.deepseekApi, headers: { authorization: `Bearer ${key}` }, kind: 'api-key' }
          : { missing: true, message: 'DeepSeek API key is not configured' },
      ...(id === 'tavily' ? { searchDepth: 'basic' } : {}),
      ...(id === 'searxng'
        ? { baseURLs: String(config.baseURLs?.searxngList ?? '').split(/[\s,]+/).filter(Boolean) }
        : {}),
    }
    backends[id] = opts
  }
  return {
    enabledBackends: config.enabledBackends,
    numResults: config.numResults,
    concurrency: config.concurrency,
    backendTimeoutMs: config.backendTimeoutMs,
    dedupStrategy: 'url',
    rerank: false,
    resultHeader: false,
    resultTelemetry: false,
    queryShaping: true,
    intervention: 'balanced',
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

export function createSearchService({ dataDir }) {
  const cacheDir = path.join(dataDir, 'websearch-cache')
  try {
    fs.mkdirSync(cacheDir, { recursive: true })
  } catch {
    // cache failure never blocks search
  }
  const cache = createSearchCache({ dir: cacheDir, ttlMs: 900_000, maxEntries: 200 })
  let configPath = path.join(dataDir, 'search-config.json')

  const loadConfig = () => {
    try {
      const raw = fs.readFileSync(configPath, 'utf8')
      return mergeConfig(JSON.parse(raw))
    } catch {
      return mergeConfig(DEFAULT_CONFIG)
    }
  }
  let config = loadConfig()

  const saveConfig = (next) => {
    config = mergeConfig({ ...config, ...next })
    try {
      fs.mkdirSync(dataDir, { recursive: true })
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
    } catch {
      // ignore write failure
    }
    return config
  }

  const ctx = {
    logger: { debug() {}, warn() {} },
    get() {
      return undefined
    },
  }

  const getProvider = () => {
    const options = resolveOptions(config)
    return createUnifiedSearchProvider({
      ctx,
      resolveOptions: () => ({
        ...options,
        backends: resolveOptions(config).backends,
      }),
      backends: BACKENDS,
      cache,
      history: { record() {} },
    })
  }

  return {
    getConfig: () => ({
      ...config,
      backends: Object.keys(BACKENDS).map((id) => ({
        id,
        label: DEFAULT_LABELS[id] ?? id,
        enabled: config.enabledBackends.includes(id),
        requiresKey:
          id === 'deepseekApi' ? true : DEFAULT_KEY_ENV[id] !== undefined && !OPTIONAL_KEY_IDS.has(id),
        hasKey: Boolean(String(config.keys?.[id] ?? '').trim()),
        baseURL: config.baseURLs?.[id] || DEFAULT_BASE_URLS[id],
        defaultBaseURL: DEFAULT_BASE_URLS[id],
        optionalKey: OPTIONAL_KEY_IDS.has(id),
      })),
    }),
    setConfig: (next) => saveConfig(next),
    async search({ query, maxResults }, signal) {
      const text = String(query ?? '').trim()
      if (!text) {
        return { sources: [], error: 'empty query' }
      }
      const provider = getProvider()
      const limit = Math.max(1, Math.min(20, Number(maxResults) || config.numResults || 8))
      try {
        const result = await provider.search({ query: text, maxResults: limit }, signal)
        return {
          sources: (result.sources || []).map((source) => ({
            url: source.url,
            title: source.title || source.url,
            snippet: source.snippet || '',
            publishedAt: source.publishedAt || null,
            siteName: source.siteName || '',
            siteIcon: source.siteIcon || null,
          })),
        }
      } catch (error) {
        return { sources: [], error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
