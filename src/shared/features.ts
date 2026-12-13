/** Tipos de las fases 2–6 (asistente, clips, nube, escenas, micro, plugins). */

export type Goal = 'stream' | 'record'
export type Quality = 'alta' | 'media' | 'baja'
export type Platform = 'twitch' | 'youtube' | 'kick' | 'custom_rtmp' | 'custom_srt'

/** Plataformas que necesitan la URL del servidor además de la clave. */
export const NEEDS_SERVER: readonly Platform[] = ['kick', 'custom_rtmp', 'custom_srt']

export interface StreamTarget {
  platform: Platform
  /** Sólo para personalizado: URL del servidor RTMP(S)/SRT. */
  server: string | null
}

export interface PresetSummary {
  goal: Goal
  quality: Quality
  platform: Platform | null
  width: number
  height: number
  fps: number
  videoKbps: number | null
  audioKbps: number
  keyframeSec: number
  encoderLabel: string
  recordFormat: string | null
  recordQuality: string | null
  replaySeconds: number
  notes: string[]
}

export type CloudProviderId = 'none' | 'gdrive' | 'youtube' | 'rclone'

export interface CloudSettings {
  provider: CloudProviderId
  autoUpload: boolean
  gdriveFolderName: string
  rcloneRemote: string
  /** ID de cliente OAuth "App de escritorio" del proyecto de Google del usuario. */
  googleClientId: string
}

export type UploadStatus = 'queued' | 'uploading' | 'paused' | 'done' | 'error'

export interface UploadItem {
  id: string
  file: string
  name: string
  size: number
  provider: Exclude<CloudProviderId, 'none'>
  status: UploadStatus
  progress: number
  attempts: number
  nextAttemptAt: number | null
  error: string | null
  remoteUrl: string | null
  /** Sesión de subida reanudable (Google) para continuar tras un corte. */
  sessionUrl: string | null
  createdAt: number
}

export interface ClipInfo {
  file: string
  name: string
  size: number
  createdAt: number
}

export type MicPreset = 'suave' | 'normal' | 'fuerte' | 'asmr'
export type TransitionChoice = 'cut' | 'fade' | 'stinger'

export interface AudioDevice {
  id: string
  name: string
}

export interface MeterLevel {
  inputName: string
  /** Pico en dBFS (−60…0). */
  peakDb: number
  /** Magnitud (RMS aprox.) en dBFS. */
  magDb: number
}

export interface BackupInfo {
  id: string
  path: string
  createdAt: number
  sizeBytes: number
}

export interface PluginPlatformAsset {
  asset: string
  url: string
  sha256: string
  size: number
}

export interface CatalogPlugin {
  id: string
  name: string
  description: string
  repo: string
  homepage: string
  version: string
  publishedAt: string
  minObs: string
  mac: PluginPlatformAsset | null
  win: PluginPlatformAsset | null
  notes?: string
  /** Nombres de carpeta/bundle con los que se instala (si difieren del id). */
  diskNames?: string[]
  /** true si el mínimo de OBS viene de la documentación del autor; false si es una estimación. */
  minObsVerified?: boolean
}

export interface PluginCatalog {
  schemaVersion: 1
  catalogVersion: string
  generatedAt: string
  plugins: CatalogPlugin[]
}

export type PluginState = 'not_installed' | 'installed' | 'update_available' | 'incompatible'

export interface PluginView extends CatalogPlugin {
  hasBackup?: boolean
  state: PluginState
  installedVersion: string | null
  reason: string | null
}

export interface SceneTemplateResult {
  created: string[]
  skipped: string[]
  warnings: string[]
}

export interface DashboardStats {
  kbps: number | null
  droppedPct: number | null
  durationSec: number | null
}
