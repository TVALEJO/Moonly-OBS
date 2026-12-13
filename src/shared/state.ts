import type { SourceOverview } from './editor/overview'
import type { RemoteMicInfo, SetupStep } from './types'
import type { SerializedError } from './errors'
import type { FeaturesState } from '../main/hub'
import type { EditorState, TranscribeOptions } from '../main/editor/service'
import type { TranscribeResult } from '../main/editor/whisper'
import type { AutoEditRules, Loudness } from './editor/autoedit'
import type { RightsItem } from './editor/rights'
import type { UpdateConfig, UpdateState } from './update'
import type { EditorProject } from './editor/model'
import type { ExportPresetId } from './editor/presets'
import type { FaceSuggestion } from './editor/reframe'
import type { LibraryInsert } from './editor/templates'
import type { Asset, AssetPatch, ImportSummary, LibraryQuery, OnlineResult, WarnMode } from './library'
import type { CloudProviderId, Goal, MicPreset, Platform, PresetSummary, Quality, SceneTemplateResult, TransitionChoice } from './features'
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
  features: FeaturesState
  editor: EditorState
  update: UpdateState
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
  // Fase 2
  saveStreamKey(platform: Platform, key: string, server: string | null): Promise<IpcRes<null>>
  deleteStreamKey(platform: Platform): Promise<IpcRes<null>>
  previewPreset(goal: Goal, quality: Quality, platform: Platform | null): Promise<IpcRes<PresetSummary>>
  applyPreset(goal: Goal, quality: Quality, platform: Platform | null): Promise<IpcRes<PresetSummary>>
  startSession(goal: Goal, quality: Quality, platform: Platform | null): Promise<IpcRes<PresetSummary>>
  stopSession(): Promise<IpcRes<null>>
  openHelp(topic: HelpTopic): Promise<void>
  // Fase 3
  clip(): Promise<IpcRes<null>>
  refreshClips(): Promise<IpcRes<null>>
  openClipsDir(): Promise<IpcRes<null>>
  revealClip(file: string): Promise<IpcRes<null>>
  uploadClip(file: string, provider?: Exclude<CloudProviderId, 'none'>): Promise<IpcRes<null>>
  retryUpload(id: string): Promise<IpcRes<null>>
  removeUpload(id: string): Promise<IpcRes<null>>
  clearDoneUploads(): Promise<IpcRes<null>>
  connectCloud(kind: 'gdrive' | 'youtube'): Promise<IpcRes<null>>
  disconnectCloud(kind: 'gdrive' | 'youtube'): Promise<IpcRes<null>>
  setClientSecret(secret: string | null): Promise<IpcRes<null>>
  // Fase 4
  createTemplates(): Promise<IpcRes<SceneTemplateResult>>
  switchScene(name: string): Promise<IpcRes<null>>
  ensureMic(): Promise<IpcRes<null>>
  setMicDevice(id: string): Promise<IpcRes<null>>
  setMetering(on: boolean): Promise<IpcRes<null>>
  measureMic(): Promise<IpcRes<number | null>>
  applyMic(preset: MicPreset, gainDb: number): Promise<IpcRes<string[]>>
  remoteMicInfo(): Promise<IpcRes<RemoteMicInfo>>
  setupAll(o: { micPreset: MicPreset; quality: 'alta' | 'media' | 'baja' }): Promise<IpcRes<SetupStep[]>>
  remoteMicDevice(id: string): Promise<IpcRes<null>>
  remoteMicApply(preset: MicPreset, gainDb: number): Promise<IpcRes<string[]>>
  remoteMicMeasure(): Promise<IpcRes<number | null>>
  setTransition(choice: TransitionChoice, durationMs: number): Promise<IpcRes<null>>
  chooseStinger(durationMs: number): Promise<IpcRes<null>>
  chooseSceneImage(key: 'game' | 'starting' | 'brb' | 'ending'): Promise<IpcRes<null>>
  clearSceneImage(key: 'game' | 'starting' | 'brb' | 'ending'): Promise<IpcRes<null>>
  backupNow(): Promise<IpcRes<null>>
  restoreBackup(id: string): Promise<IpcRes<null>>
  openBackupsDir(): Promise<IpcRes<null>>
  // Fase 5
  refreshPlugins(): Promise<IpcRes<null>>
  installPlugin(id: string): Promise<IpcRes<null>>
  /** Igual, pero si OBS está abierto lo cierra, instala y lo vuelve a abrir. */
  installPluginClosingObs(id: string): Promise<IpcRes<null>>
  rollbackPlugin(id: string): Promise<IpcRes<null>>
  uninstallPlugin(id: string): Promise<IpcRes<null>>
  openPluginPage(id: string): Promise<IpcRes<null>>
  // ---- Editor de clips
  editorOpen(clip: string): Promise<IpcRes<EditorProject>>
  editorLoad(id: string): Promise<IpcRes<EditorProject>>
  editorSave(project: EditorProject): Promise<IpcRes<number>>
  editorImportAudio(id: string): Promise<IpcRes<{ asset: string; durationMs: number } | null>>
  editorRender(id: string): Promise<IpcRes<null>>
  editorCancel(id: string): Promise<IpcRes<null>>
  editorSaveTemplate(projectId: string, name: string): Promise<IpcRes<null>>
  editorDeleteTemplate(id: string): Promise<IpcRes<null>>
  editorLocateFfmpeg(): Promise<IpcRes<null>>
  editorTranscribe(id: string, opts: TranscribeOptions): Promise<IpcRes<TranscribeResult>>
  editorCancelTranscribe(): Promise<IpcRes<null>>
  editorMomentsAnalyze(opts: { count: number; keywords: boolean; lowPriority: boolean }): Promise<IpcRes<boolean>>
  editorMomentsCancel(): Promise<IpcRes<null>>
  /** Recorta el momento a "Clips OBS/Momentos" y lo abre como proyecto. */
  editorMomentsCut(id: string): Promise<IpcRes<EditorProject>>
  editorWhisperInstall(): Promise<IpcRes<null>>
  editorWhisperDetect(): Promise<IpcRes<null>>
  /** Busca caras con OpenCV en el clip original y propone cámara o reencuadre. */
  editorDetectCamera(id: string): Promise<IpcRes<FaceSuggestion>>
  editorRightsSummary(id: string): Promise<IpcRes<RightsItem[]>>
  editorRenderWithout(id: string): Promise<IpcRes<null>>
  updateCheck(): Promise<IpcRes<null>>
  updateDownload(): Promise<IpcRes<null>>
  updateApply(): Promise<IpcRes<null>>
  updateLater(): Promise<IpcRes<null>>
  updateSetConfig(patch: Partial<UpdateConfig>): Promise<IpcRes<UpdateConfig>>
  updateSetToken(token: string | null): Promise<IpcRes<null>>
  updateGitPull(): Promise<IpcRes<string>>
  updateOpenRelease(): Promise<IpcRes<null>>
  editorAutoEditRules(): Promise<IpcRes<{ rules: AutoEditRules; warning: string | null }>>
  editorAutoEditLoudness(id: string): Promise<IpcRes<Loudness>>
  editorSourceOverview(id: string): Promise<IpcRes<SourceOverview>>
  editorOpenAutoEditRules(): Promise<IpcRes<void>>
  editorResetAutoEditRules(): Promise<IpcRes<void>>
  editorVisionInstall(): Promise<IpcRes<null>>
  editorBatchExport(ids: string[], presets: ExportPresetId[]): Promise<IpcRes<null>>
  editorBatchCancel(): Promise<IpcRes<null>>
  /** Copia un recurso de la biblioteca al proyecto y devuelve lo necesario para insertarlo. */
  editorAddLibraryAsset(projectId: string, assetId: string): Promise<IpcRes<LibraryInsert>>
  // ---- Biblioteca de recursos
  libraryList(q: LibraryQuery): Promise<IpcRes<Asset[]>>
  libraryFavorites(): Promise<IpcRes<Asset[]>>
  /** Rutas de archivos/carpetas/ZIP soltados en la ventana. */
  libraryImportPaths(paths: string[]): Promise<IpcRes<ImportSummary>>
  /** Abre el diálogo para elegir archivos o carpetas. null si se cancela. */
  libraryImportDialog(folders: boolean): Promise<IpcRes<ImportSummary | null>>
  libraryImportUrl(url: string): Promise<IpcRes<ImportSummary>>
  libraryUpdate(id: string, patch: AssetPatch): Promise<IpcRes<Asset>>
  libraryRemove(id: string): Promise<IpcRes<null>>
  /** Guarda un pack (ZIP + manifest.json). Devuelve cuántos recursos o null si se cancela. */
  libraryExportPack(ids: string[]): Promise<IpcRes<number | null>>
  librarySearchOnline(provider: 'freesound' | 'giphy', q: string): Promise<IpcRes<OnlineResult[]>>
  libraryDownloadOnline(id: string): Promise<IpcRes<ImportSummary>>
  libraryAcceptConsent(dontAsk: boolean): Promise<IpcRes<null>>
  librarySetWarnMode(m: WarnMode): Promise<IpcRes<null>>
  /** Ruta real de un archivo soltado (webUtils, sin IPC). */
  pathForFile(f: File): string
}

export type HelpTopic = 'twitchKey' | 'youtubeKey' | 'kickKey' | 'googleConsole' | 'ndiRuntime' | 'rclone' | 'youtubeQuota' | 'ffmpeg' | 'python' | 'whisperGpu'

export type IpcRes<T> = { ok: true; data: T } | { ok: false; error: SerializedError }

export const IPC = {
  getState: 'oc:getState',
  state: 'oc:state',
  call: 'oc:call'
} as const
