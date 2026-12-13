import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { AppError, serializeError, toAppError } from '@shared/errors'
import type { AppState } from '@shared/state'
import type { AppSettings, NetTestResult, PeerStatus, RemoteMicInfo, Role, SetupStep, TransportRequest } from '@shared/types'
import type { MicPreset } from '@shared/features'
import { analyzeNetTest } from './nettest/analyze'
import { runUdpProbe, UdpEchoServer } from './nettest/udp'
import type { RotatingLogger, ScopedLogger } from './logger'
import { ObsController, emptyObsStatus, type ObsClient } from './obs/controller'
import { ObsInstall } from './obs/install'
import type { PlatformEnv } from './obs/paths'
import { Discovery, localIpv4s, type Beacon } from './peer/discovery'
import { generatePairingCode, udpTag } from './peer/crypto'
import { PeerClient } from './peer/client'
import { PeerServer } from './peer/server'
import {
  NAMES,
  chooseNdiSource,
  ndiReceiverSettings,
  pickEncoder,
  planGameNdi,
  planGameSrt,
  srtReceiverSettings,
  QUALITY_SPECS
} from './roles/transport'
import { SecretStore, type CryptoBackend } from './secrets'
import { DEFAULT_PORTS, SettingsStore } from './settings'
import { detectGpuNames, detectLinkType } from './system'
import { FeatureHub } from './hub'
import { MIC_INPUT } from './features/scenes'
import { EditorService } from './editor/service'
import { UpdateService, type InstallInfo } from './update/updater'
import type { FetchFn } from './cloud/oauth'

export interface CoreDeps {
  userDataDir: string
  appVersion: string
  env: PlatformEnv
  crypto: CryptoBackend
  logger: RotatingLogger
  createObsClient: () => ObsClient
  openExternal: (url: string) => Promise<void>
  openPath: (p: string) => Promise<void>
  discoveryPort?: number
  desktopDir?: string
  videosDir?: string
  arch?: string
  fetch?: FetchFn
  /** Carpeta resources (fuentes de subtítulos y transcribe.py). */
  resourcesDir?: string
  /** Auto-actualización: qué reemplazar y cómo relanzar (sin esto, sólo se busca y se informa). */
  install?: InstallInfo
  quit?: () => void
}

const PAIRING_TTL_MS = 5 * 60 * 1000

export class CompanionCore extends EventEmitter {
  readonly settings: SettingsStore
  readonly secrets: SecretStore
  readonly update: UpdateService
  readonly obsInstall: ObsInstall
  readonly obs: ObsController
  readonly hub: FeatureHub
  readonly editor: EditorService
  private readonly log: ScopedLogger
  private lastPeerClipRequests: number | null = null
  private discovery: Discovery | null = null
  private peerServer: PeerServer | null = null
  private udpServer: UdpEchoServer | null = null
  private peerPoll: NodeJS.Timeout | null = null
  private pairingTimer: NodeJS.Timeout | null = null
  private pairingCode: string | null = null
  private activeTransport: TransportRequest | null = null
  private state: AppState

