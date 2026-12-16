// 浏览器 / Android WebView 版缓存：接口与原版 cache.js 一致（get / set / clear），
// 但落在内存里（原版用 node:fs 落盘，WebView 没有文件系统）。
// 命中率语义保持不变：key 由 cacheKeyFor 生成。

/**
 * 确定性字符串哈希（FNV-1a 32bit 变体 + 长度盐）。
 * 只用于缓存键，不用于安全用途。
 * @param {string} text
 * @returns {string}
 */
function digest(text) {
  let h1 = 0x811c9dc5
  let h2 = 0x01000193 ^ text.length
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = (h2 + code + i) >>> 0
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 16)
}

export const CACHE_DEFAULTS = {
  ttlMs: 900_000,
  maxEntries: 200,
}

export const CACHE_SEMANTICS_VERSION = 3

/**
 * 与原版同构的缓存键。
 * @param {{query?: string, filters?: object, maxResults?: number, backends?: string[], mode?: string, resultOptions?: object, version?: number}} input
 */
export function cacheKeyFor({ query, filters, maxResults, backends, mode, resultOptions, version = CACHE_SEMANTICS_VERSION }) {
  const backendSet = Array.isArray(backends) ? backends.join(',') : ''
  const shaped = {}
  if (resultOptions && typeof resultOptions === 'object') {
    const keys = Object.keys(resultOptions).filter(
      (k) => typeof resultOptions[k] !== 'function' && !k.startsWith('resolve')
    )
    for (const k of keys.sort()) shaped[k] = resultOptions[k] ?? null
  }
  const canonical = JSON.stringify({
    q: typeof query === 'string' ? query : '',
    f: filters ?? {},
    n: Number(maxResults) || 0,
    b: backendSet,
    m: typeof mode === 'string' ? mode : '',
    o: shaped,
    v: Number(version) || 0,
  })
  return digest(canonical)
}

/**
 * 内存缓存，最多 maxEntries 条，按写入顺序淘汰最旧。
 * @param {{ttlMs?: number|(() => number), maxEntries?: number}} opts
 */
export function createSearchCache({ ttlMs = CACHE_DEFAULTS.ttlMs, maxEntries = CACHE_DEFAULTS.maxEntries } = {}) {
  const ttlOf = typeof ttlMs === 'function' ? ttlMs : () => Number(ttlMs) || 0
  const cap = Math.max(1, Math.floor(Number(maxEntries) || CACHE_DEFAULTS.maxEntries))
  /** @type {Map<string, {time: number, value: object}>} */
  const store = new Map()

  const readTtl = () => {
    try {
      return Math.max(0, Number(ttlOf()) || 0)
    } catch {
      return 0
    }
  }

  return {
    get(key, nowMs = Date.now()) {
      const ttl = readTtl()
      if (ttl <= 0) return null
      const record = store.get(key)
      if (!record) return null
      const age = Math.max(0, Math.floor((nowMs - (record.time ?? 0)) / 1000))
      if (age * 1000 > ttl) {
        store.delete(key)
        return null
      }
      return { value: record.value, age }
    },

    set(key, value, nowMs = Date.now()) {
      const ttl = readTtl()
      if (ttl <= 0) return false
      try {
        // 重写前先删，保证 Map 顺序反映最近使用
        store.delete(key)
        store.set(key, { time: nowMs, value })
        while (store.size > cap) {
          const oldest = store.keys().next().value
          if (oldest === undefined) break
          store.delete(oldest)
        }
        return true
      } catch {
        return false
      }
    },

    clear() {
      store.clear()
    },
  }
}
