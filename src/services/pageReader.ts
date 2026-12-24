/**
 * 读取网页正文：本地聚合搜索只拿得到一两句摘要（snippet），模型据此回答容易「只看了一部分报道」。
 * 官方 App 的联网搜索会把网页正文交给模型，这里对齐：搜索后抓前几条结果页的正文，提炼成纯文本
 * 一并放进 system prompt。
 *
 * 桌面端走主进程（不受 CORS 限制，用系统代理）；安卓/浏览器先 fetch，被 CORS 拦下时由
 * CapacitorHttp 原生请求兜底（egressFetch）。
 */
import { egressFetch } from '../websearch/lib/util/egress-fetch.js'
import { getDesktopBridge } from './desktop.js'

export type PageReadResult = {
  url: string
  title: string
  text: string
  error?: string
}

/** 单页正文上限（字符）与抓取超时 */
export const PAGE_TEXT_LIMIT = 6000
const FETCH_TIMEOUT_MS = 12000

const ENTITY: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  middot: '·',
}

const decodeEntities = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole
    }
    return ENTITY[name.toLowerCase()] ?? whole
  })

/** 从 HTML 提炼标题和正文（去掉脚本/样式/导航等），足够给模型读 */
export const htmlToText = (html: string): { title: string; text: string } => {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  const title = titleMatch ? decodeEntities(titleMatch[1]).replace(/\s+/g, ' ').trim() : ''
  let body = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|head|nav|footer|aside|form|iframe)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
  body = decodeEntities(body)
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim()
  return { title, text: body }
}

const looksLikeHtml = (contentType: string, body: string) =>
  /html|xml|text\/plain/i.test(contentType) || /^\s*<(?:!doctype|html)/i.test(body)

/** 读取一个网页的正文；失败返回 error（不抛异常，调用方跳过即可） */
export const readPage = async (url: string, signal?: AbortSignal): Promise<PageReadResult> => {
  try {
    const parsed = new URL(url)
    if (!/^https?:$/.test(parsed.protocol)) {
      return { url, title: '', text: '', error: 'unsupported url' }
    }
  } catch {
    return { url, title: '', text: '', error: 'bad url' }
  }
  const bridge = getDesktopBridge()
  try {
    if (bridge?.readPage) {
      const result = await bridge.readPage(url)
      if (result.error) {
        return { url, title: '', text: '', error: result.error }
      }
      const { title, text } = looksLikeHtml(result.contentType ?? '', result.body ?? '')
        ? htmlToText(result.body ?? '')
        : { title: '', text: (result.body ?? '').trim() }
      return { url, title, text: text.slice(0, PAGE_TEXT_LIMIT) }
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
    const onAbort = () => controller.abort()
    signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const response = await egressFetch(url, {
        headers: { Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
        signal: controller.signal,
      })
      if (!response.ok) {
        return { url, title: '', text: '', error: `HTTP ${response.status}` }
      }
      const body = (await response.text()).slice(0, 1_500_000)
      const { title, text } = looksLikeHtml(response.headers.get('content-type') ?? '', body)
        ? htmlToText(body)
        : { title: '', text: body.trim() }
      return { url, title, text: text.slice(0, PAGE_TEXT_LIMIT) }
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  } catch (error) {
    return {
      url,
      title: '',
      text: '',
      error: error instanceof Error ? error.message : String(error),
    }
  }
}