  constructor(private readonly deps: CoreDeps) {
    super()
    this.log = deps.logger.scope('core')
    this.settings = new SettingsStore(join(deps.userDataDir, 'settings.json'))
    this.secrets = new SecretStore(join(deps.userDataDir, 'secrets.json'), deps.crypto)
    this.obsInstall = new ObsInstall(deps.env, deps.logger.scope('obs-install'))
    this.obs = new ObsController({ createClient: deps.createObsClient, log: deps.logger.scope('obs') })
    this.state = {
      settings: this.settings.get(),
      appVersion: deps.appVersion,
      platform: deps.env.platform,
      localIps: localIpv4s(),
      obsInstall: null,
      obs: emptyObsStatus(),
      discovered: [],
      pairing: { open: false, code: null, expiresAt: null },
      peer: { reachable: false, status: null, lastError: null },
      linkType: 'unknown',
      encoder: null,
      busy: null,
      netTest: { running: false, step: null, result: null },
      notice: null,
      features: undefined as never,
      editor: undefined as never,
      update: undefined as never
    }
    this.hub = new FeatureHub({
      obs: this.obs,
      obsInstall: this.obsInstall,
      secrets: this.secrets,
      settings: this.settings,
      log: deps.logger.scope('features'),
      env: deps.env,
      arch: deps.arch ?? process.arch,
      userDataDir: deps.userDataDir,
      desktopDir: deps.desktopDir ?? join(deps.env.home, 'Desktop'),
      videosDir: deps.videosDir ?? join(deps.env.home, deps.env.platform === 'darwin' ? 'Movies' : 'Videos'),
      fetch: deps.fetch,
      openExternal: deps.openExternal,
      openPath: deps.openPath,
      notify: (k, t) => this.notify(k, t),
      encoder: () => this.state.encoder ?? 'x264',
      patch: (features) => this.patch({ features, settings: this.settings.get() }),
      role: () => this.settings.get().role
    })
    this.state.features = this.hub.get()
    this.editor = new EditorService({ rootDir: join(deps.userDataDir, 'editor'), clipsDir: () => this.hub.get().clipsDir, log: deps.logger.scope('editor'), resourcesDir: deps.resourcesDir })
    this.state.editor = this.editor.state()
    this.editor.on('change', () => this.patch({ editor: this.editor.state() }))
    this.update = new UpdateService({
      dataDir: join(deps.userDataDir, 'updates'),
      current: deps.appVersion,
      platform: deps.env.platform as NodeJS.Platform,
      arch: deps.arch ?? process.arch,
      install: deps.install ?? { appRoot: null, launch: [], helperDir: join(deps.resourcesDir ?? '.', 'updater'), gitDir: null },
      log: deps.logger.scope('update'),
      token: () => process.env.OC_GITHUB_TOKEN || (this.secrets.has('update.githubToken') ? this.safeSecret('update.githubToken') : null),
      busy: () => this.editor.busyReason(),
      quit: () => deps.quit?.()
    })
    this.state.update = this.update.state()
    this.update.on('change', () => this.patch({ update: this.update.state() }))
    this.obs.on('status', (s) => this.patch({ obs: s }))
    this.obs.on('connected', () => {
      void this.hub.refreshTransitions().catch(() => undefined)
      void this.hub.refreshPlugins().catch(() => undefined)
    })
  }

  private safeSecret(n: 'update.githubToken'): string | null {
    try {
      return this.secrets.get(n)
    } catch {
      return null
    }
  }

  getState(): AppState {
    return structuredClone(this.state)
  }

  private patch(p: Partial<AppState>): void {
    this.state = { ...this.state, ...p }
    this.emit('state', this.getState())
  }

  notify(kind: 'success' | 'info' | 'warning', text: string): void {
    this.patch({ notice: { kind, text, at: Date.now() } })
  }

  dismissNotice(): void {
    this.patch({ notice: null })
  }

  // ---------------------------------------------------------------- arranque

  async start(): Promise<void> {
    // La auto-actualización sólo arranca en la app de verdad (en los tests no hay InstallInfo).
    if (this.deps.install) this.update.start()
    const [install, linkType, gpus] = await Promise.all([this.obsInstall.detect(), detectLinkType(this.deps.env.platform), detectGpuNames(this.deps.env.platform)])
    this.patch({
      obsInstall: install,
      linkType,
      encoder: pickEncoder(this.deps.env.platform, gpus),
      obs: { ...this.state.obs, installed: install.installed, running: await this.obsInstall.isRunning() }
    })
    this.log.info('Arranque', { install, linkType, gpus })
    await this.hub.start()
    await this.editor.start().catch((e) => this.log.warn('Editor', { e: String(e) }))
    if (this.settings.get().role) await this.startRoleServices()
    // Si OBS ya está abierto y tenemos contraseña, conectamos sin tocar nada.
    const pw = this.secrets.has('obs.websocketPassword') ? this.secrets.get('obs.websocketPassword') : null
    if (pw && this.state.obs.running) void this.obs.connect(this.obsUrl(), pw).catch((e) => this.log.warn('Conexión inicial', { e: String(e) }))
  }

