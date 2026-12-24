import { Capacitor, registerPlugin } from '@capacitor/core'
import { Clipboard } from '@capacitor/clipboard'
import { createWebSearchBridge } from './webSearch.js'
import { useSettings } from './settings.js'

/**
 * 把 Capacitor 原生能力挂到 globalThis，供纯 web 代码（utils/clipboard、utils/saveFile）走原生实现。
 *
 * 只有 APK 里才装；浏览器里不装，web 端行为不变。
 * 这样这些工具模块不用直接依赖插件包，纯 web 构建也能跑。
 */

type ExportFilePluginType = {
  beginExport: (options: {
    fileName: string
    mimeType?: string
  }) => Promise<{ id: string; uri: string }>
  appendChunk: (options: { id: string; data: string }) => Promise<void>
  endExport: (options: { id: string }) => Promise<void>
}

type MemoryFilePluginType = {
  read: () => Promise<{ text?: string | null; name?: string | null }>
  pick: () => Promise<{ text?: string | null; name?: string | null }>
  create: (options: { text: string }) => Promise<{ text?: string | null; name?: string | null }>
  write: (options: { text: string }) => Promise<void>
  clear: () => Promise<void>
}

/** 自己写的原生插件：android/app/src/main/java/io/github/huotian/dschat/ExportFilePlugin.java */
const ExportFile = registerPlugin<ExportFilePluginType>('ExportFile')
/** android/app/src/main/java/io/github/huotian/dschat/MemoryFilePlugin.java */
const MemoryFile = registerPlugin<MemoryFilePluginType>('MemoryFile')

export const installNativeBridge = () => {
  if (!Capacitor.isNativePlatform()) {
    return
  }

  const read = Clipboard.read
  ;(globalThis as { CapacitorClipboard?: unknown }).CapacitorClipboard = {
    write: (options: { string: string }) => Clipboard.write(options),
    ...(read ? { read: () => read() } : {}),
  }
  ;(globalThis as { CapacitorNative?: unknown }).CapacitorNative = {
    isNative: () => true,
    ExportFile: {
      beginExport: (options: { fileName: string; mimeType?: string }) =>
        ExportFile.beginExport(options),
      appendChunk: (options: { id: string; data: string }) => ExportFile.appendChunk(options),
      endExport: (options: { id: string }) => ExportFile.endExport(options),
    },
    MemoryFile: {
      read: () => MemoryFile.read(),
      pick: () => MemoryFile.pick(),
      create: (options: { text: string }) => MemoryFile.create(options),
      write: (options: { text: string }) => MemoryFile.write(options),
      clear: () => MemoryFile.clear(),
    },
  }

  // 安卓也能跑本地聚合搜索：插件内核同一份，传输层换成 fetch + 原生请求兜底。
  // 挂上与桌面端同形的桥，store / 设置页不用区分平台。
  ;(globalThis as { desktopBridge?: unknown }).desktopBridge = createWebSearchBridge()

  // 安卓默认走官方联网搜索：与桌面端（本地聚合）区分开。
  // 老版本在首次安装时把 search-mode 强制写成 local（用户没选过也会被写），
  // 这里做一次迁移把那个默认值改回 builtin；迁移后再手动切到本地聚合会保留。
  try {
    const migrated = localStorage.getItem('chat-demo:search-mode-v2')
    if (!migrated) {
      const saved = localStorage.getItem('chat-demo:search-mode')
      if (saved === null || saved === 'local') {
        localStorage.setItem('chat-demo:search-mode', 'builtin')
        useSettings.setState({ searchMode: 'builtin' })
      }
      localStorage.setItem('chat-demo:search-mode-v2', '1')
    }
  } catch {
    // 存储不可用时保持默认
  }
}
