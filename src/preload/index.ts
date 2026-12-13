import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AppState, type CompanionApi } from '@shared/state'

const call = (name: string, ...args: unknown[]) => ipcRenderer.invoke(IPC.call, name, ...args)

const api: CompanionApi = {
  getState: () => ipcRenderer.invoke(IPC.getState),
  onState: (cb) => {
    const listener = (_e: unknown, s: AppState) => cb(s)
    ipcRenderer.on(IPC.state, listener)
    return () => ipcRenderer.removeListener(IPC.state, listener)
  },
  chooseRole: (role) => call('chooseRole', role),
  resetRole: () => call('resetRole'),
  updateSettings: (patch) => call('updateSettings', patch),
  prepareObs: () => call('prepareObs'),
  openObsDownload: () => call('openObsDownload'),
  openLogs: () => call('openLogs'),
  startPairing: () => call('startPairing'),
  stopPairing: () => call('stopPairing'),
  pairWith: (host, port, code) => call('pairWith', host, port, code),
  unpair: () => call('unpair'),
  connectLink: () => call('connectLink'),
  runNetTest: () => call('runNetTest'),
  dismissNotice: () => call('dismissNotice'),
  saveStreamKey: (p, k, s) => call('saveStreamKey', p, k, s),
  deleteStreamKey: (p) => call('deleteStreamKey', p),
  previewPreset: (g, q, p) => call('previewPreset', g, q, p),
  applyPreset: (g, q, p) => call('applyPreset', g, q, p),
  startSession: (g, q, p) => call('startSession', g, q, p),
  stopSession: () => call('stopSession'),
  openHelp: (t) => call('openHelp', t),
  clip: () => call('clip'),
  refreshClips: () => call('refreshClips'),
  openClipsDir: () => call('openClipsDir'),
  revealClip: (f) => call('revealClip', f),
  uploadClip: (f, p) => call('uploadClip', f, p),
  retryUpload: (id) => call('retryUpload', id),
  removeUpload: (id) => call('removeUpload', id),
  clearDoneUploads: () => call('clearDoneUploads'),
  connectCloud: (k) => call('connectCloud', k),
  disconnectCloud: (k) => call('disconnectCloud', k),
  setClientSecret: (s) => call('setClientSecret', s),
  createTemplates: () => call('createTemplates'),
  switchScene: (n) => call('switchScene', n),
  ensureMic: () => call('ensureMic'),
  setMicDevice: (id) => call('setMicDevice', id),
  setMetering: (on) => call('setMetering', on),
  measureMic: () => call('measureMic'),
  applyMic: (p, g) => call('applyMic', p, g),
  setTransition: (c, ms) => call('setTransition', c, ms),
  chooseStinger: (ms) => call('chooseStinger', ms),
  backupNow: () => call('backupNow'),
  restoreBackup: (id) => call('restoreBackup', id),
  openBackupsDir: () => call('openBackupsDir'),
  refreshPlugins: () => call('refreshPlugins'),
  installPlugin: (id) => call('installPlugin', id),
  rollbackPlugin: (id) => call('rollbackPlugin', id),
  uninstallPlugin: (id) => call('uninstallPlugin', id),
  openPluginPage: (id) => call('openPluginPage', id),
  editorOpen: (c) => call('editorOpen', c),
  editorLoad: (id) => call('editorLoad', id),
  editorSave: (p) => call('editorSave', p),
  editorImportAudio: (id) => call('editorImportAudio', id),
  editorRender: (id) => call('editorRender', id),
  editorCancel: (id) => call('editorCancel', id),
  editorSaveTemplate: (pid, n) => call('editorSaveTemplate', pid, n),
  editorDeleteTemplate: (id) => call('editorDeleteTemplate', id),
  editorLocateFfmpeg: () => call('editorLocateFfmpeg')
}

contextBridge.exposeInMainWorld('companion', api)
