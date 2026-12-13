/** Momentos automáticos: medidor de volumen, picos, escenas y palabras clave. */
import { describe, expect, it } from 'vitest'
import { addKeywordScores, findKeywords, findMoments, LoudnessMeter, movingMedian, parseSceneTimes, WINDOW_MS } from '../src/shared/editor/moments'

/** dB por ventana: nivel base −30 dB con picos donde se indique (en segundos). */
function series(seconds: number, peaks: Record<number, number>): number[] {
  return Array.from({ length: (seconds * 1000) / WINDOW_MS }, (_, i) => {
    const t = (i * WINDOW_MS) / 1000
    for (const [s, db] of Object.entries(peaks)) if (Math.abs(t - Number(s)) < 1) return db
    return -30 + Math.sin(i) * 0.5
  })
}

describe('Momentos: volumen', () => {
  it('mide dBFS de PCM s16 aunque los trozos corten una muestra por la mitad', () => {
    const m = new LoudnessMeter(4)
    const pcm = new Int16Array([16384, -16384, 16384, -16384, 0, 0, 0, 0])
    const bytes = new Uint8Array(pcm.buffer)
    m.push(bytes.subarray(0, 3))
    m.push(bytes.subarray(3))
    m.flush()
    expect(m.db[0]).toBeCloseTo(-6.02, 1)
    expect(m.db[1]).toBe(-120)
  })
  it('mediana móvil', () => {
    expect(movingMedian([1, 9, 2, 8, 3], 3)).toEqual([9, 2, 8, 3, 8])
  })
})

describe('Momentos: detección', () => {
  it('encuentra los picos por encima del nivel habitual y no se solapan', () => {
    const db = series(600, { 100: -8, 300: -15, 305: -12, 500: -20 })
    const ms = findMoments(db, [], 600_000)
    expect(ms.map((m) => Math.round(m.peakMs / 1000))).toEqual([100, 305, 500])
    expect(ms[0]!.reasons[0]).toMatch(/Pico de audio \+2\d dB/)
    expect(ms[0]).toMatchObject({ startMs: 80_250, endMs: 110_250 })
    for (let i = 1; i < ms.length; i++) expect(ms[i]!.startMs).toBeGreaterThanOrEqual(ms[i - 1]!.endMs)
  })
  it('respeta el número máximo y prioriza los más fuertes', () => {
    const db = series(600, { 100: -8, 300: -15, 500: -20 })
    expect(findMoments(db, [], 600_000, { count: 1, preMs: 20_000, postMs: 10_000, minExcessDb: 6 }).map((m) => Math.round(m.peakMs / 1000))).toEqual([100])
  })
  it('un audio plano no da momentos, pero una ráfaga de cortes sí', () => {
    const flat = series(300, {})
    expect(findMoments(flat, [], 300_000)).toEqual([])
    const ms = findMoments(flat, [200_000, 203_000, 206_000, 208_000], 300_000)
    expect(ms.length).toBe(1)
    expect(ms[0]!.reasons).toEqual(['4 cambios de escena'])
  })
  it('lee los tiempos de scdet', () => {
    expect(parseSceneTimes('frame:8 pts:8 pts_time:2\nlavfi.scd.mval=40\nlavfi.scd.score=33\nlavfi.scd.time=2\nlavfi.scd.time=12.5\n')).toEqual([2000, 12500])
  })
})

describe('Momentos: palabras clave', () => {
  it('sin tildes ni mayúsculas y por palabra completa', () => {
    expect(findKeywords('¡Qué LOCURA! Increible, no puede ser', ['qué locura', 'increíble', 'no puede ser', 'gg'])).toEqual(['qué locura', 'increíble', 'no puede ser'])
    expect(findKeywords('higgs', ['gg'])).toEqual([])
  })
  it('suman puntos y explican el motivo', () => {
    const [m] = findMoments(series(300, { 100: -10 }), [], 300_000)
    const [k] = addKeywordScores([m!], { [m!.id]: 'gg madre mía' }, ['gg', 'madre mía'])
    expect(k!.score).toBe(m!.score + 30)
    expect(k!.reasons.at(-1)).toBe('Palabra clave: "gg", "madre mía"')
  })
})
