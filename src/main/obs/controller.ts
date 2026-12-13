import { EventEmitter } from 'node:events'
import { AppError, serializeError, type SerializedError } from '@shared/errors'
import type { ObsStatus } from '@shared/types'
import type { ScopedLogger } from '../logger'

/** Subconjunto de obs-websocket-js que usamos (permite inyectar un falso en tests). */
export interface ObsClient {
  connect(url: string, password?: string, params?: { rpcVersion?: number; eventSubscriptions?: number }): Promise<unknown>
  disconnect(): Promise<void>
  call(requestType: string, requestData?: Record<string, unknown>): Promise<any>
  on(event: string, cb: (...args: any[]) => void): unknown
  off(event: string, cb: (...args: any[]) => void): unknown
  reidentify?(data: { eventSubscriptions?: number }): Promise<unknown>
}

/** EventSubscription de obs-websocket v5 (protocol.md): All = bits 0–11; InputVolumeMeters = 1<<16. */
export const EVENTS_ALL = (1 << 12) - 1
export const EVENTS_INPUT_VOLUME_METERS = 1 << 16

/** Códigos de cierre de obs-websocket v5 (WebSocketCloseCode en protocol.md). */
const CLOSE_AUTH_FAILED = 4009
const CLOSE_NOT_IDENTIFIED = 4007

export interface ObsRequest {
  requestType: string
  requestData?: Record<string, unknown>
  /** Si es true, un fallo no aborta la secuencia (p.ej. "crear escena" que ya existe). */
  optional?: boolean
}

export function emptyObsStatus(): ObsStatus {
  return {
    installed: false,
    running: false,
    connected: false,
    version: null,
    platform: null,
    fps: null,
    cpuUsage: null,
    renderSkippedFrames: 0,
    renderTotalFrames: 0,
    outputSkippedFrames: 0,
    outputTotalFrames: 0,
    streaming: false,
    recording: false,
    replayBuffer: false,
    streamKbps: null,
    streamDurationMs: null,
    recordDurationMs: null,
    streamCongestion: null,
    scenes: [],
    currentScene: null,
    lastError: null
  }
}

export interface ControllerOptions {
  createClient: () => ObsClient
  log: ScopedLogger
  pollMs?: number
  maxBackoffMs?: number
}

/**
 * Conexión resiliente a OBS: reconecta con backoff exponencial, sondea GetStats
 * y emite 'status'. Traduce errores a AppError con mensaje en español.
 */
export class ObsController extends EventEmitter {
  private client: ObsClient | null = null
  private status: ObsStatus = emptyObsStatus()
  private url = ''
  private password: string | undefined
  private wantConnected = false
  private backoff = 1000
  private reconnectTimer: NodeJS.Timeout | null = null
  private pollTimer: NodeJS.Timeout | null = null
  private lastBytes: { bytes: number; at: number } | null = null
  private meters = false
  private readonly pollMs: number
  private readonly maxBackoffMs: number

  constructor(private readonly opts: ControllerOptions) {
    super()
    this.pollMs = opts.pollMs ?? 2000
    this.maxBackoffMs = opts.maxBackoffMs ?? 15000
  }

  getStatus(): ObsStatus {
    return { ...this.status }
  }

  get connected(): boolean {
    return this.status.connected
  }

  patchStatus(patch: Partial<ObsStatus>): void {
    this.status = { ...this.status, ...patch }
    this.emit('status', this.getStatus())
  }

  async connect(url: string, password: string | undefined): Promise<void> {
    this.url = url
    this.password = password
    this.wantConnected = true
    this.backoff = 1000
    await this.tryConnect()
  }

  async disconnect(): Promise<void> {
    this.wantConnected = false
    this.clearTimers()
    const c = this.client
    this.client = null
    if (c) await c.disconnect().catch(() => undefined)
    this.patchStatus({ connected: false })
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.reconnectTimer = null
    this.pollTimer = null
  }

