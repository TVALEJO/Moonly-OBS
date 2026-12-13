import { createSocket, type Socket } from 'node:dgram'
import type { UdpProbeStats } from '@shared/types'

/**
 * Paquete: [tag 16B][seq u32][t f64][relleno]. El servidor sólo hace eco de
 * paquetes con una etiqueta válida y vigente (no sirve como amplificador).
 */
const HEADER = 16 + 4 + 8

export class UdpEchoServer {
  private socket: Socket | null = null
  private tags = new Map<string, number>() // hex(tag) -> expira

  async listen(port: number): Promise<number> {
    const s = createSocket('udp4')
    s.on('message', (msg, rinfo) => {
      if (msg.length < HEADER || msg.length > 1500) return
      const tag = msg.subarray(0, 16).toString('hex')
      const exp = this.tags.get(tag)
      if (!exp || exp < Date.now()) return
      s.send(msg, rinfo.port, rinfo.address)
    })
    await new Promise<void>((resolve, reject) => {
      s.once('error', reject)
      s.bind(port, () => resolve())
    })
    this.socket = s
    return s.address().port
  }

  allow(tag: Buffer, ttlMs = 60_000): void {
    const now = Date.now()
    for (const [t, e] of this.tags) if (e < now) this.tags.delete(t)
    this.tags.set(tag.toString('hex'), now + ttlMs)
  }

  close(): void {
    this.socket?.close()
    this.socket = null
  }
}

export function computeUdpStats(sent: number, rtts: number[]): UdpProbeStats {
  const received = rtts.length
  const lossPct = sent > 0 ? Math.round(((sent - received) / sent) * 1000) / 10 : 100
  if (received === 0) return { sent, received, lossPct, rttAvgMs: 0, rttP95Ms: 0, jitterMs: 0 }
  const avg = rtts.reduce((a, b) => a + b, 0) / received
  const sorted = [...rtts].sort((a, b) => a - b)
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0
  let jitter = 0
  for (let i = 1; i < rtts.length; i++) jitter += Math.abs(rtts[i]! - rtts[i - 1]!)
  jitter = rtts.length > 1 ? jitter / (rtts.length - 1) : 0
  const r = (n: number) => Math.round(n * 100) / 100
  return { sent, received, lossPct, rttAvgMs: r(avg), rttP95Ms: r(p95), jitterMs: r(jitter) }
}

export interface ProbeOptions {
  host: string
  port: number
  tag: Buffer
  count?: number
  intervalMs?: number
  size?: number
  waitMs?: number
}

/** Envía `count` paquetes UDP y mide RTT, jitter y pérdida. */
export async function runUdpProbe(o: ProbeOptions): Promise<UdpProbeStats> {
  const count = o.count ?? 300
  const interval = o.intervalMs ?? 5
  const size = Math.max(HEADER, Math.min(o.size ?? 1200, 1400))
  const s = createSocket('udp4')
  const sendTimes = new Map<number, number>()
  const rtts: number[] = []
  s.on('message', (msg) => {
    if (msg.length < HEADER || !msg.subarray(0, 16).equals(o.tag)) return
    const seq = msg.readUInt32BE(16)
    const t = sendTimes.get(seq)
    if (t === undefined) return
    sendTimes.delete(seq)
    rtts.push(performance.now() - t)
  })
  await new Promise<void>((resolve, reject) => {
    s.once('error', reject)
    s.bind(0, () => resolve())
  })
  const buf = Buffer.alloc(size)
  o.tag.copy(buf, 0)
  try {
    for (let seq = 0; seq < count; seq++) {
      buf.writeUInt32BE(seq, 16)
      const now = performance.now()
      buf.writeDoubleBE(now, 20)
      sendTimes.set(seq, now)
      s.send(buf, o.port, o.host)
      await new Promise((r) => setTimeout(r, interval))
    }
    await new Promise((r) => setTimeout(r, o.waitMs ?? 800))
  } finally {
    s.close()
  }
  return computeUdpStats(count, rtts)
}
