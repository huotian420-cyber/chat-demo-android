// WebError 的最小实现，替代 @deepseek-ai/dsh-web。
// 原版来自 DSH 运行时，浏览器里没有；这里只保留插件真正用到的字段。
export class WebError extends Error {
  /**
   * @param {string} message
   * @param {string} code
   * @param {{cause?: unknown}} [options]
   */
  constructor(message, code, options) {
    super(message, options)
    this.name = 'WebError'
    this.code = code
  }
}
