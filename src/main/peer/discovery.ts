import { createSocket, type Socket } from 'node:dgram'
import { EventEmitter } from 'node:events'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import type { DiscoveredPeer, Role } from '@shared/types'
import type { ScopedLogger } from '../logger'

/**
 * Descubrimiento en LAN por broadcast UDP (sin dependencias ni mDNS):
 * cada instancia anuncia {id,nombre,rol,puerto} cada 2 s. El anuncio no
 * contiene secretos; la confianza se establece después con el emparejamiento.
 */
export interface Beacon {
  app: 'obs-companion'
  v: 1
  id: string
  name: string
  role: Role
  port: number
  version: string
}

export function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => ((acc << 8) | (Number(o) & 255)) >>> 0, 0)
}

export function intToIpv4(n: number): string {
  return [24, 16, 8, 0].map((s) => (n >>> s) & 255).join('.')
}

export function broadcastAddress(ip: string, netmask: string): string {
  return intToIpv4((ipv4ToInt(ip) | ~ipv4ToInt(netmask)) >>> 0)
}

/** Direcciones de broadcast de las interfaces IPv4 privadas activas. */
export function localBroadcasts(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const out = new Set<string>()
  for (const list of Object.values(ifaces)) {
    for (const i of list ?? []) {
      if (i.family !== 'IPv4' || i.internal) continue
      if (!isPrivateIpv4(i.address)) continue
      out.add(broadcastAddress(i.address, i.netmask))
    }
  }
  return [...out]
}

export function isPrivateIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip)
  const inRange = (base: string, bits: number) => (n >>> (32 - bits)) === (ipv4ToInt(base) >>> (32 - bits))
  return inRange('10.0.0.0', 8) || inRange('172.16.0.0', 12) || inRange('192.168.0.0', 16) || inRange('169.254.0.0', 16)
}

export function localIpv4s(ifaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string[] {
  const out: string[] = []
  for (const list of Object.values(ifaces))
    for (const i of list ?? []) if (i.family === 'IPv4' && !i.internal && isPrivateIpv4(i.address)) out.push(i.address)
  return out
}

export function parseBeacon(buf: Buffer): Beacon | null {
  if (buf.length > 1024) return null
  try {
    const b = JSON.parse(buf.toString('utf8')) as Partial<Beacon>
    if (b.app !== 'obs-companion' || b.v !== 1) return null
    if (typeof b.id !== 'string' || b.id.length > 64) return null
    if (typeof b.name !== 'string' || b.name.length > 64) return null
    if (b.role !== 'game' && b.role !== 'broadcast') return null
    if (!Number.isInteger(b.port) || b.port! < 1024 || b.port! > 65535) return null
    return { app: 'obs-companion', v: 1, id: b.id, name: b.name, role: b.role, port: b.port!, version: String(b.version ?? '').slice(0, 20) }
  } catch {
    return null
  }
}

export class Discovery extends EventEmitter {
  private socket: Socket | null = null
  private timer: NodeJS.Timeout | null = null
  private peers = new Map<string, DiscoveredPeer>()

  constructor(
    private readonly port: number,
    private readonly self: () => Beacon | null,
    private readonly log: ScopedLogger,
    private readonly intervalMs = 2000
  ) {
    super()
  }

  list(): DiscoveredPeer[] {
    const now = Date.now()
    for (const [id, p] of this.peers) if (now - p.lastSeen > this.intervalMs * 4) this.peers.delete(id)
    return [...this.peers.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  start(): void {
    if (this.socket) return
    const s = createSocket({ type: 'udp4', reuseAddr: true })
    s.on('error', (e) => this.log.warn('Error en descubrimiento UDP', { e: String(e) }))
    s.on('message', (msg, rinfo) => {
      const b = parseBeacon(msg)
      const me = this.self()
      if (!b || (me && b.id === me.id)) return
      const peer: DiscoveredPeer = { id: b.id, name: b.name, role: b.role, host: rinfo.address, port: b.port, version: b.version, lastSeen: Date.now() }
      const isNew = !this.peers.has(b.id)
      this.peers.set(b.id, peer)
      if (isNew) this.emit('change', this.list())
    })
    s.bind(this.port, () => {
      try {
        s.setBroadcast(true)
      } catch (e) {
        this.log.warn('No se pudo activar broadcast', { e: String(e) })
      }
    })
    this.socket = s
    this.timer = setInterval(() => this.announce(), this.intervalMs)
    this.announce()
  }

  announce(): void {
    const me = this.self()
    if (!me || !this.socket) return
    const payload = Buffer.from(JSON.stringify(me))
    for (const addr of localBroadcasts()) {
      this.socket.send(payload, this.port, addr, (err) => {
        if (err) this.log.debug('Fallo enviando anuncio', { addr, e: String(err) })
      })
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.socket?.close()
    this.socket = null
  }
}
