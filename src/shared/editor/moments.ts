/**
 * Momentos automáticos en una grabación larga. Todo puro y local:
 *  - picos de audio: volumen (dBFS) por ventana de 0,5 s comparado con el nivel habitual del
 *    minuto alrededor (mediana móvil): gritos, risas, explosiones;
 *  - cambios de escena: tiempos de `scdet` (ffmpeg);
 *  - palabras clave: opcional, de la transcripción de los candidatos.
 * El chat no se usa: Kick no ofrece historial de chat en su API pública.
 */

export const WINDOW_MS = 500

export interface MomentOptions {
  /** Cuántos momentos devolver como mucho. */
  count: number
  /** Segundos antes y después del pico. */
  preMs: number
  postMs: number
  /** dB por encima del nivel habitual para considerar un pico. */
  minExcessDb: number
}

export const DEFAULT_MOMENT_OPTIONS: MomentOptions = { count: 10, preMs: 20_000, postMs: 10_000, minExcessDb: 6 }

export const DEFAULT_KEYWORDS = ['no puede ser', 'increíble', 'qué locura', 'madre mía', 'vamos', 'gg', 'clip', 'jajaja', 'dios mío', 'brutal', 'épico', 'ostras', 'hostia', 'wow']

export interface Moment {
  id: string
  startMs: number
  endMs: number
  peakMs: number
  score: number
  reasons: string[]
  /** Datos para mostrar y para que el usuario entienda la puntuación. */
  excessDb: number
  scenes: number
  keywords: string[]
}

/** dBFS por ventana a partir de muestras PCM s16 mono (se puede ir llamando por trozos). */
export class LoudnessMeter {
  private sum = 0
  private n = 0
  private odd: number | null = null
  readonly db: number[] = []
  constructor(private readonly samplesPerWindow: number) {}

  push(chunk: Uint8Array): void {
    let i = 0
    if (this.odd !== null && chunk.length) {
      this.add(((chunk[0]! << 8) | this.odd) << 16 >> 16)
      this.odd = null
      i = 1
    }
    for (; i + 1 < chunk.length; i += 2) this.add(((chunk[i + 1]! << 8) | chunk[i]!) << 16 >> 16)
    if (i < chunk.length) this.odd = chunk[i]!
  }
  private add(s: number): void {
    this.sum += s * s
    if (++this.n === this.samplesPerWindow) this.flush()
  }
  flush(): void {
    if (!this.n) return
    const rms = Math.sqrt(this.sum / this.n) / 32768
    this.db.push(rms > 1e-6 ? 20 * Math.log10(rms) : -120)
    this.sum = 0
    this.n = 0
  }
}

/** Mediana móvil (ventana impar de `w` puntos) — el "nivel habitual" alrededor de cada punto. */
export function movingMedian(x: number[], w: number): number[] {
  const h = Math.floor(w / 2)
  const out: number[] = []
  for (let i = 0; i < x.length; i++) {
    const a = x.slice(Math.max(0, i - h), Math.min(x.length, i + h + 1)).sort((p, q) => p - q)
    out.push(a[Math.floor(a.length / 2)]!)
  }
  return out
}

/** Media móvil corta para no reaccionar a un solo golpe de 0,5 s. */
function smooth(x: number[], w: number): number[] {
  const h = Math.floor(w / 2)
  return x.map((_, i) => {
    let s = 0
    let n = 0
    for (let j = Math.max(0, i - h); j <= Math.min(x.length - 1, i + h); j++) ((s += x[j]!), n++)
    return s / n
  })
}

/** Tiempos (ms) de cambio de escena a partir de la salida de `metadata=print` tras `scdet`. */
export function parseSceneTimes(text: string): number[] {
  const out: number[] = []
  for (const m of text.matchAll(/lavfi\.scd\.time=([\d.]+)/g)) out.push(Math.round(Number(m[1]) * 1000))
  return out
}

export function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9ñ ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Palabras clave (frases completas) presentes en un texto, sin tildes ni mayúsculas. */
export function findKeywords(text: string, keywords: string[]): string[] {
  const t = ` ${normalizeText(text)} `
  return keywords.filter((k) => {
    const n = normalizeText(k)
    return n && t.includes(` ${n} `)
  })
}

