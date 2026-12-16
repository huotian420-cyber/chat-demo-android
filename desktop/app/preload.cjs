const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('desktopBridge', {
  isDesktop: true,
  platform: process.platform,
  search: (request) => ipcRenderer.invoke('search:run', request),
  getSearchConfig: () => ipcRenderer.invoke('search:getConfig'),
  setSearchConfig: (config) => ipcRenderer.invoke('search:setConfig', config),
  appInfo: () => ipcRenderer.invoke('app:info'),
})
