import { create } from 'zustand'

/** 对话记录搜索弹窗：打开状态、查询词与「定位到某条消息」 */
type SessionSearchState = {
  open: boolean
  /** 命中后需要定位的消息（会话 + 消息 id），MessageList 消费后清空 */
  focus: { sessionId: string; messageId: string } | null
}

export const useSessionSearch = create<SessionSearchState>(() => ({ open: false, focus: null }))

export const openSessionSearch = () => useSessionSearch.setState({ open: true })

export const closeSessionSearch = () => useSessionSearch.setState({ open: false })

export const focusMessage = (sessionId: string, messageId: string) =>
  useSessionSearch.setState({ focus: { sessionId, messageId } })

export const clearFocusMessage = () => useSessionSearch.setState({ focus: null })
