/**
 * Modelo del proyecto del editor de clips.
 * Un proyecto es un JSON versionado: tiempos en milisegundos, coordenadas normalizadas (0..1)
 * y lienzo fijo de 1080×1920. La vista previa y el render se calculan a partir de este JSON.
 */

import { cleanWord, defaultCaptionStyle, validateCaptionStyle, type CaptionItem, type CaptionStyle } from './captions'
import { validateEffect, type EffectItem } from './effects'
import { validateLibraryRef, validateSticker, type LibraryRef, type StickerItem } from './stickers'

export const PROJECT_VERSION = 1
export const CANVAS = { width: 1080, height: 1920 } as const

/** Rectángulo normalizado (0..1) respecto al lienzo o a la fuente. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type LayerSource = 'gameplay' | 'camera'
export type LayerShape = 'rect' | 'circle'

export interface Layer {
  id: string
  source: LayerSource
  /** Posición en el lienzo 9:16 (normalizada). */
  rect: Rect
  shape: LayerShape
  visible: boolean
}

export interface Background {
  kind: 'blur' | 'color'
  /** #rrggbb */
  color: string
  /** Intensidad del desenfoque 0..1. */
  blur: number
}

export interface Regions {
  /** Zona del juego dentro del vídeo original (normalizada). */
  gameplay: Rect
  /** Zona de la cámara dentro del vídeo original, o null si no hay cámara. */
  camera: Rect | null
}

export interface VideoItem {
  id: string
  /** Posición en la línea de tiempo (ms). La pista de vídeo es continua: sin huecos. */
  startMs: number
  durationMs: number
  /** Punto de entrada en el vídeo original (ms). */
  inMs: number
  /**
   * Velocidad (fase 6): 1 normal, 0,25..1 cámara lenta, hasta 4 rápido; 0 = fotograma congelado
   * (muestra el fotograma de inMs durante durationMs, sin sonido). Sin el campo, 1.
   */
  speed?: number
}

/** Velocidad de un segmento o audio (1 si no se indica). */
export const speedOf = (it: { speed?: number }): number => (typeof it.speed === 'number' ? it.speed : 1)
/** Milisegundos del archivo original que consume un segmento o audio. */
export const sourceSpan = (it: { durationMs: number; speed?: number }): number => it.durationMs * speedOf(it)

export interface TextItem {
  id: string
  startMs: number
  durationMs: number
  text: string
  /** Centro del texto en el lienzo (normalizado). */
  x: number
  y: number
  /** Tamaño de letra relativo a la altura del lienzo (0.04 = 77 px). */
  size: number
  color: string
  outline: boolean
}

export interface AudioItem {
  id: string
  startMs: number
  durationMs: number
  /** Nombre de archivo dentro de la carpeta de recursos del proyecto. */
  asset: string
  /** Punto de entrada dentro del audio (ms). */
  inMs: number
  /** Duración total del archivo de audio (ms), para no recortar más allá. */
  assetDurationMs: number
  /** 0..2 (1 = sin cambio). */
  volume: number
  /** Fundidos de entrada y salida (ms) y velocidad 0,5..2 (fase 6; sin los campos, 0/0/1). */
  fadeInMs?: number
  fadeOutMs?: number
  speed?: number
  /** Recurso de la biblioteca del que sale (para el aviso de derechos). */
  lib?: LibraryRef
}

/** Antes de la fase 4 la pista de efectos sólo tenía tiempos; se conserva el nombre por compatibilidad. */
export type PlaceholderItem = EffectItem

export interface Tracks {
  video: VideoItem[]
  elements: TextItem[]
  /** Memes y stickers de la biblioteca (fase 6). */
  stickers: StickerItem[]
  sfx: AudioItem[]
  effects: EffectItem[]
  subtitles: CaptionItem[]
  music: AudioItem[]
}
export type TrackKind = keyof Tracks
export const TRACK_KINDS: TrackKind[] = ['video', 'elements', 'stickers', 'sfx', 'effects', 'subtitles', 'music']
export const TRACK_LABELS: Record<TrackKind, string> = {
  video: 'Vídeo',
  elements: 'Elementos',
  stickers: 'Memes y stickers',
  sfx: 'Efectos de sonido',
  effects: 'Efectos',
  subtitles: 'Subtítulos',
  music: 'Música'
}

export interface SourceInfo {
  /** Ruta absoluta del clip original (dentro de "Clips OBS"). No editable desde la interfaz. */
  clip: string
  width: number
  height: number
  durationMs: number
  fps: number
  hasAudio: boolean
}

