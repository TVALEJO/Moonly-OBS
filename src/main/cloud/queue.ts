import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename } from 'node:path'
import { AppError, toAppError } from '@shared/errors'
import type { CloudProviderId, UploadItem } from '@shared/features'
import type { ScopedLogger } from '../logger'
import type { CloudProvider } from './providers'

export interface QueueOptions {
  file: string
  providers: () => Partial<Record<Exclude<CloudProviderId, 'none'>, CloudProvider>>
  log: ScopedLogger
  maxAttempts?: number
  baseDelayMs?: number
  now?: () => number
}

/** Retraso exponencial: base, 2·base, 4·base… con tope de 30 min. */
export function backoffMs(attempt: number, base: number): number {
  return Math.min(base * 2 ** Math.max(0, attempt - 1), 30 * 60 * 1000)
}

/**
 * Cola de subidas persistente (sobrevive a reinicios), de una en una,
 * con reintentos exponenciales y reanudación de sesiones de Google.
 */
export class UploadQueue extends EventEmitter {
  private items: UploadItem[] = []
  private running: { id: string; abort: AbortController } | null = null
  private timer: NodeJS.Timeout | null = null
  private lastPersist = 0
  private readonly maxAttempts: number
  private readonly baseDelayMs: number
  private readonly now: () => number

  constructor(private readonly opts: QueueOptions) {
    super()
    this.maxAttempts = opts.maxAttempts ?? 6
    this.baseDelayMs = opts.baseDelayMs ?? 15_000
    this.now = opts.now ?? Date.now
    this.load()
  }

  private load(): void {
    if (!existsSync(this.opts.file)) return
    try {
      const raw = JSON.parse(readFileSync(this.opts.file, 'utf8')) as UploadItem[]
      // Lo que se estaba subiendo al cerrar vuelve a la cola (se reanuda con su sesión).
      this.items = Array.isArray(raw) ? raw.map((i) => (i.status === 'uploading' ? { ...i, status: 'queued', nextAttemptAt: null } : i)) : []
    } catch {
      this.items = []
    }
  }

  private persist(force = true): void {
    const t = this.now()
    if (!force && t - this.lastPersist < 2000) return
    this.lastPersist = t
    const tmp = `${this.opts.file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.items, null, 2), { mode: 0o600 })
    renameSync(tmp, this.opts.file)
  }

  private changed(force = true): void {
    this.persist(force)
    this.emit('change', this.list())
  }

  list(): UploadItem[] {
    return this.items.map((i) => ({ ...i }))
  }

  enqueue(file: string, provider: Exclude<CloudProviderId, 'none'>): UploadItem {
    const st = statSync(file)
    const item: UploadItem = {
      id: randomUUID(),
      file,
      name: basename(file),
      size: st.size,
      provider,
      status: 'queued',
      progress: 0,
      attempts: 0,
      nextAttemptAt: null,
      error: null,
      remoteUrl: null,
      sessionUrl: null,
      createdAt: this.now()
    }
    this.items.unshift(item)
    this.items = this.items.slice(0, 200)
    this.changed()
    this.kick()
    return { ...item }
  }

  retry(id: string): void {
    const it = this.items.find((i) => i.id === id)
    if (!it || it.status === 'uploading' || it.status === 'done') return
    Object.assign(it, { status: 'queued', nextAttemptAt: null, error: null, attempts: 0 })
    this.changed()
    this.kick()
  }

  remove(id: string): void {
    if (this.running?.id === id) this.running.abort.abort()
    this.items = this.items.filter((i) => i.id !== id)
    this.changed()
  }

  clearDone(): void {
    this.items = this.items.filter((i) => i.status !== 'done')
    this.changed()
  }

  /** Arranca la cola (al iniciar la app o al conectar una cuenta). */
  kick(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.pump()
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.running?.abort.abort()
  }

  private schedule(): void {
    const next = this.items.filter((i) => i.status === 'queued' && i.nextAttemptAt).map((i) => i.nextAttemptAt!)
    if (!next.length) return
    const wait = Math.max(500, Math.min(...next) - this.now())
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      void this.pump()
    }, wait)
    this.timer.unref?.()
  }

  private async pump(): Promise<void> {
    if (this.running) return
    const t = this.now()
    const item = [...this.items].reverse().find((i) => i.status === 'queued' && (!i.nextAttemptAt || i.nextAttemptAt <= t))
    if (!item) return this.schedule()
    const provider = this.opts.providers()[item.provider]
    if (!provider || !provider.isConnected()) {
      Object.assign(item, { status: 'error', error: new AppError('CLOUD_NOT_CONNECTED').message })
      this.changed()
      return void this.pump()
    }
    if (!existsSync(item.file)) {
      Object.assign(item, { status: 'error', error: 'El archivo ya no existe en el disco.' })
      this.changed()
      return void this.pump()
    }
    const abort = new AbortController()
    this.running = { id: item.id, abort }
    Object.assign(item, { status: 'uploading', error: null })
    item.attempts += 1
    this.changed()
    try {
      const r = await provider.upload(item.file, item.name, item.size, {
        signal: abort.signal,
        sessionUrl: item.sessionUrl,
        saveSession: (u) => {
          item.sessionUrl = u
          this.persist()
        },
        onProgress: (p) => {
          item.progress = Math.max(0, Math.min(1, p))
          this.changed(false)
        }
      })
      Object.assign(item, { status: 'done', progress: 1, remoteUrl: r.remoteUrl, sessionUrl: null, nextAttemptAt: null })
      this.opts.log.info('Subida completada', { name: item.name, provider: item.provider })
      this.emit('done', { ...item })
    } catch (e) {
      if (abort.signal.aborted) {
        this.running = null
        return void this.pump()
      }
      const err = toAppError(e)
      const retryable = (e as { retryable?: boolean }).retryable === true || err.code === 'CLOUD_QUOTA'
      this.opts.log.warn('Subida fallida', { name: item.name, code: err.code, detail: err.detail, attempt: item.attempts })
      if (retryable && item.attempts < this.maxAttempts) {
        const delay = err.code === 'CLOUD_QUOTA' ? 6 * 3600 * 1000 : backoffMs(item.attempts, this.baseDelayMs)
        Object.assign(item, { status: 'queued', error: err.message, nextAttemptAt: this.now() + delay })
      } else Object.assign(item, { status: 'error', error: err.message, nextAttemptAt: null })
    }
    this.running = null
    this.changed()
    void this.pump()
  }
}
