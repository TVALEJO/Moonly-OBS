/**
 * Memes y stickers (imágenes y animaciones de la biblioteca) sobre el vídeo.
 *
 * Cada sticker tiene centro (x, y normalizados), ancho relativo al lienzo, giro, opacidad,
 * fundidos y animaciones de entrada/salida (pop, deslizar, vibrar, rebote).
 * La vista previa usa `stickerFrame` (JS) y el render usa `stickerExprs` (expresiones de ffmpeg
 * con la variable t en segundos de la línea de tiempo). Salen de las mismas constantes y los tests
 * evalúan las expresiones y comparan.
 *
 * Render (comprobado con ffmpeg 9): `scale=w=…:h=…:eval=frame` + `pad=…:eval=frame` deja una caja de
 * tamaño fijo con el sticker escalado por fotograma; luego `rotate=…:c=none`, opacidad con
 * `colorchannelmixer=aa`, fundidos con `fade=…:alpha=1` y `overlay=…:eval=frame` para el movimiento.
 */
import { CANVAS, clamp } from './model'

export type StickerAnim = 'none' | 'pop' | 'deslizar' | 'vibrar' | 'rebote'
export const STICKER_ANIMS: StickerAnim[] = ['none', 'pop', 'deslizar', 'vibrar', 'rebote']
export const ANIM_LABELS: Record<StickerAnim, string> = { none: 'Ninguna', pop: 'Pop', deslizar: 'Deslizar', vibrar: 'Vibrar', rebote: 'Rebote' }

export type LicenseStatus = 'libre' | 'atribucion' | 'desconocida'

/** De qué recurso de la biblioteca viene (para el aviso de derechos y la atribución). */
export interface LibraryRef {
  id: string
  name: string
  licenseStatus: LicenseStatus
  attribution?: string
}

export interface StickerItem {
  id: string
  startMs: number
  durationMs: number
  /** Archivo dentro de la carpeta de recursos del proyecto (PNG o WebM con alfa). */
  asset: string
  media: 'imagen' | 'animacion'
  /** Duración de la animación original (ms); 0 en imágenes. */
  assetDurationMs: number
  /** alto / ancho del recurso. */
  aspect: number
  x: number
  y: number
  /** Ancho relativo al lienzo (0,5 = 540 px). */
  scale: number
  /** Grados. */
  rotation: number
  opacity: number
  animIn: StickerAnim
  animOut: StickerAnim
  fadeInMs: number
  fadeOutMs: number
  /** Velocidad de la animación (0,25..4). */
  speed: number
  lib?: LibraryRef
}

/** Duración de la animación de entrada/salida (s); nunca más de la mitad del sticker. */
export const ANIM_S = 0.35
export const POP_OVER = 1.15
export const SLIDE_PX = 600
export const VIBRATE_PX = 30
export const VIBRATE_HZ = 14
export const BOUNCE_PX = 260

const r6 = (v: number) => Number(v.toFixed(6))
const even = (v: number) => Math.max(2, 2 * Math.round(v / 2))

/** Tamaños en píxeles del lienzo: sticker, caja fija (cabe el pop) y caja girada. */
export function stickerBox(it: Pick<StickerItem, 'scale' | 'aspect'>): { w: number; h: number; box: number; rot: number } {
  const w = even(it.scale * CANVAS.width)
  const h = even(w * it.aspect)
  const box = even(Math.max(w, h) * POP_OVER + 4)
  const rot = even(box * Math.SQRT2 + 4)
  return { w, h, box, rot }
}

function animSpan(it: StickerItem): number {
  return Math.min(ANIM_S, it.durationMs / 2000)
}

/** u de entrada (0→1 durante la entrada) y de salida (1→0 al acabar). */
function us(it: StickerItem, t: number): { ui: number; uo: number } {
  const a = animSpan(it)
  const s = it.startMs / 1000
  const e = (it.startMs + it.durationMs) / 1000
  return { ui: clamp((t - s) / a, 0, 1), uo: clamp((e - t) / a, 0, 1) }
}

const popK = (u: number) => (u < 0.7 ? (POP_OVER * u) / 0.7 : POP_OVER - ((POP_OVER - 1) * (u - 0.7)) / 0.3)

export interface StickerFrame {
  visible: boolean
  /** Centro en px del lienzo. */
  cx: number
  cy: number
  /** Factor de escala de la animación (1 = tamaño normal). */
  k: number
  /** Opacidad final 0..1 (opacidad × fundidos). */
  alpha: number
}

