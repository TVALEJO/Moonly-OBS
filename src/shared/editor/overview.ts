/** Miniaturas y forma de onda del vídeo original para la pista de vídeo de la línea de tiempo (puro). */
import type { Loudness } from './autoedit'
import { speedOf, type VideoItem } from './model'

export interface SourceOverview {
  /** Separación entre miniaturas en el vídeo original (ms). */
  stepMs: number
  frames: number
  frameW: number
  frameH: number
  /** Tira horizontal con todas las miniaturas, en data:image/jpeg. */
  image: string
  /** Volumen del original (dBFS por ventana). */
  wave: Loudness
}

/** Momento del vídeo original que se ve en `offsetMs` dentro del segmento. */
export function sourceAt(item: VideoItem, offsetMs: number): number {
  return item.inMs + Math.max(0, Math.min(item.durationMs, offsetMs)) * speedOf(item)
}

/** Miniaturas que caben en un segmento de `widthPx`: posición (px) e índice en la tira. */
export function itemFrames(item: VideoItem, ov: Pick<SourceOverview, 'stepMs' | 'frames' | 'frameW'>, widthPx: number): { x: number; index: number }[] {
  const out: { x: number; index: number }[] = []
  if (widthPx <= 0) return out
  for (let x = 0; x < widthPx; x += ov.frameW) {
    const center = Math.min(widthPx, x + ov.frameW / 2)
    const src = sourceAt(item, (center / widthPx) * item.durationMs)
    out.push({ x, index: Math.max(0, Math.min(ov.frames - 1, Math.round(src / ov.stepMs))) })
  }
  return out
}

/** Alturas 0..1 de la forma de onda para un segmento, una barra cada `barPx` píxeles. Congelado = silencio. */
export function itemWave(item: VideoItem, wave: Loudness, widthPx: number, barPx = 3, floorDb = -50): number[] {
  const bars: number[] = []
  if (!wave.db.length || widthPx <= 0) return bars
  const n = Math.max(1, Math.floor(widthPx / barPx))
  for (let i = 0; i < n; i++) {
    if (speedOf(item) === 0) {
      bars.push(0)
      continue
    }
    const src = sourceAt(item, ((i + 0.5) / n) * item.durationMs)
    const db = wave.db[Math.min(wave.db.length - 1, Math.floor(src / wave.windowMs))] ?? -120
    bars.push(Math.max(0, Math.min(1, (db - floorDb) / -floorDb)))
  }
  return bars
}
