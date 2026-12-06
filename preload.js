'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('launcher', {
  state: () => ipcRenderer.invoke('launcher:state'),
  chooseDirectory: () => ipcRenderer.invoke('launcher:directory'),
  install: settings => ipcRenderer.invoke('launcher:install', settings),
  launch: () => ipcRenderer.invoke('launcher:launch'),
  requestKey: () => ipcRenderer.invoke('launcher:key-open'),
  cancelKey: () => ipcRenderer.invoke('launcher:key-cancel'),
  saveKey: apiKey => ipcRenderer.invoke('launcher:key-save', { apiKey }),
  openKeyPage: () => ipcRenderer.invoke('launcher:key-page'),
  onStatus: callback => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('launcher:status', listener);
    return () => ipcRenderer.removeListener('launcher:status', listener);
  }
});
