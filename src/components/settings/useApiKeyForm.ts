import { useState } from 'react'
import { ApiError, verifyApiKey } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import { setApiKey } from '../../services/settings.js'
import { showToast } from '../base/toastState.js'
import { useTranslate } from '../../i18n/index.js'

/** 输入 API Key 后先用 GET /models 校验，通过才保存 */
export const useApiKeyForm = (onSaved?: () => void) => {
  const t = useTranslate()
  const [value, setValue] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [failure, setFailure] = useState<{ cause: unknown } | null>(null)
  const cause = failure?.cause
  const error =
    failure === null
      ? null
      : classifyApiError(cause) === 'unauthorized'
        ? t('apiKeyInvalid')
        : classifyApiError(cause) === 'network'
          ? t('commonNetworkErrorToast')
          : t('apiKeyVerificationFailed', {
              message:
                cause instanceof ApiError && cause.localMessage
                  ? t(cause.localMessage.key, cause.localMessage.params)
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            })

  const submit = async () => {
    const apiKey = value.trim()
    if (!apiKey || verifying) {
      return
    }
    setVerifying(true)
    setFailure(null)
    try {
      await verifyApiKey(apiKey)
      setApiKey(apiKey)
      setValue('')
      onSaved?.()
    } catch (e) {
      // 校验失败（中转站没有 /models、网络抖动等）也先把 Key 保存下来：
      // 之前这里直接 return，用户以为填好了，重开就没了。
      setApiKey(apiKey)
      setValue('')
      onSaved?.()
      setFailure({ cause: e })
      const reason =
        e instanceof ApiError && e.localMessage
          ? t(e.localMessage.key, e.localMessage.params)
          : e instanceof Error
            ? e.message
            : String(e)
      showToast({ key: 'apiKeySavedUnverified', params: { message: reason }, type: 'error' })
    } finally {
      setVerifying(false)
    }
  }

  return { value, setValue, verifying, error, submit }
}
