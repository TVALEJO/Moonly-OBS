/** Plantillas de composición 9:16 y operaciones puras de edición. */
import type { CaptionItem } from './captions'
import { EFFECT_DEFAULT_MS, type EffectItem, type EffectKind } from './effects'
import { verticalRegion, type FaceSuggestion } from './reframe'
import {
  CANVAS,
  clamp,
  newId,
  packVideo,
  timelineDuration,
  type AudioItem,
  type EditorProject,
  type Layer,
  type LayoutTemplate,
  type Rect,
  type TextItem,
  type TrackKind
} from './model'

/** Zona de cámara por defecto: esquina inferior derecha (lo típico en una captura de juego). */
export const DEFAULT_CAMERA: Rect = { x: 0.72, y: 0.66, w: 0.26, h: 0.32 }

const layer = (source: Layer['source'], rect: Rect, shape: Layer['shape'] = 'rect'): Layer => ({ id: `${source}-${shape}`, source, rect, shape, visible: true })

/** Alto normalizado de una capa de ancho completo que respeta la relación de aspecto de la zona de juego. */
function fitHeight(aspect: number, widthN = 1): number {
  return (widthN * CANVAS.width) / aspect / CANVAS.height
}

export function regionAspect(p: Pick<EditorProject, 'regions' | 'source'>, which: 'gameplay' | 'camera'): number {
  const r = p.regions[which] ?? DEFAULT_CAMERA
  return (r.w * p.source.width) / (r.h * p.source.height)
}

export const BUILT_IN_IDS = ['blur', 'circle-cam', 'small-cam', 'top-split', 'bottom-split'] as const

export function builtInTemplates(p: Pick<EditorProject, 'regions' | 'source'>): LayoutTemplate[] {
  const ga = regionAspect(p, 'gameplay')
  const gh = clamp(fitHeight(ga), 0.15, 1)
  const ca = regionAspect(p, 'camera')
  const blurBg = { kind: 'blur' as const, color: '#0d0708', blur: 0.6 }
  const blackBg = { kind: 'color' as const, color: '#000000', blur: 0.6 }
  const circle = 0.46 // ancho del círculo respecto al lienzo
  const smallW = 0.4
  return [
    { id: 'blur', name: 'Desenfoque', builtIn: true, background: blurBg, layers: [layer('gameplay', { x: 0, y: (1 - gh) / 2, w: 1, h: gh })] },
    {
      id: 'circle-cam',
      name: 'Cámara circular',
      builtIn: true,
      background: blurBg,
      layers: [
        layer('gameplay', { x: 0, y: 0.5 - gh / 2 + 0.06, w: 1, h: gh }),
        layer('camera', { x: (1 - circle) / 2, y: 0.06, w: circle, h: (circle * CANVAS.width) / CANVAS.height }, 'circle')
      ]
    },
    {
      id: 'small-cam',
      name: 'Cámara pequeña',
      builtIn: true,
      background: blackBg,
      layers: [layer('gameplay', { x: 0, y: 0, w: 1, h: 1 }), layer('camera', { x: 0.04, y: 0.04, w: smallW, h: clamp(fitHeight(ca, smallW), 0.08, 0.5) })]
    },
    { id: 'top-split', name: 'Top Split', builtIn: true, background: blackBg, layers: [layer('camera', { x: 0, y: 0, w: 1, h: 0.4 }), layer('gameplay', { x: 0, y: 0.4, w: 1, h: 0.6 })] },
    { id: 'bottom-split', name: 'Bottom Split', builtIn: true, background: blackBg, layers: [layer('gameplay', { x: 0, y: 0, w: 1, h: 0.6 }), layer('camera', { x: 0, y: 0.6, w: 1, h: 0.4 })] }
  ]
}

export function applyTemplate(p: EditorProject, t: LayoutTemplate): EditorProject {
  const needsCamera = t.layers.some((l) => l.source === 'camera')
  const camera = p.regions.camera ?? (needsCamera ? (t.camera ?? DEFAULT_CAMERA) : null)
  return {
    ...p,
    templateId: t.id,
    regions: { ...p.regions, camera },
    background: { ...t.background },
    layers: t.layers.map((l) => ({ ...l, rect: { ...l.rect } }))
  }
}