  async stop(): Promise<void> {
    this.update.stop()
    this.hub.stop()
    this.editor.stop()
    this.stopRoleServices()
    await this.obs.disconnect()
  }

  private obsUrl(): string {
    return `ws://127.0.0.1:${this.settings.get().obsWsPort}`
  }

  private beacon(): Beacon | null {
    const s = this.settings.get()
    if (!s.role) return null
    return { app: 'obs-companion', v: 1, id: s.deviceId, name: s.deviceName, role: s.role, port: s.peerPort, version: this.deps.appVersion }
  }

  private async startRoleServices(): Promise<void> {
    const s = this.settings.get()
    this.discovery = new Discovery(this.deps.discoveryPort ?? DEFAULT_PORTS.discovery, () => this.beacon(), this.deps.logger.scope('discovery'))
    this.discovery.on('change', (list) => this.patch({ discovered: list }))
    this.discovery.start()
    setInterval(() => this.discovery && this.patch({ discovered: this.discovery.list(), localIps: localIpv4s() }), 3000).unref()

    if (s.role === 'game') {
      this.peerServer = new PeerServer(
        {
          identity: () => ({ id: s.deviceId, name: this.settings.get().deviceName, role: 'game', version: this.deps.appVersion }),
          pairingCode: () => (this.pairingCode && (this.state.pairing.expiresAt ?? 0) > Date.now() ? this.pairingCode : null),
          closePairing: (reason) => {
            this.stopPairing()
            if (reason === 'too-many-attempts') this.notify('warning', 'Demasiados intentos con código incorrecto. Genera un código nuevo.')
          },
          onPaired: (peer, key) => {
            this.secrets.set('peer.pairingKey', key)
            this.settings.update({ pairedPeer: { id: peer.id, name: peer.name, host: peer.host, port: DEFAULT_PORTS.peer } })
            this.patch({ settings: this.settings.get() })
            this.notify('success', `Emparejado con ${peer.name}.`)
          },
          sessionKey: () => this.secrets.get('peer.pairingKey'),
          status: () => this.localPeerStatus(),
          applyTransport: (req, fromHost) => this.applyGameTransport(req, fromHost),
          // Micro en la PC de juego: va en la escena que se envía, así llega a la Mac junto con el juego.
          mic: {
            info: () => this.gameMicInfo(),
            setDevice: (id) => this.hub.setMicDevice(id),
            apply: (preset, gainDb) => this.hub.applyMic(preset, gainDb),
            measure: () => this.hub.measureMic()
          },
          openUdpTest: () => {
            const key = this.secrets.get('peer.pairingKey')
            if (!key || !this.udpServer) throw new AppError('PEER_NOT_PAIRED')
            const testId = randomUUID()
            this.udpServer.allow(udpTag(key, testId))
            return { testId, port: this.settings.get().udpTestPort }
          }
        },
        this.deps.logger.scope('peer-server')
      )
      try {
        await this.peerServer.listen(s.peerPort)
        this.udpServer = new UdpEchoServer()
        await this.udpServer.listen(s.udpTestPort)
      } catch (e) {
        this.log.error('No se pudo abrir el puerto de pares', { e: String(e), port: s.peerPort })
        this.notify('warning', `No pude abrir el puerto ${s.peerPort}. ¿Hay otra copia de la app abierta?`)
      }
    } else {
      this.peerPoll = setInterval(() => void this.refreshPeer(), 1500)
      void this.refreshPeer()
    }
  }

