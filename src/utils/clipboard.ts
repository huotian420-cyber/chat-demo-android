/**
 * 复制到剪贴板。
 *
 * 顺序有讲究：
 * 1. 原生壳（APK）里 `navigator.clipboard` 在 WebView 中经常被安全策略挡住，async 链路一断，
 *    用户之后的 `execCommand('copy')` 也不再算作用户手势 —— 所以壳里直接走 Capacitor 原生剪贴板，
 *    不走 web API。
 * 2. 浏览器里先试 `navigator.clipboard.writeText`。
 * 3. 最后退到 `execCommand('copy')`，必须放在点击手势的同步阶段之外也能用（textarea 选中后复制）。
 */

type CapacitorClipboard = {
  write: (options: { string: string }) => Promise<void>
}

const isNativeShell = () => {
  const capacitor = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor
  return capacitor?.isNativePlatform?.() === true
}

const getCapacitorClipboard = () => {
  const plugin = (globalThis as { CapacitorClipboard?: CapacitorClipboard }).CapacitorClipboard
  return plugin ?? null
}

const legacyCopy = (text: string): boolean => {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.readOnly = true
  // 16px 且不可见：移动端聚焦不会放大页面，也不会把页面滚走
  textarea.style.cssText =
    'position:fixed;top:0;left:0;width:1px;height:1px;padding:0;border:0;opacity:0;font-size:16px'
  const selection = document.getSelection()
  const savedRanges: Range[] = []
  if (selection) {
    for (let index = 0; index < selection.rangeCount; index += 1) {
      savedRanges.push(selection.getRangeAt(index))
    }
  }

  try {
    document.body.appendChild(textarea)
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, textarea.value.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
    // 复制会影响用户的选中文本，恢复回去
    if (selection) {
      selection.removeAllRanges()
      for (const range of savedRanges) {
        selection.addRange(range)
      }
    }
  }
}

export const copyText = async (text: string): Promise<boolean> => {
  if (isNativeShell()) {
    const clipboard = getCapacitorClipboard()
    if (clipboard) {
      try {
        await clipboard.write({ string: text })
        return true
      } catch {
        // 原生插件不可用时退回下面的方式
      }
    }
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // 剪贴板权限受限时尝试兼容方式。
  }

  // 兼容手机通过局域网 HTTP 访问、或 WebView 未开 clipboard 权限的情况。
  return legacyCopy(text)
}