/**
 * 导出文件的保存方式。
 *
 * 浏览器：`<a download>`。
 * APK：走 SAF（系统「保存到…」对话框）——**不需要任何存储权限**，用户自己选目录，
 * 存完在「文件」里必然找得到。Android 10+ 的分区存储和 11+ 关闭的 /sdcard 写权限都不影响 SAF。
 *
 * 大文件必须分段过桥：WebView → 原生的字符串参数是整块传的，一次性递几 MB 的 base64
 * 会在低端机上 OOM（v1.2 就是这样闪退的）。所以走 begin / appendChunk / endExport。
 */

type SaveResult = 'downloaded' | 'saved' | 'cancelled'

type ExportFileApi = {
  beginExport: (options: {
    fileName: string
    mimeType?: string
  }) => Promise<{ id: string; uri: string }>
  appendChunk: (options: { id: string; data: string }) => Promise<void>
  endExport: (options: { id: string }) => Promise<void>
}

type NativeBridge = {
  isNative: () => boolean
  ExportFile?: ExportFileApi
}

/** 每段明文字节数：3 的倍数，768KB */
const CHUNK_BYTES = 768 * 1024

const getBridge = () => (globalThis as { CapacitorNative?: NativeBridge }).CapacitorNative ?? null

const readSliceAsBase64 = (slice: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.onload = () => {
      const result = String(reader.result ?? '')
      // data:<mime>;base64,<payload>
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : '')
    }
    reader.readAsDataURL(slice)
  })

/** 浏览器：触发一次常规下载 */
const downloadInBrowser = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** 逐段把 Blob 送进原生层写入的文件流 */
const streamToNative = async (api: ExportFileApi, name: string, blob: Blob): Promise<void> => {
  const { id } = await api.beginExport({ fileName: name, mimeType: 'application/zip' })
  let offset = 0
  try {
    while (offset < blob.size) {
      const slice = blob.slice(offset, Math.min(offset + CHUNK_BYTES, blob.size))
      await api.appendChunk({ id, data: await readSliceAsBase64(slice) })
      offset += CHUNK_BYTES
    }
  } catch (error) {
    // 中途失败要把流关掉，否则原生侧句柄泄漏
    await api.endExport({ id }).catch(() => {})
    throw error
  }
  await api.endExport({ id })
}

export const saveExportFile = async (name: string, blob: Blob): Promise<SaveResult> => {
  const bridge = getBridge()
  const api = bridge?.isNative() ? bridge.ExportFile : null
  if (!api) {
    downloadInBrowser(name, blob)
    return 'downloaded'
  }

  try {
    await streamToNative(api, name, blob)
    return 'saved'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // 用户在系统「保存到…」对话框里点了取消：不是失败
    if (/cancel/i.test(message)) {
      return 'cancelled'
    }
    throw new Error('EXPORT_SAVE_FAILED')
  }
}