  private stopRoleServices(): void {
    this.discovery?.stop()
    this.discovery = null
    void this.peerServer?.close()
    this.peerServer = null
    this.udpServer?.close()
    this.udpServer = null
    if (this.peerPoll) clearInterval(this.peerPoll)
    this.peerPoll = null
  }

  // ------------------------------------------------------------------- roles

  async chooseRole(role: Role): Promise<void> {
    this.stopRoleServices()
    this.settings.update({ role })
    this.patch({ settings: this.settings.get() })
    await this.startRoleServices()
    this.log.info('Rol elegido', { role })
  }

  async resetRole(): Promise<void> {
    this.stopRoleServices()
    this.settings.update({ role: null })
    this.patch({ settings: this.settings.get() })
  }

  updateSettings(patch: Partial<AppSettings>): void {
    // Campos que no se pueden cambiar desde la UI directamente.
    const { deviceId: _a, pairedPeer: _b, role: _c, ...safe } = patch
    if (safe.cloud?.rcloneRemote) this.hub.checkRclone(safe.cloud.rcloneRemote)
    this.settings.update(safe.cloud ? { ...safe, cloud: { ...this.settings.get().cloud, ...safe.cloud } } : safe)
    this.patch({ settings: this.settings.get() })
    this.emit('settings', this.settings.get())
  }

  // --------------------------------------------------------------------- OBS

  /** Detecta OBS, activa obs-websocket con contraseña aleatoria (llavero), lo abre y conecta. */
  async prepareObs(): Promise<void> {
    await this.busy('Preparando OBS…', async () => {
      const install = await this.obsInstall.detect()
      this.patch({ obsInstall: install, obs: { ...this.state.obs, installed: install.installed } })
      if (!install.installed) throw new AppError('OBS_NOT_INSTALLED')
      const s = this.settings.get()
      const current = this.secrets.has('obs.websocketPassword') ? this.secrets.get('obs.websocketPassword') : null
      const { password, changed } = await this.obsInstall.ensureWebsocket(s.obsWsPort, current)
      if (changed) this.secrets.set('obs.websocketPassword', password)
      await this.obsInstall.launch()
      this.patch({ obs: { ...this.state.obs, running: true } })
      await this.obs.connect(this.obsUrl(), password)
      // Esperamos a que OBS termine de arrancar (hasta 30 s).
      const t0 = Date.now()
      while (!this.obs.connected && Date.now() - t0 < 30000) await sleep(500)
      if (!this.obs.connected) throw new AppError('OBS_NOT_RUNNING', 'Timeout esperando a obs-websocket')
      this.notify('success', 'OBS está listo y conectado.')
    })
  }

  // ----------------------------------------------------------- emparejamiento

  startPairing(): void {
    if (this.settings.get().role !== 'game') throw new AppError('INVALID_INPUT', 'Sólo la PC de juego muestra código')
    this.pairingCode = generatePairingCode()
    this.peerServer?.resetAttempts()
    const expiresAt = Date.now() + PAIRING_TTL_MS
    if (this.pairingTimer) clearTimeout(this.pairingTimer)
    this.pairingTimer = setTimeout(() => this.stopPairing(), PAIRING_TTL_MS)
    this.patch({ pairing: { open: true, code: this.pairingCode, expiresAt } })
  }

  stopPairing(): void {
    this.pairingCode = null
    if (this.pairingTimer) clearTimeout(this.pairingTimer)
    this.pairingTimer = null
    this.patch({ pairing: { open: false, code: null, expiresAt: null } })
  }

  async pairWith(host: string, port: number, code: string): Promise<void> {
    await this.busy('Emparejando…', async () => {
      const s = this.settings.get()
      const client = new PeerClient(host, port)
      const info = await client.info()
      if (info.role !== 'game') throw new AppError('INVALID_INPUT', 'rol', 'Ese equipo no está configurado como PC de juego.')
      const res = await client.pair(code, { id: s.deviceId, name: s.deviceName })
      this.secrets.set('peer.pairingKey', res.key)
      this.settings.update({ pairedPeer: { id: res.serverId, name: res.serverName, host, port } })
      this.patch({ settings: this.settings.get() })
      this.notify('success', `Emparejado con ${res.serverName}.`)
      await this.refreshPeer()
    })
  }

