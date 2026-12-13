/**
 * Subtítulos: palabras con tiempos, bloques ("cues"), estilos y generación del archivo ASS.
 *
 * La vista previa (canvas) y el render (libass, filtro `subtitles` de ffmpeg) usan la misma
 * disposición calculada aquí. Según el código de libass (ass_font.c / ass_render.c):
 *  - el tamaño de estilo (Fontsize) es la altura REAL de la línea: ascendente + descendente
 *    "Win" del OS/2 de la fuente (FT_SIZE_REQUEST_TYPE_REAL_DIM), no el tamaño "em";
 *  - con alineación 2 (abajo, centrado) y sin \pos, el bloque acaba en PlayResY − MarginV y
 *    cada línea mide exactamente Fontsize (asc + desc) sin interlineado extra.
 * Las líneas se cortan aquí (WrapStyle 2 = sin ajuste automático) para que coincidan.
 */
import { CANVAS } from './model'

export interface CaptionWord {
  text: string
  /** Tiempos en la línea de tiempo (ms). */
  startMs: number
  endMs: number
}

export interface CaptionItem {
  id: string
  startMs: number
  durationMs: number
  words: CaptionWord[]
}

export type CaptionFontId = 'archivo' | 'anton' | 'bebas' | 'bangers'
export type CaptionMode = 'highlight' | 'karaoke' | 'static'

export interface CaptionStyle {
  preset: string
  font: CaptionFontId
  /** Altura de línea relativa al lienzo (0.05 = 96 px). */
  size: number
  /** Borde inferior del bloque de texto (0..1 del alto del lienzo). */
  y: number
  color: string
  highlight: string
  outline: boolean
  uppercase: boolean
  /** Palabras por bloque (1..6). */
  maxWords: number
  mode: CaptionMode
}

export interface CaptionFont {
  id: CaptionFontId
  label: string
  /** Nombre de familia (tabla name, id 1): es el que busca libass. */
  family: string
  file: string
  unitsPerEm: number
  winAscent: number
  winDescent: number
}

/** Fuentes OFL incluidas en resources/fonts (métricas leídas de cada archivo; un test lo comprueba). */
export const CAPTION_FONTS: Record<CaptionFontId, CaptionFont> = {
  archivo: { id: 'archivo', label: 'Archivo Black', family: 'Archivo Black', file: 'ArchivoBlack-Regular.ttf', unitsPerEm: 1000, winAscent: 1035, winDescent: 312 },
  anton: { id: 'anton', label: 'Anton', family: 'Anton', file: 'Anton-Regular.ttf', unitsPerEm: 2048, winAscent: 2876, winDescent: 674 },
  bebas: { id: 'bebas', label: 'Bebas Neue', family: 'Bebas Neue', file: 'BebasNeue-Regular.ttf', unitsPerEm: 1000, winAscent: 950, winDescent: 350 },
  bangers: { id: 'bangers', label: 'Bangers', family: 'Bangers', file: 'Bangers-Regular.ttf', unitsPerEm: 1000, winAscent: 1401, winDescent: 356 }
}
export const CAPTION_FONT_IDS = Object.keys(CAPTION_FONTS) as CaptionFontId[]

