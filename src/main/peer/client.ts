import { AppError, type ErrorCode, type SerializedError } from '@shared/errors'
import type { PeerStatus, RemoteMicInfo, TransportRequest } from '@shared/types'
import type { MicPreset } from '@shared/features'
import { clientProof, deriveSessionKey, newNonce, safeEqualHex, serverProof, signRequest, AUTH_HEADER } from './crypto'
import type { PeerIdentity } from './server'

type Envelope<T> = { ok: true; data: T } | { ok: false; error: SerializedError }

export class PeerClient {
  constructor(
    private readonly host: string,
    private readonly port: number,
    private key: string | null = null,
    private readonly timeoutMs = 8000
  ) {}

  get base(): string {
    return `http://${this.host}:${this.port}`
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: unknown, signed = true, timeoutMs = this.timeoutMs): Promise<T> {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (signed) {
      if (!this.key) throw new AppError('PEER_NOT_PAIRED')
      headers[AUTH_HEADER] = signRequest(this.key, method, path, payload)
    }
    let res: Response
    try {
      res = await fetch(this.base + path, {
        method,
        headers,
        body: method === 'POST' ? payload : undefined,
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch (e) {
      throw new AppError('PEER_UNREACHABLE', `${this.base}${path}: ${String(e)}`)
    }
    let env: Envelope<T>
    try {
      env = (await res.json()) as Envelope<T>
    } catch {
      throw new AppError('PEER_UNREACHABLE', `Respuesta no válida (${res.status})`)
    }
    if (!env.ok) {
      const code = env.error.code as ErrorCode
      // Errores de la otra PC (no del emparejamiento): dejamos claro dónde ocurrieron.
      const msg = code.startsWith('PEER_') ? env.error.message : `En la otra PC: ${env.error.message.replace('en ESTA PC', 'en esa PC')}`
      throw new AppError(code, `remoto ${res.status}`, msg)
    }
    return env.data
  }

  info(): Promise<PeerIdentity & { protocol: number }> {
    return this.request('GET', '/info', undefined, false, 3000)
  }

  /** Empareja con el código mostrado en la otra PC. Devuelve la clave de sesión. */
  async pair(code: string, me: { id: string; name: string }): Promise<{ key: string; serverId: string; serverName: string }> {
    const nonceC = newNonce()
    const start = await this.request<{ nonceS: string; serverId: string; serverName: string }>(
      'POST',
      '/pair/start',
      { nonceC, clientId: me.id, clientName: me.name },
      false
    )
    const fin = await this.request<{ proof: string }>(
      'POST',
      '/pair/finish',
      { nonceC, proof: clientProof(code, nonceC, start.nonceS) },
      false
    )
    // Verificamos que el otro extremo también conoce el código (evita suplantación).
    if (!safeEqualHex(serverProof(code, nonceC, start.nonceS), fin.proof)) throw new AppError('PEER_AUTH_FAILED', 'Prueba del servidor inválida')
    this.key = deriveSessionKey(code, nonceC, start.nonceS)
    return { key: this.key, serverId: start.serverId, serverName: start.serverName }
  }

  status(): Promise<PeerStatus> {
    return this.request('GET', '/status')
  }

  applyTransport(req: TransportRequest): Promise<null> {
    return this.request('POST', '/transport', req, true, 30000)
  }

  micInfo(): Promise<RemoteMicInfo> {
    return this.request('GET', '/mic', undefined, true, 15000)
  }

  micDevice(id: string): Promise<null> {
    return this.request('POST', '/mic/device', { id })
  }

  micApply(preset: MicPreset, gainDb: number): Promise<string[]> {
    return this.request('POST', '/mic/apply', { preset, gainDb }, true, 20000)
  }

  micMeasure(): Promise<number | null> {
    return this.request('POST', '/mic/measure', {}, true, 20000)
  }

  openUdpTest(): Promise<{ testId: string; port: number }> {
    return this.request('POST', '/nettest/udp', {})
  }

  /**
   * Mide el throughput PC de juego → esta PC (la dirección real del vídeo).
   * Descarta el primer 20% del tiempo (arranque de la ventana TCP).
   */
  async downloadThroughput(ms = 3000): Promise<number> {
    if (!this.key) throw new AppError('PEER_NOT_PAIRED')
    const path = `/nettest/download?ms=${ms}`
    let res: Response
    try {
      res = await fetch(this.base + path, {
        headers: { [AUTH_HEADER]: signRequest(this.key, 'GET', path, '') },
        signal: AbortSignal.timeout(ms + 8000)
      })
    } catch (e) {
      throw new AppError('NETTEST_FAILED', String(e))
    }
    if (!res.ok || !res.body) throw new AppError('NETTEST_FAILED', `HTTP ${res.status}`)
    const t0 = performance.now()
    const warmup = ms * 0.2
    let bytes = 0
    let tStart = 0
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const t = performance.now() - t0
      if (t >= warmup) {
        if (!tStart) tStart = t
        bytes += value.byteLength
      }
    }
    const secs = (performance.now() - t0 - tStart) / 1000
    if (secs <= 0 || bytes === 0) throw new AppError('NETTEST_FAILED', 'Sin datos')
    return (bytes * 8) / secs / 1e6
  }
}
