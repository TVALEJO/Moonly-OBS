/**
 * Efectos de la pista "Efectos": zoom de impacto, flash y vibración.
 *
 * Cada efecto tiene una envolvente lineal a tramos (sube, se mantiene, baja). La vista previa usa
 * `effectFrame` (JS) y el render usa `effectExprs` (expresiones de ffmpeg). Las dos salen de las
 * mismas constantes y fórmulas; los tests evalúan las expresiones y comprueban que coinciden.
 *
 * Render (comprobado con ffmpeg 9): `zoompan=z=…:x=…:y=…:d=1` con la variable `in_time` para el zoom
 * y la vibración, y una capa blanca `color=c=white@I` + `fade=t=out:alpha=1` + `overlay=enable=…`
 * para el flash. (Probado y descartado: `scale=eval=frame` + `crop`, porque crop no se entera del
 * cambio de tamaño y deja el recorte en la esquina.)
 */
import { CANVAS, clamp } from './model'

export type EffectKind = 'zoom' | 'flash' | 'shake' | 'glitch' | 'vignette' | 'blur'
export const EFFECT_KINDS: EffectKind[] = ['zoom', 'flash', 'shake', 'glitch', 'vignette', 'blur']
export const EFFECT_LABELS: Record<EffectKind, string> = { zoom: 'Zoom de impacto', flash: 'Flash', shake: 'Vibración', glitch: 'Glitch', vignette: 'Viñeta', blur: 'Desenfoque' }
export const EFFECT_DEFAULT_MS: Record<EffectKind, number> = { zoom: 900, flash: 350, shake: 600, glitch: 500, vignette: 2000, blur: 1200 }

export interface EffectItem {
  id: string
  startMs: number
  durationMs: number
  kind: EffectKind
  /** 0..1 */
  intensity: number
}

/** Zoom máximo extra con intensidad 1 (35 %). */
export const ZOOM_MAX = 0.35
/** Desplazamiento máximo de la vibración con intensidad 1, en píxeles del lienzo. */
export const SHAKE_MAX_PX = 40
export const SHAKE_HZ_X = 17
export const SHAKE_HZ_Y = 13

/** Subida y bajada (s) de la envolvente: nunca más de un tercio del efecto. */
function ramps(e: EffectItem): { rise: number; fall: number } {
  const d = e.durationMs / 1000
  if (e.kind === 'zoom') return { rise: Math.min(0.15, d / 3), fall: Math.min(0.3, d / 3) }
  return { rise: Math.min(0.05, d / 3), fall: Math.min(0.2, d / 3) }
}

const r6 = (v: number) => Number(v.toFixed(6))

/** Envolvente 0..1 en el instante t (s). */
export function envelope(e: EffectItem, t: number): number {
  const s = e.startMs / 1000
  const en = (e.startMs + e.durationMs) / 1000
  const { rise, fall } = ramps(e)
  return clamp(Math.min((t - s) / rise, (en - t) / fall), 0, 1)
}

function envelopeExpr(e: EffectItem, t: string): string {
  const s = r6(e.startMs / 1000)
  const en = r6((e.startMs + e.durationMs) / 1000)
  const { rise, fall } = ramps(e)
  return `max(0,min(1,min((${t}-${s})/${r6(rise)},(${en}-${t})/${r6(fall)})))`
}

export interface EffectFrame {
  /** Escala total (≥ 1). */
  zoom: number
  /** Desplazamiento (px del lienzo) del recorte: el contenido se mueve en sentido contrario. */
  dx: number
  dy: number
  /** Opacidad del blanco 0..1. */
  flash: number
}

/** Estado de los efectos en el instante tMs (vista previa). */
export function effectFrame(effects: EffectItem[], tMs: number): EffectFrame {
  const t = tMs / 1000
  let zoom = 1
  let dx = 0
  let dy = 0
  let flash = 0
  for (const e of effects) {
    const s = e.startMs / 1000
    if (e.kind === 'zoom') zoom += ZOOM_MAX * e.intensity * envelope(e, t)
    else if (e.kind === 'shake') {
      const env = envelope(e, t)
      const a = SHAKE_MAX_PX * e.intensity * env
      zoom += (2 * SHAKE_MAX_PX * e.intensity * env) / CANVAS.width
      dx += a * Math.sin(2 * Math.PI * SHAKE_HZ_X * (t - s))
      dy += a * Math.sin(2 * Math.PI * SHAKE_HZ_Y * (t - s) + 1)
    } else if (e.kind === 'flash' && t >= s && tMs < e.startMs + e.durationMs) {
      flash = Math.max(flash, e.intensity * clamp(1 - (t - s) / (e.durationMs / 1000), 0, 1))
    }
  }
  return { zoom, dx, dy, flash }
}

/**
 * Origen del recorte dentro del lienzo ampliado (px del lienzo ampliado), siempre dentro de
 * [0, ancho·zoom − ancho]: nunca se ven bordes. La vista previa dibuja con `translate(-x, -y)` +
 * `scale(zoom)`; zoompan recibe x/zoom (px del lienzo original).
 */