export function templateFromProject(p: EditorProject, name: string): LayoutTemplate {
  return { id: newId('t'), name: name.trim().slice(0, 60) || 'Mi plantilla', builtIn: false, background: { ...p.background }, layers: p.layers.map((l) => ({ ...l, rect: { ...l.rect } })), camera: p.regions.camera }
}

// ------------------------------------------------------------------ línea de tiempo

export const MIN_ITEM_MS = 100

type AnyItem = { id: string; startMs: number; durationMs: number }

function mapTrack(p: EditorProject, kind: TrackKind, fn: (items: AnyItem[]) => AnyItem[]): EditorProject {
  const next = { ...p, tracks: { ...p.tracks, [kind]: fn(p.tracks[kind] as AnyItem[]) } }
  if (kind === 'video') next.tracks.video = packVideo(next.tracks.video)
  return clampToTimeline(next)
}

/** Recorta los elementos que se salgan del final del vídeo. */
export function clampToTimeline(p: EditorProject): EditorProject {
  const total = timelineDuration(p)
  const fit = <T extends AnyItem>(items: T[]): T[] =>
    items
      .filter((i) => i.startMs < total - MIN_ITEM_MS / 2)
      .map((i) => ({ ...i, durationMs: Math.max(MIN_ITEM_MS, Math.min(i.durationMs, total - i.startMs)) }))
  return { ...p, tracks: { ...p.tracks, elements: fit(p.tracks.elements), sfx: fit(p.tracks.sfx), effects: fit(p.tracks.effects), subtitles: fit(p.tracks.subtitles).map(fitWords), music: fit(p.tracks.music) } }
}

/** Deja en un bloque de subtítulos sólo las palabras cuyo centro cae dentro, con tiempos recortados. */
export function fitWords(c: CaptionItem): CaptionItem {
  const end = c.startMs + c.durationMs
  const words = c.words
    .filter((w) => (w.startMs + w.endMs) / 2 >= c.startMs && (w.startMs + w.endMs) / 2 < end)
    .map((w) => ({ ...w, startMs: clamp(w.startMs, c.startMs, end), endMs: clamp(w.endMs, c.startMs, end) }))
  return words.length === c.words.length && words.every((w, i) => w.startMs === c.words[i]!.startMs && w.endMs === c.words[i]!.endMs) ? c : { ...c, words }
}

/** Divide el elemento que está bajo `atMs`. Devuelve el proyecto sin cambios si no hay nada que dividir. */
export function splitAt(p: EditorProject, kind: TrackKind, itemId: string, atMs: number): EditorProject {
  return mapTrack(p, kind, (items) =>
    items.flatMap((it) => {
      if (it.id !== itemId) return [it]
      const local = Math.round(atMs - it.startMs)
      if (local < MIN_ITEM_MS || it.durationMs - local < MIN_ITEM_MS) return [it]
      const a = { ...it, durationMs: local }
      const b: any = { ...it, id: newId(kind[0]), startMs: it.startMs + local, durationMs: it.durationMs - local }
      if ('inMs' in it) b.inMs = (it as any).inMs + local
      return [a, b]
    })
  )
}

export function removeItem(p: EditorProject, kind: TrackKind, itemId: string): EditorProject {
  if (kind === 'video' && p.tracks.video.length <= 1) return p
  return mapTrack(p, kind, (items) => items.filter((i) => i.id !== itemId))
}

/** Mueve un elemento (en vídeo, reordena el segmento). */
export function moveItem(p: EditorProject, kind: TrackKind, itemId: string, startMs: number): EditorProject {
  // En vídeo sólo importa el orden: el segmento queda antes de los que empiezan después de startMs.
  return mapTrack(p, kind, (items) =>
    items.map((i) => {
      if (i.id !== itemId) return i
      const next = { ...i, startMs: kind === 'video' ? startMs - 0.5 : Math.max(0, Math.round(startMs)) }
      // Las palabras de un subtítulo viajan con su bloque.
      if (kind === 'subtitles') {
        const d = next.startMs - i.startMs
        ;(next as CaptionItem).words = (i as CaptionItem).words.map((w) => ({ ...w, startMs: w.startMs + d, endMs: w.endMs + d }))
      }
      return next
    })
  )
}

/**
 * Cambia el borde izquierdo o derecho. En vídeo y audio el recorte respeta los límites del archivo.
 */