  private async tryConnect(): Promise<void> {
    if (!this.wantConnected) return
    const client = this.opts.createClient()
    try {
      // rpcVersion 1 = obs-websocket 5.x. Suscripción por defecto (General|Config|Scenes|Inputs|Outputs…).
      await client.connect(this.url, this.password, { rpcVersion: 1, eventSubscriptions: EVENTS_ALL | (this.meters ? EVENTS_INPUT_VOLUME_METERS : 0) })
    } catch (e) {
      const code = (e as { code?: number }).code
      if (code === CLOSE_AUTH_FAILED || code === CLOSE_NOT_IDENTIFIED) {
        this.wantConnected = false
        const err = new AppError('OBS_AUTH_FAILED', String(e))
        this.patchStatus({ connected: false, lastError: serializeError(err) })
        this.opts.log.warn('Autenticación con OBS fallida')
        throw err
      }
      this.patchStatus({ connected: false, lastError: serializeError(new AppError('OBS_NOT_RUNNING')) })
      this.scheduleReconnect()
      return
    }
    this.client = client
    this.backoff = 1000
    client.on('ConnectionClosed', this.onClosed)
    client.on('StreamStateChanged', this.onStream)
    client.on('RecordStateChanged', this.onRecord)
    client.on('ReplayBufferStateChanged', this.onReplay)
    client.on('ReplayBufferSaved', this.onReplaySaved)
    client.on('CurrentProgramSceneChanged', this.onScene)
    client.on('SceneListChanged', this.onSceneList)
    client.on('InputVolumeMeters', this.onMeters)
    try {
      const v = await client.call('GetVersion')
      this.patchStatus({
        connected: true,
        running: true,
        version: v?.obsVersion ?? null,
        platform: v?.platform ?? null,
        lastError: null
      })
      this.opts.log.info('Conectado a OBS', { version: v?.obsVersion, ws: v?.obsWebSocketVersion })
    } catch (e) {
      this.opts.log.warn('GetVersion falló', { e: String(e) })
      this.patchStatus({ connected: true, running: true, lastError: null })
    }
    await this.poll()
    this.pollTimer = setInterval(() => void this.poll(), this.pollMs)
    this.emit('connected')
  }