  unpair(): void {
    this.secrets.delete('peer.pairingKey')
    this.settings.update({ pairedPeer: null })
    this.patch({ settings: this.settings.get(), peer: { reachable: false, status: null, lastError: null } })
  }

  private peerClient(): PeerClient {
    const p = this.settings.get().pairedPeer
    const key = this.secrets.has('peer.pairingKey') ? this.secrets.get('peer.pairingKey') : null
    if (!p || !key) throw new AppError('PEER_NOT_PAIRED')
    // Si el descubrimiento ve a la PC con otra IP (DHCP), usamos la nueva, pero sólo si la guardada ha
    // dejado de responder: con varias interfaces (puentes de máquinas virtuales, VPN) el anuncio puede
    // llegar por una IP que no sirve y no hay que cambiar una que funciona.
    const seen = this.discovery?.list().find((d) => d.id === p.id)
    if (seen && seen.host !== p.host && !this.state.peer.reachable) {
      this.settings.update({ pairedPeer: { ...p, host: seen.host, port: seen.port } })
      this.patch({ settings: this.settings.get() })
      return new PeerClient(seen.host, seen.port, key)
    }
    return new PeerClient(p.host, p.port, key)
  }

  private async refreshPeer(): Promise<void> {
    if (this.settings.get().role !== 'broadcast' || !this.settings.get().pairedPeer) return
    try {
      const status = await this.peerClient().status()
      this.patch({ peer: { reachable: true, status, lastError: null } })
      // Atajo de clip pulsado en la PC de juego: guardamos aquí (tenemos el búfer de repetición).
      const n = status.clipRequests ?? 0
      if (this.lastPeerClipRequests !== null && n > this.lastPeerClipRequests) void this.hub.safe('Clip remoto', () => this.hub.clip())
      this.lastPeerClipRequests = n
    } catch (e) {
      this.patch({ peer: { reachable: false, status: this.state.peer.status, lastError: serializeError(e) } })
    }
  }

  private async localPeerStatus(): Promise<PeerStatus> {
    const s = this.settings.get()
    const o = this.obs.getStatus()
    return {
      id: s.deviceId,
      name: s.deviceName,
      role: s.role ?? 'game',
      linkType: this.state.linkType,
      obs: {
        connected: o.connected,
        fps: o.fps,
        cpuUsage: o.cpuUsage,
        renderSkippedFrames: o.renderSkippedFrames,
        renderTotalFrames: o.renderTotalFrames,
        outputSkippedFrames: o.outputSkippedFrames,
        outputTotalFrames: o.outputTotalFrames,
        streaming: o.streaming
      },
      transport: this.activeTransport?.transport ?? null,
      encoder: this.state.encoder,
      clipRequests: this.state.features.clipRequests
    }
  }

  // ------------------------------------------------------------- transporte

  /** PC de juego: aplica el transporte pedido por la Mac. */
  private async applyGameTransport(req: TransportRequest, fromHost: string): Promise<void> {
    if (!this.obs.connected) throw new AppError('OBS_NOT_RUNNING')
    if (req.transport === 'ndi') {
      const kinds = await this.obs.call<{ sourceFilterKinds: string[] }>('GetSourceFilterKindList')
      if (!kinds.sourceFilterKinds.includes('ndi_filter')) throw new AppError('OBS_PLUGIN_MISSING', 'ndi_filter no disponible')
      await this.obs.run(planGameNdi(req))
    } else {
      // Por seguridad, el destino SRT siempre es la IP desde la que nos habla la Mac emparejada.
      const srt = { ...req.srt!, host: fromHost || req.srt!.host }
      const encoder = this.state.encoder ?? 'x264'
      try {
        await this.obs.run(planGameSrt({ ...req, srt }, encoder))
      } catch (e) {
        if (encoder === 'x264') throw e
        this.log.warn('El encoder por hardware falló; uso x264', { encoder, e: String(e) })
        await this.obs.run(planGameSrt({ ...req, srt }, 'x264'))
        this.patch({ encoder: 'x264' })
        this.notify('warning', 'El encoder por hardware no arrancó; uso x264 (más CPU). Actualiza los drivers de la GPU.')
      }
    }
    this.activeTransport = req
    this.notify('success', req.transport === 'ndi' ? 'Enviando por NDI.' : 'Enviando por SRT a la PC de emisión.')
  }

