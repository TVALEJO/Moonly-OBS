import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { AppError, serializeError, toAppError, type ErrorCode } from '@shared/errors'
import type { PeerStatus, RemoteMicInfo, Role, TransportRequest } from '@shared/types'
import type { MicPreset } from '@shared/features'
import type { ScopedLogger } from '../logger'
import { isValidHost } from '../settings'
import { clientProof, deriveSessionKey, newNonce, ReplayGuard, safeEqualHex, serverProof, verifyRequest, AUTH_HEADER } from './crypto'

export const PROTOCOL_VERSION = 1
const MAX_BODY = 64 * 1024
const MAX_PAIR_ATTEMPTS = 5

export interface PeerIdentity {
  id: string
  name: string
  role: Role
  version: string
}

export interface PeerHandlers {
  identity(): PeerIdentity
  /** Código vigente si el modo emparejamiento está abierto. */
  pairingCode(): string | null
  closePairing(reason: 'paired' | 'too-many-attempts'): void
  onPaired(peer: { id: string; name: string; host: string }, sessionKeyHex: string): void
  sessionKey(): string | null
  status(): Promise<PeerStatus>
  applyTransport(req: TransportRequest, fromHost: string): Promise<void>
  openUdpTest(): { testId: string; port: number }
  /** Micrófono de esta PC (sólo la PC de juego). */
  mic?: {
    info(): Promise<RemoteMicInfo>
    setDevice(id: string): Promise<void>
    apply(preset: MicPreset, gainDb: number): Promise<string[]>
    measure(): Promise<number | null>
  }
}

const STATUS_BY_CODE: Partial<Record<ErrorCode, number>> = {
  PEER_PAIRING_CLOSED: 409,
  PEER_BAD_CODE: 403,
  PEER_AUTH_FAILED: 401,
  PEER_NOT_PAIRED: 401,
  INVALID_INPUT: 400
}

export function validateTransportRequest(v: unknown): TransportRequest {
  const r = v as TransportRequest
  if (!r || (r.transport !== 'ndi' && r.transport !== 'srt')) throw new AppError('INVALID_INPUT', 'transport')
  if (!['1080p60', '1080p30', '720p60', '720p30'].includes(r.linkQuality)) throw new AppError('INVALID_INPUT', 'linkQuality')
  if (r.transport === 'srt') {
    const s = r.srt
    if (!s || !isValidHost(s.host)) throw new AppError('INVALID_INPUT', 'srt.host')
    if (!Number.isInteger(s.port) || s.port < 1024 || s.port > 65535) throw new AppError('INVALID_INPUT', 'srt.port')
    if (!Number.isInteger(s.latencyMs) || s.latencyMs < 20 || s.latencyMs > 2000) throw new AppError('INVALID_INPUT', 'srt.latencyMs')
    if (!Number.isInteger(s.bitrateKbps) || s.bitrateKbps < 2000 || s.bitrateKbps > 100000) throw new AppError('INVALID_INPUT', 'srt.bitrate')
  }
  return { transport: r.transport, linkQuality: r.linkQuality, srt: r.srt }
}

export class PeerServer {
  private server: Server | null = null
  private pending = new Map<string, { nonceS: string; clientId: string; clientName: string; exp: number }>()
  private attempts = 0
  private readonly guard = new ReplayGuard()

  constructor(
    private readonly handlers: PeerHandlers,
    private readonly log: ScopedLogger
  ) {}