export const CAPTION_PRESETS: { id: string; name: string; style: Omit<CaptionStyle, 'preset'> }[] = [
  { id: 'clasico', name: 'Clásico', style: { font: 'archivo', size: 0.045, y: 0.78, color: '#ffffff', highlight: '#ffd400', outline: true, uppercase: false, maxWords: 3, mode: 'highlight' } },
  { id: 'impacto', name: 'Impacto', style: { font: 'anton', size: 0.06, y: 0.76, color: '#ffffff', highlight: '#3ee07a', outline: true, uppercase: true, maxWords: 2, mode: 'highlight' } },
  { id: 'karaoke', name: 'Karaoke', style: { font: 'archivo', size: 0.042, y: 0.8, color: '#ffffff', highlight: '#a78bfa', outline: true, uppercase: false, maxWords: 5, mode: 'karaoke' } },
  { id: 'neon', name: 'Neón', style: { font: 'bebas', size: 0.065, y: 0.74, color: '#e9d5ff', highlight: '#c026d3', outline: true, uppercase: true, maxWords: 3, mode: 'highlight' } },
  { id: 'comic', name: 'Cómic', style: { font: 'bangers', size: 0.06, y: 0.76, color: '#ffe14d', highlight: '#ffffff', outline: true, uppercase: true, maxWords: 2, mode: 'highlight' } },
  { id: 'simple', name: 'Simple', style: { font: 'archivo', size: 0.04, y: 0.82, color: '#ffffff', highlight: '#ffffff', outline: true, uppercase: false, maxWords: 6, mode: 'static' } }
]

export function defaultCaptionStyle(): CaptionStyle {
  return { preset: 'clasico', ...CAPTION_PRESETS[0]!.style }
}

/** Quita lo que libass interpretaría como etiquetas ({ } \) y espacios sobrantes. */
export function cleanWord(s: string): string {
  return s.replace(/\{[^}]*\}/g, '').replace(/[{}\\\r\n\t]+/g, '').replace(/\s+/g, ' ').trim()
}

export interface RawWord {
  w: string
  /** Segundos. */
  s: number
  e: number
}

const SENTENCE_END = /[.!?…]$/

/**
 * Agrupa palabras (de la transcripción) en bloques: como mucho `maxWords`, y se corta también
 * en pausas largas y al final de frase. Los bloques no se solapan y quedan dentro de [0, totalMs].
 */
export function buildCues(words: RawWord[], maxWords: number, totalMs: number, newId: () => string): CaptionItem[] {
  const ws = words
    .map((w) => ({ text: cleanWord(w.w), startMs: Math.round(w.s * 1000), endMs: Math.round(w.e * 1000) }))
    .filter((w) => w.text && w.endMs > 0 && w.startMs < totalMs)
    .map((w) => ({ ...w, startMs: Math.max(0, w.startMs), endMs: Math.min(totalMs, Math.max(w.endMs, w.startMs + 40)) }))
    .sort((a, b) => a.startMs - b.startMs)
  const groups: CaptionWord[][] = []
  let cur: CaptionWord[] = []
  for (const w of ws) {
    const prev = cur[cur.length - 1]
    if (prev && (cur.length >= maxWords || w.startMs - prev.endMs > 700 || SENTENCE_END.test(prev.text))) {
      groups.push(cur)
      cur = []
    }
    cur.push(w)
  }
  if (cur.length) groups.push(cur)
  const out: CaptionItem[] = []
  groups.forEach((g, i) => {
    const last = out[out.length - 1]
    const start = Math.max(g[0]!.startMs, last ? last.startMs + last.durationMs : 0)
    const nextStart = groups[i + 1]?.[0]?.startMs ?? totalMs
    // Se mantiene en pantalla hasta 400 ms tras la última palabra, sin pisar el siguiente bloque.
    const end = Math.min(totalMs, nextStart, Math.max(g[g.length - 1]!.endMs + 400, start + 300))
    if (end - start < 50) return
    out.push({ id: newId(), startMs: start, durationMs: end - start, words: g.map((w) => ({ ...w, startMs: Math.max(w.startMs, start), endMs: Math.min(w.endMs, end) })) })
  })
  return out
}

/** Reparte los tiempos de un bloque cuando se edita su texto y cambia el número de palabras. */
export function retimeCue(item: CaptionItem, text: string): CaptionItem {
  const parts = text.split(/\s+/).map(cleanWord).filter(Boolean)
  if (!parts.length) return { ...item, words: [] }
  if (parts.length === item.words.length) return { ...item, words: item.words.map((w, i) => ({ ...w, text: parts[i]! })) }
  const step = item.durationMs / parts.length
  return {
    ...item,
    words: parts.map((p, i) => ({ text: p, startMs: Math.round(item.startMs + i * step), endMs: Math.round(item.startMs + (i + 1) * step) }))
  }
}

