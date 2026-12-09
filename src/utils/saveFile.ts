/**
 * 导出文件的保存方式。
 *
 * WebView（APK）里 `<a download>` 点击经常什么都不发生：`blob:` URL 的下载在 Android WebView 中
 * 不被支持，且没有下载管理器接管。所以原生壳里改成：
 * 写入应用缓存目录 → 用系统分享/打开面板交给用户（可存到文件、发给自己、传到网盘）。
 * 浏览器里保持原来的 `<a download>` 行为。
 */

type SaveResult = 'downloaded' | 'shared'

type NativeFs = {
  writeFile: (options: {
    path: string
    data: string
    directory: string
    recursive?: boolean
  }) => Promise<{ uri?: string }>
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

const getBridge = () => (globalThis as { CapacitorNative?: NativeBridge }).CapacitorNative ?? null

const blobToBase64 = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.onload = () => {
      const result = String(reader.result ?? '')
      // data:<mime>;base64,<payload>
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : '')
    }
    reader.readAsDataURL(blob)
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

export const saveExportFile = async (name: string, blob: Blob): Promise<SaveResult> => {
  const bridge = getBridge()
  if (!bridge?.isNative()) {
    downloadInBrowser(name, blob)
    return 'downloaded'
  }

  const base64 = await blobToBase64(blob)
  const path = name
  await bridge.Filesystem.writeFile({
    path,
    data: base64,
    // Cache 目录不需要任何存储权限，控件卸载后由系统回收
    directory: 'CACHE',
    recursive: true,
  })
  const { uri } = await bridge.Filesystem.getUri({ path, directory: 'CACHE' })

  try {
    await bridge.Share.share({ title: name, url: uri, dialogTitle: name })
    return 'shared'
  } catch {
    // 用户取消分享或没有可分享的应用：文件已落在缓存目录，返回已保存
    return 'shared'
  }
}