export function cropOrigin(f: EffectFrame): { x: number; y: number } {
  const mx = CANVAS.width * f.zoom - CANVAS.width
  const my = CANVAS.height * f.zoom - CANVAS.height
  return { x: clamp(mx / 2 + f.dx, 0, mx), y: clamp(my / 2 + f.dy, 0, my) }
}

/** Expresiones de ffmpeg (variable `t` en segundos) del zoom y del desplazamiento, o null si no hay. */
export function effectExprs(effects: EffectItem[], t = 't'): { zoom: string; dx: string; dy: string } | null {
  const z: string[] = []
  const x: string[] = []
  const y: string[] = []
  for (const e of effects) {
    const env = envelopeExpr(e, t)
    const s = r6(e.startMs / 1000)
    if (e.kind === 'zoom') z.push(`${r6(ZOOM_MAX * e.intensity)}*${env}`)
    else if (e.kind === 'shake') {
      const a = r6(SHAKE_MAX_PX * e.intensity)
      z.push(`${r6((2 * SHAKE_MAX_PX * e.intensity) / CANVAS.width)}*${env}`)
      x.push(`${a}*${env}*sin(2*PI*${SHAKE_HZ_X}*(${t}-${s}))`)
      y.push(`${a}*${env}*sin(2*PI*${SHAKE_HZ_Y}*(${t}-${s})+1)`)
    }
  }
  if (!z.length) return null
  return { zoom: `1+${z.join('+')}`, dx: x.length ? x.join('+') : '0', dy: y.length ? y.join('+') : '0' }
}

export function validateEffect(it: Record<string, unknown>): Pick<EffectItem, 'kind' | 'intensity'> {
  const kind = EFFECT_KINDS.includes(it.kind as EffectKind) ? (it.kind as EffectKind) : 'zoom'
  const i = typeof it.intensity === 'number' && Number.isFinite(it.intensity) ? clamp(it.intensity, 0.05, 1) : 0.6
  return { kind, intensity: i }
}

// ------------------------------------------------------------------ fase 6: glitch, viñeta y desenfoque

/**
 * Efectos "de filtro": se aplican con intensidad fija mientras dura el efecto (opción `enable` de
 * ffmpeg, que estos filtros admiten: ver `ffmpeg -filters`, columna T).
 *  - glitch: `rgbashift` (rojo a la izquierda, azul a la derecha) + `noise` temporal;
 *  - viñeta: `vignette` (factor cos⁴(ángulo·d/dmax), d = distancia al centro);
 *  - desenfoque: `gblur` (sigma en px del lienzo; el canvas usa blur(sigma px), también gaussiano).
 */
export const GLITCH_MAX_PX = 24
export const BLUR_MAX_SIGMA = 24
export const VIGNETTE_MAX_ANGLE = Math.PI / 2

export const glitchPx = (e: EffectItem) => Math.max(2, Math.round(GLITCH_MAX_PX * e.intensity))
export const blurSigma = (e: EffectItem) => r6(2 + (BLUR_MAX_SIGMA - 2) * e.intensity)
export const vignetteAngle = (e: EffectItem) => r6(0.2 + (VIGNETTE_MAX_ANGLE - 0.2) * e.intensity)

/** Factor de la viñeta (multiplica el color) a una distancia normalizada dn = d/dmax. */
export function vignetteFactor(angle: number, dn: number): number {
  if (dn > 1) return 0
  const c = Math.cos(angle * dn)
  return c * c * c * c
}

export interface FilterFx {
  glitchPx: number
  blurSigma: number
  vignetteAngle: number
}

/** Filtros activos en tMs (vista previa). Si se solapan dos del mismo tipo, manda el más intenso. */
export function filterFrame(effects: EffectItem[], tMs: number): FilterFx {
  const f: FilterFx = { glitchPx: 0, blurSigma: 0, vignetteAngle: 0 }
  for (const e of effects) {
    if (tMs < e.startMs || tMs > e.startMs + e.durationMs) continue
    if (e.kind === 'glitch') f.glitchPx = Math.max(f.glitchPx, glitchPx(e))
    else if (e.kind === 'blur') f.blurSigma = Math.max(f.blurSigma, blurSigma(e))
    else if (e.kind === 'vignette') f.vignetteAngle = Math.max(f.vignetteAngle, vignetteAngle(e))
  }
  return f
}

/** Cadena de filtros de ffmpeg para glitch/viñeta/desenfoque (o '' si no hay). */
export function filterChain(effects: EffectItem[]): string {
  const out: string[] = []
  for (const e of effects) {
    const en = `enable='between(t,${r6(e.startMs / 1000)},${r6((e.startMs + e.durationMs) / 1000)})'`
    if (e.kind === 'glitch') {
      const px = glitchPx(e)
      out.push(`rgbashift=rh=-${px}:bh=${px}:edge=smear:${en}`, `noise=alls=${Math.round(10 + 30 * e.intensity)}:allf=t:${en}`)
    } else if (e.kind === 'blur') out.push(`gblur=sigma=${blurSigma(e)}:${en}`)
    else if (e.kind === 'vignette') out.push(`vignette=angle=${vignetteAngle(e)}:${en}`)
  }
  return out.join(',')
}

