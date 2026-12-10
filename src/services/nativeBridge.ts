import { Capacitor, registerPlugin } from '@capacitor/core'
import { Clipboard } from '@capacitor/clipboard'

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
}