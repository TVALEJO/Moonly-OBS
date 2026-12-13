import type { SerializedError } from './errors'
import type {
  AppSettings,
  DiscoveredPeer,
  HwEncoder,
  LinkType,
  NetTestResult,
  ObsInstallInfo,
  ObsStatus,
  PairingState,
  PeerStatus
} from './types'

export interface PeerLinkState {
  reachable: boolean
  status: PeerStatus | null
  lastError: SerializedError | null
}

export interface AppState {
  settings: AppSettings
  appVersion: string
  platform: NodeJS.Platform
  localIps: string[]
  obsInstall: ObsInstallInfo | null
  obs: ObsStatus
  discovered: DiscoveredPeer[]
  pairing: PairingState
  peer: PeerLinkState
  linkType: LinkType
  encoder: HwEncoder | null
  /** Acción larga en curso (para mostrar "cargando"). */
  busy: string | null
  netTest: { running: boolean; step: string | null; result: NetTestResult | null }
  /** Mensaje informativo/éxito para el usuario. */
  notice: { kind: 'success' | 'info' | 'warning'; text: string; at: number } | null
}

/** API expuesta al renderer por el preload (contextBridge). */
export interface CompanionApi {
  getState(): Promise<AppState>
  onState(cb: (s: AppState) => void): () => void
  chooseRole(role: 'game' | 'broadcast'): Promise<IpcRes<AppState>>
  resetRole(): Promise<IpcRes<AppState>>
  updateSettings(patch: Partial<AppSettings>): Promise<IpcRes<AppState>>
  prepareObs(): Promise<IpcRes<null>>
  openObsDownload(): Promise<void>
  openLogs(): Promise<void>
  startPairing(): Promise<IpcRes<null>>
  stopPairing(): Promise<IpcRes<null>>
  pairWith(host: string, port: number, code: string): Promise<IpcRes<null>>
  unpair(): Promise<IpcRes<null>>
  connectLink(): Promise<IpcRes<null>>
  runNetTest(): Promise<IpcRes<NetTestResult>>
  dismissNotice(): Promise<void>
}

export type IpcRes<T> = { ok: true; data: T } | { ok: false; error: SerializedError }

export const IPC = {
  getState: 'oc:getState',
  state: 'oc:state',
  call: 'oc:call'
} as const