/** Corta en 1 o 2 líneas equilibradas (por número de caracteres). Devuelve índices de palabras por línea. */
export function cueLines(words: string[], maxChars = 16): number[][] {
  const idx = words.map((_, i) => i)
  const len = (a: number, b: number) => words.slice(a, b).join(' ').length
  if (words.length < 2 || len(0, words.length) <= maxChars) return [idx]
  let best = 1
  let bestCost = Infinity
  for (let k = 1; k < words.length; k++) {
    const cost = Math.max(len(0, k), len(k, words.length))
    if (cost < bestCost) {
      bestCost = cost
      best = k
    }
  }
  return [idx.slice(0, best), idx.slice(best)]
}

export interface CaptionLayout {
  /** Altura de línea en px (= Fontsize del ASS). */
  sizePx: number
  /** Tamaño "em" equivalente para el canvas (ctx.font). */
  emPx: number
  /** Línea base de cada línea (px del lienzo). */
  baselines: number[]
  /** Borde inferior del bloque (px) = PlayResY − MarginV. */
  bottom: number
  marginV: number
  outlinePx: number
  cx: number
}

export function captionLayout(style: CaptionStyle, lines: number): CaptionLayout {
  const f = CAPTION_FONTS[style.font]
  const sizePx = Math.max(8, Math.round(style.size * CANVAS.height))
  const bottom = Math.round(Math.min(1, Math.max(0.05, style.y)) * CANVAS.height)
  const asc = (sizePx * f.winAscent) / (f.winAscent + f.winDescent)
  const top = bottom - lines * sizePx
  return {
    sizePx,
    emPx: (sizePx * f.unitsPerEm) / (f.winAscent + f.winDescent),
    baselines: Array.from({ length: lines }, (_, i) => top + asc + i * sizePx),
    bottom,
    marginV: CANVAS.height - bottom,
    outlinePx: style.outline ? Math.max(2, Math.round(sizePx * 0.07)) : 0,
    cx: CANVAS.width / 2
  }
}

export interface CaptionFrame {
  startMs: number
  endMs: number
  /** Palabra activa (−1 = ninguna). En modo karaoke, todas las palabras < active+1 van resaltadas. */
  active: number
}

/** Intervalos de un bloque: uno por palabra (desde que empieza hasta que empieza la siguiente). */
export function captionFrames(item: CaptionItem, mode: CaptionMode): CaptionFrame[] {
  const end = item.startMs + item.durationMs
  if (mode === 'static' || !item.words.length) return [{ startMs: item.startMs, endMs: end, active: -1 }]
  const frames: CaptionFrame[] = []
  const first = item.words[0]!.startMs
  if (first > item.startMs + 10) frames.push({ startMs: item.startMs, endMs: first, active: -1 })
  item.words.forEach((w, i) => {
    const s = i === 0 ? Math.max(item.startMs, w.startMs) : w.startMs
    const e = item.words[i + 1]?.startMs ?? end
    if (e > s) frames.push({ startMs: s, endMs: e, active: i })
  })
  return frames
}

/** ¿Qué color lleva la palabra i en un fotograma? */
export function wordHighlighted(mode: CaptionMode, i: number, active: number): boolean {
  if (mode === 'highlight') return i === active
  if (mode === 'karaoke') return active >= 0 && i <= active
  return false
}

export function displayWord(style: CaptionStyle, w: string): string {
  return style.uppercase ? w.toLocaleUpperCase('es') : w
}

// ------------------------------------------------------------------ ASS

/** #rrggbb → &H00BBGGRR (ASS: alfa + BGR). */
export function assColor(hex: string): string {
  const r = hex.slice(1, 3)
  const g = hex.slice(3, 5)
  const b = hex.slice(5, 7)
  return `&H00${b}${g}${r}`.toUpperCase()
}

