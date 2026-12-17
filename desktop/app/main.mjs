// Electron main process for the Windows desktop build.
//
// - serves the static chat-demo bundle over a custom app:// scheme so the
//   page has a real origin (CORS to api.deepseek.com / relay works, IndexedDB
//   and localStorage work like the web build)
// - runs the unified search plugin (desktop/websearch, patched upstream copy)
//   in the main process; the renderer calls it over IPC
// - keeps search config in userData so API keys stay out of localStorage

import { app, BrowserWindow, ipcMain, protocol, shell, Menu } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createSearchService } from './search-service.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rendererDir = path.join(__dirname, 'renderer')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true,
    },
  },
])

let searchService = null
let mainWindow = null

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#ffffff',
    autoHideMenuBar: true,
    title: 'DeepSeek Chat',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  })

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url)
    }
    return { action: 'deny' }
  })

  // External links inside the page navigate in-window by default; open them externally.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('app://')) {
      event.preventDefault()
      if (/^https?:\/\//i.test(url)) {
        void shell.openExternal(url)
      }
    }
  })

  void mainWindow.loadURL('app://bundle/index.html')
}

app.whenReady().then(() => {
  protocol.handle('app', async (request) => {
    try {
      const url = new URL(request.url)
      let pathname = decodeURIComponent(url.pathname)
      if (pathname === '/' || pathname === '') {
        pathname = '/index.html'
      }
      const filePath = path.normalize(path.join(rendererDir, pathname))
      // never serve outside the renderer dir
      if (!filePath.startsWith(rendererDir)) {
        return new Response('Forbidden', { status: 403 })
      }
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        // SPA fallback
        const fallback = path.join(rendererDir, 'index.html')
        if (fs.existsSync(fallback)) {
          return new Response(fs.readFileSync(fallback), {
            headers: { 'content-type': MIME['.html'] },
          })
        }
        return new Response('Not Found', { status: 404 })
      }
      const ext = path.extname(filePath).toLowerCase()
      const body = fs.readFileSync(filePath)
      return new Response(body, {
        headers: {
          'content-type': MIME[ext] || 'application/octet-stream',
          ...(ext === '.html' ? { 'cache-control': 'no-store' } : {}),
        },
      })    } catch (error) {
      return new Response(String(error), { status: 500 })
    }
  })

  searchService = createSearchService({ dataDir: app.getPath('userData') })

  ipcMain.handle('search:run', async (event, request) => {
    const payload = request && typeof request === 'object' ? request : {}
    return searchService.search(payload)
  })

  ipcMain.handle('search:getConfig', async () => searchService.getConfig())

  ipcMain.handle('search:setConfig', async (_event, next) => searchService.setConfig(next || {}))

  ipcMain.handle('app:info', async () => ({
    version: app.getVersion(),
    platform: process.platform,
  }))

  Menu.setApplicationMenu(null)
  createWindow()

  // 冒烟自检：DSCHAT_SMOKE=1 时加载完成后在页面里跑一段断言，打印 JSON 后退出
  if (process.env.DSCHAT_SMOKE === '1') {
    let smokePhase = 0
    mainWindow.webContents.on('did-finish-load', async () => {
      try {
        if (smokePhase === 0) {
          smokePhase = 1
          const seeded = await mainWindow.webContents.executeJavaScript(`(async () => {
            const bridge = window.desktopBridge
            const root = document.getElementById('root')
            const text = root ? root.innerText : ''
            let search = null
            try {
              search = await bridge.search({ query: 'DeepSeek API 文档', maxResults: 3 })
            } catch (e) {
              search = { error: String(e) }
            }
            let config = null
            try {
              config = await bridge.getSearchConfig()
            } catch (e) {
              config = { error: String(e) }
            }
            // 往 IndexedDB 里塞一条带关键词的会话，供下一步的「搜索对话记录」验证
            await new Promise((resolve, reject) => {
              const request = indexedDB.open('chat-demo')
              request.onerror = () => reject(request.error)
              request.onsuccess = () => {
                const db = request.result
                const tx = db.transaction(['sessions', 'sessionSummaries'], 'readwrite')
                const now = Date.now()
                const session = {
                  id: 'smoke-session-1',
                  title: 'smoke 关键词测试会话',
                  createdAt: now,
                  updatedAt: now,
                  rootMessageId: 'smoke-user-1',
                  messages: [
                    {
                      id: 'smoke-user-1',
                      role: 'user',
                      content: '请帮我找一个关于 smoke关键词 的答案',
                      files: [],
                      createdAt: now,
                      parentId: null,
                      selectedChildId: 'smoke-assistant-1',
                    },
                    {
                      id: 'smoke-assistant-1',
                      role: 'assistant',
                      createdAt: now,
                      model: 'deepseek-flash',
                      prefix: true,
                      status: 'done',
                      blocks: [{ type: 'text', text: '这是 smoke关键词 的回复内容，用于验证对话搜索。' }],
                      parentId: 'smoke-user-1',
                    },
                  ],
                }
                tx.objectStore('sessions').put(session)
                tx.objectStore('sessionSummaries').put({
                  id: session.id,
                  title: session.title,
                  createdAt: now,
                  updatedAt: now,
                  fileIds: [],
                })
                tx.oncomplete = () => resolve()
                tx.onerror = () => reject(tx.error)
              }
            })
            return {
              bridge: !!bridge,
              rootChildren: root ? root.children.length : 0,
              textLength: text.length,
              textSample: text.slice(0, 120),
              searchCount: search && search.sources ? search.sources.length : 0,
              searchError: search && search.error,
              backendCount: config && config.backends ? config.backends.length : 0,
              enabled: config && config.enabledBackends,
            }
          })()`)
          console.log('SMOKE_RESULT ' + JSON.stringify(seeded))
          mainWindow.webContents.reload()
          return
        }
        if (smokePhase === 1) {
          smokePhase = 2
          await new Promise((resolve) => setTimeout(resolve, 2000))
          const result = await mainWindow.webContents.executeJavaScript(`(async () => {
            const buttons = Array.from(document.querySelectorAll('button'))
            const searchButton = buttons.find((b) => (b.innerText || '').includes('搜索对话记录'))
            if (!searchButton) {
              return { error: 'search button not found' }
            }
            searchButton.click()
            await new Promise((resolve) => setTimeout(resolve, 400))
            const input = document.querySelector('input[type="search"]')
            if (!input) {
              return { error: 'search input not found' }
            }
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
            setter.call(input, 'smoke关键词')
            input.dispatchEvent(new Event('input', { bubbles: true }))
            await new Promise((resolve) => setTimeout(resolve, 1500))
            const results = Array.from(document.querySelectorAll('[class*="result"]'))
              .map((el) => el.innerText || '')
              .filter((t) => t.includes('smoke关键词'))
            return { resultCount: results.length, sample: results.slice(0, 2) }
          })()`)
          console.log('SMOKE_SEARCH ' + JSON.stringify(result))
        }
        if (smokePhase === 2) {
          smokePhase = 3
          await new Promise((resolve) => setTimeout(resolve, 1200))
          const result = await mainWindow.webContents.executeJavaScript(`(async () => {
            const buttons = Array.from(document.querySelectorAll('button'))
            const settingsButton = buttons.find((b) => (b.innerText || '').trim() === '设置')
            if (!settingsButton) {
              return { error: 'settings button not found' }
            }
            settingsButton.click()
            await new Promise((resolve) => setTimeout(resolve, 600))
            const tab = Array.from(document.querySelectorAll('button[role="tab"]'))
              .find((b) => (b.innerText || '').includes('API 与搜索'))
            if (!tab) {
              return { error: 'api tab not found' }
            }
            tab.click()
            await new Promise((resolve) => setTimeout(resolve, 900))
            const panel = document.querySelector('[role="tabpanel"]')
            const panelText = panel ? panel.innerText : ''
            const select = panel ? panel.querySelector('select[aria-label="模型"]') : null
            const options = select ? Array.from(select.options).map((o) => o.value) : []
            const composerSelect = document.querySelector('button[aria-label="模型"]')
            if (select && options.includes('deepseek-v4-pro')) {
              select.value = 'deepseek-v4-pro'
              select.dispatchEvent(new Event('change', { bubbles: true }))
              await new Promise((resolve) => setTimeout(resolve, 200))
            }
            return {
              hasModelTitle: panelText.includes('当前模型'),
              hasRefresh: panelText.includes('刷新模型列表'),
              hasApiBase: panelText.includes('API 地址'),
              hasSearchMode: panelText.includes('联网搜索方式'),
              options,
              composerSelect: !!composerSelect,
              savedModel: localStorage.getItem('chat-demo:model'),
            }
          })()`)
          console.log('SMOKE_SETTINGS ' + JSON.stringify(result))
          // 下一阶段：缩到手机宽度，检查模型选择器不再遮挡语音/文件/发送
          mainWindow.setMinimumSize(320, 400)
          mainWindow.setSize(390, 844)
          mainWindow.webContents.reload()
          return
        }
        if (smokePhase === 3) {
          smokePhase = 4
          await new Promise((resolve) => setTimeout(resolve, 2500))
          const result = await mainWindow.webContents.executeJavaScript(`(async () => {
            // 没有 Key 时启动会自动打开设置弹窗，先关掉再点按钮
            const close = document.querySelector('button[aria-label="关闭"]')
            if (close) {
              close.click()
              await new Promise((resolve) => setTimeout(resolve, 400))
            }
            const byLabel = (label) => Array.from(document.querySelectorAll('button'))
              .find((b) => (b.getAttribute('aria-label') || '') === label)
            const model = byLabel('模型')
            const voice = byLabel('语音输入') || byLabel('非 HTTPS 页面无法使用语音输入')
            const upload = byLabel('上传文件')
            const send = byLabel('发送')
            const rectOf = (el) => {
              if (!el) return null
              const r = el.getBoundingClientRect()
              return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, w: r.width, h: r.height }
            }
            const hitDetail = (el) => {
              if (!el) return null
              const r = el.getBoundingClientRect()
              const target = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
              const style = getComputedStyle(el)
              return {
                tag: target ? target.tagName : null,
                label: target ? target.getAttribute && target.getAttribute('aria-label') : null,
                cls: target && typeof target.className === 'string' ? target.className.slice(0, 40) : null,
                pointerEvents: style.pointerEvents,
                visibility: style.visibility,
                display: style.display,
                opacity: style.opacity,
              }
            }
            const overlap = (a, b) =>
              !!a && !!b && a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y
            const boxes = { model: rectOf(model), voice: rectOf(voice), upload: rectOf(upload), send: rectOf(send) }
            return {
              innerWidth: window.innerWidth,
              boxes,
              modelAboveControls:
                !!boxes.model && !!boxes.voice &&
                boxes.model.bottom <= Math.min(boxes.voice.y, boxes.upload.y, boxes.send.y) + 1,
              overlapModelVoice: overlap(boxes.model, boxes.voice),
              overlapModelUpload: overlap(boxes.model, boxes.upload),
              overlapModelSend: overlap(boxes.model, boxes.send),
              overlapVoiceUpload: overlap(boxes.voice, boxes.upload),
              overlapVoiceSend: overlap(boxes.voice, boxes.send),
              overlapUploadSend: overlap(boxes.upload, boxes.send),
              hits: { voice: hitDetail(voice), upload: hitDetail(upload), send: hitDetail(send), model: hitDetail(model) },
              horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
            }
          })()`)
          console.log('SMOKE_MOBILE ' + JSON.stringify(result))
        }
      } catch (error) {
        console.log('SMOKE_ERROR ' + String(error))
      } finally {
        if (smokePhase >= 4) {
          app.quit()
        }
      }
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
