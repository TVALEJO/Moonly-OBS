import { spawn } from 'node:child_process'
import { open } from 'node:fs/promises'
import { AppError } from '@shared/errors'
import type { CloudProviderId } from '@shared/features'
import type { FetchFn } from './oauth'

/** Contexto de una subida: progreso, sesión reanudable y cancelación. */
export interface UploadCtx {
  onProgress(fraction: number): void
  sessionUrl: string | null
  saveSession(url: string | null): void
  signal: AbortSignal
}

export interface UploadResult {
  remoteUrl: string | null
}

/** Interfaz común de proveedores de nube (Drive, YouTube, rclone…). */
export interface CloudProvider {
  readonly id: Exclude<CloudProviderId, 'none'>
  readonly label: string
  isConnected(): boolean
  upload(file: string, name: string, size: number, ctx: UploadCtx): Promise<UploadResult>
}

/** Errores que tienen sentido reintentar (red, 5xx, 429). */
export class RetryableError extends AppError {
  readonly retryable = true
}

/** 8 MiB: múltiplo de 256 KiB, como exige la subida reanudable de Google. */
export const CHUNK = 8 * 1024 * 1024

export interface GoogleUploadSpec {
  initUrl: string
  metadata: unknown
  mime: string
  token: () => Promise<string>
  invalidateToken: () => void
  fetch: FetchFn
  chunkSize?: number
}

function mimeFor(name: string): string {
  const ext = name.toLowerCase().split('.').pop()
  if (ext === 'mp4') return 'video/mp4'
  if (ext === 'mov') return 'video/quicktime'
  if (ext === 'mkv') return 'video/x-matroska'
  if (ext === 'flv') return 'video/x-flv'
  if (ext === 'ts') return 'video/mp2t'
  return 'application/octet-stream'
}

async function gfetch(spec: GoogleUploadSpec, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const headers = new Headers(init.headers)
    headers.set('Authorization', `Bearer ${await spec.token()}`)
    let res: Response
    try {
      res = await spec.fetch(url, { ...init, headers, signal, redirect: 'manual' })
    } catch (e) {
      if (signal.aborted) throw e
      throw new RetryableError('CLOUD_UPLOAD_FAILED', `red: ${String(e)}`)
    }
    if (res.status === 401 && attempt === 0) {
      spec.invalidateToken()
      continue
    }
    return res
  }
  throw new AppError('CLOUD_NOT_CONNECTED', '401 tras refrescar')
}

async function failFrom(res: Response): Promise<never> {
  const text = await res.text().catch(() => '')
  const detail = `${res.status} ${text.slice(0, 400)}`
  if (res.status === 403 && /quota|uploadLimitExceeded|rateLimit/i.test(text)) throw new AppError('CLOUD_QUOTA', detail)
  if (res.status === 401 || res.status === 403) throw new AppError('CLOUD_NOT_CONNECTED', detail)
  if (res.status === 429 || res.status >= 500) throw new RetryableError('CLOUD_UPLOAD_FAILED', detail)
  throw new AppError('CLOUD_UPLOAD_FAILED', detail)
}

/** Siguiente byte a subir según la cabecera Range ("bytes=0-1234"). */
export function nextOffsetFromRange(range: string | null): number {
  const m = /bytes=0-(\d+)/.exec(range ?? '')
  return m ? Number(m[1]) + 1 : 0
}

/**
 * Subida reanudable de Google (Drive v3 y YouTube Data v3 comparten protocolo):
 * POST de inicio → Location; PUT por trozos con Content-Range; 308 = sigue; 200/201 = hecho.
 * Si hay sesión guardada, pregunta cuánto llegó ("bytes * /total") y continúa desde ahí.
 */
export async function googleResumableUpload(spec: GoogleUploadSpec, file: string, size: number, ctx: UploadCtx): Promise<any> {
  const chunkSize = spec.chunkSize ?? CHUNK
  let session = ctx.sessionUrl
  let offset = 0
  if (session) {
    const res = await gfetch(spec, session, { method: 'PUT', headers: { 'Content-Range': `bytes */${size}`, 'Content-Length': '0' } }, ctx.signal)
    if (res.status === 200 || res.status === 201) return res.json()
    if (res.status === 308) offset = nextOffsetFromRange(res.headers.get('Range'))
    else {
      session = null // caducada (las sesiones duran ~1 semana) o inválida: empezamos de nuevo.
      ctx.saveSession(null)
    }
  }
  if (!session) {
    const res = await gfetch(
      spec,
      spec.initUrl,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': spec.mime, 'X-Upload-Content-Length': String(size) },
        body: JSON.stringify(spec.metadata)
      },
      ctx.signal
    )
    if (!res.ok) await failFrom(res)
    session = res.headers.get('Location')
    if (!session) throw new RetryableError('CLOUD_UPLOAD_FAILED', 'sin Location')
    ctx.saveSession(session)
    offset = 0
  }
  const fh = await open(file, 'r')
  try {
    while (true) {
      const len = Math.min(chunkSize, size - offset)
      const buf = Buffer.alloc(len)
      if (len > 0) await fh.read(buf, 0, len, offset)
      const range = len > 0 ? `bytes ${offset}-${offset + len - 1}/${size}` : `bytes */${size}`
      const res = await gfetch(spec, session, { method: 'PUT', headers: { 'Content-Range': range, 'Content-Length': String(len) }, body: buf }, ctx.signal)
      if (res.status === 200 || res.status === 201) {
        ctx.onProgress(1)
        return res.json()
      }
      if (res.status !== 308) await failFrom(res)
      offset = nextOffsetFromRange(res.headers.get('Range'))
      ctx.onProgress(size ? offset / size : 0)
    }
  } finally {
    await fh.close()
  }
}

