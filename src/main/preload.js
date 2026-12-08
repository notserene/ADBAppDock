'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('dock', {
  getState: () => ipcRenderer.invoke('app:state'),
  saveSettings: (patch) => ipcRenderer.invoke('settings:update', patch),

  presets: {
    list: () => ipcRenderer.invoke('presets:list'),
    save: (payload) => ipcRenderer.invoke('presets:save', payload),
    delete: (name) => ipcRenderer.invoke('presets:delete', { name }),
  },

  adb: {
    redetect: () => ipcRenderer.invoke('adb:redetect'),
    choose: () => ipcRenderer.invoke('adb:choose'),
    killServer: () => ipcRenderer.invoke('adb:killServer'),
  },

  devices: {
    list: (payload) => ipcRenderer.invoke('devices:list', payload),
    select: (serial) => ipcRenderer.invoke('devices:select', { serial }),
    info: (serial) => ipcRenderer.invoke('devices:info', { serial }),
    connect: (host, port) => ipcRenderer.invoke('devices:connect', { host, port }),
    reboot: (serial, mode) => ipcRenderer.invoke('devices:reboot', { serial, mode }),
  },

  packages: {
    list: (serial) => ipcRenderer.invoke('packages:list', { serial }),
    sizes: (serial) => ipcRenderer.invoke('packages:sizes', { serial }),
    details: (serial, pkg) => ipcRenderer.invoke('packages:details', { serial, pkg }),
    action: (serial, action, packages, options) =>
      ipcRenderer.invoke('packages:action', { serial, action, packages, options }),
    install: (serial, files) => ipcRenderer.invoke('packages:install', { serial, files }),
    extract: (serial, packages) => ipcRenderer.invoke('packages:extract', { serial, packages }),
  },

  processes: {
    list: (serial) => ipcRenderer.invoke('processes:list', { serial }),
    end: (serial, target) => ipcRenderer.invoke('processes:end', { serial, ...target }),
  },

  shell: {
    run: (serial, command, timeout) => ipcRenderer.invoke('shell:run', { serial, command, timeout }),
  },

  rescue: {
    start: (options) => ipcRenderer.invoke('rescue:start', options),
    stop: () => ipcRenderer.invoke('rescue:stop'),
    status: () => ipcRenderer.invoke('rescue:status'),
    reset: () => ipcRenderer.invoke('rescue:reset'),
    saveBaseline: (serial, packages) => ipcRenderer.invoke('rescue:baseline:save', { serial, packages }),
    listBaselines: () => ipcRenderer.invoke('rescue:baseline:list'),
    deleteBaseline: (serial) => ipcRenderer.invoke('rescue:baseline:delete', { serial }),
    exportLog: () => ipcRenderer.invoke('rescue:export'),
    onStatus: (callback) => subscribe('rescue:status', callback),
  },

  updates: {
    check: () => ipcRenderer.invoke('updates:check'),
    open: () => ipcRenderer.invoke('updates:open'),
    onState: (callback) => subscribe('updates:state', callback),
  },

  openExternal: (url) => ipcRenderer.invoke('external:open', { url }),
});
