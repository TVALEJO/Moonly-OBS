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
  dismissNotice: () => call('dismissNotice')
}

contextBridge.exposeInMainWorld('companion', api)
