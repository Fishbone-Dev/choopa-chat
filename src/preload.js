const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('choopa', {
  platform: () => ipcRenderer.invoke('platform'),
  config: () => ipcRenderer.invoke('config'),
  startHost: (opts) => ipcRenderer.invoke('host:start', opts),
  stopHost: () => ipcRenderer.invoke('host:stop'),
  hostStatus: () => ipcRenderer.invoke('host:status'),
  showWindow: () => ipcRenderer.invoke('win:show'),
  attention: (opts) => ipcRenderer.invoke('win:attention', opts),
  setBadge: (n) => ipcRenderer.invoke('win:badge', n),
  setPrefs: (p) => ipcRenderer.invoke('app:prefs', p),
  listSources: () => ipcRenderer.invoke('sources:list'),
  selectShare: (sel) => ipcRenderer.invoke('share:select', sel),
  shareAudioMode: () => ipcRenderer.invoke('share:audio-mode'),
  contextMenu: (items, x, y) => ipcRenderer.send('menu', { items, x, y }),
  onMenuPick: (cb) => ipcRenderer.on('menu-pick', (_e, id) => cb(id)),
  log: (level, text) => ipcRenderer.send('log:write', level, text),
  logs: {
    read: () => ipcRenderer.invoke('log:read'),
    open: () => ipcRenderer.invoke('log:open'),
  },
  update: {
    publish: () => ipcRenderer.invoke('update:publish'),
    publishCode: () => ipcRenderer.invoke('update:publish-code'),
    info: () => ipcRenderer.invoke('update:info'),
    begin: (u) => ipcRenderer.invoke('update:begin', u),
    chunk: (i, data) => ipcRenderer.invoke('update:chunk', i, data),
    finish: (serverPub) => ipcRenderer.invoke('update:finish', serverPub),
    install: () => ipcRenderer.invoke('update:install'),
    drop: () => ipcRenderer.invoke('update:drop'),
  },
  linuxAudio: {
    setup: () => ipcRenderer.invoke('linuxAudio:setup'),
    activate: (app) => ipcRenderer.invoke('linuxAudio:activate', app),
    apps: () => ipcRenderer.invoke('linuxAudio:apps'),
    teardown: () => ipcRenderer.invoke('linuxAudio:teardown'),
  },
});
