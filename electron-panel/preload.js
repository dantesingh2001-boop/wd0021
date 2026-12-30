const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wdElectron', {
  minimize: () => ipcRenderer.send('wd:minimize'),
  toggleMaximize: () => ipcRenderer.send('wd:toggleMaximize'),
  close: () => ipcRenderer.send('wd:close'),
});
