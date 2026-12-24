import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { useTranslate, type TranslationKey } from '../../i18n/index.js'
import { ApiError, fetchModelIds } from '../../services/api/client.js'
import { classifyApiError } from '../../services/api/errors.js'
import {
  hideModel,
  restoreHiddenModels,
  setModel,
  setModels,
  useSettings,
} from '../../services/settings.js'
import {
  MODEL_PROVIDERS,
  modelProvider,
  type ModelProvider,
} from '../../services/model.js'
import { IconTrashOutline16 } from '../base/icons.js'
import { Button } from '../base/Button.js'
import styles from './Settings.module.css'

const PROVIDER_LABEL: Record<ModelProvider, TranslationKey> = {
  deepseek: 'settingsModelFilterDeepseek',
  claude: 'settingsModelFilterClaude',
  gpt: 'settingsModelFilterGpt',
  gemini: 'settingsModelFilterGemini',
  other: 'settingsModelFilterOther',
}

/**
 * 「API 与搜索」里的模型区：
 * - 从 GET /models 拉取当前 Key 可用的全部模型（中转站一个 Key 往往能调很多模型）
 * - 下拉选择聊天模型；也支持手动输入接口没列出的模型名
 */
export const ModelSettings = () => {
  const t = useTranslate()
  const apiKey = useSettings((state) => state.apiKey)
  const model = useSettings((state) => state.model)
  const models = useSettings((state) => state.models)
  const hiddenModels = useSettings((state) => state.hiddenModels)
  const [manual, setManual] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [provider, setProvider] = useState<ModelProvider | 'all'>('all')
  const counts = models.reduce<Record<string, number>>((acc, id) => {
    const key = modelProvider(id)
    acc[key] = (acc[key] ?? 0) + 1
    return acc
  }, {})
  const visibleModels = provider === 'all' ? models : models.filter((id) => modelProvider(id) === provider)

  const refresh = async (key = apiKey) => {
    if (!key || refreshing) {
      return
    }
    setRefreshing(true)
    setError(null)
    try {
      const ids = await fetchModelIds(key)
      setModels(ids)
    } catch (cause) {
      const condition = classifyApiError(cause)
      setError(
        condition === 'unauthorized'
          ? t('apiKeyInvalid')
          : t('settingsModelFetchFailed', {
              message:
                cause instanceof ApiError && cause.localMessage
                  ? t(cause.localMessage.key, cause.localMessage.params)
                  : cause instanceof Error
                    ? cause.message
                    : String(cause),
            })
      )
    } finally {
      setRefreshing(false)
    }
  }

  // 打开设置时如果还没获取过列表且有 Key，自动拉一次
  useEffect(() => {
    if (apiKey && models.length <= 2) {
      void refresh(apiKey)
    }
    // 只在首次挂载时尝试；刷新走按钮
    // oxlint-disable-next-line react/exhaustive-deps
  }, [])

  return (
    <>
      <div className={styles.cell}>
        <div className={styles.apiKey}>
          <div className={styles.label}>{t('settingsModelTitle')}</div>
          <div className={styles.description}>{t('settingsModelDescription')}</div>
        </div>
        <div className={styles.modelRow}>
          <select
            className={styles.modelSelect}
            aria-label={t('chatModel')}
            value={models.includes(model) ? model : ''}
            onChange={(event) => {
              if (event.target.value) {
                setModel(event.target.value)
              }
            }}
          >
            {!models.includes(model) ? (
              <option value="">{model || t('settingsModelEmpty')}</option>
            ) : null}
            {visibleModels.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <Button
            variant="outlined"
            size="m"
            disabled={refreshing || !apiKey}
            onClick={() => void refresh()}
          >
            {refreshing ? t('settingsModelRefreshing') : t('settingsModelRefresh')}
          </Button>
        </div>
        {error ? <div className={styles.modelError}>{error}</div> : null}
        {models.length === 0 ? (
          <div className={styles.description}>{t('settingsModelEmpty')}</div>
        ) : null}
        {models.length > 0 ? (
          <div className={styles.modelFilters} role="tablist" aria-label={t('settingsModelFilterLabel')}>
            <button
              type="button"
              role="tab"
              aria-selected={provider === 'all'}
              className={clsx(styles.modelFilter, provider === 'all' && styles.modelFilterActive)}
              onClick={() => setProvider('all')}
            >
              {t('settingsModelFilterAll')} {models.length}
            </button>
            {MODEL_PROVIDERS.filter((key) => (counts[key] ?? 0) > 0).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={provider === key}
                className={clsx(styles.modelFilter, provider === key && styles.modelFilterActive)}
                onClick={() => setProvider(key)}
              >
                {t(PROVIDER_LABEL[key])} {counts[key]}
              </button>
            ))}
          </div>
        ) : null}
        {models.length > 1 ? (
          <div className={styles.modelList}>
            {visibleModels.map((id) => (
              <div key={id} className={styles.modelListItem}>
                <span className={styles.modelListName} title={id}>
                  {id}
                </span>
                {id === model ? (
                  <span className={styles.modelListCurrent}>{t('settingsModelCurrent')}</span>
                ) : null}
                <button
                  type="button"
                  className={styles.modelListRemove}
                  aria-label={t('settingsModelHide')}
                  title={t('settingsModelHide')}
                  onClick={() => hideModel(id)}
                >
                  <IconTrashOutline16 />
                </button>
              </div>
            ))}
          </div>
        ) : null}
        {hiddenModels.length > 0 ? (
          <div className={styles.modelHiddenRow}>
            <span className={styles.description}>
              {t('settingsModelHidden', { count: hiddenModels.length })}
            </span>
            <button
              type="button"
              className={styles.modelRestore}
              onClick={() => restoreHiddenModels()}
            >
              {t('settingsModelRestore')}
            </button>
          </div>
        ) : null}
        <div className={styles.modelManualRow}>
          <input
            type="text"
            spellCheck={false}
            autoComplete="off"
            className={styles.modelManualInput}
            placeholder={t('settingsModelManualPlaceholder')}
            value={manual}
            onChange={(event) => setManual(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                if (manual.trim()) {
                  setModel(manual.trim())
                  setManual('')
                }
              }
            }}
          />
          <Button
            variant="outlined"
            size="m"
            disabled={!manual.trim()}
            onClick={() => {
              if (manual.trim()) {
                setModel(manual.trim())
                setManual('')
              }
            }}
          >
            {t('settingsModelSave')}
          </Button>
        </div>
        <div className={styles.description}>{t('settingsModelManual')}</div>
      </div>
    </>
  )
}