/**
 * Candidatos: picos de volumen (sobre el nivel habitual) y ráfagas de cambios de escena.
 * Devuelve los mejores `count`, sin solaparse, ordenados por tiempo.
 */
export function findMoments(loudDb: number[], sceneMs: number[], durationMs: number, o: MomentOptions = DEFAULT_MOMENT_OPTIONS, newId: (i: number) => string = (i) => `m${i}`): Moment[] {
  const base = movingMedian(loudDb, 121) // ≈ 1 min
  const sm = smooth(loudDb, 3)
  const excess = sm.map((v, i) => (v < -70 ? 0 : v - base[i]!))
  const cands: { peakMs: number; excessDb: number }[] = []
  for (let i = 1; i < excess.length - 1; i++) {
    const e = excess[i]!
    if (e >= o.minExcessDb && e >= excess[i - 1]! && e >= excess[i + 1]!) cands.push({ peakMs: i * WINDOW_MS + WINDOW_MS / 2, excessDb: e })
  }
  // Ráfagas de escena (≥3 cortes en 10 s) también cuentan aunque el audio no destaque.
  for (let i = 0; i + 2 < sceneMs.length; i++) {
    if (sceneMs[i + 2]! - sceneMs[i]! <= 10_000) cands.push({ peakMs: sceneMs[i + 1]!, excessDb: 0 })
  }
  const scored = cands.map((c) => {
    const startMs = Math.max(0, c.peakMs - o.preMs)
    const endMs = Math.min(durationMs, c.peakMs + o.postMs)
    const scenes = sceneMs.filter((t) => t >= startMs && t < endMs).length
    const score = Math.max(0, c.excessDb) * 10 + Math.min(scenes, 6) * 4
    return { ...c, startMs, endMs, scenes, score }
  })
  scored.sort((a, b) => b.score - a.score)
  const picked: typeof scored = []
  for (const c0 of scored) {
    if (picked.length >= o.count) break
    // Si pisa a uno ya elegido, se acorta por ese lado (el pico tiene que quedar dentro).
    const c = { ...c0 }
    for (const p of picked) {
      if (!(c.startMs < p.endMs && p.startMs < c.endMs)) continue
      if (p.peakMs <= c.peakMs) c.startMs = Math.max(c.startMs, p.endMs)
      else c.endMs = Math.min(c.endMs, p.startMs)
    }
    if (c.endMs - c.startMs < 5000 || c.peakMs < c.startMs || c.peakMs >= c.endMs) continue
    if (picked.some((p) => c.startMs < p.endMs && p.startMs < c.endMs)) continue
    c.scenes = sceneMs.filter((t) => t >= c.startMs && t < c.endMs).length
    picked.push(c)
  }
  return picked
    .sort((a, b) => a.peakMs - b.peakMs)
    .map((c, i) => ({
      id: newId(i),
      startMs: Math.round(c.startMs),
      endMs: Math.round(c.endMs),
      peakMs: Math.round(c.peakMs),
      score: Math.round(c.score),
      excessDb: Math.round(c.excessDb * 10) / 10,
      scenes: c.scenes,
      keywords: [],
      reasons: [c.excessDb > 0 ? `Pico de audio +${Math.round(c.excessDb)} dB` : '', c.scenes ? `${c.scenes} cambio${c.scenes === 1 ? '' : 's'} de escena` : ''].filter(Boolean)
    }))
}

/** Suma las palabras clave encontradas en la transcripción de cada momento y reordena. */
export function addKeywordScores(ms: Moment[], texts: Record<string, string>, keywords: string[]): Moment[] {
  return ms.map((m) => {
    const k = findKeywords(texts[m.id] ?? '', keywords)
    if (!k.length) return m
    return { ...m, keywords: k, score: m.score + 15 * k.length, reasons: [...m.reasons, `Palabra clave: ${k.map((x) => `"${x}"`).join(', ')}`] }
  })
}
