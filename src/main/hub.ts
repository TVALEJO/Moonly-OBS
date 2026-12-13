import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { extname, join } from 'node:path'
import { AppError, toAppError } from '@shared/errors'
import type {
  AudioDevice,
  ClipInfo,
  CloudProviderId,
  Goal,
  MeterLevel,
  MicPreset,
  Platform,
  PluginView,
  PresetSummary,
  Quality,
  SceneTemplateResult,
  TransitionChoice,
  UploadItem
} from '@shared/features'
import { NEEDS_SERVER } from '@shared/features'
import type { HwEncoder } from '@shared/types'
import catalogJson from '../../resources/plugins-catalog.json'
import { GoogleAccountStore } from './cloud/account'
import type { FetchFn } from './cloud/oauth'
import { DriveProvider, RcloneProvider, YouTubeProvider, isValidRcloneRemote, type CloudProvider } from './cloud/providers'
import { UploadQueue } from './cloud/queue'
import { createBackup, listBackups, restoreBackup } from './features/backup'
import { clipsDir, isInside, listClips, moveIntoClips } from './features/clips'
import { COMPANION_PROFILE, buildPreset, profileParamRequests, secretNameForKey, streamServiceRequest } from './features/presets'
import {
  MIC_INPUT,
  SCENE_NAMES,
  centerTransform,
  levelsToDb,
  micKind,
  planMicFilters,
  planTemplates,
  planTransition,
  suggestGainDb,
  type TransitionInfo,
  IMAGE_EXT,
  sceneImageInput,
  sceneImageTransform,
  type SceneKey
} from './features/scenes'
import type { ScopedLogger } from './logger'
import type { ObsController } from './obs/controller'
import type { ObsInstall } from './obs/install'
import { obsConfigDir, pluginDirs, type PlatformEnv } from './obs/paths'
import { assetFor, pluginView, validateCatalog } from './plugins/catalog'
import { PluginInstaller } from './plugins/installer'
import type { SecretStore } from './secrets'
import { isValidStreamUrl, type SettingsStore } from './settings'

export interface FeaturesState {
  streamKeys: Record<Platform, boolean>
  preset: PresetSummary | null
  clipsDir: string
  clips: ClipInfo[]
  clipRequests: number
  uploads: UploadItem[]
  cloud: { gdrive: boolean; youtube: boolean; hasClientSecret: boolean }
  mic: { devices: AudioDevice[]; deviceId: string | null; level: MeterLevel | null; metering: boolean; measuring: boolean; suggestedGainDb: number | null; ready: boolean }
  transitions: { names: string[]; current: string | null; hasStinger: boolean }
  backups: { id: string; createdAt: number; sizeBytes: number; label: string }[]
  plugins: { catalogVersion: string; items: PluginView[]; busyId: string | null; progress: number | null; obsRunning: boolean }
  hotkeys: { clip: string; clipOk: boolean; scenes: boolean; scenesOk: boolean }
}

export interface HubDeps {
  obs: ObsController
  obsInstall: ObsInstall
  secrets: SecretStore
  settings: SettingsStore
  log: ScopedLogger
  env: PlatformEnv
  arch: string
  userDataDir: string
  desktopDir: string
  videosDir: string
  fetch?: FetchFn
  openExternal: (url: string) => Promise<void>
  openPath: (p: string) => Promise<void>
  notify: (kind: 'success' | 'info' | 'warning', text: string) => void
  encoder: () => HwEncoder
  patch: (f: FeaturesState) => void
  role: () => 'game' | 'broadcast' | null
}

const PLATFORMS: Platform[] = ['twitch', 'youtube', 'kick', 'custom_rtmp', 'custom_srt']
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv'])

export class FeatureHub {
  private state: FeaturesState
  /** Estado actual (sólo lectura), p. ej. para servir el micro a la Mac. */
  getState(): FeaturesState {
    return this.state
  }
  private readonly queue: UploadQueue
  private readonly accounts: { gdrive: GoogleAccountStore; youtube: GoogleAccountStore }
  private readonly providers: Partial<Record<Exclude<CloudProviderId, 'none'>, CloudProvider>>
  private readonly installer: PluginInstaller
  private readonly catalog = validateCatalog(catalogJson)
  private meterPeaks: number[] | null = null
  private lastMeterPatch = 0
  private backedUpThisSession = false

