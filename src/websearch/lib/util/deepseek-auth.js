// WebView 版 deepseek-auth：没有 DSH 的 credentials / launchEnvironment 服务，
// 只从宿主注入的 key 读取；其余契约（返回 endpoint + headers / missing）不变。

import { WebError } from "../web-shim.js";

export const DEEPSEEK_WEB_API_BASE = "https://api.deepseek.com/v1/tools";

/**
 * @param {object} ctx - 由 search 调用注入：{ getDeepseekKey?: () => string|undefined }
 * @param {{url?: string, apiKeyEnv?: string, signal?: AbortSignal}} request
 */
export async function authorizeDeepSeek(ctx, request) {
  const endpoint =
    typeof request?.url === "string" && request.url.trim() !== ""
      ? request.url.trim()
      : `${DEEPSEEK_WEB_API_BASE}/search`;
  let key;
  try {
    key = typeof ctx?.getDeepseekKey === "function" ? ctx.getDeepseekKey() : undefined;
  } catch {
    key = undefined;
  }
  if (typeof key === "string" && key.trim() !== "") {
    return { endpoint, headers: { authorization: `Bearer ${key.trim()}` }, kind: "api-key" };
  }
  return {
    missing: true,
    message: "DeepSeek 直连搜索需要在设置里填写 DeepSeek API Key",
  };
}

export function deepseekCredentialMissing(subject, message) {
  return new WebError(`${subject}: ${message}`, "WEB_PROVIDER_CREDENTIAL_MISSING");
}