  /** PC de juego: crea el micro (si falta) en la escena de envío y devuelve su estado. */
  private async gameMicInfo(): Promise<RemoteMicInfo> {
    if (!this.obs.connected) throw new AppError('OBS_NOT_RUNNING')
    const h = this.hub.getState().mic
    if (!h.ready) await this.hub.ensureMic(NAMES.sendScene)
    // Si el micro ya existía en otra escena, también lo ponemos en la de envío.
    const items = await this.obs.call<{ sceneItems: { sourceName: string }[] }>('GetSceneItemList', { sceneName: NAMES.sendScene }).catch(() => null)
    if (items && !items.sceneItems.some((i) => i.sourceName === MIC_INPUT)) await this.obs.call('CreateSceneItem', { sceneName: NAMES.sendScene, sourceName: MIC_INPUT }).catch(() => undefined)
    if (!this.hub.getState().mic.metering) await this.hub.setMetering(true)
    const m = this.hub.getState().mic
    return { devices: m.devices, deviceId: m.deviceId, level: m.level ? { peakDb: m.level.peakDb, magDb: m.level.magDb } : null, measuring: m.measuring, suggestedGainDb: m.suggestedGainDb, scene: NAMES.sendScene }
  }

  /**
   * Mac: deja los dos OBS listos en un clic. La PC de juego sólo captura y envía (juego, audio y micro);
   * la Mac recibe, monta las escenas y codifica la emisión a Kick. Cada paso se intenta aunque falle
   * otro, y se devuelve una lista con lo que quedó hecho y lo que falta.
   */
  async setupAll(o: { micPreset: MicPreset; quality: 'alta' | 'media' | 'baja' }): Promise<SetupStep[]> {
    const steps: SetupStep[] = []
    const step = async (title: string, fn: () => Promise<string | void>): Promise<void> => {
      try {
        const detail = await fn()
        steps.push({ title, ok: true, detail: detail ?? '' })
      } catch (e) {
        steps.push({ title, ok: false, detail: toAppError(e).message })
      }
    }
    if (!this.obs.connected) throw new AppError('OBS_NOT_RUNNING')
    const paired = this.settings.get().role === 'broadcast' && !!this.settings.get().pairedPeer
    await step('PC de juego: capturar y enviar juego y audio', async () => {
      if (!paired) throw new AppError('PEER_NOT_PAIRED')
      await this.connectLink()
      return `Por ${this.settings.get().transport === 'ndi' ? 'NDI' : 'SRT'}. La PC de juego no codifica la emisión: sólo envía.`
    })
    await step('Escenas Iniciando, Ya volvemos y Fin', async () => {
      const r = await this.hub.createTemplates()
      return r.created.length ? `Creadas: ${r.created.length}.` : 'Ya existían.'
    })
    await step('Micrófono en la PC de juego', async () => {
      if (!paired || this.settings.get().micSource !== 'game') {
        await this.hub.applyMic(o.micPreset, 0)
        return 'En esta Mac.'
      }
      await this.remoteMicInfo()
      const missing = await this.peerClient().micApply(o.micPreset, 0)
      return missing.length ? `Faltan filtros en su OBS: ${missing.join(', ')}.` : 'Filtros aplicados. Usa "Medir mi voz" para la ganancia.'
    })
    await step('Emisión a Kick desde esta Mac', async () => {
      if (!this.hub.getState().streamKeys.kick) throw new AppError('STREAM_KEY_MISSING', 'sin clave', 'Falta tu URL y clave de Kick: guárdalas en el Asistente (Transmitir → Kick).')
      const sum = await this.hub.applyPreset('stream', o.quality, 'kick')
      return `${sum.width}×${sum.height} a ${sum.fps} fps, ${sum.videoKbps} kbps, ${sum.encoderLabel}.`
    })
    await step('Transición suave', async () => {
      await this.hub.setTransition('fade', 300, null)
      return 'Fundido de 300 ms.'
    })
    return steps
  }

