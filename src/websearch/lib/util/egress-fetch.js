// 浏览器 / Android WebView 版 egress-fetch。
//
// 原版（desktop/app/websearch/lib/util/egress-fetch.js）用 node:http(s)/net 做
// 代理隧道，浏览器里没有这些模块。这里保留同样的调用契约：
//   egressFetch(url, init) -> Promise<Response>
// 先走 window.fetch；被 CORS 拦下（TypeError）时，如果 APK 里有 CapacitorHttp
// 原生桥，就用原生请求兜底（原生请求不受 CORS 限制）。

import { Capacitor, CapacitorHttp } from '@capacitor/core'

const MAX_RESPONSE_BYTES = 10 * 1024 * 1024

const normalizeHeaders = (headers) => {
  const out = {}
  if (!headers) return out
  if (Array.isArray(headers)) {
    for (const [key, value] of headers) out[key] = String(value)
    return out
  }
  if (typeof headers.forEach === 'function' && typeof headers.get === 'function') {
    headers.forEach((value, key) => {
      out[key] = String(value)
    })
    return out
  }
  for (const [key, value] of Object.entries(headers)) {
    if (value !== undefined && value !== null) out[key] = String(value)
  }
  return out
}

const bodyToString = (body) => {
  if (body === undefined || body === null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  return String(body)
}

/** 原生请求可用：APK 环境且 CapacitorHttp 已注册 */
const nativeAvailable = () =>
  Capacitor.isNativePlatform() && typeof CapacitorHttp?.request === 'function'

const buildResponse = (body, status, headers) => {
  // Response 只接受 200..599；原生层拿到 0 或异常状态时按 502 上报，
  // 免得构造函数抛 RangeError 把真实原因盖掉。
  const raw = Number(status)
  const code = raw >= 200 && raw <= 599 ? raw : 502
  let init = { status: code }
  if (headers && typeof headers === 'object') {
    try {
      init = { status: code, headers: new Headers(headers) }
    } catch {
      // 非法头名/值：丢掉头也比整个请求失败好（调用方只读 retry-after 等）
      init = { status: code }
    }
  }
  return new Response(body, init)
}

/**
 * 用 CapacitorHttp 发请求。返回 Response 以保持与 fetch 一致。
 * @param {string} url
 * @param {RequestInit} init
 */
async function nativeFetch(url, init) {
  const headers = normalizeHeaders(init.headers)
  const data = bodyToString(init.body)
  const result = await CapacitorHttp.request({
    url,
    method: String(init.method ?? 'GET').toUpperCase(),
    headers,
    ...(data !== undefined ? { data, responseType: 'text' } : { responseType: 'text' }),
    connectTimeout: 20000,
    readTimeout: 45000,
  })
  const text =
    typeof result.data === 'string'
      ? result.data
      : result.data === undefined || result.data === null
        ? ''
        : JSON.stringify(result.data)
  if (text.length > MAX_RESPONSE_BYTES) {
    throw new TypeError(`fetch failed: response body exceeds ${MAX_RESPONSE_BYTES} bytes`)
  }
  const flatHeaders = {}
  for (const [key, value] of Object.entries(result.headers ?? {})) {
    flatHeaders[key] = Array.isArray(value) ? String(value[0]) : String(value)
  }
  return buildResponse(text, Number(result.status) || 0, flatHeaders)
}

export async function egressFetch(url, init = {}) {
  try {
    return await fetch(String(url), init)
  } catch (error) {
    if (init.signal?.aborted === true) throw error
    if (!nativeAvailable()) throw error
    // CORS / 混合内容等原因被浏览器拦下：交给原生请求
    return nativeFetch(String(url), init)
  }
}

export function forwarderTimeoutMs() {
  return 20000
}