export interface EditorProject {
  version: typeof PROJECT_VERSION
  id: string
  name: string
  createdAt: number
  updatedAt: number
  source: SourceInfo
  regions: Regions
  background: Background
  /** De abajo arriba. */
  layers: Layer[]
  tracks: Tracks
  /** Volumen del audio original 0..2. */
  sourceVolume: number
  templateId: string | null
  /** Estilo de los subtítulos (campo añadido en la fase 2; los proyectos antiguos toman el de serie). */
  captions: CaptionStyle
  /**
   * Ducking (fase 4): cuánto baja la música cuando suena el audio del clip, 0 (nada) a 1 (mucho).
   * Se hace al exportar con sidechaincompress; los proyectos antiguos toman 0,5.
   */
  musicDucking: number
  /** Fase 6: cuánto baja el audio del clip mientras suenan los efectos de sonido (0..1; 0 = nada). */
  sfxDucking?: number
}

export interface ProjectSummary {
  id: string
  name: string
  clip: string
  updatedAt: number
  durationMs: number
}

/** Lo que guarda una plantilla: la composición, no los tiempos. */
export interface LayoutTemplate {
  id: string
  name: string
  builtIn: boolean
  background: Background
  layers: Layer[]
  /** Zona de cámara sugerida (sólo plantillas guardadas por el usuario). */
  camera?: Rect | null
}

// ------------------------------------------------------------------ utilidades

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

export function timelineDuration(p: Pick<EditorProject, 'tracks'>): number {
  return p.tracks.video.reduce((a, s) => a + s.durationMs, 0)
}

