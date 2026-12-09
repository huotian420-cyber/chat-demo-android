import { Capacitor } from '@capacitor/core'
import { Clipboard } from '@capacitor/clipboard'
import { Filesystem, Directory } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'

/**
 * 把 Capacitor 原生能力挂到 globalThis，供纯 web 代码（如 utils/clipboard、utils/saveFile）走原生实现。
 *
 * 只有 APK 里才装；浏览器里不装，web 端行为不变。
 * 这样这些工具模块不用直接依赖插件包，纯 web 构建也能跑。
 */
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
    Filesystem: {
      writeFile: (options: {
        path: string
        data: string
        directory: string
        recursive?: boolean
      }) =>
        Filesystem.writeFile({
          path: options.path,
          data: options.data,
          directory: options.directory === 'CACHE' ? Directory.Cache : Directory.ExternalStorage,
          recursive: options.recursive,
        }),
      getUri: (options: { path: string; directory: string }) =>
        Filesystem.getUri({
          path: options.path,
          directory: options.directory === 'CACHE' ? Directory.Cache : Directory.ExternalStorage,
        }),
    },
    Share: {
      share: (options: { title?: string; url?: string; dialogTitle?: string }) =>
        Share.share(options),
    },
  }
}