  private scheduleReconnect(): void {
    if (!this.wantConnected || this.reconnectTimer) return
    const delay = this.backoff
    this.backoff = Math.min(this.backoff * 2, this.maxBackoffMs)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      void this.tryConnect().catch(() => undefined)
    }, delay)
  }

  private readonly onClosed = (err?: { code?: number; message?: string }): void => {
    this.opts.log.warn('Conexión con OBS cerrada', { code: err?.code, message: err?.message })
    if (this.pollTimer) clearInterval(this.pollTimer)
    this.pollTimer = null
    this.client = null
    this.patchStatus({
      connected: false,
      streaming: false,
      recording: false,
      replayBuffer: false,
      streamKbps: null,
      lastError: serializeError(new AppError('OBS_CONNECTION_LOST'))
    })
    this.emit('disconnected')
    if (err?.code === CLOSE_AUTH_FAILED) {
      this.wantConnected = false
      this.patchStatus({ lastError: serializeError(new AppError('OBS_AUTH_FAILED')) })
      return
    }
    this.scheduleReconnect()
  }

  private readonly onStream = (e: { outputActive: boolean }): void => this.patchStatus({ streaming: !!e.outputActive })
  private readonly onRecord = (e: { outputActive: boolean }): void => this.patchStatus({ recording: !!e.outputActive })
  private readonly onReplay = (e: { outputActive: boolean }): void => this.patchStatus({ replayBuffer: !!e.outputActive })
  private readonly onReplaySaved = (e: { savedReplayPath: string }): void => {
    this.emit('replaySaved', e.savedReplayPath)
  }
  private readonly onScene = (e: { sceneName: string }): void => this.patchStatus({ currentScene: e.sceneName })
  private readonly onSceneList = (e: { scenes: { sceneName: string; sceneIndex: number }[] }): void =>
    this.patchStatus({ scenes: sceneNames(e.scenes) })
  private readonly onMeters = (e: { inputs: { inputName: string; inputLevelsMul: number[][] }[] }): void => {
    this.emit('meters', e.inputs)
  }

  /** Activa/desactiva el evento de alta frecuencia InputVolumeMeters (sólo mientras se usa). */
  async setMeters(on: boolean): Promise<void> {
    this.meters = on
    if (this.client?.reidentify) await this.client.reidentify({ eventSubscriptions: EVENTS_ALL | (on ? EVENTS_INPUT_VOLUME_METERS : 0) }).catch(() => undefined)
  }

  private async poll(): Promise<void> {
    if (!this.client) return
    try {
      const [stats, stream, record, replay, scenes] = await Promise.all([
        this.client.call('GetStats'),
        this.client.call('GetStreamStatus').catch(() => null),
        this.client.call('GetRecordStatus').catch(() => null),
        this.client.call('GetReplayBufferStatus').catch(() => null),
        this.client.call('GetSceneList').catch(() => null)
      ])
      const now = Date.now()
      let streamKbps: number | null = null
      if (stream?.outputActive && typeof stream.outputBytes === 'number') {
        if (this.lastBytes && stream.outputBytes >= this.lastBytes.bytes && now > this.lastBytes.at)
          streamKbps = Math.round(((stream.outputBytes - this.lastBytes.bytes) * 8) / (now - this.lastBytes.at))
        this.lastBytes = { bytes: stream.outputBytes, at: now }
      } else this.lastBytes = null
      this.patchStatus({
        replayBuffer: !!replay?.outputActive,
        streamKbps,
        streamDurationMs: stream?.outputActive ? (stream.outputDuration ?? null) : null,
        recordDurationMs: record?.outputActive ? (record.outputDuration ?? null) : null,
        streamCongestion: stream?.outputActive ? (stream.outputCongestion ?? null) : null,
        ...(scenes ? { scenes: sceneNames(scenes.scenes ?? []), currentScene: scenes.currentProgramSceneName ?? null } : {}),
        fps: typeof stats?.activeFps === 'number' ? Math.round(stats.activeFps * 10) / 10 : null,
        cpuUsage: typeof stats?.cpuUsage === 'number' ? Math.round(stats.cpuUsage * 10) / 10 : null,
        renderSkippedFrames: stats?.renderSkippedFrames ?? 0,
        renderTotalFrames: stats?.renderTotalFrames ?? 0,
        outputSkippedFrames: stats?.outputSkippedFrames ?? 0,
        outputTotalFrames: stats?.outputTotalFrames ?? 0,
        streaming: !!stream?.outputActive,
        recording: !!record?.outputActive
      })
    } catch (e) {
      this.opts.log.debug('Sondeo de estado falló', { e: String(e) })
    }
  }

  /** Llamada a OBS con traducción de errores. */
  async call<T = any>(requestType: string, requestData?: Record<string, unknown>): Promise<T> {
    if (!this.client) throw new AppError('OBS_NOT_RUNNING')
    try {
      return (await this.client.call(requestType, requestData)) as T
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      this.opts.log.warn(`Petición ${requestType} falló`, { requestData, msg })
      throw new AppError('OBS_REQUEST_FAILED', `${requestType}: ${msg}`, `OBS no pudo completar "${requestType}": ${msg}`)
    }
  }

  /** Ejecuta una secuencia de peticiones en orden; las opcionales pueden fallar. */
  async run(requests: ObsRequest[]): Promise<{ failedOptional: string[] }> {
    const failedOptional: string[] = []
    for (const r of requests) {
      try {
        await this.call(r.requestType, r.requestData)
      } catch (e) {
        if (!r.optional) throw e
        failedOptional.push(r.requestType)
      }
    }
    return { failedOptional }
  }

  lastError(): SerializedError | null {
    return this.status.lastError
  }
}

/** GetSceneList devuelve las escenas en orden inverso (índice 0 = la de abajo en la UI de OBS). */
export function sceneNames(list: { sceneName: string; sceneIndex?: number }[]): string[] {
  return [...list].sort((a, b) => (b.sceneIndex ?? 0) - (a.sceneIndex ?? 0)).map((s) => s.sceneName)
}
