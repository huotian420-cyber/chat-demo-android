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
import { createSettingsStore } from './settings-store.mjs'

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
let settingsStore = null
let mainWindow = null

function createWindow() {
  const iconPath = path.join(__dirname, 'icon.png')
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 840,
    minWidth: 720,
    minHeight: 560,
    backgroundColor: '#071426',
    autoHideMenuBar: true,
    title: 'DeepSeek Chat',
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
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
  settingsStore = createSettingsStore()

  ipcMain.on('settings:getAll', (event) => {
    event.returnValue = settingsStore.getAll()
  })

  ipcMain.on('settings:set', (_event, key, value) => {
    settingsStore.set(key, value)
  })

  // 长期记忆的 Markdown 源文件：userData/memories.md。启动同步读，写走原子替换；
  // 外部编辑器改了这个文件时用 fs.watch 推给页面（删一行就删一条记忆）。
  const memoryPath = path.join(app.getPath('userData'), 'memories.md')
  const readMemory = () => {
    try {
      return fs.readFileSync(memoryPath, 'utf8')
    } catch {
      return ''
    }
  }
  const writeMemory = (text) => {
    try {
      fs.mkdirSync(path.dirname(memoryPath), { recursive: true })
      const tmp = `${memoryPath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, String(text ?? ''), 'utf8')
      fs.renameSync(tmp, memoryPath)
    } catch {
      // 写失败不阻断对话
    }
  }
  ipcMain.on('memory:get', (event) => {
    event.returnValue = readMemory()
  })
  ipcMain.on('memory:set', (_event, text) => {
    writeMemory(text)
  })
  let memoryWatchTimer = null
  try {
    fs.mkdirSync(path.dirname(memoryPath), { recursive: true })
    if (!fs.existsSync(memoryPath)) {
      writeMemory('# DeepSeek Chat 长期记忆\n\n')
    }
    fs.watch(path.dirname(memoryPath), (_event, filename) => {
      if (filename !== 'memories.md') {
        return
      }
      clearTimeout(memoryWatchTimer)
      memoryWatchTimer = setTimeout(() => {
        const text = readMemory()
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send('memory:changed', text)
        }
      }, 200)
    })
  } catch {
    // watch 不可用时只靠页面自己读写
  }

  ipcMain.handle('search:run', async (event, request) => {
    const payload = request && typeof request === 'object' ? request : {}
    return searchService.search(payload)
  })

  ipcMain.handle('search:getConfig', async () => searchService.getConfig())

  ipcMain.handle('search:setConfig', async (_event, next) => searchService.setConfig(next || {}))

  // 网页正文读取（本地搜索只给 snippet，回答前把结果页正文抓回来）
  ipcMain.handle('page:read', async (_event, rawUrl) => {
    try {
      const url = new URL(String(rawUrl))
      if (!/^https?:$/.test(url.protocol)) {
        return { error: 'unsupported url' }
      }
      const response = await fetch(url, {
        redirect: 'follow',
        signal: AbortSignal.timeout(12000),
        headers: {
          accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
        },
      })
      if (!response.ok) {
        return { error: `HTTP ${response.status}` }
      }
      const contentType = response.headers.get('content-type') || ''
      const body = (await response.text()).slice(0, 1500000)
      return { contentType, body }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  })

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
              dialogOnStart: !!document.querySelector('[role="dialog"]'),
              platform: document.documentElement.dataset.platform,
              bgLoaded: getComputedStyle(root).backgroundImage.includes('url('),
              hasMainKey: !!(
                window.desktopBridge.getSettings && window.desktopBridge.getSettings()['chat-demo:api-key']
              ),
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
          // 模型隐藏 / 恢复：在设置面板里点掉一个模型，确认下拉里消失、能恢复
          const hideResult = await mainWindow.webContents.executeJavaScript(`(async () => {
            const panel = document.querySelector('[role="tabpanel"]')
            const rows = panel ? Array.from(panel.querySelectorAll('[class*="modelListItem-"]')) : []
            const before = rows.map((row) => row.innerText.split('\\n')[0].trim())
            const row = rows.find((item) => item.innerText.includes('deepseek-flash'))
            if (!row) return { error: 'model row not found', before }
            const hideButton = row.querySelector('button')
            hideButton.click()
            await new Promise((resolve) => setTimeout(resolve, 300))
            const select = document.querySelector('[role="tabpanel"] select[aria-label="模型"]')
            const after = select ? Array.from(select.options).map((o) => o.value) : []
            const restore = Array.from(document.querySelectorAll('[role="tabpanel"] button'))
              .find((b) => (b.innerText || '').includes('恢复隐藏的模型'))
            const hiddenButtonVisible = !!restore
            const hiddenInMain = window.desktopBridge.getSettings()['chat-demo:hidden-models'] || null
            // 不点恢复：让“已隐藏”状态在下一轮 reload 后仍生效，验证持久化
            return {
              before,
              after,
              hiddenButtonVisible,
              hiddenInMain,
              modelAfter: localStorage.getItem('chat-demo:model'),
            }
          })()`)
          console.log('SMOKE_HIDE_MODEL ' + JSON.stringify(hideResult))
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
        if (smokePhase === 4) {
          smokePhase = 5
          await new Promise((resolve) => setTimeout(resolve, 800))
          // 验证 API Key 跨重启：先读上一次进程写下的（加密存储解密后的）值，再写新的测试值
          const before = settingsStore.getAll()
          settingsStore.set('chat-demo:api-key', 'sk-smoke-test-only')
          settingsStore.set('chat-demo:model', 'deepseek-v4-pro')
          settingsStore.set('chat-demo:api-base-url', 'https://relay.example.com/v1')
          const after = settingsStore.getAll()
          console.log(
            'SMOKE_PERSIST ' +
              JSON.stringify({
                hadKeyBefore: typeof before['chat-demo:api-key'] === 'string' && before['chat-demo:api-key'].length > 0,
                hadModelBefore: before['chat-demo:model'] ?? null,
                hasKey: after['chat-demo:api-key'] === 'sk-smoke-test-only',
                model: after['chat-demo:model'],
                base: after['chat-demo:api-base-url'],
                hasIcon: fs.existsSync(path.join(__dirname, 'icon.png')),
                platform: await mainWindow.webContents.executeJavaScript(
                  'document.documentElement.dataset.platform'
                ),
              })
          )
        }
        if (smokePhase === 5) {
          smokePhase = 6
          // 回到桌面尺寸，关掉可能开着的设置弹窗，截一张图看外观
          mainWindow.setSize(1240, 840)
          await new Promise((resolve) => setTimeout(resolve, 600))
          await mainWindow.webContents.executeJavaScript(`(async () => {
            const close = document.querySelector('button[aria-label="关闭"]')
            if (close) close.click()
          })()`)
          await new Promise((resolve) => setTimeout(resolve, 500))
          const shot = await mainWindow.webContents.capturePage()
          fs.writeFileSync(path.join(process.env.DSCHAT_SHOT_DIR || app.getPath('userData'), 'smoke-shot.png'), shot.toPNG())
          const styles = await mainWindow.webContents.executeJavaScript(`(() => {
            const app = document.querySelector('.ds-app')
            const sider = document.querySelector('.ds-sider')
            const welcome = document.querySelector('.ds-welcome')
            const css = (el) => (el ? getComputedStyle(el).backgroundImage : null)
            // 新对话按钮：加号与文字应当垂直居中对齐、左右留白均衡
            const newBtn = sider ? sider.querySelector('button[class*="newChat-"]') : null
            const icon = newBtn ? newBtn.querySelector('span[class*="newChatIcon-"]') : null
            const nb = newBtn ? newBtn.getBoundingClientRect() : null
            const ib = icon ? icon.getBoundingClientRect() : null
            const tr = document.createRange()
            if (newBtn) {
              tr.selectNodeContents(newBtn)
            }
            const textRect = newBtn ? Array.from(newBtn.childNodes).filter((n) => n.nodeType === 3 && n.textContent.trim()).length
              ? (() => {
                  const range = document.createRange()
                  const textNode = Array.from(newBtn.childNodes).find((n) => n.nodeType === 3 && n.textContent.trim())
                  range.selectNodeContents(textNode)
                  return range.getBoundingClientRect()
                })()
              : null
            : null
            const toggle = document.querySelector('.ds-chat-input button[class*="toggle-"]')
            const ts = toggle ? getComputedStyle(toggle) : null
            return {
              appBg: css(app),
              siderBg: sider ? getComputedStyle(sider).backgroundColor : null,
              hasLogo: !!document.querySelector('.ds-logo-mark'),
              hasHero: !!document.querySelector('.ds-welcome [class*="hero"]'),
              heroText: document.querySelector('.ds-welcome [class*="heroTitle"]')?.textContent || null,
              textColor: welcome ? getComputedStyle(welcome).color : null,
              newChat: nb && ib && textRect ? {
                button: { x: Math.round(nb.x), w: Math.round(nb.width), h: Math.round(nb.height) },
                icon: { centerX: Math.round(ib.x + ib.width / 2), centerY: Math.round(ib.y + ib.height / 2), w: Math.round(ib.width) },
                text: { left: Math.round(textRect.left), right: Math.round(textRect.right), centerY: Math.round(textRect.top + textRect.height / 2) },
                iconLeftOfText: ib.right <= textRect.left + 2,
                verticallyCentered: Math.abs((ib.y + ib.height / 2) - (textRect.top + textRect.height / 2)) <= 2,
                // 整个「图标 + 文字」组合相对按钮居中（两侧留白相等）
                groupCentered: Math.abs((ib.x + textRect.right) / 2 - (nb.x + nb.width / 2)) <= 3,
              } : null,
              toggleStyle: ts ? {
                borderColor: ts.borderTopColor,
                backgroundColor: ts.backgroundColor,
                color: ts.color,
                borderWidth: ts.borderTopWidth,
              } : null,
              // 边框精修后的实际取值：输入框/弹窗应无描边
              borderPolish: {
                inputBorder: getComputedStyle(document.querySelector('.ds-chat-input')).borderTopWidth,
                inputShadow: getComputedStyle(document.querySelector('.ds-chat-input')).boxShadow.slice(0, 80),
              },
            }
          })()`)
          console.log('SMOKE_THEME ' + JSON.stringify(styles))
          // 最后一轮：重新打开设置，验证隐藏状态跨 reload 仍生效；然后恢复隐藏项
          const restored = await mainWindow.webContents.executeJavaScript(`(async () => {
            const buttons = Array.from(document.querySelectorAll('button'))
            const settingsButton = buttons.find((b) => (b.innerText || '').trim() === '设置')
            if (!settingsButton) return { error: 'settings button not found' }
            settingsButton.click()
            await new Promise((resolve) => setTimeout(resolve, 500))
            const tab = Array.from(document.querySelectorAll('button[role="tab"]'))
              .find((b) => (b.innerText || '').includes('API 与搜索'))
            tab.click()
            await new Promise((resolve) => setTimeout(resolve, 700))
            const panel = document.querySelector('[role="tabpanel"]')
            const select = panel.querySelector('select[aria-label="模型"]')
            const options = Array.from(select.options).map((o) => o.value)
            const restore = Array.from(panel.querySelectorAll('button'))
              .find((b) => (b.innerText || '').includes('恢复隐藏的模型'))
            const hiddenBefore = !!restore
            if (restore) restore.click()
            await new Promise((resolve) => setTimeout(resolve, 300))
            const optionsAfter = Array.from(select.options).map((o) => o.value)
            return { options, hiddenBefore, optionsAfter, mainHidden: window.desktopBridge.getSettings()['chat-demo:hidden-models'] || null }
          })()`)
          console.log('SMOKE_HIDE_PERSIST ' + JSON.stringify(restored))
          // 长期记忆 Markdown 源文件：写入 memories.md → 主进程 fs.watch 推送到页面 → 设置里列表出现
          writeMemory('# DeepSeek Chat 长期记忆\n\n- 测试记忆：用户喜欢深蓝色\n')
          await new Promise((resolve) => setTimeout(resolve, 800))
          const memoryCheck = await mainWindow.webContents.executeJavaScript(`(async () => {
            const buttons = Array.from(document.querySelectorAll('button[role="tab"]'))
            const tab = buttons.find((b) => (b.innerText || '').includes('上下文'))
            if (tab) tab.click()
            await new Promise((resolve) => setTimeout(resolve, 500))
            const panel = document.querySelector('[role="tabpanel"]')
            const entries = Array.from(panel ? panel.querySelectorAll('[class*="item"]') : []).map((el) => el.innerText)
            return {
              hasMemoryTitle: panel ? panel.innerText.includes('长期记忆') : false,
              hasMemoryMarkdown: typeof window.desktopBridge.getMemoryMarkdown === 'function',
              fileText: window.desktopBridge.getMemoryMarkdown().slice(0, 80),
              entries,
            }
          })()`)
          console.log('SMOKE_MEMORY_MD ' + JSON.stringify(memoryCheck))
          // 带「对话摘要」区的 memories.md：摘要应出现在设置页并写回时不丢
          writeMemory(
            '# DeepSeek Chat 长期记忆\n\n- 测试记忆：用户喜欢深蓝色\n\n## 对话摘要（自动压缩生成，仅供参考）\n\n### 我的测试对话\n\n用户问过天气，助手回答了晴天。\n'
          )
          await new Promise((resolve) => setTimeout(resolve, 800))
          const summaryCheck = await mainWindow.webContents.executeJavaScript(`(async () => {
            const panel = document.querySelector('[role="tabpanel"]')
            const details = panel ? panel.querySelector('details') : null
            if (details) details.open = true
            await new Promise((resolve) => setTimeout(resolve, 200))
            const text = panel ? panel.innerText : ''
            return {
              hasSummarySection: text.includes('自动压缩的对话摘要'),
              hasSummaryTitle: text.includes('我的测试对话'),
              hasSummaryText: text.includes('用户问过天气，助手回答了晴天。'),
            }
          })()`)
          console.log('SMOKE_MEMORY_SUMMARY ' + JSON.stringify(summaryCheck))
          // 在界面里删掉这条记忆 → 应写回 memories.md
          const memoryRemoved = await mainWindow.webContents.executeJavaScript(`(async () => {
            const panel = document.querySelector('[role="tabpanel"]')
            const remove = panel ? panel.querySelector('button[aria-label="删除这条记忆"]') : null
            if (!remove) return { error: 'remove button not found' }
            remove.click()
            await new Promise((resolve) => setTimeout(resolve, 300))
            return { clicked: true }
          })()`)
          await new Promise((resolve) => setTimeout(resolve, 500))
          console.log(
            'SMOKE_MEMORY_REMOVE ' +
              JSON.stringify({
                ...memoryRemoved,
                fileText: readMemory().slice(0, 120),
                keepsSummary: readMemory().includes('我的测试对话'),
              })
          )
        }
      } catch (error) {
        console.log('SMOKE_ERROR ' + String(error))
      } finally {
        if (smokePhase >= 6) {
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