export function trimItem(p: EditorProject, kind: TrackKind, itemId: string, edge: 'start' | 'end', deltaMs: number): EditorProject {
  return mapTrack(p, kind, (items) =>
    items.map((raw) => {
      if (raw.id !== itemId) return raw
      const it: any = { ...raw }
      const hasIn = typeof it.inMs === 'number'
      const limit = kind === 'video' ? p.source.durationMs : hasIn ? it.assetDurationMs : Infinity
      let d = Math.round(deltaMs)
      if (edge === 'start') {
        let lo = -Infinity
        if (hasIn) lo = Math.max(lo, -it.inMs)
        if (kind !== 'video') lo = Math.max(lo, -it.startMs)
        d = clamp(d, lo, it.durationMs - MIN_ITEM_MS)
        it.startMs += d
        it.durationMs -= d
        if (hasIn) it.inMs += d
      } else {
        const maxDur = hasIn ? limit - it.inMs : Infinity
        it.durationMs = clamp(it.durationMs + d, MIN_ITEM_MS, maxDur)
      }
      return it
    })
  )
}

export function addText(p: EditorProject, atMs: number, text = 'Tu texto'): { project: EditorProject; id: string } {
  const total = timelineDuration(p)
  const startMs = clamp(Math.round(atMs), 0, Math.max(0, total - MIN_ITEM_MS))
  const item: TextItem = { id: newId('e'), startMs, durationMs: Math.min(3000, total - startMs), text, x: 0.5, y: 0.2, size: 0.045, color: '#ffffff', outline: true }
  return { project: clampToTimeline({ ...p, tracks: { ...p.tracks, elements: [...p.tracks.elements, item] } }), id: item.id }
}

export function addAudio(p: EditorProject, kind: 'sfx' | 'music', asset: string, assetDurationMs: number, atMs: number): { project: EditorProject; id: string } {
  const total = timelineDuration(p)
  const startMs = kind === 'music' ? 0 : clamp(Math.round(atMs), 0, Math.max(0, total - MIN_ITEM_MS))
  const item: AudioItem = { id: newId(kind === 'music' ? 'm' : 's'), startMs, durationMs: Math.max(MIN_ITEM_MS, Math.min(assetDurationMs, total - startMs)), asset, inMs: 0, assetDurationMs, volume: kind === 'music' ? 0.35 : 1 }
  return { project: clampToTimeline({ ...p, tracks: { ...p.tracks, [kind]: [...p.tracks[kind], item] } }), id: item.id }
}

export function updateItem<K extends TrackKind>(p: EditorProject, kind: K, itemId: string, patch: Partial<EditorProject['tracks'][K][number]>): EditorProject {
  return mapTrack(p, kind, (items) => items.map((i) => (i.id === itemId ? { ...i, ...patch } : i)))
}

/** Añade un efecto en `atMs` con su duración por defecto (se recorta al final del vídeo). */
export function addEffect(p: EditorProject, kind: EffectKind, atMs: number, intensity = 0.6): { project: EditorProject; id: string } {
  const id = newId('f')
  const startMs = Math.max(0, Math.min(atMs, timelineDuration(p) - MIN_ITEM_MS))
  const item: EffectItem = { id, startMs, durationMs: EFFECT_DEFAULT_MS[kind], kind, intensity }
  return { project: clampToTimeline({ ...p, tracks: { ...p.tracks, effects: [...p.tracks.effects, item] } }), id }
}

/**
 * Aplica lo que propone la detección de caras:
 *  - webcam superpuesta: fija la zona de cámara y, si la plantilla actual no la usa, pone "Cámara circular";
 *  - cámara a pantalla completa: la zona de juego pasa a ser un recorte 9:16 centrado en la cara (reencuadre).
 */
export function applyFaceSuggestion(p: EditorProject, s: FaceSuggestion): EditorProject {
  if (s.kind === 'overlay' && s.camera) {
    const withCam = { ...p, regions: { ...p.regions, camera: { ...s.camera } } }
    if (p.layers.some((l) => l.source === 'camera')) return withCam
    return applyTemplate(withCam, builtInTemplates(withCam).find((t) => t.id === 'circle-cam')!)
  }
  if (s.kind === 'fullcam' && s.focus) {
    const next = { ...p, regions: { gameplay: verticalRegion(s.focus.x, p.source.width, p.source.height), camera: null } }
    return applyTemplate(next, builtInTemplates(next).find((t) => t.id === 'blur')!)
  }
  return p
}
