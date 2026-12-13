/** Plantillas de composición 9:16 y operaciones puras de edición. */
import type { CaptionItem } from './captions'
import { EFFECT_DEFAULT_MS, type EffectItem, type EffectKind } from './effects'
import { verticalRegion, type FaceSuggestion } from './reframe'
import type { LibraryRef, StickerItem } from './stickers'
import {
  CANVAS,
  clamp,
  newId,
  packVideo,
  speedOf,
  timelineDuration,
  type VideoItem,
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
  return { ...p, tracks: { ...p.tracks, elements: fit(p.tracks.elements), stickers: fit(p.tracks.stickers ?? []), sfx: fit(p.tracks.sfx), effects: fit(p.tracks.effects), subtitles: fit(p.tracks.subtitles).map(fitWords), music: fit(p.tracks.music) } }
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
      if ('inMs' in it) b.inMs = (it as any).inMs + Math.round(local * speedOf(it as any))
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
      // Con velocidad, 1 ms de línea de tiempo consume `sp` ms del archivo (0 = congelado: sin límite).
      const sp = hasIn ? speedOf(it) : 1
      let d = Math.round(deltaMs)
      if (edge === 'start') {
        let lo = -Infinity
        if (hasIn && sp > 0) lo = Math.max(lo, -it.inMs / sp)
        if (kind !== 'video') lo = Math.max(lo, -it.startMs)
        d = clamp(d, lo, it.durationMs - MIN_ITEM_MS)
        it.startMs += d
        it.durationMs -= d
        if (hasIn) it.inMs = Math.max(0, Math.round(it.inMs + d * sp))
      } else {
        const maxDur = hasIn && sp > 0 ? (limit - it.inMs) / sp : Infinity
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

// ------------------------------------------------------------------ fase 6: biblioteca, velocidad y combos

/** Lo que devuelve el proceso principal al copiar un recurso de la biblioteca al proyecto. */
export interface LibraryInsert {
  asset: string
  kind: 'sonido' | 'musica' | 'imagen' | 'animacion'
  durationMs: number
  width: number
  height: number
  lib: LibraryRef
}

/** Mueve `ms` todo lo que empieza en `fromMs` o después (menos el vídeo): edición "en cadena". */
export function rippleShift(p: EditorProject, fromMs: number, ms: number): EditorProject {
  if (!ms) return p
  const sh = <T extends AnyItem>(items: T[]): T[] => items.map((i) => (i.startMs >= fromMs - 1 ? { ...i, startMs: i.startMs + ms } : i))
  return {
    ...p,
    tracks: {
      ...p.tracks,
      elements: sh(p.tracks.elements),
      stickers: sh(p.tracks.stickers),
      sfx: sh(p.tracks.sfx),
      effects: sh(p.tracks.effects),
      music: p.tracks.music,
      subtitles: sh(p.tracks.subtitles).map((c) => (c.startMs >= fromMs - 1 + ms ? { ...c, words: c.words.map((w) => ({ ...w, startMs: w.startMs + ms, endMs: w.endMs + ms })) } : c))
    }
  }
}

/** Inserta un recurso de la biblioteca en `atMs` (y, para stickers, en el punto x/y del lienzo). */
export function addLibraryItem(p: EditorProject, ins: LibraryInsert, atMs: number, pos?: { x: number; y: number }): { project: EditorProject; track: 'sfx' | 'music' | 'stickers'; id: string } {
  const total = timelineDuration(p)
  if (ins.kind === 'sonido' || ins.kind === 'musica') {
    const kind = ins.kind === 'musica' ? 'music' : 'sfx'
    const r = addAudio(p, kind, ins.asset, ins.durationMs, atMs)
    return { project: updateItem(r.project, kind, r.id, { lib: ins.lib }), track: kind, id: r.id }
  }
  const startMs = clamp(Math.round(atMs), 0, Math.max(0, total - MIN_ITEM_MS))
  const dur = ins.kind === 'animacion' ? Math.max(MIN_ITEM_MS, Math.min(ins.durationMs || 2000, 6000)) : 2500
  const aspect = ins.width > 0 && ins.height > 0 ? ins.height / ins.width : 1
  const item: StickerItem = {
    id: newId('k'),
    startMs,
    durationMs: Math.min(dur, total - startMs),
    asset: ins.asset,
    media: ins.kind,
    assetDurationMs: ins.kind === 'animacion' ? ins.durationMs : 0,
    aspect: clamp(aspect, 0.05, 20),
    x: clamp(pos?.x ?? 0.5, 0, 1),
    y: clamp(pos?.y ?? 0.42, 0, 1),
    scale: aspect > 1.4 ? 0.3 : 0.45,
    rotation: 0,
    opacity: 1,
    animIn: 'pop',
    animOut: 'none',
    fadeInMs: 0,
    fadeOutMs: 150,
    speed: 1,
    lib: ins.lib
  }
  return { project: clampToTimeline({ ...p, tracks: { ...p.tracks, stickers: [...p.tracks.stickers, item] } }), track: 'stickers', id: item.id }
}

/** Divide el vídeo en `atMs` (si cae dentro de un segmento) y devuelve el índice del segmento que empieza ahí. */
function cutVideoAt(p: EditorProject, atMs: number): { p: EditorProject; index: number } {
  const seg = p.tracks.video.find((s) => atMs > s.startMs + MIN_ITEM_MS / 2 && atMs < s.startMs + s.durationMs - MIN_ITEM_MS / 2)
  const next = seg ? splitAt(p, 'video', seg.id, atMs) : p
  const index = next.tracks.video.findIndex((s) => Math.abs(s.startMs - atMs) < MIN_ITEM_MS / 2 + 1)
  return { p: next, index: index < 0 ? next.tracks.video.findIndex((s) => s.startMs > atMs) : index }
}

/** Congela el fotograma de `atMs` durante `durMs` (el resto se desplaza a la derecha). */
export function freezeFrame(p: EditorProject, atMs: number, durMs = 1000): { project: EditorProject; id: string } | null {
  const st = p.tracks.video.find((s) => atMs >= s.startMs && atMs < s.startMs + s.durationMs)
  if (!st) return null
  const srcMs = Math.round(st.inMs + (atMs - st.startMs) * speedOf(st))
  const cut = cutVideoAt(p, atMs)
  const freeze: VideoItem = { id: newId('z'), startMs: atMs - 0.5, durationMs: Math.max(MIN_ITEM_MS, Math.round(durMs)), inMs: Math.min(srcMs, p.source.durationMs - 1), speed: 0 }
  const shifted = rippleShift(cut.p, atMs, freeze.durationMs)
  const video = packVideo([...shifted.tracks.video, freeze])
  return { project: clampToTimeline({ ...shifted, tracks: { ...shifted.tracks, video } }), id: freeze.id }
}

/**
 * Cámara lenta (un tramo) o speed ramp (varios tramos con velocidades distintas) desde `atMs`.
 * `parts`: [ms del original, velocidad]. Lo que viene después se desplaza.
 */
export function speedSections(p: EditorProject, atMs: number, parts: [number, number][]): EditorProject {
  let cur = p
  let t = atMs
  let shift = 0
  for (const [srcMs, speed] of parts) {
    const seg = cur.tracks.video.find((s) => t >= s.startMs && t < s.startMs + s.durationMs)
    if (!seg || speedOf(seg) !== 1) break
    const avail = seg.startMs + seg.durationMs - t
    const piece = Math.min(srcMs, avail)
    if (piece < MIN_ITEM_MS) break
    const a = cutVideoAt(cur, t)
    const b = cutVideoAt(a.p, t + piece)
    const idx = b.p.tracks.video.findIndex((s) => Math.abs(s.startMs - t) < 1)
    if (idx < 0) break
    const target = b.p.tracks.video[idx]!
    const newDur = Math.round(target.durationMs / speed)
    const extra = newDur - target.durationMs
    const after = rippleShift(b.p, target.startMs + target.durationMs, extra)
    const video = packVideo(after.tracks.video.map((s) => (s.id === target.id ? { ...s, durationMs: newDur, speed } : s)))
    cur = clampToTimeline({ ...after, tracks: { ...after.tracks, video } })
    t += newDur
    shift += extra
  }
  return cur
}

export const SLOWMO_PARTS: [number, number][] = [[1200, 0.5]]
/** Rápido → lento → rápido (en tramos, editables después en la línea de tiempo). */
export const RAMP_PARTS: [number, number][] = [
  [500, 1.5],
  [400, 0.6],
  [600, 0.3],
  [400, 0.6],
  [500, 1.5]
]

export type ComboId = 'fail' | 'epico'
export const COMBO_LABELS: Record<ComboId, string> = { fail: 'Fail', epico: 'Épico' }

/**
 * Combos de un clic (luego todo se puede editar o borrar):
 *  - Fail: congelar fotograma + sonido de error + texto "FAIL";
 *  - Épico: zoom de impacto + flash + bass drop.
 * `sound` es el recurso ya copiado al proyecto (o null si no hay sonido en la biblioteca).
 */
export function applyCombo(p: EditorProject, combo: ComboId, atMs: number, sound: LibraryInsert | null): EditorProject {
  let cur = p
  if (combo === 'fail') {
    const fz = freezeFrame(cur, atMs, 1200)
    if (fz) cur = fz.project
    const t = addText(cur, atMs, 'FAIL')
    cur = updateItem(t.project, 'elements', t.id, { durationMs: 1200, y: 0.3, size: 0.09, color: '#ff3b3b' })
  } else {
    cur = addEffect(cur, 'zoom', atMs, 0.8).project
    cur = addEffect(cur, 'flash', atMs, 0.7).project
  }
  if (sound) cur = addLibraryItem(cur, sound, atMs).project
  return cur
}

