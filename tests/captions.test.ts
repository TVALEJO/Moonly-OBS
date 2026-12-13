/**
 * Subtítulos: bloques, líneas, fotogramas de palabra activa, ASS, escape de rutas (Windows incluido)
 * y, con ffmpeg real, que libass coloca el texto donde dice captionLayout (lo que dibuja la vista previa).
 */
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  assColor,
  assTime,
  buildAss,
  buildCues,
  CAPTION_FONTS,
  CAPTION_FONT_IDS,
  captionFrames,
  captionLayout,
  cueLines,
  defaultCaptionStyle,
  escapeFilterValue,
  retimeCue,
  validateCaptionStyle,
  type CaptionItem
} from '../src/shared/editor/captions'
import { ffmpegCandidates } from '../src/main/editor/service'

const FONTS_DIR = resolve(__dirname, '../resources/fonts')
const ffmpeg = ffmpegCandidates(process.platform, process.env.PATH, process.env.HOME).find((f) => existsSync(f))
let n = 0
const nid = () => `c${++n}`

function ttfMetrics(file: string) {
  const b = readFileSync(file)
  const tables: Record<string, number> = {}
  for (let i = 0; i < b.readUInt16BE(4); i++) tables[b.toString('latin1', 12 + 16 * i, 16 + 16 * i)] = b.readUInt32BE(20 + 16 * i)
  const os2 = tables['OS/2']!
  return {
    unitsPerEm: b.readUInt16BE(tables.head! + 18),
    winAscent: b.readUInt16BE(os2 + 74),
    winDescent: b.readUInt16BE(os2 + 76),
    capHeight: b.readInt16BE(os2 + 88)
  }
}

describe('Subtítulos: fuentes incluidas', () => {
  it('las métricas de la tabla coinciden con los archivos y hay licencia OFL', () => {
    for (const id of CAPTION_FONT_IDS) {
      const f = CAPTION_FONTS[id]
      const m = ttfMetrics(join(FONTS_DIR, f.file))
      expect({ upm: m.unitsPerEm, a: m.winAscent, d: m.winDescent }).toEqual({ upm: f.unitsPerEm, a: f.winAscent, d: f.winDescent })
    }
    for (const lic of ['OFL-anton.txt', 'OFL-archivoblack.txt', 'OFL-bangers.txt', 'OFL-bebasneue.txt']) {
      expect(readFileSync(join(FONTS_DIR, lic), 'utf8')).toContain('SIL Open Font License')
    }
  })
})

describe('Subtítulos: bloques y tiempos', () => {
  const words = [
    { w: 'Hola', s: 0, e: 0.2 },
    { w: 'a', s: 0.2, e: 0.36 },
    { w: 'todos,', s: 0.36, e: 0.54 },
    { w: 'bienvenidos', s: 0.92, e: 1.42 },
    { w: 'a', s: 1.42, e: 1.6 },
    { w: 'la', s: 1.6, e: 1.68 },
    { w: 'partida.', s: 1.68, e: 2.2 },
    { w: '{\\b1}mirad', s: 3.5, e: 3.9 }
  ]
  it('agrupa por número de palabras, pausas y fin de frase, sin solapes', () => {
    const cues = buildCues(words, 3, 10_000, nid)
    expect(cues.map((c) => c.words.map((w) => w.text).join(' '))).toEqual(['Hola a todos,', 'bienvenidos a la', 'partida.', 'mirad'])
    for (let i = 1; i < cues.length; i++) expect(cues[i]!.startMs).toBeGreaterThanOrEqual(cues[i - 1]!.startMs + cues[i - 1]!.durationMs)
    // Las etiquetas ASS de la transcripción no llegan al archivo.
    expect(cues[3]!.words[0]!.text).toBe('mirad')
    // Se corta al final del vídeo.
    const short = buildCues(words, 3, 1000, nid)
    expect(short.every((c) => c.startMs + c.durationMs <= 1000)).toBe(true)
  })
  it('al editar el texto reparte los tiempos si cambia el número de palabras', () => {
    const c: CaptionItem = { id: 'x', startMs: 1000, durationMs: 900, words: [{ text: 'uno', startMs: 1000, endMs: 1300 }, { text: 'dos', startMs: 1300, endMs: 1900 }] }
    expect(retimeCue(c, 'UNO DOS').words.map((w) => [w.text, w.startMs])).toEqual([['UNO', 1000], ['DOS', 1300]])
    expect(retimeCue(c, 'a b c').words.map((w) => [w.startMs, w.endMs])).toEqual([[1000, 1300], [1300, 1600], [1600, 1900]])
  })
  it('líneas equilibradas y fotogramas de palabra activa', () => {
    expect(cueLines(['corto'])).toEqual([[0]])
    expect(cueLines(['bienvenidos', 'a', 'la', 'partida'])).toEqual([[0], [1, 2, 3]])
    expect(cueLines(['mirad', 'esta', 'jugada', 'increíble'])).toEqual([[0, 1], [2, 3]])
    const c: CaptionItem = { id: 'x', startMs: 0, durationMs: 1000, words: [{ text: 'a', startMs: 100, endMs: 300 }, { text: 'b', startMs: 400, endMs: 800 }] }
    expect(captionFrames(c, 'highlight')).toEqual([
      { startMs: 0, endMs: 100, active: -1 },
      { startMs: 100, endMs: 400, active: 0 },
      { startMs: 400, endMs: 1000, active: 1 }
    ])
    expect(captionFrames(c, 'static')).toEqual([{ startMs: 0, endMs: 1000, active: -1 }])
  })
  it('valida el estilo con valores por defecto seguros', () => {
    expect(validateCaptionStyle(undefined)).toEqual(defaultCaptionStyle())
    const s = validateCaptionStyle({ font: 'otra', size: 9, color: 'red', maxWords: 40, mode: 'x' })
    expect(s.font).toBe('archivo')
    expect(s.size).toBe(0.12)
    expect(s.color).toBe('#ffffff')
    expect(s.maxWords).toBe(6)
    expect(s.mode).toBe('highlight')
  })
})

