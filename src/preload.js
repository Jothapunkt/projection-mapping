'use strict';
// Bridge between the sandboxed renderer windows and the main process.

const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel) => (cb) => {
  const fn = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('pm', {
  info: () => ipcRenderer.invoke('pm:info'),
  getState: () => ipcRenderer.invoke('pm:state'),
  call: (method, ...args) => ipcRenderer.invoke('pm:store', method, args),
  lookAt: (target) => ipcRenderer.invoke('pm:lookAt', target),
  calibrate: (opts) => ipcRenderer.invoke('pm:calibrate', opts),
  calibrationPoints: (opts) => ipcRenderer.invoke('pm:calibration:points', opts),
  cameraFrame: (camera) => ipcRenderer.invoke('pm:camera:frame', camera),
  phoneInfo: () => ipcRenderer.invoke('pm:phone:info'),
  setLandmarks: (body) => ipcRenderer.invoke('pm:calibration:landmarks', body),
  removeLandmarks: (names, camera) => ipcRenderer.invoke('pm:calibration:removeLandmarks', names, camera),
  listMedia: () => ipcRenderer.invoke('pm:media:list'),
  importMedia: () => ipcRenderer.invoke('pm:media:import'),
  removeMedia: (name) => ipcRenderer.invoke('pm:media:remove', name),
  displays: () => ipcRenderer.invoke('pm:displays'),
  setOutput: (opts) => ipcRenderer.invoke('pm:output', opts),
  workspace: () => ipcRenderer.invoke('pm:workspace'),
  workspaceCommand: (cmd, arg) => ipcRenderer.invoke('pm:workspace:command', cmd, arg),
  onWorkspace: listen('pm:workspace'),
  onState: listen('pm:state'),
  onMedia: listen('pm:media'),
  onDisplays: listen('pm:displays'),
  onToast: listen('pm:toast'),
  // Collaboration: host a session or join one on another PC (src/main/collab).
  collab: () => ipcRenderer.invoke('pm:collab'),
  collabHost: (body) => ipcRenderer.invoke('pm:collab:host', body),
  collabStop: () => ipcRenderer.invoke('pm:collab:stop'),
  collabHosts: () => ipcRenderer.invoke('pm:collab:hosts'),
  collabJoin: (body) => ipcRenderer.invoke('pm:collab:join', body),
  collabLeave: () => ipcRenderer.invoke('pm:collab:leave'),
  collabKick: (id) => ipcRenderer.invoke('pm:collab:kick', id),
  collabPresence: (p) => ipcRenderer.send('pm:collab:presence', p),
  onCollab: listen('pm:collab'),
  // Frames of HTML sources: { id, width, height, rect, data } (BGRA). Ack each one when taken.
  onHtmlFrame: listen('pm:html:frame'),
  htmlAck: (id) => ipcRenderer.send('pm:html:ack', id),
  htmlReload: (id) => ipcRenderer.invoke('pm:html:reload', id),
  // Main process asks this window for something (webcam frame, screenshot) and waits for the answer.
  onRequest: (handler) => {
    ipcRenderer.on('pm:request', async (_e, { id, channel, payload }) => {
      try {
        const result = await handler(channel, payload);
        ipcRenderer.send('pm:response', { id, ok: true, result });
      } catch (err) {
        ipcRenderer.send('pm:response', { id, ok: false, error: String((err && err.message) || err) });
      }
    });
  },
});
