/**
 * 识图（对齐官方 App 的「识图模式」）：
 * 用户带图片提问时，先把图片交给视觉模型（官方文档：deepseek-flash 支持图片输入）看图，
 * 拿回一段文字描述，再交给主聊天模型回答。这样主模型是不是视觉模型都无所谓，
 * 也不依赖 Files API（中转站普遍没有 /files）。
 *
 * 走 OpenAI 兼容的 /chat/completions + image_url(data URL)，官方和常见中转都认。
 */
import { isOfficialApi, resolveApiUrls } from './apiBase.js'
import { egressFetch } from '../websearch/lib/util/egress-fetch.js'

export type VisionImage = { name: string; dataUrl: string }

/** 识图模式下图片只在本地，不上传 Files API：附件 serverId 用这个占位，请求里会跳过 */
export const LOCAL_VISION_ID = 'local-vision'

/** 送入视觉模型前把长边压到 2048，省 token、避免超过请求体上限 */
const MAX_EDGE = 2048

const readAsDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '')
    reader.onerror = () => reject(reader.error ?? new Error('read image failed'))
    reader.readAsDataURL(blob)
  })

/** 图片 → data URL（长边超过 MAX_EDGE 时按比例缩小；GIF 等动图只取第一帧） */
export const imageToDataUrl = async (blob: Blob, maxEdge = MAX_EDGE): Promise<string> => {
  try {
    const bitmap = await createImageBitmap(blob)
    const longest = Math.max(bitmap.width, bitmap.height)
    const scale = longest > maxEdge ? maxEdge / longest : 1
    if (scale === 1 && blob.type !== 'image/gif') {
      bitmap.close()
      return await readAsDataUrl(blob)
    }
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d')
    if (!context) {
      bitmap.close()
      return await readAsDataUrl(blob)
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const jpeg = blob.type === 'image/jpeg'
    const dataUrl = canvas.toDataURL(jpeg ? 'image/jpeg' : 'image/png', 0.92)
    return dataUrl
  } catch {
    // 解码失败（损坏或不支持的格式）：交给视觉模型报错
    return await readAsDataUrl(blob)
  }
}

export type VisionOutcome = { text: string; error?: string }

const VISION_PROMPT = (question: string, count: number) => {
  const ask = question.trim()
  return [
    `用户上传了 ${count} 张图片${ask ? `，并问：「${ask}」` : '。'}`,
    '请仔细看这些图片，用简体中文给出尽可能完整、具体的描述：',
    '- 先说明图片是什么（截图、照片、图表、文档、聊天记录……）；',
    '- 逐字转写图中所有可见文字、数字、代码、表格内容（保持原有顺序和结构，表格用 Markdown 表格）；',
    '- 描述画面中的物体、人物、界面元素、颜色、布局；',
    '- 如果是图表或数据，给出关键数值与趋势；',
    '- 如果图片模糊或有看不清的地方，如实说明。',
    '只输出对图片的描述，不要回答问题本身，不要编造图中没有的内容。',
  ].join('\n')
}

/**
 * 调视觉模型看图。失败返回 error（调用方提示后继续用主模型回答）。
 * 官方地址：https://api.deepseek.com/chat/completions；中转：{base}/v1/chat/completions。
 */
export const describeImages = async (
  apiKey: string,
  model: string,
  images: VisionImage[],
  question: string,
  signal: AbortSignal
): Promise<VisionOutcome> => {
  if (images.length === 0) {
    return { text: '' }
  }
  const { modelsBase } = resolveApiUrls()
  const url = `${modelsBase.replace(/\/+$/, '')}/chat/completions`
  const body = {
    model: model.trim() || 'deepseek-flash',
    stream: false,
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: VISION_PROMPT(question, images.length) },
          ...images.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } })),
        ],
      },
    ],
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 90_000)
  const onAbort = () => controller.abort()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    const response = await egressFetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const raw = await response.text()
    if (!response.ok) {
      let message = raw.slice(0, 200)
      try {
        const parsed: unknown = JSON.parse(raw)
        const record = parsed as { error?: { message?: string } | string; message?: string }
        if (record?.error && typeof record.error === 'object' && record.error.message) {
          message = record.error.message
        } else if (typeof record?.error === 'string') {
          message = record.error
        } else if (typeof record?.message === 'string') {
          message = record.message
        }
      } catch {
        // 非 JSON 响应体直接用原文
      }
      return { text: '', error: `${response.status} ${message}`.slice(0, 200) }
    }
    let text = ''
    try {
      const parsed = JSON.parse(raw) as {
        choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[]
      }
      const content = parsed.choices?.[0]?.message?.content
      if (typeof content === 'string') {
        text = content
      } else if (Array.isArray(content)) {
        text = content.map((part) => (typeof part.text === 'string' ? part.text : '')).join('')
      }
    } catch {
      return { text: '', error: 'invalid vision response' }
    }
    text = text.trim()
    return text ? { text } : { text: '', error: 'empty vision response' }
  } catch (error) {
    if (signal.aborted) {
      throw error
    }
    return {
      text: '',
      error: (error instanceof Error ? error.message : String(error)).slice(0, 200),
    }
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/** 当前地址是否官方（官方地址用 Files API 发图，其它走识图预识别） */
export const isOfficialEndpoint = isOfficialApi
