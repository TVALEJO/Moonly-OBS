import type { SerializedError } from './errors'
import type { CloudSettings, Goal, MicPreset, Quality, StreamTarget } from './features'

export type Role = 'game' | 'broadcast'
export type Transport = 'ndi' | 'srt'
export type LinkType = 'ethernet' | 'wifi' | 'unknown'
export type Theme = 'dark' | 'light'
export type HwEncoder = 'nvenc' | 'amd' | 'qsv' | 'apple_h264' | 'x264'

/** Calidad del envío PC→PC (no confundir con la calidad del stream final de la Fase 2). */
export type LinkQuality = '1080p60' | '1080p30' | '720p60' | '720p30'

export interface PairedPeer {
  id: string
  name: string
  host: string
  port: number
}

export interface AppSettings {
  role: Role | null
  deviceName: string
  deviceId: string
  peerPort: number
  udpTestPort: number
  obsWsPort: number
  transport: Transport
  linkQuality: LinkQuality
  srtPort: number
  srtLatencyMs: number
  /** Bitrate del envío SRT PC→PC (en LAN puede ser alto). */
  srtBitrateKbps: number
  pairedPeer: PairedPeer | null
  /** Host manual (si el descubrimiento automático no funciona). */
  manualPeerHost: string | null
  theme: Theme
  /** Fase 2: asistente */
  rememberChoice: boolean
  lastGoal: Goal | null
  lastQuality: Quality | null
  streamTarget: StreamTarget | null
  /** Fase 3: clips */
  clipSeconds: number
  clipHotkey: string
  cloud: CloudSettings
  /** Fase 4 */
  sceneHotkeys: boolean
  micPreset: MicPreset | null
  /** De qué PC sale el micro: la de juego (llega con el juego por NDI/SRT) o esta Mac. */
  micSource: 'game' | 'local'
  stingerPath: string | null
  /** Imágenes de las escenas (copias en la carpeta de datos de la app). */
  sceneImages: Partial<Record<'game' | 'starting' | 'brb' | 'ending', string | null>>
}

export interface ObsInstallInfo {
  installed: boolean
  executable: string | null
  version: string | null
  configDir: string
}

export interface ObsStatus {
  installed: boolean
  running: boolean
  connected: boolean
  version: string | null
  platform: string | null
  fps: number | null
  cpuUsage: number | null
  renderSkippedFrames: number
  renderTotalFrames: number
  outputSkippedFrames: number
  outputTotalFrames: number
  streaming: boolean
  recording: boolean
  replayBuffer: boolean
  /** kbps de salida del stream (calculado entre sondeos). */
  streamKbps: number | null
  streamDurationMs: number | null
  recordDurationMs: number | null
  streamCongestion: number | null
  scenes: string[]
  currentScene: string | null
  lastError: SerializedError | null
}

export interface DiscoveredPeer {
  id: string
  name: string
  role: Role
  host: string
  port: number
  version: string
  lastSeen: number
}

export interface PeerStatus {
  id: string
  name: string
  role: Role
  linkType: LinkType
  obs: Pick<
    ObsStatus,
    'connected' | 'fps' | 'cpuUsage' | 'renderSkippedFrames' | 'renderTotalFrames' | 'outputSkippedFrames' | 'outputTotalFrames' | 'streaming'
  >
  transport: Transport | null
  encoder: HwEncoder | null
  /** Contador de clips pedidos desde la PC de juego (la de emisión guarda cuando sube). */
  clipRequests?: number
}

export interface TransportRequest {
  transport: Transport
  linkQuality: LinkQuality
  srt?: { host: string; port: number; latencyMs: number; bitrateKbps: number }
}

export interface UdpProbeStats {
  sent: number
  received: number
  lossPct: number
  rttAvgMs: number
  rttP95Ms: number
  jitterMs: number
}

export interface NetTestInput {
  throughputMbps: number
  udp: UdpProbeStats
  localLink: LinkType
  peerLink: LinkType
  transport: Transport
  linkQuality: LinkQuality
  srtBitrateKbps: number
  /** Frames saltados (diferencia durante el test) en la PC de juego y en esta. */
  peerSkippedFramesPct: number | null
  localSkippedFramesPct: number | null
}

export type Verdict = 'ok' | 'justo' | 'insuficiente'

export interface NetTestResult extends NetTestInput {
  requiredMbps: number
  verdict: Verdict
  headline: string
  recommendations: string[]
  finishedAt: number
}

export interface PairingState {
  open: boolean
  code: string | null
  expiresAt: number | null
}

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: SerializedError }

/** Micrófono de la PC de juego visto desde la Mac (por la conexión emparejada). */
export interface RemoteMicInfo {
  devices: { id: string; name: string }[]
  deviceId: string | null
  level: { peakDb: number; magDb: number } | null
  measuring: boolean
  suggestedGainDb: number | null
  /** Escena de la PC de juego donde está el micro (la que se envía). */
  scene: string
}

/** Resultado de un paso de "Configurar todo". */
export interface SetupStep {
  title: string
  ok: boolean
  detail: string
}