  constructor(private readonly d: HubDeps) {
    const clientId = () => d.settings.get().cloud.googleClientId
    const f = d.fetch ?? fetch
    this.accounts = {
      gdrive: new GoogleAccountStore('gdrive', d.secrets, clientId, d.openExternal, f),
      youtube: new GoogleAccountStore('youtube', d.secrets, clientId, d.openExternal, f)
    }
    this.providers = {
      gdrive: new DriveProvider(this.accounts.gdrive, () => d.settings.get().cloud.gdriveFolderName, f),
      youtube: new YouTubeProvider(this.accounts.youtube, f),
      rclone: new RcloneProvider(() => d.settings.get().cloud.rcloneRemote)
    }
    this.queue = new UploadQueue({ file: join(d.userDataDir, 'uploads.json'), providers: () => this.providers, log: d.log })
    this.queue.on('change', (uploads: UploadItem[]) => this.set({ uploads }))
    this.queue.on('done', (it: UploadItem) => d.notify('success', `Clip subido: ${it.name}`))
    const dirs = pluginDirs(d.env)
    this.installer = new PluginInstaller({
      platform: d.env.platform,
      pluginsDir: dirs.primary,
      workDir: join(d.userDataDir, 'plugin-work'),
      backupsDir: join(d.userDataDir, 'plugin-backups'),
      registryFile: join(d.userDataDir, 'plugins-installed.json'),
      log: d.log,
      fetch: f
    })
    const s = d.settings.get()
    this.state = {
      streamKeys: this.keyFlags(),
      preset: null,
      clipsDir: clipsDir(d.desktopDir),
      clips: [],
      clipRequests: 0,
      uploads: this.queue.list(),
      cloud: this.cloudFlags(),
      mic: { devices: [], deviceId: null, level: null, metering: false, measuring: false, suggestedGainDb: null, ready: false },
      transitions: { names: [], current: null, hasStinger: false },
      backups: [],
      plugins: { catalogVersion: this.catalog.catalogVersion, items: [], busyId: null, progress: null, obsRunning: false },
      hotkeys: { clip: s.clipHotkey, clipOk: false, scenes: s.sceneHotkeys, scenesOk: false }
    }
    d.obs.on('replaySaved', (p: string) => void this.onReplaySaved(p))
    d.obs.on('meters', (inputs: { inputName: string; inputLevelsMul: number[][] }[]) => this.onMeters(inputs))
  }

  get(): FeaturesState {
    return structuredClone(this.state)
  }

  private set(p: Partial<FeaturesState>): void {
    this.state = { ...this.state, ...p }
    this.d.patch(this.get())
  }

  async start(): Promise<void> {
    this.refreshClips()
    this.refreshBackups()
    await this.refreshPlugins().catch((e) => this.d.log.warn('Plugins', { e: String(e) }))
    this.queue.kick()
  }

  stop(): void {
    this.queue.stop()
  }

  private keyFlags(): Record<Platform, boolean> {
    return Object.fromEntries(PLATFORMS.map((p) => [p, this.d.secrets.has(secretNameForKey(p))])) as Record<Platform, boolean>
  }

  private cloudFlags() {
    return { gdrive: this.accounts.gdrive.isConnected(), youtube: this.accounts.youtube.isConnected(), hasClientSecret: this.d.secrets.has('oauth.google.clientSecret') }
  }

  private requireObs(): void {
    if (!this.d.obs.connected) throw new AppError('OBS_NOT_RUNNING')
  }

  private requireIdle(): void {
    const s = this.d.obs.getStatus()
    if (s.streaming || s.recording) throw new AppError('OUTPUT_ACTIVE')
  }

  private autoBackup(label: string): void {
    if (this.backedUpThisSession) return
    try {
      createBackup(obsConfigDir(this.d.env), this.backupsDir(), label)
      this.backedUpThisSession = true
      this.refreshBackups()
    } catch (e) {
      this.d.log.warn('Copia automática fallida', { e: String(e) })
    }
  }

  // =================================================================== Fase 2