  /** Mac: micro de la PC de juego (por la conexión emparejada). */
  remoteMicInfo(): Promise<RemoteMicInfo> {
    return this.peerClient().micInfo()
  }
  async remoteMicDevice(id: string): Promise<void> {
    await this.peerClient().micDevice(id)
  }
  async remoteMicApply(preset: MicPreset, gainDb: number): Promise<string[]> {
    const missing = await this.peerClient().micApply(preset, gainDb)
    this.notify('success', 'Micrófono de la PC de juego configurado.')
    return missing
  }
  remoteMicMeasure(): Promise<number | null> {
    return this.peerClient().micMeasure()
  }

  /** Mac: configura la PC de juego y la fuente receptora en OBS local. */
  async connectLink(): Promise<void> {
    await this.busy('Conectando con la PC de juego…', async () => {
      if (!this.obs.connected) throw new AppError('OBS_NOT_RUNNING')
      const s = this.settings.get()
      const client = this.peerClient()
      if (s.transport === 'ndi') {
        const kinds = await this.obs.call<{ inputKinds: string[] }>('GetInputKindList', { unversioned: false })
        if (!kinds.inputKinds.includes('ndi_source')) throw new AppError('OBS_PLUGIN_MISSING', 'ndi_source no disponible en la Mac')
        await client.applyTransport({ transport: 'ndi', linkQuality: s.linkQuality })
        await this.createReceiver('ndi_source', ndiReceiverSettings(''))
        const name = await this.waitForNdiSource(s.pairedPeer?.name)
        await this.obs.call('SetInputSettings', { inputName: NAMES.gameFeed, inputSettings: ndiReceiverSettings(name), overlay: true })
      } else {
        await this.createReceiver('ffmpeg_source', srtReceiverSettings(s.srtPort, s.srtLatencyMs))
        await client.applyTransport({
          transport: 'srt',
          linkQuality: s.linkQuality,
          srt: { host: this.state.localIps[0] ?? '0.0.0.0', port: s.srtPort, latencyMs: s.srtLatencyMs, bitrateKbps: s.srtBitrateKbps }
        })
      }
      await this.obs.call('SetCurrentProgramScene', { sceneName: NAMES.receiveScene }).catch(() => undefined)
      this.notify('success', 'Señal de la PC de juego conectada en OBS (escena "Companion - Juego").')
      await this.refreshPeer()
    })
  }

  private async createReceiver(kind: string, settings: Record<string, unknown>): Promise<void> {
    await this.obs.call('CreateScene', { sceneName: NAMES.receiveScene }).catch(() => undefined)
    await this.obs.call('RemoveInput', { inputName: NAMES.gameFeed }).catch(() => undefined)
    await sleep(200)
    const { sceneItemId } = await this.obs.call<{ sceneItemId: number }>('CreateInput', {
      sceneName: NAMES.receiveScene,
      inputName: NAMES.gameFeed,
      inputKind: kind,
      inputSettings: settings,
      sceneItemEnabled: true
    })
    const v = await this.obs.call<{ baseWidth: number; baseHeight: number }>('GetVideoSettings').catch(() => null)
    const spec = QUALITY_SPECS[this.settings.get().linkQuality]
    await this.obs
      .call('SetSceneItemTransform', {
        sceneName: NAMES.receiveScene,
        sceneItemId,
        sceneItemTransform: {
          positionX: 0,
          positionY: 0,
          boundsType: 'OBS_BOUNDS_SCALE_INNER',
          boundsAlignment: 0,
          boundsWidth: v?.baseWidth ?? spec.width,
          boundsHeight: v?.baseHeight ?? spec.height
        }
      })
      .catch((e) => this.log.warn('No se pudo ajustar la fuente al lienzo', { e: String(e) }))
  }

