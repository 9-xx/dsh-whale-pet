const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('dshPet', {
  onSetState: (callback) => ipcRenderer.on('set-state', (_e, state) => callback(state)),
  onClickThroughChanged: (callback) =>
    ipcRenderer.on('click-through-changed', (_e, val) => callback(val)),
  setClickThrough: (ignore) => ipcRenderer.send('set-click-through', ignore),
  getPointerInfo: () => ipcRenderer.invoke('get-pointer-info'),
});
