// WebView 版短摘要：替代 node:crypto 的 createHash，只用于会话缓存键。

/**
 * 32 hex 字符的确定性摘要（两个独立 32bit 滚动哈希拼接）。
 * 非加密用途。
 * @param {string} text
 * @returns {string}
 */
export function shortDigest(text) {
  const input = String(text ?? '')
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i)
    h1 = (h1 ^ code) >>> 0
    h1 = Math.imul(h1, 0x01000193) >>> 0
    h2 = (h2 + code * (i + 1)) >>> 0
    h2 = Math.imul(h2 ^ (h2 >>> 13), 0x85ebca6b) >>> 0
  }
  return (
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    Math.imul(h1 ^ h2, 0xc2b2ae35).toString(16).padStart(8, '0') +
    Math.imul(h1 + h2, 0x27d4eb2f).toString(16).padStart(8, '0')
  ).slice(0, 24)
}
