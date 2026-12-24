const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  search: (request) => ipcRenderer.invoke('search:run', request),
  getSearchConfig: () => ipcRenderer.invoke('search:getConfig'),
  setSearchConfig: (config) => ipcRenderer.invoke('search:setConfig', config),
  readPage: (url) => ipcRenderer.invoke('page:read', url),
  appInfo: () => ipcRenderer.invoke('app:info'),
  // 同步读取启动时需要的设置；写入走异步，主进程落盘到 userData/settings.json
  getSettings: () => {
    try {
      return ipcRenderer.sendSync('settings:getAll') || {}
    } catch {
      return {}
    }
  },
  setSetting: (key, value) => {
    ipcRenderer.send('settings:set', key, value)
  },
  // 长期记忆：userData/memories.md，启动同步读；内容变化时由主进程推送
  getMemoryMarkdown: () => {
    try {
      return ipcRenderer.sendSync('memory:get') || ''
    } catch {
      return ''
    }
  },
  setMemoryMarkdown: (text) => {
    ipcRenderer.send('memory:set', text)
  },
  onMemoryChanged: (listener) => {
    ipcRenderer.on('memory:changed', (_event, text) => listener(typeof text === 'string' ? text : ''))
  },
  // 让主进程打开系统文件选择器/另存为（占位，供以后扩展）
  platformInfo: () => ({ platform: process.platform, appVersion: process.env.npm_package_version || '' }),
})
