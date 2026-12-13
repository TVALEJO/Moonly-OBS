import { afterEach, describe, expect, it } from 'vitest'
import type { PeerStatus, TransportRequest } from '../src/shared/types'
import { nullLogger } from '../src/main/logger'
import { PeerClient } from '../src/main/peer/client'
import {
  clientProof,
  deriveSessionKey,
  generatePairingCode,
  normalizeCode,
  ReplayGuard,
  serverProof,
  signRequest,
  verifyRequest
} from '../src/main/peer/crypto'
import { broadcastAddress, isPrivateIpv4, localBroadcasts, parseBeacon } from '../src/main/peer/discovery'
import { PeerServer, validateTransportRequest, type PeerHandlers } from '../src/main/peer/server'

describe('criptografía de emparejamiento', () => {
  it('códigos legibles sin caracteres ambiguos', () => {
    for (let i = 0; i < 50; i++) expect(generatePairingCode()).toMatch(/^[2-9A-HJKMNP-Z]{8}$/)
    expect(normalizeCode('ab cd-ef12')).toBe('ABCDEF12')
  })
  it('las pruebas dependen del código y del sentido', () => {
    const nC = 'a'.repeat(32)
    const nS = 'b'.repeat(32)
    expect(serverProof('ABCD2345', nC, nS)).not.toBe(clientProof('ABCD2345', nC, nS))
    expect(clientProof('abcd 2345', nC, nS)).toBe(clientProof('ABCD2345', nC, nS))
    expect(deriveSessionKey('ABCD2345', nC, nS)).toHaveLength(64)
    expect(deriveSessionKey('ABCD2345', nC, nS)).not.toBe(deriveSessionKey('ABCD2346', nC, nS))
  })
  it('firma y verifica; rechaza manipulación, reloj desfasado y repetición', () => {
    const key = 'c'.repeat(64)
    const g = new ReplayGuard()
    const h = signRequest(key, 'POST', '/transport', '{"a":1}')
    expect(verifyRequest(key, h, 'POST', '/transport', '{"a":1}', g)).toBe(true)
    expect(verifyRequest(key, h, 'POST', '/transport', '{"a":1}', g)).toBe(false) // replay
    const h2 = signRequest(key, 'POST', '/transport', '{"a":1}')
    expect(verifyRequest(key, h2, 'POST', '/transport', '{"a":2}', new ReplayGuard())).toBe(false)
    expect(verifyRequest('d'.repeat(64), h2, 'POST', '/transport', '{"a":1}', new ReplayGuard())).toBe(false)
    const old = signRequest(key, 'GET', '/status', '', Date.now() - 10 * 60 * 1000)
    expect(verifyRequest(key, old, 'GET', '/status', '', new ReplayGuard())).toBe(false)
    expect(verifyRequest(key, undefined, 'GET', '/status', '', new ReplayGuard())).toBe(false)
  })
})

describe('descubrimiento', () => {
  it('calcula broadcast y filtra IPs privadas', () => {
    expect(broadcastAddress('192.168.1.34', '255.255.255.0')).toBe('192.168.1.255')
    expect(broadcastAddress('10.0.5.3', '255.255.0.0')).toBe('10.0.255.255')
    expect(isPrivateIpv4('192.168.0.2')).toBe(true)
    expect(isPrivateIpv4('8.8.8.8')).toBe(false)
    const b = localBroadcasts({
      en0: [{ address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', internal: false, mac: '', cidr: null }],
      lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true, mac: '', cidr: null }],
      utun: [{ address: '100.64.1.1', netmask: '255.255.255.255', family: 'IPv4', internal: false, mac: '', cidr: null }]
    })
    expect(b).toEqual(['192.168.1.255'])
  })
  it('valida anuncios', () => {
    const ok = { app: 'obs-companion', v: 1, id: 'x', name: 'PC', role: 'game', port: 47812, version: '0.1.0' }
    expect(parseBeacon(Buffer.from(JSON.stringify(ok)))?.name).toBe('PC')
    expect(parseBeacon(Buffer.from(JSON.stringify({ ...ok, role: 'admin' })))).toBeNull()
    expect(parseBeacon(Buffer.from(JSON.stringify({ ...ok, port: 80 })))).toBeNull()
    expect(parseBeacon(Buffer.from('no json'))).toBeNull()
  })
})