  saveStreamKey(platform: Platform, key: string, server: string | null): void {
    if (!PLATFORMS.includes(platform)) throw new AppError('INVALID_INPUT', 'plataforma')
    const k = key.trim()
    if (k.length > 512 || /\s/.test(k)) throw new AppError('INVALID_INPUT', 'clave', 'La clave no puede tener espacios ni saltos de línea.')
    if (!k && platform !== 'custom_srt') throw new AppError('INVALID_INPUT', 'clave vacía', 'Pega la clave de emisión.')
    if (platform === 'kick' && (!server || !isValidStreamUrl(server) || !/^rtmps?:\/\//i.test(server)))
      throw new AppError('INVALID_INPUT', 'servidor kick', 'Pega la URL del servidor de Kick (empieza por rtmps://). Está en Canal → Stream URL and Key.')
    if (platform.startsWith('custom')) {
      if (!server || !isValidStreamUrl(server)) throw new AppError('INVALID_INPUT', 'servidor', 'La URL del servidor no es válida (debe empezar por rtmp://, rtmps:// o srt://).')
      if (platform === 'custom_srt' && !/^srt:\/\//i.test(server)) throw new AppError('INVALID_INPUT', 'srt', 'Para SRT la URL debe empezar por srt://')
    }
    this.d.secrets.set(secretNameForKey(platform), k)
    this.d.settings.update({ streamTarget: { platform, server: NEEDS_SERVER.includes(platform) ? server : null } })
    this.set({ streamKeys: this.keyFlags() })
  }

  deleteStreamKey(platform: Platform): void {
    this.d.secrets.delete(secretNameForKey(platform))
    this.set({ streamKeys: this.keyFlags() })
  }

  previewPreset(goal: Goal, quality: Quality, platform: Platform | null): PresetSummary {
    return buildPreset({ goal, quality, platform, encoder: this.d.encoder(), replaySeconds: this.d.settings.get().clipSeconds, recordDir: this.d.videosDir }).summary
  }

  async applyPreset(goal: Goal, quality: Quality, platform: Platform | null): Promise<PresetSummary> {
    this.requireObs()
    this.requireIdle()
    if (goal === 'stream' && !platform) throw new AppError('INVALID_INPUT', 'plataforma', 'Elige una plataforma.')
    this.autoBackup('Antes del asistente')
    const obs = this.d.obs
    // Perfil propio: no tocamos los ajustes de tus perfiles.
    const profiles = await obs.call<{ currentProfileName: string; profiles: string[] }>('GetProfileList')
    if (!profiles.profiles.includes(COMPANION_PROFILE)) await obs.call('CreateProfile', { profileName: COMPANION_PROFILE })
    else if (profiles.currentProfileName !== COMPANION_PROFILE) await obs.call('SetCurrentProfile', { profileName: COMPANION_PROFILE })
    const v = await obs.call<{ baseWidth: number; baseHeight: number }>('GetVideoSettings').catch(() => null)
    const plan = buildPreset({
      goal,
      quality,
      platform,
      encoder: this.d.encoder(),
      replaySeconds: this.d.settings.get().clipSeconds,
      recordDir: this.d.videosDir,
      baseWidth: v?.baseWidth,
      baseHeight: v?.baseHeight
    })
    await obs.run([...profileParamRequests(plan), plan.video])
    // El tipo de encoder se fija al crear las salidas (SimpleOutput.cpp): recargamos el perfil.
    const list = await obs.call<{ profiles: string[] }>('GetProfileList')
    let other = list.profiles.find((p) => p !== COMPANION_PROFILE)
    if (!other) {
      other = `${COMPANION_PROFILE} (auxiliar)`
      await obs.call('CreateProfile', { profileName: other })
    } else await obs.call('SetCurrentProfile', { profileName: other })
    await obs.call('SetCurrentProfile', { profileName: COMPANION_PROFILE })
    if (goal === 'stream' && platform) {
      const key = this.d.secrets.get(secretNameForKey(platform))
      if (key === null) throw new AppError('STREAM_KEY_MISSING')
      const t = this.d.settings.get().streamTarget
      const server = t?.platform === platform ? t.server : null
      if (NEEDS_SERVER.includes(platform) && !server) throw new AppError('INVALID_INPUT', 'sin servidor', 'Falta la URL del servidor: vuelve a guardar la clave de emisión con su URL.')
      await obs.run([streamServiceRequest(platform, key, server)])
    }
    const s = this.d.settings.get()
    if (s.rememberChoice) this.d.settings.update({ lastGoal: goal, lastQuality: quality, ...(platform ? { streamTarget: { platform, server: s.streamTarget?.platform === platform ? s.streamTarget.server : null } } : {}) })
    this.set({ preset: plan.summary })
    this.d.log.info('Preset aplicado', { goal, quality, platform, encoder: this.d.encoder() })
    return plan.summary
  }

  async startSession(goal: Goal, quality: Quality, platform: Platform | null): Promise<PresetSummary> {
    const summary = await this.applyPreset(goal, quality, platform)
    const obs = this.d.obs
    await obs.call('StartReplayBuffer').catch((e) => this.d.log.warn('Replay buffer no arrancó', { e: String(e) }))
    if (goal === 'stream') await obs.call('StartStream')
    else await obs.call('StartRecord')
    this.d.notify('success', goal === 'stream' ? 'Emisión iniciada.' : 'Grabación iniciada.')
    return summary
  }

  async stopSession(): Promise<void> {
    this.requireObs()
    const s = this.d.obs.getStatus()
    if (s.streaming) await this.d.obs.call('StopStream')
    if (s.recording) await this.d.obs.call('StopRecord')
    this.d.notify('info', 'Detenido. La repetición instantánea sigue activa para guardar clips.')
  }

  // =================================================================== Fase 3

  /** Atajo de clip. En la PC de juego se reenvía a la de emisión (que tiene el búfer). */
  async clip(): Promise<void> {
    if (this.d.role() === 'game') {
      this.set({ clipRequests: this.state.clipRequests + 1 })
      this.d.notify('info', 'Clip pedido a la PC de emisión.')
      return
    }
    this.requireObs()
    if (!this.d.obs.getStatus().replayBuffer) {
      await this.d.obs.call('StartReplayBuffer').catch(() => undefined)
      throw new AppError('REPLAY_BUFFER_OFF')
    }
    await this.d.obs.call('SaveReplayBuffer')
  }

  private async onReplaySaved(path: string): Promise<void> {
    try {
      const target = moveIntoClips(path, this.state.clipsDir)
      this.d.log.info('Clip guardado', { target })
      this.refreshClips()
      const c = this.d.settings.get().cloud
      if (c.autoUpload && c.provider !== 'none') this.queue.enqueue(target, c.provider)
      this.d.notify('success', c.autoUpload && c.provider !== 'none' ? 'Clip guardado y en cola de subida.' : 'Clip guardado en "Clips OBS".')
    } catch (e) {
      this.d.log.error('No se pudo mover el clip', { path, e: String(e) })
      this.d.notify('warning', 'El clip se guardó, pero no pude moverlo a "Clips OBS". Está en la carpeta de grabaciones de OBS.')
    }
  }

  refreshClips(): void {
    this.set({ clips: listClips(this.state.clipsDir) })
  }

  openClipsDir(): Promise<void> {
    mkdirSync(this.state.clipsDir, { recursive: true })
    return this.d.openPath(this.state.clipsDir)
  }

  private checkClip(file: string): void {
    if (typeof file !== 'string' || !isInside(this.state.clipsDir, file) || !existsSync(file)) throw new AppError('INVALID_INPUT', 'clip')
  }

  revealClip(file: string): Promise<void> {
    this.checkClip(file)
    return this.d.openPath(file)
  }

  uploadClip(file: string, provider?: Exclude<CloudProviderId, 'none'>): void {
    this.checkClip(file)
    const p = provider ?? this.d.settings.get().cloud.provider
    if (p === 'none') throw new AppError('CLOUD_NOT_CONNECTED')
    if (!this.providers[p]?.isConnected()) throw new AppError('CLOUD_NOT_CONNECTED')
    this.queue.enqueue(file, p)
  }

  retryUpload(id: string): void {
    this.queue.retry(id)
  }
  removeUpload(id: string): void {
    this.queue.remove(id)
  }
  clearDoneUploads(): void {
    this.queue.clearDone()
  }

  async connectCloud(kind: 'gdrive' | 'youtube'): Promise<void> {
    await this.accounts[kind].connect()
    this.set({ cloud: this.cloudFlags() })
    this.d.notify('success', kind === 'gdrive' ? 'Google Drive conectado.' : 'YouTube conectado.')
    this.queue.kick()
  }

  async disconnectCloud(kind: 'gdrive' | 'youtube'): Promise<void> {
    await this.accounts[kind].disconnect()
    this.set({ cloud: this.cloudFlags() })
  }

  setClientSecret(secret: string | null): void {
    if (secret === null || secret.trim() === '') this.d.secrets.delete('oauth.google.clientSecret')
    else {
      if (secret.length > 200 || /\s/.test(secret.trim())) throw new AppError('INVALID_INPUT', 'secreto')
      this.d.secrets.set('oauth.google.clientSecret', secret.trim())
    }
    this.set({ cloud: this.cloudFlags() })
  }

  checkRclone(remote: string): void {
    if (!isValidRcloneRemote(remote)) throw new AppError('INVALID_INPUT', 'rclone', 'El remoto de rclone debe tener la forma "nombre:carpeta" (por ejemplo onedrive:Clips).')
  }

  // =================================================================== Fase 4

  private async canvas(): Promise<{ width: number; height: number }> {
    const v = await this.d.obs.call<{ baseWidth: number; baseHeight: number }>('GetVideoSettings').catch(() => null)
    return { width: v?.baseWidth ?? 1920, height: v?.baseHeight ?? 1080 }
  }

  async createTemplates(): Promise<SceneTemplateResult> {
    this.requireObs()
    this.autoBackup('Antes de crear escenas')
    const obs = this.d.obs
    const [{ inputKinds }, scenes, canvas] = await Promise.all([
      obs.call<{ inputKinds: string[] }>('GetInputKindList', { unversioned: false }),
      obs.call<{ scenes: { sceneName: string }[] }>('GetSceneList'),
      this.canvas()
    ])
    const plan = planTemplates({ inputKinds, existingScenes: scenes.scenes.map((s) => s.sceneName), platform: this.d.env.platform, canvas })
    for (const r of plan.requests) {
      const res = await obs.call<{ sceneItemId?: number }>(r.requestType, r.requestData)
      const data = r.requestData as { inputName?: string; sceneName?: string }
      if (r.requestType === 'CreateInput' && data.inputName?.endsWith('Título') && res?.sceneItemId)
        await obs.call('SetSceneItemTransform', { sceneName: data.sceneName, sceneItemId: res.sceneItemId, sceneItemTransform: centerTransform(canvas) }).catch(() => undefined)
    }
    // El micro (si existe) se añade a todas las escenas de la app.
    const warnings = [...plan.warnings]
    const inputs = await obs.call<{ inputs: { inputName: string }[] }>('GetInputList').catch(() => ({ inputs: [] }))
    if (inputs.inputs.some((i) => i.inputName === MIC_INPUT))
      for (const scene of plan.created) await obs.call('CreateSceneItem', { sceneName: scene, sourceName: MIC_INPUT }).catch(() => undefined)
    if (!scenes.scenes.some((s) => s.sceneName === SCENE_NAMES.game)) warnings.push('La escena del juego aparece al conectar la PC de juego (sección Conexión).')
    this.d.notify('success', plan.created.length ? `Escenas creadas: ${plan.created.length}.` : 'Las escenas ya existían; no toqué nada.')
    return { created: plan.created, skipped: plan.skipped, warnings }
  }

  /**
   * Pone (o quita, con file = null) tu imagen en una escena. Se copia a la carpeta de datos de la app
   * para que no se pierda si mueves el original. Con imagen, el título de texto se oculta.
   */
  async setSceneImage(key: SceneKey, file: string | null): Promise<void> {
    this.requireObs()
    if (!['game', 'starting', 'brb', 'ending'].includes(key)) throw new AppError('INVALID_INPUT', 'escena')
    const obs = this.d.obs
    const scene = SCENE_NAMES[key]
    const scenes = await obs.call<{ scenes: { sceneName: string }[] }>('GetSceneList')
    if (!scenes.scenes.some((s) => s.sceneName === scene))
      throw new AppError('INVALID_INPUT', 'sin escena', key === 'game' ? 'La escena Juego aparece al conectar la PC de juego (sección Conexión).' : 'Crea primero las escenas (botón Crear escenas).')
    const dir = join(this.d.userDataDir, 'scene-images')
    let target = ''
    if (file) {
      const ext = extname(file).toLowerCase()
      if (!IMAGE_EXT.includes(ext) || !existsSync(file) || !statSync(file).isFile()) throw new AppError('INVALID_INPUT', 'imagen', 'Elige una imagen PNG, JPG, WebP, GIF o BMP.')
      if (statSync(file).size > 50 * 1024 * 1024) throw new AppError('INVALID_INPUT', 'imagen grande', 'La imagen pesa más de 50 MB.')
      mkdirSync(dir, { recursive: true })
      for (const f of readdirSync(dir)) if (f.startsWith(`${key}-`)) rmSync(join(dir, f), { force: true })
      target = join(dir, `${key}-${Date.now()}${ext}`)
      copyFileSync(file, target)
    }
    const input = sceneImageInput(key)
    const inputs = await obs.call<{ inputs: { inputName: string }[] }>('GetInputList')
    let itemId: number | null = null
    if (!inputs.inputs.some((i) => i.inputName === input)) {
      if (!target) return
      const kinds = await obs.call<{ inputKinds: string[] }>('GetInputKindList', { unversioned: false })
      const kind = kinds.inputKinds.find((k) => k === 'image_source') ?? 'image_source'
      const r = await obs.call<{ sceneItemId: number }>('CreateInput', { sceneName: scene, inputName: input, inputKind: kind, inputSettings: { file: target }, sceneItemEnabled: true })
      itemId = r.sceneItemId
    } else {
      await obs.call('SetInputSettings', { inputName: input, inputSettings: { file: target }, overlay: true })
      itemId = (await obs.call<{ sceneItemId: number }>('GetSceneItemId', { sceneName: scene, sourceName: input }).catch(() => ({ sceneItemId: -1 }))).sceneItemId
      if (itemId < 0) itemId = (await obs.call<{ sceneItemId: number }>('CreateSceneItem', { sceneName: scene, sourceName: input })).sceneItemId
    }
    if (target) await obs.call('SetSceneItemTransform', { sceneName: scene, sceneItemId: itemId, sceneItemTransform: sceneImageTransform(key, await this.canvas()) }).catch(() => undefined)
    // El título se oculta con imagen y vuelve sin ella.
    const title = await obs.call<{ sceneItemId: number }>('GetSceneItemId', { sceneName: scene, sourceName: `${scene} · Título` }).catch(() => null)
    if (title) await obs.call('SetSceneItemEnabled', { sceneName: scene, sceneItemId: title.sceneItemId, sceneItemEnabled: !target }).catch(() => undefined)
    this.d.settings.update({ sceneImages: { ...this.d.settings.get().sceneImages, [key]: target || null } })
    this.set({})
    this.d.notify('success', target ? 'Imagen puesta en la escena.' : 'Imagen quitada.')
  }

  async switchScene(name: string): Promise<void> {
    this.requireObs()
    if (typeof name !== 'string' || name.length > 200) throw new AppError('INVALID_INPUT', 'escena')
    await this.d.obs.call('SetCurrentProgramScene', { sceneName: name })
  }

  /** Crea (si falta) la fuente de micro de la app y lista los dispositivos. */
  async ensureMic(sceneName?: string): Promise<AudioDevice[]> {
    this.requireObs()
    const obs = this.d.obs
    const inputs = await obs.call<{ inputs: { inputName: string }[] }>('GetInputList')
    if (!inputs.inputs.some((i) => i.inputName === MIC_INPUT)) {
      const scenes = await obs.call<{ currentProgramSceneName: string; scenes: { sceneName: string }[] }>('GetSceneList')
      const target = sceneName && scenes.scenes.some((s) => s.sceneName === sceneName) ? sceneName : scenes.currentProgramSceneName
      await obs.call('CreateInput', { sceneName: target, inputName: MIC_INPUT, inputKind: micKind(this.d.env.platform), inputSettings: { device_id: 'default' }, sceneItemEnabled: true })
    }
    const items = await obs.call<{ propertyItems: { itemName: string; itemValue: string; itemEnabled?: boolean }[] }>('GetInputPropertiesListPropertyItems', { inputName: MIC_INPUT, propertyName: 'device_id' })
    const settings = await obs.call<{ inputSettings: { device_id?: string } }>('GetInputSettings', { inputName: MIC_INPUT })
    const devices = items.propertyItems.filter((i) => i.itemEnabled !== false).map((i) => ({ id: String(i.itemValue), name: i.itemName }))
    this.set({ mic: { ...this.state.mic, devices, deviceId: settings.inputSettings.device_id ?? 'default', ready: true } })
    return devices
  }

  async setMicDevice(id: string): Promise<void> {
    this.requireObs()
    if (!this.state.mic.devices.some((d) => d.id === id)) throw new AppError('INVALID_INPUT', 'micro')
    await this.d.obs.call('SetInputSettings', { inputName: MIC_INPUT, inputSettings: { device_id: id }, overlay: true })
    this.set({ mic: { ...this.state.mic, deviceId: id } })
  }

  async setMetering(on: boolean): Promise<void> {
    await this.d.obs.setMeters(on)
    this.set({ mic: { ...this.state.mic, metering: on, level: on ? this.state.mic.level : null } })
  }

  private onMeters(inputs: { inputName: string; inputLevelsMul: number[][] }[]): void {
    const mic = inputs.find((i) => i.inputName === MIC_INPUT)
    if (!mic) return
    const lv = levelsToDb(mic.inputLevelsMul)
    this.meterPeaks?.push(lv.peakDb)
    const now = Date.now()
    if (now - this.lastMeterPatch < 100) return
    this.lastMeterPatch = now
    this.set({ mic: { ...this.state.mic, level: { inputName: MIC_INPUT, ...lv } } })
  }

  /** Escucha unos segundos mientras hablas y sugiere ganancia. */
  async measureMic(seconds = 6): Promise<number | null> {
    this.requireObs()
    await this.setMetering(true)
    this.meterPeaks = []
    this.set({ mic: { ...this.state.mic, measuring: true, suggestedGainDb: null } })
    await new Promise((r) => setTimeout(r, Math.max(2, Math.min(15, seconds)) * 1000))
    const g = suggestGainDb(this.meterPeaks)
    this.meterPeaks = null
    this.set({ mic: { ...this.state.mic, measuring: false, suggestedGainDb: g } })
    return g
  }

  async applyMic(preset: MicPreset, gainDb: number): Promise<string[]> {
    this.requireObs()
    if (!['suave', 'normal', 'fuerte', 'asmr'].includes(preset)) throw new AppError('INVALID_INPUT', 'preset')
    const g = Number.isFinite(gainDb) ? Math.max(-10, Math.min(20, gainDb)) : 0
    const obs = this.d.obs
    if (!this.state.mic.ready) await this.ensureMic()
    const [{ sourceFilterKinds }, { filters }] = await Promise.all([
      obs.call<{ sourceFilterKinds: string[] }>('GetSourceFilterKindList'),
      obs.call<{ filters: { filterName: string }[] }>('GetSourceFilterList', { sourceName: MIC_INPUT })
    ])
    const plan = planMicFilters(MIC_INPUT, preset, g, sourceFilterKinds, filters.map((f) => f.filterName))
    await obs.run(plan.requests)
    this.d.settings.update({ micPreset: preset })
    this.d.notify('success', 'Micrófono configurado.')
    return plan.missing
  }

  async refreshTransitions(): Promise<void> {
    if (!this.d.obs.connected) return
    const r = await this.d.obs.call<{ currentSceneTransitionName: string | null; transitions: TransitionInfo[] }>('GetSceneTransitionList')
    this.set({ transitions: { names: r.transitions.map((t) => t.transitionName), current: r.currentSceneTransitionName, hasStinger: r.transitions.some((t) => t.transitionKind === 'obs_stinger_transition') } })
  }

  async setTransition(choice: TransitionChoice, durationMs: number, stingerPath: string | null): Promise<void> {
    this.requireObs()
    if (stingerPath) {
      if (!existsSync(stingerPath) || !statSync(stingerPath).isFile() || !VIDEO_EXT.has(extname(stingerPath).toLowerCase()))
        throw new AppError('INVALID_INPUT', 'stinger', 'Elige un vídeo .webm, .mov, .mp4 o .mkv para el stinger.')
      this.d.settings.update({ stingerPath })
    }
    const r = await this.d.obs.call<{ transitions: TransitionInfo[] }>('GetSceneTransitionList')
    const plan = planTransition(r.transitions, choice, durationMs, choice === 'stinger' ? (stingerPath ?? this.d.settings.get().stingerPath) : null)
    if (plan.missing) throw new AppError(choice === 'stinger' ? 'TRANSITION_MISSING' : 'OBS_REQUEST_FAILED', `transición ${choice} no encontrada`)
    await this.d.obs.run(plan.requests)
    await this.refreshTransitions()
    this.d.notify('success', 'Transición aplicada.')
  }

  private backupsDir(): string {
    return join(this.d.userDataDir, 'obs-backups')
  }

  refreshBackups(): void {
    this.set({ backups: listBackups(this.backupsDir()).map(({ id, createdAt, sizeBytes, label }) => ({ id, createdAt, sizeBytes, label })) })
  }

  backupNow(): void {
    createBackup(obsConfigDir(this.d.env), this.backupsDir(), 'Manual')
    this.refreshBackups()
    this.d.notify('success', 'Copia de seguridad creada.')
  }

  async restore(id: string): Promise<void> {
    if (await this.d.obsInstall.isRunning()) throw new AppError('OBS_MUST_BE_CLOSED')
    const safety = restoreBackup(obsConfigDir(this.d.env), this.backupsDir(), id)
    this.refreshBackups()
    this.d.notify('success', `Configuración restaurada. Si algo no te convence, restaura "${safety.id}".`)
  }

  openBackupsDir(): Promise<void> {
    mkdirSync(this.backupsDir(), { recursive: true })
    return this.d.openPath(this.backupsDir())
  }

  // =================================================================== Fase 5

  async refreshPlugins(): Promise<void> {
    const reg = this.installer.registry()
    const obsVersion = this.d.obs.getStatus().version
    const items = this.catalog.plugins.map((p) => {
      const v = pluginView(p, this.d.env.platform, this.d.arch, obsVersion, reg[p.id] ?? null, this.installer.presentOnDisk(p))
      return { ...v, hasBackup: this.installer.hasBackup(p.id) } as PluginView
    })
    this.set({ plugins: { ...this.state.plugins, items, obsRunning: await this.d.obsInstall.isRunning() } })
  }

  private plugin(id: string) {
    const p = this.catalog.plugins.find((x) => x.id === id)
    if (!p) throw new AppError('INVALID_INPUT', 'plugin')
    return p
  }

  async installPlugin(id: string): Promise<void> {
    const p = this.plugin(id)
    const view = this.state.plugins.items.find((x) => x.id === id)
    if (view?.state === 'incompatible') throw new AppError('PLUGIN_INCOMPATIBLE', view.reason ?? '', view.reason ?? undefined)
    const asset = assetFor(p, this.d.env.platform)
    if (!asset) throw new AppError('PLUGIN_INCOMPATIBLE')
    if (await this.d.obsInstall.isRunning()) throw new AppError('OBS_MUST_BE_CLOSED')
    if (this.state.plugins.busyId) throw new AppError('INVALID_INPUT', 'ocupado', 'Ya hay una instalación en curso.')
    this.set({ plugins: { ...this.state.plugins, busyId: id, progress: 0 } })
    try {
      await this.installer.install(p, asset, (f) => {
        const progress = Math.round(f * 100) / 100
        if (progress !== this.state.plugins.progress) this.set({ plugins: { ...this.state.plugins, progress } })
      })
      this.d.notify('success', `${p.name} ${p.version} instalado. Abre OBS para usarlo.${p.notes ? ' ' + p.notes : ''}`)
    } finally {
      this.set({ plugins: { ...this.state.plugins, busyId: null, progress: null } })
      await this.refreshPlugins()
    }
  }

  /**
   * Instalar con OBS abierto: lo cierra (nunca en directo ni grabando), instala y lo vuelve a abrir.
   * La app se reconecta sola a OBS al abrirse.
   */
  async installPluginClosingObs(id: string): Promise<void> {
    if (await this.d.obsInstall.isRunning()) {
      const st = this.d.obs.getStatus()
      if (st.streaming || st.recording) throw new AppError('OBS_MUST_BE_CLOSED', 'en directo', 'Estás en directo o grabando: termina antes de instalar plugins (hay que reiniciar OBS).')
      if (st.replayBuffer) await this.d.obs.call('StopReplayBuffer').catch(() => undefined)
      this.set({ plugins: { ...this.state.plugins, obsRunning: true, busyId: id, progress: 0 } })
      try {
        await this.d.obsInstall.quit()
      } finally {
        this.set({ plugins: { ...this.state.plugins, busyId: null, progress: null } })
      }
      try {
        await this.installPlugin(id)
      } finally {
        await this.d.obsInstall.launch().catch((e) => this.d.log.warn('No pude volver a abrir OBS', { e: String(e) }))
        await this.refreshPlugins()
      }
      return
    }
    await this.installPlugin(id)
  }

  async rollbackPlugin(id: string): Promise<void> {
    this.plugin(id)
    if (await this.d.obsInstall.isRunning()) throw new AppError('OBS_MUST_BE_CLOSED')
    const v = this.installer.rollback(id)
    await this.refreshPlugins()
    this.d.notify('success', `Plugin devuelto a la versión ${v}.`)
  }

  async uninstallPlugin(id: string): Promise<void> {
    this.plugin(id)
    if (await this.d.obsInstall.isRunning()) throw new AppError('OBS_MUST_BE_CLOSED')
    this.installer.uninstall(id)
    await this.refreshPlugins()
    this.d.notify('success', 'Plugin desinstalado (guardé una copia por si quieres revertir).')
  }

  openPluginPage(id: string): Promise<void> {
    return this.d.openExternal(this.plugin(id).homepage)
  }

  // =================================================================== atajos

  setHotkeyStatus(h: Partial<FeaturesState['hotkeys']>): void {
    this.set({ hotkeys: { ...this.state.hotkeys, ...h } })
  }

  safe<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    return fn().catch((e) => {
      const err = toAppError(e)
      this.d.log.warn(label, { code: err.code, detail: err.detail })
      this.d.notify('warning', err.message)
      return undefined
    })
  }
}