  listen(port: number, host = '0.0.0.0'): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = createServer((req, res) => void this.handle(req, res))
      srv.requestTimeout = 15000
      srv.headersTimeout = 10000
      srv.once('error', reject)
      srv.listen(port, host, () => {
        this.server = srv
        const addr = srv.address()
        resolve(typeof addr === 'object' && addr ? addr.port : port)
      })
    })
  }

  close(): Promise<void> {
    return new Promise((r) => (this.server ? this.server.close(() => r()) : r()))
  }

  resetAttempts(): void {
    this.attempts = 0
    this.pending.clear()
  }

  private async readBody(req: IncomingMessage): Promise<string> {
    let size = 0
    const chunks: Buffer[] = []
    for await (const c of req) {
      size += (c as Buffer).length
      if (size > MAX_BODY) throw new AppError('INVALID_INPUT', 'Cuerpo demasiado grande')
      chunks.push(c as Buffer)
    }
    return Buffer.concat(chunks).toString('utf8')
  }

  private send(res: ServerResponse, status: number, body: unknown): void {
    const json = JSON.stringify(body)
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(json)
  }

  private fail(res: ServerResponse, err: unknown): void {
    const e = toAppError(err)
    if (e.code === 'UNKNOWN') this.log.error('Error en servidor de pares', { detail: e.detail })
    this.send(res, STATUS_BY_CODE[e.code] ?? 500, { ok: false, error: serializeError(e) })
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://x')
    const path = url.pathname + url.search
    const method = req.method ?? 'GET'
    const remote = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '')
    try {
      const body = method === 'POST' ? await this.readBody(req) : ''
      // --- Público ---
      if (method === 'GET' && url.pathname === '/info') {
        return this.send(res, 200, { ok: true, data: { ...this.handlers.identity(), protocol: PROTOCOL_VERSION } })
      }
      if (method === 'POST' && url.pathname === '/pair/start') return this.pairStart(res, body)
      if (method === 'POST' && url.pathname === '/pair/finish') return this.pairFinish(res, body, remote)

      // --- Autenticado ---
      const key = this.handlers.sessionKey()
      if (!key) throw new AppError('PEER_NOT_PAIRED')
      const header = req.headers[AUTH_HEADER]
      if (!verifyRequest(key, Array.isArray(header) ? header[0] : header, method, path, body, this.guard))
        throw new AppError('PEER_AUTH_FAILED')

      if (method === 'GET' && url.pathname === '/status') return this.send(res, 200, { ok: true, data: await this.handlers.status() })
      if (method === 'POST' && url.pathname === '/transport') {
        const tr = validateTransportRequest(JSON.parse(body || '{}'))
        await this.handlers.applyTransport(tr, remote)
        return this.send(res, 200, { ok: true, data: null })
      }
      if (url.pathname.startsWith('/mic')) {
        const mic = this.handlers.mic
        if (!mic) throw new AppError('INVALID_INPUT', 'sin micro')
        const b = method === 'POST' ? (JSON.parse(body || '{}') as Record<string, unknown>) : {}
        if (method === 'GET' && url.pathname === '/mic') return this.send(res, 200, { ok: true, data: await mic.info() })
        if (method === 'POST' && url.pathname === '/mic/device') {
          if (typeof b.id !== 'string' || b.id.length > 500) throw new AppError('INVALID_INPUT', 'micro')
          await mic.setDevice(b.id)
          return this.send(res, 200, { ok: true, data: null })
        }
        if (method === 'POST' && url.pathname === '/mic/apply') {
          if (b.preset !== 'suave' && b.preset !== 'normal' && b.preset !== 'fuerte' && b.preset !== 'asmr') throw new AppError('INVALID_INPUT', 'preset')
          const g = typeof b.gainDb === 'number' && Number.isFinite(b.gainDb) ? Math.max(-10, Math.min(20, b.gainDb)) : 0
          return this.send(res, 200, { ok: true, data: await mic.apply(b.preset, g) })
        }
        if (method === 'POST' && url.pathname === '/mic/measure') return this.send(res, 200, { ok: true, data: await mic.measure() })
      }
      if (method === 'POST' && url.pathname === '/nettest/udp') return this.send(res, 200, { ok: true, data: this.handlers.openUdpTest() })
      if (method === 'GET' && url.pathname === '/nettest/download') return this.download(res, Number(url.searchParams.get('ms') ?? '3000'))
      this.send(res, 404, { ok: false, error: { code: 'INVALID_INPUT', message: 'Ruta desconocida' } })
    } catch (e) {
      this.fail(res, e)
    }
  }

  private pairStart(res: ServerResponse, body: string): void {
    const code = this.handlers.pairingCode()
    if (!code) throw new AppError('PEER_PAIRING_CLOSED')
    const b = JSON.parse(body || '{}') as { nonceC?: string; clientId?: string; clientName?: string }
    if (!b.nonceC || !/^[0-9a-f]{32}$/.test(b.nonceC)) throw new AppError('INVALID_INPUT', 'nonceC')
    if (typeof b.clientId !== 'string' || b.clientId.length > 64) throw new AppError('INVALID_INPUT', 'clientId')
    const nonceS = newNonce()
    if (this.pending.size > 20) this.pending.clear()
    this.pending.set(b.nonceC, {
      nonceS,
      clientId: b.clientId,
      clientName: String(b.clientName ?? 'Mac').slice(0, 64),
      exp: Date.now() + 60_000
    })
    const id = this.handlers.identity()
    this.send(res, 200, { ok: true, data: { nonceS, serverId: id.id, serverName: id.name } })
  }

  private pairFinish(res: ServerResponse, body: string, remote: string): void {
    const code = this.handlers.pairingCode()
    if (!code) throw new AppError('PEER_PAIRING_CLOSED')
    const b = JSON.parse(body || '{}') as { nonceC?: string; proof?: string }
    const p = b.nonceC ? this.pending.get(b.nonceC) : undefined
    if (!p || p.exp < Date.now() || typeof b.proof !== 'string') throw new AppError('INVALID_INPUT', 'Sesión de emparejamiento caducada')
    this.pending.delete(b.nonceC!)
    if (!safeEqualHex(clientProof(code, b.nonceC!, p.nonceS), b.proof)) {
      this.attempts++
      this.log.warn('Código de emparejamiento incorrecto', { remote, attempts: this.attempts })
      if (this.attempts >= MAX_PAIR_ATTEMPTS) {
        this.handlers.closePairing('too-many-attempts')
        this.attempts = 0
      }
      throw new AppError('PEER_BAD_CODE')
    }
    const key = deriveSessionKey(code, b.nonceC!, p.nonceS)
    this.handlers.onPaired({ id: p.clientId, name: p.clientName, host: remote }, key)
    this.handlers.closePairing('paired')
    this.attempts = 0
    this.log.info('Emparejado con', { name: p.clientName, remote })
    this.send(res, 200, { ok: true, data: { proof: serverProof(code, b.nonceC!, p.nonceS) } })
  }

  private download(res: ServerResponse, ms: number): void {
    const duration = Math.min(Math.max(Number.isFinite(ms) ? ms : 3000, 500), 8000)
    const chunk = randomBytes(64 * 1024)
    const end = Date.now() + duration
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' })
    const pump = (): void => {
      while (Date.now() < end) {
        if (!res.write(chunk)) {
          res.once('drain', pump)
          return
        }
      }
      res.end()
    }
    res.on('close', () => res.removeAllListeners('drain'))
    pump()
  }
}