export interface GoogleAccount {
  isConnected(): boolean
  token(): Promise<string>
  invalidate(): void
}

export class DriveProvider implements CloudProvider {
  readonly id = 'gdrive' as const
  readonly label = 'Google Drive'
  private folderId: string | null = null
  constructor(
    private readonly account: GoogleAccount,
    private readonly folderName: () => string,
    private readonly f: FetchFn = fetch
  ) {}

  isConnected(): boolean {
    return this.account.isConnected()
  }

  private async ensureFolder(signal: AbortSignal): Promise<string> {
    if (this.folderId) return this.folderId
    const name = this.folderName().replace(/'/g, "\\'")
    const spec = this.spec('', null)
    const q = encodeURIComponent(`name='${name}' and mimeType='application/vnd.google-apps.folder' and trashed=false`)
    const list = await gfetch(spec, `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&spaces=drive`, { method: 'GET' }, signal)
    if (!list.ok) await failFrom(list)
    const found = ((await list.json()) as { files?: { id: string }[] }).files?.[0]?.id
    if (found) return (this.folderId = found)
    const created = await gfetch(
      spec,
      'https://www.googleapis.com/drive/v3/files?fields=id',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: this.folderName(), mimeType: 'application/vnd.google-apps.folder' }) },
      signal
    )
    if (!created.ok) await failFrom(created)
    return (this.folderId = ((await created.json()) as { id: string }).id)
  }

  private spec(name: string, folder: string | null): GoogleUploadSpec {
    return {
      initUrl: 'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,webViewLink',
      metadata: { name, ...(folder ? { parents: [folder] } : {}) },
      mime: mimeFor(name),
      token: () => this.account.token(),
      invalidateToken: () => this.account.invalidate(),
      fetch: this.f
    }
  }

  async upload(file: string, name: string, size: number, ctx: UploadCtx): Promise<UploadResult> {
    const folder = ctx.sessionUrl ? null : await this.ensureFolder(ctx.signal)
    const r = (await googleResumableUpload(this.spec(name, folder), file, size, ctx)) as { id?: string; webViewLink?: string }
    return { remoteUrl: r.webViewLink ?? (r.id ? `https://drive.google.com/file/d/${r.id}/view` : null) }
  }
}

export class YouTubeProvider implements CloudProvider {
  readonly id = 'youtube' as const
  readonly label = 'YouTube (privado)'
  constructor(
    private readonly account: GoogleAccount,
    private readonly f: FetchFn = fetch
  ) {}

  isConnected(): boolean {
    return this.account.isConnected()
  }

  async upload(file: string, name: string, size: number, ctx: UploadCtx): Promise<UploadResult> {
    const title = name.replace(/\.[^.]+$/, '').slice(0, 100)
    const spec: GoogleUploadSpec = {
      // Endpoint de videos.insert (developers.google.com/youtube/v3/docs/videos/insert).
      initUrl: 'https://youtube.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      metadata: {
        snippet: { title, description: 'Clip guardado con OBS Companion.', categoryId: '20' },
        // Siempre privado: si no se indica, YouTube lo publica como público.
        status: { privacyStatus: 'private', selfDeclaredMadeForKids: false }
      },
      mime: mimeFor(name),
      token: () => this.account.token(),
      invalidateToken: () => this.account.invalidate(),
      fetch: this.f
    }
    const r = (await googleResumableUpload(spec, file, size, ctx)) as { id?: string }
    return { remoteUrl: r.id ? `https://youtu.be/${r.id}` : null }
  }
}

/** Valida "remoto:carpeta" de rclone (sin espacios raros ni opciones inyectadas). */
export function isValidRcloneRemote(v: string): boolean {
  return /^[A-Za-z0-9_][\w .-]{0,60}:[\w .\/-]{0,200}$/.test(v) && !v.includes('..')
}

/** Proveedor genérico vía rclone (OneDrive, Dropbox, S3…). rclone guarda sus propias credenciales. */
export class RcloneProvider implements CloudProvider {
  readonly id = 'rclone' as const
  readonly label = 'rclone'
  constructor(
    private readonly remote: () => string,
    private readonly bin: () => string = () => (process.platform === 'win32' ? 'rclone.exe' : 'rclone')
  ) {}

  isConnected(): boolean {
    return isValidRcloneRemote(this.remote())
  }

  upload(file: string, name: string, _size: number, ctx: UploadCtx): Promise<UploadResult> {
    const remote = this.remote()
    if (!isValidRcloneRemote(remote)) return Promise.reject(new AppError('CLOUD_NOT_CONNECTED', 'remoto rclone inválido'))
    const dest = `${remote.replace(/\/+$/, '')}/${name}`
    return new Promise((resolve, reject) => {
      // Sin shell: argumentos como array.
      const p = spawn(this.bin(), ['copyto', file, dest, '--stats', '1s', '--stats-one-line', '-v'], { windowsHide: true, signal: ctx.signal })
      let tail = ''
      const onData = (d: Buffer) => {
        const t = d.toString()
        tail = (tail + t).slice(-2000)
        const m = /(\d{1,3})%/.exec(t)
        if (m) ctx.onProgress(Math.min(1, Number(m[1]) / 100))
      }
      p.stdout.on('data', onData)
      p.stderr.on('data', onData)
      p.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'ENOENT' ? new AppError('RCLONE_MISSING') : new RetryableError('CLOUD_UPLOAD_FAILED', String(e))))
      p.on('close', (code) => {
        if (code === 0) {
          ctx.onProgress(1)
          resolve({ remoteUrl: null })
        } else reject(new RetryableError('CLOUD_UPLOAD_FAILED', `rclone salió con ${code}: ${tail.slice(-300)}`))
      })
    })
  }
}