let idCounter = 0
export function newId(prefix = 'i'): string {
  idCounter = (idCounter + 1) % 1e6
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`
}

export function sourceTimeAt(p: Pick<EditorProject, 'tracks'>, tMs: number): { segment: VideoItem; sourceMs: number } | null {
  for (const s of p.tracks.video) {
    if (tMs >= s.startMs && tMs < s.startMs + s.durationMs) return { segment: s, sourceMs: s.inMs + (tMs - s.startMs) * speedOf(s) }
  }
  return null
}

/** Deja la pista de vídeo ordenada y continua (sin huecos ni solapes). */
export function packVideo(items: VideoItem[]): VideoItem[] {
  let t = 0
  return [...items]
    .sort((a, b) => a.startMs - b.startMs)
    .map((s) => {
      const out = { ...s, startMs: t }
      t += s.durationMs
      return out
    })
}

// ------------------------------------------------------------------ validación

export class ProjectError extends Error {}

const ID_RE = /^[A-Za-z0-9_-]{1,40}$/
export const ASSET_RE = /^[A-Za-z0-9 _.()-]{1,120}$/
const COLOR_RE = /^#[0-9a-fA-F]{6}$/

function num(v: unknown, what: string, lo: number, hi: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) throw new ProjectError(`${what} fuera de rango`)
  return v
}
function int(v: unknown, what: string, lo: number, hi: number): number {
  return Math.round(num(v, what, lo, hi))
}
function str(v: unknown, what: string, max: number): string {
  if (typeof v !== 'string' || v.length > max) throw new ProjectError(`${what} no válido`)
  return v
}
function id(v: unknown, what: string): string {
  const s = str(v, what, 40)
  if (!ID_RE.test(s)) throw new ProjectError(`${what} no válido`)
  return s
}
function obj(v: unknown, what: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ProjectError(`${what} no válido`)
  return v as Record<string, unknown>
}
function arr(v: unknown, what: string, max: number): unknown[] {
  if (!Array.isArray(v) || v.length > max) throw new ProjectError(`${what} no válido`)
  return v
}

export function validateRect(v: unknown, what: string): Rect {
  const o = obj(v, what)
  const r = { x: num(o.x, what, -1, 2), y: num(o.y, what, -1, 2), w: num(o.w, what, 0.01, 2), h: num(o.h, what, 0.01, 2) }
  return r
}
/** Rectángulo dentro de la fuente: se recorta a 0..1. */
export function validateSourceRect(v: unknown, what: string): Rect {
  const r = validateRect(v, what)
  const x = clamp(r.x, 0, 0.99)
  const y = clamp(r.y, 0, 0.99)
  return { x, y, w: clamp(r.w, 0.01, 1 - x), h: clamp(r.h, 0.01, 1 - y) }
}

export function validateBackground(v: unknown): Background {
  const o = obj(v, 'fondo')
  const kind = o.kind === 'color' ? 'color' : o.kind === 'blur' ? 'blur' : null
  if (!kind) throw new ProjectError('fondo no válido')
  const color = str(o.color, 'color de fondo', 7)
  if (!COLOR_RE.test(color)) throw new ProjectError('color de fondo no válido')
  return { kind, color, blur: num(o.blur, 'desenfoque', 0, 1) }
}

export function validateLayers(v: unknown): Layer[] {
  return arr(v, 'capas', 8).map((x) => {
    const o = obj(x, 'capa')
    const source = o.source === 'gameplay' || o.source === 'camera' ? o.source : null
    if (!source) throw new ProjectError('capa no válida')
    return { id: id(o.id, 'capa'), source, rect: validateRect(o.rect, 'capa'), shape: o.shape === 'circle' ? 'circle' : 'rect', visible: o.visible !== false }
  })
}

const MAX_MS = 6 * 3600 * 1000

function timed(o: Record<string, unknown>, what: string) {
  return { id: id(o.id, what), startMs: int(o.startMs, what, 0, MAX_MS), durationMs: int(o.durationMs, what, 1, MAX_MS) }
}

function audioItems(v: unknown, what: string): AudioItem[] {
  return arr(v, what, 200).map((x) => {
    const o = obj(x, what)
    const asset = str(o.asset, 'recurso', 120)
    if (!ASSET_RE.test(asset) || asset.startsWith('.')) throw new ProjectError('recurso no válido')
    const a: AudioItem = { ...timed(o, what), asset, inMs: int(o.inMs, what, 0, MAX_MS), assetDurationMs: int(o.assetDurationMs, what, 1, MAX_MS), volume: num(o.volume, 'volumen', 0, 2) }
    if (o.fadeInMs !== undefined) a.fadeInMs = int(o.fadeInMs, 'fundido', 0, 10_000)
    if (o.fadeOutMs !== undefined) a.fadeOutMs = int(o.fadeOutMs, 'fundido', 0, 10_000)
    if (o.speed !== undefined && o.speed !== 1) a.speed = num(o.speed, 'velocidad', 0.5, 2)
    const lib = validateLibraryRef(o.lib)
    if (lib) a.lib = lib
    return a
  })
}

/**
 * Valida y normaliza un proyecto que llega de la interfaz o del disco.
 * Lanza ProjectError si algo no encaja. Nunca confía en rutas: `source.clip` lo fija el proceso principal.
 */
export function validateProject(v: unknown): EditorProject {
  const o = obj(v, 'proyecto')
  if (o.version !== PROJECT_VERSION) throw new ProjectError('versión de proyecto no soportada')
  const s = obj(o.source, 'fuente')
  const source: SourceInfo = {
    clip: str(s.clip, 'clip', 4096),
    width: int(s.width, 'ancho', 16, 16384),
    height: int(s.height, 'alto', 16, 16384),
    durationMs: int(s.durationMs, 'duración', 1, MAX_MS),
    fps: num(s.fps, 'fps', 1, 240),
    hasAudio: s.hasAudio === true
  }
  const r = obj(o.regions, 'regiones')
  const t = obj(o.tracks, 'pistas')
  const video = arr(t.video, 'vídeo', 500).map((x) => {
    const it = obj(x, 'segmento')
    const seg: VideoItem = { ...timed(it, 'segmento'), inMs: int(it.inMs, 'segmento', 0, MAX_MS) }
    if (it.speed !== undefined && it.speed !== 1) {
      const sp = num(it.speed, 'velocidad', 0, 4)
      if (sp !== 0 && sp < 0.25) throw new ProjectError('velocidad fuera de rango')
      seg.speed = sp
    }
    if (seg.inMs + Math.max(1, sourceSpan(seg)) > source.durationMs + 2) throw new ProjectError('segmento fuera del clip')
    return seg
  })
  if (!video.length) throw new ProjectError('la pista de vídeo está vacía')
  const elements = arr(t.elements, 'elementos', 200).map((x) => {
    const it = obj(x, 'texto')
    const color = str(it.color, 'color', 7)
    if (!COLOR_RE.test(color)) throw new ProjectError('color no válido')
    return {
      ...timed(it, 'texto'),
      // Una sola línea: así la vista previa y drawtext miden igual.
      text: str(it.text, 'texto', 200).replace(/[\r\n\t]+/g, ' '),
      x: num(it.x, 'texto', 0, 1),
      y: num(it.y, 'texto', 0, 1),
      size: num(it.size, 'tamaño', 0.01, 0.2),
      color,
      outline: it.outline !== false
    }
  })
  const total = video.reduce((a, x) => a + x.durationMs, 0)
  const subtitles = arr(t.subtitles ?? [], 'subtítulos', 2000).map((x) => {
    const it = obj(x, 'subtítulo')
    const base = timed(it, 'subtítulo')
    const end = base.startMs + base.durationMs
    const words = arr(it.words, 'palabras', 40).flatMap((w) => {
      const o = obj(w, 'palabra')
      const text = cleanWord(str(o.text, 'palabra', 60))
      if (!text) return []
      const s0 = clamp(int(o.startMs, 'palabra', 0, MAX_MS), base.startMs, end)
      return [{ text, startMs: s0, endMs: clamp(int(o.endMs, 'palabra', 0, MAX_MS), s0, end) }]
    })
    if (base.startMs > total) throw new ProjectError('subtítulo fuera del vídeo')
    return { ...base, words }
  })
  const effects = arr(t.effects ?? [], 'efectos', 100).map((x) => {
    const it = obj(x, 'efecto')
    return { ...timed(it, 'efecto'), ...validateEffect(it) }
  })
  const p: EditorProject = {
    version: PROJECT_VERSION,
    id: id(o.id, 'id'),
    name: str(o.name, 'nombre', 120).trim() || 'Clip',
    createdAt: int(o.createdAt, 'fecha', 0, 1e14),
    updatedAt: int(o.updatedAt, 'fecha', 0, 1e14),
    source,
    regions: { gameplay: validateSourceRect(r.gameplay, 'zona de juego'), camera: r.camera == null ? null : validateSourceRect(r.camera, 'zona de cámara') },
    background: validateBackground(o.background),
    layers: validateLayers(o.layers),
    tracks: {
      video: packVideo(video),
      elements,
      stickers: arr(t.stickers ?? [], 'stickers', 200).map((x) => {
        const it = obj(x, 'sticker')
        try {
          return { ...timed(it, 'sticker'), ...validateSticker(it, (a) => {
            const s = str(a, 'recurso', 120)
            if (!ASSET_RE.test(s) || s.startsWith('.')) throw new ProjectError('recurso no válido')
            return s
          }) }
        } catch (e) {
          throw e instanceof ProjectError ? e : new ProjectError('sticker no válido')
        }
      }),
      sfx: audioItems(t.sfx, 'efectos de sonido'),
      effects,
      subtitles,
      music: audioItems(t.music, 'música')
    },
    sourceVolume: num(o.sourceVolume, 'volumen', 0, 2),
    templateId: o.templateId == null ? null : str(o.templateId, 'plantilla', 60),
    captions: validateCaptionStyle(o.captions),
    musicDucking: o.musicDucking == null ? 0.5 : num(o.musicDucking, 'ducking', 0, 1),
    ...(o.sfxDucking != null && o.sfxDucking !== 0 ? { sfxDucking: num(o.sfxDucking, 'ducking', 0, 1) } : {})
  }
  return p
}

export function validateTemplate(v: unknown): LayoutTemplate {
  const o = obj(v, 'plantilla')
  return {
    id: id(o.id, 'plantilla'),
    name: str(o.name, 'nombre', 60).trim() || 'Mi plantilla',
    builtIn: false,
    background: validateBackground(o.background),
    layers: validateLayers(o.layers),
    camera: o.camera == null ? null : validateSourceRect(o.camera, 'zona de cámara')
  }
}

/** Proyecto nuevo a partir de la información de ffprobe. */
export function createProject(id: string, name: string, source: SourceInfo, now = Date.now()): EditorProject {
  return {
    version: PROJECT_VERSION,
    id,
    name,
    createdAt: now,
    updatedAt: now,
    source,
    regions: { gameplay: { x: 0, y: 0, w: 1, h: 1 }, camera: null },
    background: { kind: 'blur', color: '#0d0708', blur: 0.6 },
    layers: [],
    tracks: { video: [{ id: newId('v'), startMs: 0, durationMs: source.durationMs, inMs: 0 }], elements: [], stickers: [], sfx: [], effects: [], subtitles: [], music: [] },
    sourceVolume: 1,
    templateId: null,
    captions: defaultCaptionStyle(),
    musicDucking: 0.5
  }
}
