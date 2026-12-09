import { Capacitor } from '@capacitor/core'
import { Clipboard } from '@capacitor/clipboard'
import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { installNativeBridge } from './services/nativeBridge.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

// 原生壳里提前挂好桥：复制走原生剪贴板，不依赖 WebView 的 web 剪贴板权限
installNativeBridge({ isNative: () => Capacitor.isNativePlatform(), Clipboard })

ensureKatex()
setupTheme()

createRoot(document.getElementById('root') as HTMLElement).render(<App />)