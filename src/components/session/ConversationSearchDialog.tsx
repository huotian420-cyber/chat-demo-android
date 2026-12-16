import { useEffect, useMemo, useRef, useState } from 'react'
import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { Modal } from '../base/Modal.js'
import { IconSearchOutline16 } from '../base/icons.js'
import { useChatStore, selectSession } from '../../services/chat/store.js'
import {
  searchConversations,
  type ConversationSearchHit,
} from '../../services/chat/sessionSearch.js'
import {
  closeSessionSearch,
  focusMessage,
  useSessionSearch,
} from './sessionSearchState.js'
import { formatDate } from '../../utils/format.js'
import styles from './ConversationSearchDialog.module.css'

/** 对话记录全文搜索：标题 + 消息正文，支持多关键词（空格分隔，全部命中） */
export const ConversationSearchDialog = () => {
  const t = useTranslate()
  const open = useSessionSearch((state) => state.open)
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ConversationSearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const [error, setError] = useState(false)
  const requestId = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) {
      return
    }
    // 打开时聚焦输入框
    const timer = setTimeout(() => inputRef.current?.focus(), 30)
    return () => clearTimeout(timer)
  }, [open])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setResults([])
      setError(false)
      return
    }
    if (!query.trim()) {
      setResults([])
      setSearching(false)
      setError(false)
      return
    }
    const id = ++requestId.current
    setSearching(true)
    setError(false)
    const timer = setTimeout(() => {
      void searchConversations(query)
        .then((hits) => {
          if (id === requestId.current) {
            setResults(hits)
          }
        })
        .catch(() => {
          if (id === requestId.current) {
            setError(true)
          }
        })
        .finally(() => {
          if (id === requestId.current) {
            setSearching(false)
          }
        })
    }, 180)
    return () => clearTimeout(timer)
  }, [open, query])

  const sessionsCount = useChatStore((state) => state.sessions.length)
  const hasQuery = query.trim().length > 0
  const summary = useMemo(() => {
    if (!hasQuery) {
      return ''
    }
    return t('sessionSearchResultCount', { count: results.length })
  }, [hasQuery, results.length, t])

  const openHit = (hit: ConversationSearchHit) => {
    selectSession(hit.sessionId)
    if (hit.kind === 'message' && hit.messageId) {
      focusMessage(hit.sessionId, hit.messageId)
    }
    closeSessionSearch()
  }

  if (!open) {
    return null
  }

  return (
    <Modal
      title={t('sessionSearchTitle')}
      closable
      className={styles.dialog}
      onClose={closeSessionSearch}
    >
      <div className={styles.searchBox}>
        <span className={styles.searchIcon}>
          <IconSearchOutline16 />
        </span>
        <input
          ref={inputRef}
          type="search"
          className={styles.input}
          placeholder={t('sessionSearchPlaceholder')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              closeSessionSearch()
            } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              const first = results[0]
              if (first) {
                openHit(first)
              }
            }
          }}
        />
      </div>
      <div className={styles.statusRow}>
        <span>{summary}</span>
        {searching ? <span>{t('sessionSearchSearching')}</span> : null}
      </div>
      <div className={styles.results}>
        {!hasQuery ? (
          <div className={styles.hint}>
            {t('sessionSearchHint', { count: sessionsCount })}
          </div>
        ) : error ? (
          <div className={styles.hint}>{t('sessionSearchFailed')}</div>
        ) : !searching && results.length === 0 ? (
          <div className={styles.hint}>{t('sessionSearchEmpty')}</div>
        ) : (
          results.map((hit) => (
            <button
              key={`${hit.kind}-${hit.sessionId}-${hit.messageId ?? ''}`}
              type="button"
              className={clsx(styles.result, hit.kind === 'title' && styles.resultTitle)}
              onClick={() => openHit(hit)}
            >
              <div className={styles.resultHead}>
                <span className={styles.resultSession}>{hit.sessionTitle}</span>
                <span className={styles.resultMeta}>
                  {hit.kind === 'message' ? t(hit.role === 'user' ? 'sessionSearchRoleUser' : 'sessionSearchRoleAssistant') : t('sessionSearchTitleHit')}
                  {' · '}
                  {formatDate(hit.updatedAt) ?? ''}
                </span>
              </div>
              <div className={styles.resultSnippet}>{hit.snippet}</div>
            </button>
          ))
        )}
      </div>
    </Modal>
  )
}