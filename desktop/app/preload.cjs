const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  search: (request) => ipcRenderer.invoke('search:run', request),
  getSearchConfig: () => ipcRenderer.invoke('search:getConfig'),
  setSearchConfig: (config) => ipcRenderer.invoke('search:setConfig', config),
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
  // 让主进程打开系统文件选择器/另存为（占位，供以后扩展）
  platformInfo: () => ({ platform: process.platform, appVersion: process.env.npm_package_version || '' }),
})
