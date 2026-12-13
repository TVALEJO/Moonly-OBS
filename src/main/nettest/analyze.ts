import type { LinkQuality, NetTestInput, NetTestResult, Transport, Verdict } from '@shared/types'

/**
 * Ancho de banda aproximado de NDI "completo" (códec SpeedHQ, bitrate variable).
 * NDI indica ~100–150 Mbps para 1080p60; usamos estimaciones conservadoras.
 * DistroAV envía NDI completo (no NDI|HX), por eso exige red cableada.
 */
export const NDI_MBPS: Record<LinkQuality, number> = {
  '1080p60': 135,
  '1080p30': 90,
  '720p60': 90,
  '720p30': 50
}

export const SRT_OVERHEAD = 1.25

export function requiredMbps(transport: Transport, q: LinkQuality, srtBitrateKbps: number): number {
  if (transport === 'ndi') return NDI_MBPS[q]
  return Math.round((srtBitrateKbps / 1000) * SRT_OVERHEAD * 10) / 10
}

/** Calidad NDI más alta que cabe en el throughput medido con margen 1.4×. */
export function bestNdiQualityFor(throughputMbps: number): LinkQuality | null {
  const order: LinkQuality[] = ['1080p60', '1080p30', '720p60', '720p30']
  return order.find((q) => throughputMbps >= NDI_MBPS[q] * 1.4) ?? null
}

/** Bitrate SRT recomendado (kbps) para el throughput medido, con techo 40 Mbps. */
export function recommendedSrtKbps(throughputMbps: number): number {
  const kbps = Math.floor((throughputMbps / 2 / SRT_OVERHEAD) * 1000 / 1000) * 1000
  return Math.max(4000, Math.min(40000, kbps))
}

export function analyzeNetTest(input: NetTestInput, now = Date.now()): NetTestResult {
  const req = requiredMbps(input.transport, input.linkQuality, input.srtBitrateKbps)
  const ratio = input.throughputMbps / req
  const recs: string[] = []
  const wifi = input.localLink === 'wifi' || input.peerLink === 'wifi'
  const { lossPct, jitterMs, rttAvgMs } = input.udp

  let verdict: Verdict = ratio >= 1.5 ? 'ok' : ratio >= 1.1 ? 'justo' : 'insuficiente'
  // Pérdida y jitter empeoran el veredicto aunque sobre ancho de banda.
  if (lossPct >= 2 || jitterMs >= 15) verdict = 'insuficiente'
  else if ((lossPct >= 0.5 || jitterMs >= 5 || rttAvgMs >= 20) && verdict === 'ok') verdict = 'justo'

  if (wifi) {
    const who =
      input.localLink === 'wifi' && input.peerLink === 'wifi' ? 'Las dos PCs usan' : input.peerLink === 'wifi' ? 'La PC de juego usa' : 'Esta PC usa'
    recs.push(`${who} Wi-Fi. Usa cable Ethernet: es la mejora más grande para estabilidad y latencia.`)
  }

  if (input.transport === 'ndi') {
    if (verdict !== 'ok') {
      const fit = bestNdiQualityFor(input.throughputMbps)
      if (fit && fit !== input.linkQuality) recs.push(`Baja el envío a ${fit} para que NDI quepa en tu red.`)
      if (!fit || verdict === 'insuficiente')
        recs.push(
          `Cambia el transporte a SRT a unos ${Math.round(recommendedSrtKbps(input.throughputMbps) / 1000)} Mbps: usa mucho menos ancho de banda que NDI.`
        )
    }
  } else if (ratio < 1.5) {
    recs.push(`Baja el bitrate SRT a ${Math.round(recommendedSrtKbps(input.throughputMbps) / 1000)} Mbps.`)
  }

  if (lossPct >= 0.5) recs.push(`Se pierde el ${lossPct}% de los paquetes. Revisa el cable/router o acércate al punto de acceso.`)
  if (jitterMs >= 5) recs.push(`La latencia varía mucho (jitter ${jitterMs} ms). Evita descargas en la red mientras juegas.`)
  if (input.transport === 'srt' && (lossPct >= 0.5 || jitterMs >= 5))
    recs.push('Sube la latencia de SRT a 200–300 ms para que pueda recuperar paquetes perdidos.')
  if ((input.peerSkippedFramesPct ?? 0) >= 1)
    recs.push('La PC de juego está saltando frames: baja la calidad del envío o limita los FPS del juego.')
  if ((input.localSkippedFramesPct ?? 0) >= 1) recs.push('Esta PC está saltando frames en OBS: cierra programas pesados o baja la resolución.')
  if (recs.length === 0) recs.push('Todo en orden. Tu red aguanta este envío con margen.')

  const headline =
    verdict === 'ok'
      ? `Tu red va bien: ${fmt(input.throughputMbps)} Mbps disponibles para ${fmt(req)} Mbps necesarios.`
      : verdict === 'justo'
        ? `Tu red va justa: ${fmt(input.throughputMbps)} Mbps para ${fmt(req)} Mbps necesarios. Puede haber cortes.`
        : wifi
          ? `El Wi-Fi no alcanza: ${fmt(input.throughputMbps)} Mbps y se necesitan ${fmt(req)} Mbps estables.`
          : `La red no alcanza: ${fmt(input.throughputMbps)} Mbps y se necesitan ${fmt(req)} Mbps estables.`

  return { ...input, requiredMbps: req, verdict, headline, recommendations: recs, finishedAt: now }
}

function fmt(n: number): string {
  return n >= 100 ? String(Math.round(n)) : String(Math.round(n * 10) / 10)
}
