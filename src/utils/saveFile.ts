/**
 * 导出文件的保存方式。
 *
 * WebView（APK）里 `<a download>` 点击什么都不发生：`blob:` URL 的下载在 Android WebView 中不被支持，
 * 也没有下载管理器接管。所以原生壳里改成：把字节写进文件 → 唤起系统分享面板。
 *
 * **为什么分段写**：Capacitor 的 Filesystem 只接受字符串，且必须整块 base64。
 * 整个 ZIP 一次性转成 base64 再跨桥传给原生层，等于在 JS 堆里再复制 1.33 份，
 * 低端机上直接 OOM（表现就是点导出整个 App 闪退）。这里按 768KB 切片逐段 append，
 * 单次跨桥的字符串始终很小。切片长度取 3 的倍数，保证每段 base64 无填充、可直接拼接。
 */

type SaveResult = 'downloaded' | 'shared'

type NativeFs = {
  writeFile: (options: {
    path: string
    data: string
    directory: string
    recursive?: boolean
  }) => Promise<unknown>
  appendFile: (options: {
    path: string
    data: string
    directory: string
  }) => Promise<unknown>
  getUri: (options: { path: string; directory: string }) => Promise<{ uri: string }>
}

type NativeShare = {
  share: (options: {
    title?: string
    url?: string
    files?: string[]
    dialogTitle?: string
  }) => Promise<unknown>
}

type NativeBridge = {
  isNative: () => boolean
  Filesystem: NativeFs
  Share: NativeShare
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

/** 分段写入：首段建文件，之后 append；每段都是独立的合法 base64 */
const writeChunked = async (
  fs: NativeFs,
  path: string,
  blob: Blob,
  directory: string
): Promise<void> => {
  let offset = 0
  let first = true
  while (offset < blob.size || first) {
    const slice = blob.slice(offset, Math.min(offset + CHUNK_BYTES, blob.size))
    const data = await readSliceAsBase64(slice)
    if (first) {
      await fs.writeFile({ path, data, directory, recursive: true })
      first = false
    } else {
      await fs.appendFile({ path, data, directory })
    }
    offset += CHUNK_BYTES
    if (blob.size === 0) {
      break
    }
  }
}

export const saveExportFile = async (name: string, blob: Blob): Promise<SaveResult> => {
  const bridge = getBridge()
  if (!bridge?.isNative()) {
    downloadInBrowser(name, blob)
    return 'downloaded'
  }

  // 1) 先写缓存目录 —— FileProvider 已声明 cache-path，分享面板能直接读它
  try {
    await writeChunked(bridge.Filesystem, name, blob, 'CACHE')
  } catch {
    throw new Error('EXPORT_WRITE_FAILED')
  }

  // 2) 再尽力写一份到公共下载目录，用户在「文件」里能直接找到；失败不影响结果
  try {
    await writeChunked(bridge.Filesystem, name, blob, 'EXTERNAL_STORAGE')
  } catch {
    // 没有存储权限或不可用，忽略
  }

  // 3) 分享缓存目录里的那份；用户取消或没有可分享的应用都不算失败
  try {
    const { uri } = await bridge.Filesystem.getUri({ path: name, directory: 'CACHE' })
    await bridge.Share.share({ title: name, url: uri, dialogTitle: name })
    return 'shared'
  } catch {
    return 'downloaded'
  }
}