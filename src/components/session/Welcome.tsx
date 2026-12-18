import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { LogoMark } from '../base/Logo.js'
import { MobileHeader } from './MobileHeader.js'
import styles from './Welcome.module.css'

/** 新对话：问候语 + 输入框。桌面端居中；移动端输入框吸底 */
export const Welcome = () => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  return (
    <div className={`${styles.container} ds-welcome-container`}>
      {isMobile ? <MobileHeader /> : null}
      <div className={`${styles.welcome} ds-welcome`}>
        <div className={styles.hero}>
          <span className={styles.heroMark}>
            <LogoMark size={76} />
          </span>
          <div className={styles.heroTitle}>{t('appName')}</div>
          <div className={styles.heroSubtitle}>{t('appTagline')}</div>
        </div>
        <div className={styles.greeting}>{t('welcomeMessageChat250808')}</div>
        <div className={styles.inputCard}>
          <ChatInput sessionId={null} />
        </div>
        {isMobile ? <div className={styles.caveat}>{t('contentCaveat')}</div> : null}
      </div>
    </div>
  )
}