  private async waitForNdiSource(peerName: string | undefined, timeoutMs = 15000): Promise<string> {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      const r = await this.obs
        .call<{ propertyItems: { itemName?: string; itemValue?: unknown }[] }>('GetInputPropertiesListPropertyItems', {
          inputName: NAMES.gameFeed,
          propertyName: 'ndi_source_name'
        })
        .catch(() => ({ propertyItems: [] }))
      const found = chooseNdiSource(r.propertyItems, peerName)
      if (found) return found
      await sleep(1000)
    }
    throw new AppError('NDI_SOURCE_NOT_FOUND')
  }

  // ------------------------------------------------------------ test de red

  async runNetTest(): Promise<NetTestResult> {
    if (this.state.netTest.running) throw new AppError('INVALID_INPUT', 'Ya hay un test en marcha')
    const setStep = (step: string | null, running = true) => this.patch({ netTest: { ...this.state.netTest, running, step } })
    try {
      const s = this.settings.get()
      const client = this.peerClient()
      setStep('Comprobando la otra PC…')
      const before = await client.status()
      const localBefore = this.obs.getStatus()
      setStep('Midiendo latencia y pérdida de paquetes…')
      const { testId, port } = await client.openUdpTest()
      const key = this.secrets.get('peer.pairingKey')!
      const udp = await runUdpProbe({ host: s.pairedPeer!.host, port, tag: udpTag(key, testId), count: 400, intervalMs: 5 })
      setStep('Midiendo ancho de banda (PC de juego → esta PC)…')
      const mbps = await client.downloadThroughput(4000)
      const after = await client.status()
      const localAfter = this.obs.getStatus()
      const result = analyzeNetTest({
        throughputMbps: Math.round(mbps * 10) / 10,
        udp,
        localLink: this.state.linkType,
        peerLink: after.linkType,
        transport: s.transport,
        linkQuality: s.linkQuality,
        srtBitrateKbps: s.srtBitrateKbps,
        peerSkippedFramesPct: skippedPct(before.obs, after.obs),
        localSkippedFramesPct: skippedPct(localBefore, localAfter)
      })
      this.log.info('Test de red', result)
      this.patch({ netTest: { running: false, step: null, result } })
      return result
    } catch (e) {
      setStep(null, false)
      const err = toAppError(e)
      throw err.code === 'UNKNOWN' ? new AppError('NETTEST_FAILED', err.detail) : err
    }
  }

  // ---------------------------------------------------------------- helpers

  private async busy<T>(label: string, fn: () => Promise<T>): Promise<T> {
    this.patch({ busy: label })
    try {
      return await fn()
    } finally {
      this.patch({ busy: null })
    }
  }

  openLogs(): Promise<void> {
    return this.deps.openPath(this.deps.logger.path)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

type FrameCounters = { renderSkippedFrames: number; renderTotalFrames: number; outputSkippedFrames: number; outputTotalFrames: number }

/** % de frames saltados (render + salida) entre dos muestras de GetStats. */
export function skippedPct(a: FrameCounters, b: FrameCounters): number | null {
  const total = b.renderTotalFrames - a.renderTotalFrames
  if (total <= 0) return null
  const skipped = b.renderSkippedFrames - a.renderSkippedFrames + Math.max(0, b.outputSkippedFrames - a.outputSkippedFrames)
  return Math.round((Math.max(0, skipped) / total) * 1000) / 10
}
