/**
 * Geometría compartida entre la vista previa (canvas) y el render (ffmpeg).
 * Ambas usan EXACTAMENTE estos números enteros, así lo que ves es lo que se exporta.
 */
import { CANVAS, type EditorProject, type Layer, type Rect, type Regions } from './model'

export interface PxRect {
  x: number
  y: number
  w: number
  h: number
}

export interface Placement {
  layerId: string
  source: Layer['source']
  shape: Layer['shape']
  /** Recorte en píxeles del vídeo ORIGINAL. */
  crop: PxRect
  /** Destino en píxeles del lienzo 1080×1920. */
  out: PxRect
}

export interface TextDraw {
  id: string
  text: string
  /** Centro en píxeles del lienzo. */
  cx: number
  cy: number
  fontPx: number
  color: string
  outlinePx: number
  startMs: number
  endMs: number
}

/** Redondea a par (yuv420 necesita dimensiones y desplazamientos pares). */
export const even = (v: number, min = 2): number => Math.max(min, Math.round(v / 2) * 2)
const evenPos = (v: number): number => Math.round(v / 2) * 2

export function canvasRect(r: Rect): PxRect {
  return { x: evenPos(r.x * CANVAS.width), y: evenPos(r.y * CANVAS.height), w: even(r.w * CANVAS.width), h: even(r.h * CANVAS.height) }
}

/** Recorte centrado dentro de `region` con la relación de aspecto del destino (como "cover"). */
export function coverCrop(region: Rect, srcW: number, srcH: number, targetAspect: number): PxRect {
  const rx = region.x * srcW
  const ry = region.y * srcH
  const rw = region.w * srcW
  const rh = region.h * srcH
  let cw = rw
  let ch = rh
  if (rw / rh > targetAspect) cw = rh * targetAspect
  else ch = rw / targetAspect
  const w = Math.min(even(cw), srcW - (srcW % 2))
  const h = Math.min(even(ch), srcH - (srcH % 2))
  const x = Math.min(Math.max(0, evenPos(rx + (rw - cw) / 2)), srcW - w)
  const y = Math.min(Math.max(0, evenPos(ry + (rh - ch) / 2)), srcH - h)
  return { x: Math.max(0, x - (x % 2)), y: Math.max(0, y - (y % 2)), w, h }
}

export function layerPlacement(layer: Layer, regions: Regions, srcW: number, srcH: number): Placement | null {
  if (!layer.visible) return null
  const region = regions[layer.source]
  if (!region) return null
  const out = canvasRect(layer.rect)
  return { layerId: layer.id, source: layer.source, shape: layer.shape, crop: coverCrop(region, srcW, srcH, out.w / out.h), out }
}

export function backgroundPlacement(p: Pick<EditorProject, 'regions' | 'source'>): Placement {
  const out = { x: 0, y: 0, w: CANVAS.width, h: CANVAS.height }
  return { layerId: 'bg', source: 'gameplay', shape: 'rect', crop: coverCrop(p.regions.gameplay, p.source.width, p.source.height, out.w / out.h), out }
}

/** Parámetros del desenfoque: el render reduce a 1/4, aplica boxblur y vuelve a escalar. */
export const BLUR_DOWNSCALE = 4
export function blurParams(strength: number): { boxRadius: number; previewPx: number } {
  const boxRadius = Math.round(2 + Math.max(0, Math.min(1, strength)) * 18)
  // boxblur con 2 pasadas de radio r ≈ gaussiana de varianza 2·r(r+1)/3 (en el lienzo reducido a 1/4).
  // previewPx es esa sigma en píxeles del lienzo COMPLETO de 1080×1920.
  const sigmaSmall = Math.sqrt((2 * boxRadius * (boxRadius + 1)) / 3)
  return { boxRadius, previewPx: Math.round(sigmaSmall * BLUR_DOWNSCALE) }
}

export function textDraws(p: Pick<EditorProject, 'tracks'>): TextDraw[] {
  return p.tracks.elements
    .filter((t) => t.text.trim())
    .map((t) => {
      const fontPx = Math.round(t.size * CANVAS.height)
      return {
        id: t.id,
        text: t.text,
        cx: Math.round(t.x * CANVAS.width),
        cy: Math.round(t.y * CANVAS.height),
        fontPx,
        color: t.color,
        outlinePx: t.outline ? Math.max(1, Math.round(fontPx * 0.08)) : 0,
        startMs: t.startMs,
        endMs: t.startMs + t.durationMs
      }
    })
}

export interface Composition {
  background: { kind: 'blur' | 'color'; color: string; blur: { boxRadius: number; previewPx: number }; placement: Placement }
  layers: Placement[]
  texts: TextDraw[]
}

/** Todo lo que hay que dibujar: lo usan la vista previa y buildRenderPlan. */
export function composition(p: EditorProject): Composition {
  return {
    background: { kind: p.background.kind, color: p.background.color, blur: blurParams(p.background.blur), placement: backgroundPlacement(p) },
    layers: p.layers.map((l) => layerPlacement(l, p.regions, p.source.width, p.source.height)).filter((x): x is Placement => !!x),
    texts: textDraws(p)
  }
}
