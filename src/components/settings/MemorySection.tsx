import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  clearMemories,
  createMemoryFile,
  memoryFileKind,
  pickMemoryFile,
  removeMemory,
  replaceMemoriesFromMarkdown,
  unbindMemoryFile,
  useMemories,
} from '../../services/memory.js'
import { Button } from '../base/Button.js'
import { IconTrashOutline16 } from '../base/icons.js'
import styles from './MemorySection.module.css'

/**
 * 长期记忆管理：列表 + 单条删除 + 清空（从对话摘要里自动提取的条目）。
 * 桌面端：记忆的实际存储是 userData/memories.md，改文件即改记忆；
 * 安卓：可挑一个 .md 文件（SAF），之后自动读、自动写回。
 */
export const MemorySection = () => {
  const t = useTranslate()
  const entries = useMemories((state) => state.entries)
  const summaries = useMemories((state) => state.summaries)
  const fileBound = useMemories((state) => state.fileBound)
  const [confirmClear, setConfirmClear] = useState(false)
  const [fileBusy, setFileBusy] = useState(false)
  const [fileError, setFileError] = useState(false)
  const kind = memoryFileKind()

  const createFile = async () => {
    if (fileBusy) {
      return
    }
    setFileBusy(true)
    setFileError(false)
    try {
      await createMemoryFile()
    } catch {
      setFileError(true)
    } finally {
      setFileBusy(false)
    }
  }

  const pickFile = async () => {
    if (fileBusy) {
      return
    }
    setFileBusy(true)
    setFileError(false)
    try {
      const text = await pickMemoryFile()
      if (typeof text === 'string') {
        const count = replaceMemoriesFromMarkdown(text)
        setFileBusy(false)
        if (count === 0) {
          setFileError(true)
        }
      } else {
        setFileBusy(false)
      }
    } catch {
      setFileError(true)
      setFileBusy(false)
    }
  }

  return (
    <div className={styles.section}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <div className={styles.title}>{t('memoryTitle')}</div>
          <div className={styles.description}>
            {kind === 'desktop' ? t('memoryDescriptionDesktop') : t('memoryDescription')}
          </div>
        </div>
        {entries.length > 0 ? (
          confirmClear ? (
            <div className={styles.confirm}>
              <Button variant="outlined" size="s" onClick={() => setConfirmClear(false)}>
                {t('cancel')}
              </Button>
              <Button
                variant="dangerOutlined"
                size="s"
                onClick={() => {
                  clearMemories()
                  setConfirmClear(false)
                }}
              >
                {t('memoryClearAll')}
              </Button>
            </div>
          ) : (
            <Button variant="outlined" size="s" onClick={() => setConfirmClear(true)}>
              {t('memoryClearAll')}
            </Button>
          )
        ) : null}
      </div>
      {kind === 'android' ? (
        <div className={styles.fileRow}>
          <Button variant="outlined" size="s" disabled={fileBusy} onClick={() => void createFile()}>
            {t('memoryFileCreate')}
          </Button>
          <Button variant="outlined" size="s" disabled={fileBusy} onClick={() => void pickFile()}>
            {fileBusy ? t('memoryFilePicking') : t('memoryFilePick')}
          </Button>
          <span className={styles.fileHint}>
            {fileError
              ? t('memoryFileInvalid')
              : fileBound
                ? t('memoryFileBound', { count: entries.length + summaries.length })
                : t('memoryFileHint')}
          </span>
        </div>
      ) : null}
      {kind === 'android' && fileBound ? (
        <button
          type="button"
          className={styles.fileUnbind}
          onClick={() => void unbindMemoryFile()}
        >
          {t('memoryFileUnbind')}
        </button>
      ) : null}
      {entries.length === 0 ? (
        <div className={styles.empty}>{t('memoryEmpty')}</div>
      ) : (
        <ul className={styles.list}>
          {entries.map((entry) => (
            <li key={entry.id} className={styles.item}>
              <span className={styles.text}>{entry.text}</span>
              <button
                type="button"
                className={styles.remove}
                aria-label={t('memoryDelete')}
                onClick={() => removeMemory(entry.id)}
              >
                <IconTrashOutline16 />
              </button>
            </li>
          ))}
        </ul>
      )}
      {summaries.length > 0 ? (
        <details className={styles.summaries}>
          <summary className={styles.summariesSummary}>
            {t('memorySummariesTitle', { count: summaries.length })}
          </summary>
          {summaries.map((item) => (
            <div key={item.id} className={styles.summaryItem}>
              <div className={styles.summaryTitle}>{item.title || t('memorySummaryUntitled')}</div>
              <div className={styles.summaryText}>{item.text}</div>
            </div>
          ))}
        </details>
      ) : null}
    </div>
  )
}
