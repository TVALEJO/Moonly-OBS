import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { NetTestInput } from '../src/shared/types'
import { analyzeNetTest, bestNdiQualityFor, recommendedSrtKbps, requiredMbps } from '../src/main/nettest/analyze'
import { computeUdpStats, runUdpProbe, UdpEchoServer } from '../src/main/nettest/udp'
import { skippedPct } from '../src/main/core'

const base: NetTestInput = {
  throughputMbps: 900,
  udp: { sent: 400, received: 400, lossPct: 0, rttAvgMs: 0.8, rttP95Ms: 1.2, jitterMs: 0.2 },
  localLink: 'ethernet',
  peerLink: 'ethernet',
  transport: 'ndi',
  linkQuality: '1080p60',
  srtBitrateKbps: 25000,
  peerSkippedFramesPct: 0,
  localSkippedFramesPct: 0
}

describe('análisis del test de red', () => {
  it('red cableada gigabit con NDI 1080p60: OK', () => {
    const r = analyzeNetTest(base)
    expect(r.verdict).toBe('ok')
    expect(r.headline).toMatch(/va bien/)
    expect(r.recommendations).toEqual(['Todo en orden. Tu red aguanta este envío con margen.'])
  })

  it('Wi-Fi que no alcanza para NDI: avisa claro y propone Ethernet, bajar calidad y SRT', () => {
    const r = analyzeNetTest({ ...base, throughputMbps: 85, peerLink: 'wifi', udp: { ...base.udp, jitterMs: 6, rttAvgMs: 6 } })
    expect(r.verdict).toBe('insuficiente')
    expect(r.headline).toMatch(/El Wi-Fi no alcanza/)
    expect(r.recommendations.join(' ')).toMatch(/cable Ethernet/)
    expect(r.recommendations.join(' ')).toMatch(/SRT/)
  })

  it('NDI justo propone la calidad que cabe', () => {
    const r = analyzeNetTest({ ...base, throughputMbps: 160 })
    expect(r.verdict).toBe('justo')
    expect(r.recommendations.join(' ')).toMatch(/Baja el envío a 720p60|1080p30/)
  })

  it('pérdida de paquetes marca insuficiente aunque sobre ancho de banda', () => {
    const r = analyzeNetTest({ ...base, transport: 'srt', udp: { ...base.udp, lossPct: 3 } })
    expect(r.verdict).toBe('insuficiente')
    expect(r.recommendations.join(' ')).toMatch(/Sube la latencia de SRT/)
  })

  it('frames saltados en la PC de juego generan recomendación', () => {
    const r = analyzeNetTest({ ...base, peerSkippedFramesPct: 4 })
    expect(r.recommendations.join(' ')).toMatch(/PC de juego está saltando frames/)
  })

  it('tablas de requisitos', () => {
    expect(requiredMbps('srt', '1080p60', 20000)).toBe(25)
    expect(bestNdiQualityFor(1000)).toBe('1080p60')
    expect(bestNdiQualityFor(130)).toBe('1080p30')
    expect(bestNdiQualityFor(30)).toBeNull()
    expect(recommendedSrtKbps(30)).toBe(12000)
    expect(recommendedSrtKbps(5)).toBe(4000)
    expect(recommendedSrtKbps(1000)).toBe(40000)
  })
})

describe('sonda UDP', () => {
  it('estadísticas', () => {
    const s = computeUdpStats(10, [1, 2, 1, 2, 1, 2, 1, 2])
    expect(s.lossPct).toBe(20)
    expect(s.rttAvgMs).toBe(1.5)
    expect(s.jitterMs).toBe(1)
    expect(computeUdpStats(5, []).lossPct).toBe(100)
  })

  it('eco sólo para etiquetas autorizadas', async () => {
    const srv = new UdpEchoServer()
    const port = await srv.listen(0)
    const tag = randomBytes(16)
    try {
      const denied = await runUdpProbe({ host: '127.0.0.1', port, tag, count: 20, intervalMs: 1, waitMs: 200 })
      expect(denied.received).toBe(0)
      srv.allow(tag)
      const ok = await runUdpProbe({ host: '127.0.0.1', port, tag, count: 50, intervalMs: 1, waitMs: 200 })
      expect(ok.received).toBe(50)
      expect(ok.lossPct).toBe(0)
      expect(ok.rttAvgMs).toBeLessThan(50)
    } finally {
      srv.close()
    }
  })
})

describe('frames saltados', () => {
  it('porcentaje entre muestras', () => {
    const a = { renderSkippedFrames: 0, renderTotalFrames: 1000, outputSkippedFrames: 0, outputTotalFrames: 1000 }
    const b = { renderSkippedFrames: 6, renderTotalFrames: 1300, outputSkippedFrames: 3, outputTotalFrames: 1300 }
    expect(skippedPct(a, b)).toBe(3)
    expect(skippedPct(a, a)).toBeNull()
  })
})