describe('Subtítulos: ASS', () => {
  it('genera estilo, tiempos y colores de palabra activa', () => {
    expect(assColor('#ffd400')).toBe('&H0000D4FF')
    expect(assTime(3_723_456)).toBe('1:02:03.46')
    const st = { ...defaultCaptionStyle(), uppercase: true }
    const ass = buildAss([{ id: 'x', startMs: 0, durationMs: 1000, words: [{ text: 'hola', startMs: 0, endMs: 500 }, { text: 'qué', startMs: 500, endMs: 1000 }] }], st)!
    expect(ass).toContain('PlayResX: 1080')
    expect(ass).toContain('WrapStyle: 2')
    const lay = captionLayout(st, 1)
    expect(ass).toContain(`Style: Cap,Archivo Black,${lay.sizePx},&H00FFFFFF,`)
    expect(ass).toContain(`,1,${lay.outlinePx},0,2,0,0,${lay.marginV},1`)
    expect(ass).toContain('Dialogue: 0,0:00:00.00,0:00:00.50,Cap,,0,0,0,,{\\c&H0000D4FF&}HOLA{\\c&H00FFFFFF&} QUÉ')
    expect(ass).toContain('Dialogue: 0,0:00:00.50,0:00:01.00,Cap,,0,0,0,,HOLA {\\c&H0000D4FF&}QUÉ{\\c&H00FFFFFF&}')
    expect(buildAss([], st)).toBeNull()
  })
})

describe('Subtítulos: escape de rutas en el grafo', () => {
  it('sigue el ejemplo de la documentación de ffmpeg', () => {
    expect(escapeFilterValue("this is a 'string': may contain one, or more, special characters")).toBe(
      "this is a \\\\\\'string\\\\\\'\\\\: may contain one\\, or more\\, special characters"
    )
  })
  it('rutas de Windows con unidad, espacios y tildes', () => {
    expect(escapeFilterValue('C:\\Program Files\\Moonly OBS\\resources\\fonts')).toBe('C\\\\:\\\\\\\\Program Files\\\\\\\\Moonly OBS\\\\\\\\resources\\\\\\\\fonts')
    expect(escapeFilterValue('C:\\Users\\José Ñúñez\\AppData\\fonts')).toBe('C\\\\:\\\\\\\\Users\\\\\\\\José Ñúñez\\\\\\\\AppData\\\\\\\\fonts')
    expect(escapeFilterValue('D:/Vídeos/[clips], nuevos;x')).toBe('D\\\\:/Vídeos/\\[clips\\]\\, nuevos\\;x')
  })
})

