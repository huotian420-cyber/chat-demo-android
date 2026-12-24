import { useEffect, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getDesktopBridge, type DesktopSearchConfig } from '../../services/desktop.js'
import { setApiBaseUrl, setSearchMode, setVisionModel, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { ModelSettings } from './ModelSettings.js'
import styles from './Settings.module.css'

/**
 * 「API 与搜索」设置：
 * - 聊天接口地址（可填中转站/兼容服务，留空走官方）
 * - 桌面端本地聚合搜索开关与各搜索后端的 Key / 地址
 */
export const SearchSettings = () => {
  const t = useTranslate()
  const apiBaseUrl = useSettings((state) => state.apiBaseUrl)
  const searchMode = useSettings((state) => state.searchMode)
  const visionModel = useSettings((state) => state.visionModel)
  const bridge = getDesktopBridge()
  const [baseUrlDraft, setBaseUrlDraft] = useState(apiBaseUrl)
  const [visionDraft, setVisionDraft] = useState(visionModel)
  const [visionSaved, setVisionSaved] = useState(false)
  const [config, setConfig] = useState<DesktopSearchConfig | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!bridge) {
      return
    }
    let live = true
    void bridge.getSearchConfig().then((next) => {
      if (live) {
        setConfig(next)
      }
    })
    return () => {
      live = false
    }
  }, [bridge])

  const applyBaseUrl = () => {
    const next = baseUrlDraft.trim()
    if (next === apiBaseUrl) {
      return
    }
    setApiBaseUrl(next)
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  const persist = async (patch: Partial<DesktopSearchConfig>) => {
    if (!bridge || !config) {
      return
    }
    const next = { ...config, ...patch }
    setConfig(next)
    setSaving(true)
    try {
      const stored = await bridge.setSearchConfig(patch)
      setConfig(stored)
    } finally {
      setSaving(false)
    }
  }

  const toggleBackend = (id: string) => {
    if (!config) {
      return
    }
    const enabled = config.enabledBackends.includes(id)
    const next = enabled
      ? config.enabledBackends.filter((item) => item !== id)
      : [...config.enabledBackends, id]
    if (next.length === 0) {
      return
    }
    void persist({ enabledBackends: next })
  }

  const setKey = (id: string, value: string) => {
    if (!config) {
      return
    }
    void persist({ keys: { ...config.keys, [id]: value } })
  }

  const setBase = (id: string, value: string) => {
    if (!config) {
      return
    }
    void persist({ baseURLs: { ...config.baseURLs, [id]: value } })
  }

  return (
    <>
      <ModelSettings />
      <div className={styles.cell}>
        <div className={styles.apiKey}>
          <div className={styles.label}>{t('settingsApiBaseUrl')}</div>
          <div className={styles.apiKeyInput}>
            <input
              type="text"
              inputMode="url"
              spellCheck={false}
              placeholder={t('settingsApiBaseUrlPlaceholder')}
              value={baseUrlDraft}
              onChange={(event) => setBaseUrlDraft(event.target.value)}
              onBlur={applyBaseUrl}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  applyBaseUrl()
                }
              }}
            />
            {saved ? <span className={styles.savedHint}>{t('historyExported')}</span> : null}
          </div>
          <div className={styles.description}>{t('settingsApiBaseUrlDescription')}</div>
        </div>
      </div>

      {bridge ? (
        <div className={styles.cell}>
          <div className={styles.apiKey}>
            <div className={styles.label}>{t('settingsSearchMode')}</div>
            <div className={styles.description}>{t('settingsSearchModeDescription')}</div>
          </div>
          <div className={styles.searchModeRow}>
            <Button
              variant={searchMode === 'local' ? 'primary' : 'outlined'}
              size="m"
              onClick={() => setSearchMode('local')}
            >
              {t('settingsSearchModeLocal')}
            </Button>
            <Button
              variant={searchMode === 'builtin' ? 'primary' : 'outlined'}
              size="m"
              onClick={() => setSearchMode('builtin')}
            >
              {t('settingsSearchModeBuiltin')}
            </Button>
          </div>
        </div>
      ) : null}

      <div className={styles.cell}>
        <div className={styles.apiKey}>
          <div className={styles.label}>{t('visionModel')}</div>
          <div className={styles.description}>{t('visionModelDescription')}</div>
        </div>
        <div className={styles.modelManualRow}>
          <input
            type="text"
            spellCheck={false}
            autoComplete="off"
            className={styles.modelManualInput}
            placeholder={t('visionModelPlaceholder')}
            value={visionDraft}
            onChange={(event) => setVisionDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                setVisionModel(visionDraft)
                setVisionSaved(true)
                setTimeout(() => setVisionSaved(false), 1500)
              }
            }}
          />
          <Button
            variant="outlined"
            size="m"
            disabled={!visionDraft.trim()}
            onClick={() => {
              setVisionModel(visionDraft)
              setVisionSaved(true)
              setTimeout(() => setVisionSaved(false), 1500)
            }}
          >
            {visionSaved ? t('visionModelSaved') : t('visionModelSave')}
          </Button>
        </div>
      </div>

      {bridge && config ? (
        <div className={styles.cell}>
          <div className={styles.label}>{t('settingsSearchBackends')}</div>
          <div className={styles.description}>{t('settingsSearchBackendsDescription')}</div>
          <div className={styles.backendList}>
            {config.backends.map((backend) => (
              <div key={backend.id} className={styles.backendRow}>
                <label className={styles.backendHead}>
                  <input
                    type="checkbox"
                    checked={backend.enabled}
                    onChange={() => toggleBackend(backend.id)}
                  />
                  <span className={styles.backendLabel}>{backend.label}</span>
                  <span className={styles.backendId}>{backend.id}</span>
                </label>
                <div className={styles.backendFields}>
                  <input
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    className={styles.backendKey}
                    placeholder={
                      backend.requiresKey
                        ? t('settingsSearchKeyRequired')
                        : backend.hasKey
                          ? t('settingsSearchKeySet')
                          : t('settingsSearchKeyOptional')
                    }
                    defaultValue={config.keys[backend.id] ?? ''}
                    onBlur={(event) => {
                      if (event.target.value !== (config.keys[backend.id] ?? '')) {
                        setKey(backend.id, event.target.value.trim())
                      }
                    }}
                  />
                  <input
                    type="text"
                    spellCheck={false}
                    className={styles.backendBase}
                    placeholder={backend.defaultBaseURL}
                    defaultValue={config.baseURLs[backend.id] ?? ''}
                    onBlur={(event) => {
                      const value = event.target.value.trim()
                      if (value !== (config.baseURLs[backend.id] ?? '')) {
                        setBase(backend.id, value)
                      }
                    }}
                  />
                </div>
              </div>
            ))}
          </div>
          {saving ? <div className={styles.description}>{t('settingsSaving')}</div> : null}
        </div>
      ) : null}
    </>
  )
}