/** ms → h:mm:ss.cc (ASS usa centésimas). */
export function assTime(ms: number): string {
  const cs = Math.max(0, Math.round(ms / 10))
  const h = Math.floor(cs / 360000)
  const m = Math.floor((cs % 360000) / 6000)
  const s = Math.floor((cs % 6000) / 100)
  const c = cs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(c).padStart(2, '0')}`
}

/** Archivo ASS completo. Devuelve null si no hay subtítulos. */
export function buildAss(items: CaptionItem[], style: CaptionStyle): string | null {
  const cues = items.filter((c) => c.words.length)
  if (!cues.length) return null
  const f = CAPTION_FONTS[style.font]
  const lay1 = captionLayout(style, 1)
  const col = assColor(style.color)
  const hi = assColor(style.highlight)
  const head = [
    '[Script Info]',
    '; Generado por OBS Companion',
    'ScriptType: v4.00+',
    `PlayResX: ${CANVAS.width}`,
    `PlayResY: ${CANVAS.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Cap,${f.family},${lay1.sizePx},${col},${col},&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,${lay1.outlinePx},0,2,0,0,${lay1.marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text'
  ]
  const ev: string[] = []
  for (const c of cues) {
    const words = c.words.map((w) => displayWord(style, w.text))
    const lines = cueLines(words)
    for (const fr of captionFrames(c, style.mode)) {
      const text = lines
        .map((ln) =>
          ln
            .map((i) => (wordHighlighted(style.mode, i, fr.active) ? `{\\c${hi}&}${words[i]}{\\c${col}&}` : words[i]))
            .join(' ')
        )
        .join('\\N')
      ev.push(`Dialogue: 0,${assTime(fr.startMs)},${assTime(fr.endMs)},Cap,,0,0,0,,${text}`)
    }
  }
  return head.concat(ev).join('\n') + '\n'
}

// ------------------------------------------------------------------ escape para filtros de ffmpeg

/**
 * Escapa un valor (p. ej. una ruta de Windows) para ponerlo dentro de una opción de un filtro
 * en un grafo, siguiendo "Notes on filtergraph escaping" de ffmpeg-filters:
 *  1.º nivel (valor de la opción): \ ' :
 *  2.º nivel (descripción del grafo): \ ' [ ] , ;
 * No hace falta un 3.er nivel: el grafo va en archivo y ffmpeg se lanza sin shell.
 */
export function escapeFilterValue(v: string): string {
  const level1 = v.replace(/[\\':]/g, (c) => `\\${c}`)
  return level1.replace(/[\\'[\],;]/g, (c) => `\\${c}`)
}

// ------------------------------------------------------------------ validación

export function validateCaptionStyle(v: unknown): CaptionStyle {
  const d = defaultCaptionStyle()
  if (!v || typeof v !== 'object' || Array.isArray(v)) return d
  const o = v as Record<string, unknown>
  const color = (x: unknown, def: string) => (typeof x === 'string' && /^#[0-9a-fA-F]{6}$/.test(x) ? x.toLowerCase() : def)
  const n = (x: unknown, lo: number, hi: number, def: number) => (typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : def)
  return {
    preset: typeof o.preset === 'string' && /^[a-z0-9-]{1,30}$/.test(o.preset) ? o.preset : d.preset,
    font: CAPTION_FONT_IDS.includes(o.font as CaptionFontId) ? (o.font as CaptionFontId) : d.font,
    size: n(o.size, 0.02, 0.12, d.size),
    y: n(o.y, 0.1, 1, d.y),
    color: color(o.color, d.color),
    highlight: color(o.highlight, d.highlight),
    outline: o.outline !== false,
    uppercase: o.uppercase === true,
    maxWords: Math.round(n(o.maxWords, 1, 6, d.maxWords)),
    mode: o.mode === 'karaoke' || o.mode === 'static' ? o.mode : 'highlight'
  }
}