describe.skipIf(!ffmpeg)('Subtítulos: libass real coincide con la vista previa', () => {
  const work = mkdtempSync(join(tmpdir(), 'oc-caps-'))
  // Carpeta de fuentes con todo lo que hay que escapar: espacios, tildes, comilla, coma, corchetes, ';' y ':'.
  // ":" no se puede usar en un nombre de carpeta de Windows (allí los dos puntos los pone la unidad, "C:").
  const fontsDir = join(work, process.platform === 'win32' ? "Fuentes ñandú 'x' [1], a;b C" : "Fuentes ñandú 'x' [1], a;b: C")
  mkdirSync(fontsDir, { recursive: true })
  for (const id of CAPTION_FONT_IDS) copyFileSync(join(FONTS_DIR, CAPTION_FONTS[id].file), join(fontsDir, CAPTION_FONTS[id].file))

  /** Caja de los píxeles claros de un fotograma 1080×1920 en escala de grises. */
  function bbox(buf: Buffer) {
    let x0 = 1e9, y0 = 1e9, x1 = -1, y1 = -1
    for (let y = 0; y < 1920; y++)
      for (let x = 0; x < 1080; x++)
        if (buf[y * 1080 + x]! > 128) {
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
    return { x0, y0, x1, y1 }
  }

  it.each(CAPTION_FONT_IDS)('fuente %s: línea base, altura de mayúsculas y centrado', (font) => {
    const style = { ...defaultCaptionStyle(), font, outline: false, size: 0.06, y: 0.7, mode: 'static' as const }
    const ass = buildAss([{ id: 'x', startMs: 0, durationMs: 1000, words: [{ text: 'HHHH', startMs: 0, endMs: 1000 }] }], style)!
    writeFileSync(join(work, 'subs.ass'), ass)
    writeFileSync(join(work, 'g.txt'), `color=c=black:s=1080x1920:d=1,subtitles=filename=subs.ass:fontsdir=${escapeFilterValue(fontsDir)},format=gray[v]`)
    const out = execFileSync(ffmpeg!, ['-v', 'error', '-/filter_complex', 'g.txt', '-map', '[v]', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { cwd: work, maxBuffer: 1 << 26 })
    const b = bbox(out)
    const lay = captionLayout(style, 1)
    const f = CAPTION_FONTS[font]
    const cap = (ttfMetrics(join(FONTS_DIR, f.file)).capHeight * lay.emPx) / f.unitsPerEm
    const base = lay.baselines[0]!
    expect(Math.abs(b.y1 + 1 - base)).toBeLessThanOrEqual(2)
    expect(Math.abs(b.y0 - (base - cap))).toBeLessThanOrEqual(2)
    // Centrado por avance (como el canvas); Bangers es inclinada y su caja visual se desplaza unos px.
    expect(Math.abs((b.x0 + b.x1 + 1) / 2 - 540)).toBeLessThanOrEqual(5)
  })
})

describe('Subtítulos: operaciones de la línea de tiempo', () => {
  it('mover un bloque desplaza sus palabras; recortar y dividir reparten las palabras', async () => {
    const { createProject } = await import('../src/shared/editor/model')
    const { moveItem, splitAt, trimItem } = await import('../src/shared/editor/templates')
    let p = createProject('0123456789abcdef', 'x', { clip: '/c.mp4', width: 1280, height: 720, durationMs: 10_000, fps: 30, hasAudio: true })
    const cue: CaptionItem = { id: 'c1', startMs: 1000, durationMs: 1000, words: [{ text: 'uno', startMs: 1000, endMs: 1400 }, { text: 'dos', startMs: 1500, endMs: 1900 }] }
    p = { ...p, tracks: { ...p.tracks, subtitles: [cue] } }
    const moved = moveItem(p, 'subtitles', 'c1', 3000).tracks.subtitles[0]!
    expect(moved.words.map((w) => [w.startMs, w.endMs])).toEqual([[3000, 3400], [3500, 3900]])
    const parts = splitAt(p, 'subtitles', 'c1', 1450).tracks.subtitles
    expect(parts.map((c) => c.words.map((w) => w.text))).toEqual([['uno'], ['dos']])
    const trimmed = trimItem(p, 'subtitles', 'c1', 'end', -400).tracks.subtitles[0]!
    expect(trimmed.words.map((w) => w.text)).toEqual(['uno'])
  })
})