describe('validación de transporte', () => {
  it('acepta NDI y SRT válidos; rechaza el resto', () => {
    expect(validateTransportRequest({ transport: 'ndi', linkQuality: '1080p60' }).transport).toBe('ndi')
    expect(() => validateTransportRequest({ transport: 'rtsp', linkQuality: '1080p60' })).toThrow()
    expect(() =>
      validateTransportRequest({ transport: 'srt', linkQuality: '720p60', srt: { host: 'evil.com/x', port: 9000, latencyMs: 120, bitrateKbps: 20000 } })
    ).toThrow()
    expect(() =>
      validateTransportRequest({ transport: 'srt', linkQuality: '720p60', srt: { host: '192.168.1.2', port: 9000, latencyMs: 120, bitrateKbps: 999999 } })
    ).toThrow()
  })
})

describe('servidor ↔ cliente de pares', () => {
  let server: PeerServer | null = null
  afterEach(async () => {
    await server?.close()
    server = null
  })

  function setup(code: string | null) {
    const st = {
      code,
      key: null as string | null,
      closed: [] as string[],
      applied: [] as { req: TransportRequest; from: string }[],
      paired: null as null | { id: string; name: string; host: string }
    }
    const status: PeerStatus = {
      id: 'g',
      name: 'PC-JUEGO',
      role: 'game',
      linkType: 'ethernet',
      obs: { connected: true, fps: 60, cpuUsage: 2, renderSkippedFrames: 0, renderTotalFrames: 10, outputSkippedFrames: 0, outputTotalFrames: 10, streaming: false },
      transport: null,
      encoder: 'nvenc'
    }
    const h: PeerHandlers = {
      identity: () => ({ id: 'g', name: 'PC-JUEGO', role: 'game', version: '0.1.0' }),
      pairingCode: () => st.code,
      closePairing: (r) => {
        st.closed.push(r)
        st.code = null
      },
      onPaired: (p, k) => {
        st.paired = p
        st.key = k
      },
      sessionKey: () => st.key,
      status: async () => status,
      applyTransport: async (req, from) => {
        st.applied.push({ req, from })
      },
      openUdpTest: () => ({ testId: 't', port: 1 })
    }
    server = new PeerServer(h, nullLogger)
    return st
  }

  it('empareja con el código correcto y luego permite peticiones firmadas', async () => {
    const st = setup('ABCD2345')
    const port = await server!.listen(0, '127.0.0.1')
    const client = new PeerClient('127.0.0.1', port)
    expect((await client.info()).role).toBe('game')
    const res = await client.pair('abcd 2345', { id: 'm', name: 'Mac' })
    expect(res.key).toBe(st.key)
    expect(st.paired?.name).toBe('Mac')
    expect(st.closed).toEqual(['paired'])
    expect((await client.status()).name).toBe('PC-JUEGO')
    await client.applyTransport({ transport: 'ndi', linkQuality: '720p60' })
    expect(st.applied[0]?.req.linkQuality).toBe('720p60')
    expect(st.applied[0]?.from).toBe('127.0.0.1')
  })

  it('rechaza código incorrecto y cierra tras 5 intentos', async () => {
    const st = setup('ABCD2345')
    const port = await server!.listen(0, '127.0.0.1')
    const client = new PeerClient('127.0.0.1', port)
    for (let i = 0; i < 5; i++) await expect(client.pair('ZZZZ9999', { id: 'm', name: 'Mac' })).rejects.toMatchObject({ code: 'PEER_BAD_CODE' })
    expect(st.closed).toEqual(['too-many-attempts'])
    await expect(client.pair('ABCD2345', { id: 'm', name: 'Mac' })).rejects.toMatchObject({ code: 'PEER_PAIRING_CLOSED' })
  })

  it('sin emparejar o con clave errónea no da acceso', async () => {
    const st = setup(null)
    const port = await server!.listen(0, '127.0.0.1')
    await expect(new PeerClient('127.0.0.1', port, 'e'.repeat(64)).status()).rejects.toMatchObject({ code: 'PEER_NOT_PAIRED' })
    st.key = 'f'.repeat(64)
    await expect(new PeerClient('127.0.0.1', port, 'e'.repeat(64)).status()).rejects.toMatchObject({ code: 'PEER_AUTH_FAILED' })
    expect((await new PeerClient('127.0.0.1', port, 'f'.repeat(64)).status()).id).toBe('g')
  })

  it('mide throughput por la ruta autenticada', async () => {
    const st = setup(null)
    st.key = 'a'.repeat(64)
    const port = await server!.listen(0, '127.0.0.1')
    const mbps = await new PeerClient('127.0.0.1', port, st.key).downloadThroughput(600)
    expect(mbps).toBeGreaterThan(50) // loopback
  })

  it('error claro si la otra PC no responde', async () => {
    await expect(new PeerClient('127.0.0.1', 1, null, 1000).info()).rejects.toMatchObject({ code: 'PEER_UNREACHABLE' })
  })
})
