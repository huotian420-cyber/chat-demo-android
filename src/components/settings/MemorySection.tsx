import { useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  clearMemories,
  removeMemory,
  useMemories,
} from '../../services/memory.js'
import { Button } from '../base/Button.js'
import { IconTrashOutline16 } from '../base/icons.js'
import styles from './MemorySection.module.css'

/** 长期记忆管理：列表 + 单条删除 + 清空（从对话摘要里自动提取的条目） */
export const MemorySection = () => {
  const t = useTranslate()
  const entries = useMemories((state) => state.entries)
  const [confirmClear, setConfirmClear] = useState(false)

  return (
    <div className={styles.section}>
      <div className={styles.head}>
        <div className={styles.headText}>
          <div className={styles.title}>{t('memoryTitle')}</div>
          <div className={styles.description}>{t('memoryDescription')}</div>
        </div>
        {entries.length > 0 ? (
          confirmClear ? (
            <div className={styles.confirm}>
              <Button
                variant="outlined"
                size="s"
                onClick={() => setConfirmClear(false)}
              >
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
            <Button
              variant="outlined"
              size="s"
              onClick={() => setConfirmClear(true)}
            >
              {t('memoryClearAll')}
            </Button>
          )
        ) : null}
      </div>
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
    </div>
  )
}