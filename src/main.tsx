import { createRoot } from 'react-dom/client'
import { App } from './app/App.js'
import { setupTheme } from './app/theme.js'
import { installNativeBridge } from './services/nativeBridge.js'
import { ensureKatex } from './services/markdown/katex.js'
import './app/theme.css'
import './app/global.css'

// 原生壳里提前挂好桥：复制、导出文件走原生能力，不依赖 WebView 的 web 限制
installNativeBridge()

ensureKatex()
setupTheme()

createRoot(document.getElementById('root') as HTMLElement).render(<App />)