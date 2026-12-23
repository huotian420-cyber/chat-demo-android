import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { installNativeBridge } from './services/nativeBridge.js'
import { migrateSettingsToDesktop } from './services/settings.js'
import { getDesktopBridge } from './services/desktop.js'
import { ensureKatex } from './services/markdown/katex.js'
import { initMemoryFromFile } from './services/memory.js'
import './app/theme.css'
import './app/global.css'
import './app/desktop.css'

// 原生壳里提前挂好桥：复制、导出文件走原生能力，不依赖 WebView 的 web 限制
installNativeBridge()

// 桌面端：给 <html> 打上平台标记（CSS 据此启用背景/玻璃主题），并迁移老的 localStorage 设置
const desktop = getDesktopBridge()
if (desktop) {
  document.documentElement.dataset.platform = desktop.platform === 'android' ? 'android' : 'desktop'
  migrateSettingsToDesktop()
}

ensureKatex()
setupTheme()

// 安卓：启动时从用户选的 memories.md 同步记忆（桌面端在 memory.ts 加载时已同步读过）
void initMemoryFromFile()

createRoot(document.getElementById('root') as HTMLElement).render(<App />)