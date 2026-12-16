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

/** 自己写的原生插件：android/app/src/main/java/io/github/huotian/dschat/ExportFilePlugin.java */
const ExportFile = registerPlugin<ExportFilePluginType>('ExportFile')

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
  }

  // 安卓也能跑本地聚合搜索：插件内核同一份，传输层换成 fetch + 原生请求兜底。
  // 挂上与桌面端同形的桥，store / 设置页不用区分平台。
  ;(globalThis as { desktopBridge?: unknown }).desktopBridge = createWebSearchBridge()

  // 首次安装默认走本地聚合搜索（用户手动选过就尊重已有选择）。
  // 设置 store 在模块加载时就初始化了，那时桥还没挂，所以这里补一次状态同步。
  try {
    const saved = localStorage.getItem('chat-demo:search-mode')
    if (saved === null) {
      localStorage.setItem('chat-demo:search-mode', 'local')
      useSettings.setState({ searchMode: 'local' })
    }
  } catch {
    // 存储不可用时保持默认
  }
}