/** Estado del sticker en tMs (vista previa). */
export function stickerFrame(it: StickerItem, tMs: number): StickerFrame {
  const t = tMs / 1000
  const s = it.startMs / 1000
  const e = (it.startMs + it.durationMs) / 1000
  const visible = tMs >= it.startMs && tMs < it.startMs + it.durationMs
  const { ui, uo } = us(it, t)
  let k = 1
  let dx = 0
  let dy = 0
  const apply = (anim: StickerAnim, u: number) => {
    if (anim === 'pop') k *= popK(u)
    else if (anim === 'deslizar') dy += (1 - u) * (1 - u) * SLIDE_PX
    else if (anim === 'vibrar') dx += VIBRATE_PX * (1 - u) * Math.sin(2 * Math.PI * VIBRATE_HZ * (t - s))
    else if (anim === 'rebote') dy -= BOUNCE_PX * (1 - u) * Math.abs(Math.cos(2.5 * Math.PI * u))
  }
  apply(it.animIn, ui)
  apply(it.animOut, uo)
  const fi = it.fadeInMs > 0 ? clamp((t - s) / (it.fadeInMs / 1000), 0, 1) : 1
  const fo = it.fadeOutMs > 0 ? clamp((e - t) / (it.fadeOutMs / 1000), 0, 1) : 1
  return { visible, cx: it.x * CANVAS.width + dx, cy: it.y * CANVAS.height + dy, k, alpha: it.opacity * fi * fo }
}

/** Expresiones de ffmpeg (t en segundos): factor de escala y desplazamiento. */
export function stickerExprs(it: StickerItem, t = 't'): { k: string; dx: string; dy: string } {
  const a = r6(animSpan(it))
  const s = r6(it.startMs / 1000)
  const e = r6((it.startMs + it.durationMs) / 1000)
  const ui = `max(0,min(1,(${t}-${s})/${a}))`
  const uo = `max(0,min(1,(${e}-${t})/${a}))`
  const k: string[] = []
  const dx: string[] = []
  const dy: string[] = []
  const add = (anim: StickerAnim, u: string) => {
    if (anim === 'pop') k.push(`if(lt(${u},0.7),${POP_OVER}*${u}/0.7,${POP_OVER}-${r6(POP_OVER - 1)}*(${u}-0.7)/0.3)`)
    else if (anim === 'deslizar') dy.push(`(1-${u})*(1-${u})*${SLIDE_PX}`)
    else if (anim === 'vibrar') dx.push(`${VIBRATE_PX}*(1-${u})*sin(2*PI*${VIBRATE_HZ}*(${t}-${s}))`)
    else if (anim === 'rebote') dy.push(`-${BOUNCE_PX}*(1-${u})*abs(cos(2.5*PI*${u}))`)
  }
  add(it.animIn, ui)
  add(it.animOut, uo)
  return { k: k.length ? k.join('*') : '1', dx: dx.length ? dx.join('+') : '0', dy: dy.length ? dy.join('+') : '0' }
}

/** Valida un sticker que llega de la interfaz o del disco (los tiempos los valida el modelo). */
export function validateSticker(o: Record<string, unknown>, assetOk: (a: unknown) => string): Omit<StickerItem, 'id' | 'startMs' | 'durationMs'> {
  const num = (v: unknown, lo: number, hi: number, def: number) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v, lo, hi) : def)
  const anim = (v: unknown): StickerAnim => (STICKER_ANIMS.includes(v as StickerAnim) ? (v as StickerAnim) : 'none')
  const media = o.media === 'animacion' ? 'animacion' : o.media === 'imagen' ? 'imagen' : null
  if (!media) throw new Error('sticker no válido')
  const asset = assetOk(o.asset)
  const ext = asset.toLowerCase().slice(asset.lastIndexOf('.'))
  if ((media === 'imagen' && ext !== '.png') || (media === 'animacion' && ext !== '.webm')) throw new Error('sticker no válido')
  return {
    asset,
    media,
    assetDurationMs: Math.round(num(o.assetDurationMs, 0, 600_000, 0)),
    aspect: num(o.aspect, 0.05, 20, 1),
    x: num(o.x, -0.5, 1.5, 0.5),
    y: num(o.y, -0.5, 1.5, 0.5),
    scale: num(o.scale, 0.05, 1.5, 0.4),
    rotation: num(o.rotation, -180, 180, 0),
    opacity: num(o.opacity, 0, 1, 1),
    animIn: anim(o.animIn),
    animOut: anim(o.animOut),
    fadeInMs: Math.round(num(o.fadeInMs, 0, 5000, 0)),
    fadeOutMs: Math.round(num(o.fadeOutMs, 0, 5000, 0)),
    speed: num(o.speed, 0.25, 4, 1),
    ...(o.lib ? { lib: validateLibraryRef(o.lib) } : {})
  }
}

export function validateLibraryRef(v: unknown): LibraryRef | undefined {
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'string' || !/^[a-f0-9]{16}$/.test(o.id)) return undefined
  const ls = o.licenseStatus === 'libre' || o.licenseStatus === 'atribucion' ? o.licenseStatus : 'desconocida'
  return {
    id: o.id,
    name: typeof o.name === 'string' ? o.name.slice(0, 120) : '',
    licenseStatus: ls,
    ...(typeof o.attribution === 'string' && o.attribution ? { attribution: o.attribution.slice(0, 500) } : {})
  }
}
