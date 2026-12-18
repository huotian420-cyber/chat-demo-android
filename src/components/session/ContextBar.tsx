import { useEffect, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import {
  clearCompaction,
  compactSession,
  useChatStore,
} from '../../services/chat/store.js'
import { estimateSessionTokens, formatTokens } from '../../services/chat/context.js'
import { useSettings } from '../../services/settings.js'
import type { Session } from '../../services/chat/types.js'
import { Modal } from '../base/Modal.js'
import { Button } from '../base/Button.js'
import styles from './ContextBar.module.css'

/**
 * 上下文用量条：显示当前会话下一次请求的估算 token / 窗口，超阈值前可手动压缩。
 * 有压缩摘要时显示「已压缩 N 轮」，点开可看摘要并恢复完整历史。
 */
export const ContextBar = ({
  session,
  streaming,
}: {
  session: Session
  streaming: boolean
}) => {
  const t = useTranslate()
  const windowTokens = useSettings((state) => state.contextWindow)
  const [detailOpen, setDetailOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const importingHistory = useChatStore((state) => state.importingHistory)
  // token 估算要遍历整段会话；流式期间会话每 100ms 变一次，节流到每秒一次，
  // 定稿后立即刷新，避免长会话里估算本身变成新的卡顿源。
  const [used, setUsed] = useState(() => estimateSessionTokens(session))
  useEffect(() => {
    const timer = setTimeout(
      () => setUsed(estimateSessionTokens(session)),
      streaming ? 800 : 0
    )
    return () => clearTimeout(timer)
  }, [session, streaming])
  const ratio = Math.min(1, used / windowTokens)
  const compaction = session.compaction
  const disabled = busy || streaming || importingHistory

  const compact = async (preferLocal: boolean) => {
    if (disabled) {
      return
    }
    setBusy(true)
    try {
      await compactSession(session.id, { preferLocal })
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className={`${styles.bar} ds-context-bar`}>
        <button
          type="button"
          className={styles.usage}
          aria-label={t('contextLabel')}
          onClick={() => setDetailOpen(true)}
        >
          <span className={styles.label}>{t('contextLabel')}</span>
          <span className={styles.track} aria-hidden>
            <span
              className={clsx(
                styles.fill,
                ratio >= 0.85 && styles.danger,
                ratio >= 0.6 && ratio < 0.85 && styles.warn
              )}
              style={{ width: `${Math.max(2, ratio * 100)}%` }}
            />
          </span>
          <span className={styles.value}>
            {t('contextUsed', { used: formatTokens(used), total: formatTokens(windowTokens) })}
          </span>
          {compaction ? (
            <span className={styles.badge}>
              {t('contextCompactedRounds', { rounds: compaction.compactedRounds })}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          className={styles.compactButton}
          disabled={disabled}
          onClick={() => void compact(false)}
        >
          {busy ? t('contextCompacting') : t('contextCompactNow')}
        </button>
      </div>
      {detailOpen ? (
        <Modal
          title={t('contextLabel')}
          closable
          onClose={() => setDetailOpen(false)}
          footer={
            <>
              {compaction ? (
                <Button
                  variant="outlined"
                  size="m"
                  onClick={() => {
                    clearCompaction(session.id)
                    setDetailOpen(false)
                  }}
                >
                  {t('contextClearCompaction')}
                </Button>
              ) : null}
              <Button
                variant="outlined"
                size="m"
                disabled={disabled}
                title={t('contextCompactLocalHint')}
                onClick={() => void compact(true)}
              >
                {busy ? t('contextCompacting') : t('contextCompactLocal')}
              </Button>
              <Button
                variant="outlined"
                size="m"
                disabled={disabled}
                onClick={() => void compact(false)}
              >
                {busy ? t('contextCompacting') : t('contextCompactNow')}
              </Button>
            </>
          }
        >
          <div className={styles.detail}>
            <div className={styles.detailRow}>
              <span>{t('contextUsed', { used: formatTokens(used), total: formatTokens(windowTokens) })}</span>
              <span className={styles.percent}>{Math.round(ratio * 100)}%</span>
            </div>
            {compaction ? (
              <>
                <div className={styles.summaryTitle}>{t('contextSummaryLabel')}</div>
                <div className={styles.summary}>{compaction.summary}</div>
              </>
            ) : (
              <div className={styles.hint}>{t('contextCompactLocalHint')}</div>
            )}
          </div>
        </Modal>
      ) : null}
    </>
  )
}