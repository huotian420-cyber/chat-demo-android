/**
 * 把 Capacitor 原生能力挂到 globalThis，供纯 web 代码（如 utils/clipboard）走原生实现。
 *
 * 只有 APK 里才装；浏览器里不装，web 端行为不变。
 */

type ClipboardPlugin = {
  write: (options: { string: string }) => Promise<void>
  read?: () => Promise<{ value?: string }>
}

type BridgeOptions = {
  isNative: () => boolean
  Clipboard: ClipboardPlugin
}

export const installNativeBridge = ({ isNative, Clipboard }: BridgeOptions) => {
  if (!isNative()) {
    return
  }
  // Capacitor 已经挂了其中一个；clipboard 另挂一份，避免 web 代码直接 import 插件包
  const read = Clipboard.read
  ;(globalThis as { CapacitorClipboard?: ClipboardPlugin }).CapacitorClipboard = {
    write: (options) => Clipboard.write(options),
    ...(read ? { read: () => read() } : {}),
  }
}