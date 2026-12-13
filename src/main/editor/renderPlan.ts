/**
 * buildRenderPlan: función pura que convierte un proyecto en los argumentos de ffmpeg y el
 * grafo de filtros (que se pasa en archivo con `-/filter_complex`, ffmpeg ≥ 7; la antigua
 * opción `-filter_complex_script` ya no existe en ffmpeg 9).
 *
 * El grafo nunca contiene rutas: ffmpeg se ejecuta con la carpeta del trabajo como directorio
 * actual y la fuente y los textos se referencian por nombres simples (font.ttf, t0.txt). Así no hay
 * que escapar rutas de Windows ni de usuarios con caracteres raros.
 */
import { buildAss, escapeFilterValue } from '../../shared/editor/captions'
import { effectExprs } from '../../shared/editor/effects'
import { BLUR_DOWNSCALE, composition, type Placement } from '../../shared/editor/geometry'
import { CANVAS, timelineDuration, type AudioItem, type EditorProject } from '../../shared/editor/model'

export type VideoEncoder = 'libx264' | 'h264_videotoolbox' | 'h264_mf'

export interface RenderInputs {
  sourcePath: string
  /** Ruta absoluta de un recurso de audio del proyecto. */
  assetPath: (asset: string) => string
  /** true si la carpeta de trabajo tendrá font.ttf (sin fuente no se dibujan textos). */
  hasFont: boolean
  /**
   * Carpeta con las fuentes de los subtítulos (resources/fonts de la app). Es la única ruta que
   * entra en el grafo, escapada con escapeFilterValue (puede ser "C:\\Program Files\\…").
   */
  fontsDir?: string | null
  encoder: VideoEncoder
  outPath: string
}

export interface RenderPlan {
  args: string[]
  graph: string
  /** Archivos que hay que escribir en la carpeta de trabajo antes de lanzar ffmpeg. */
  files: { name: string; content: string }[]
  durationMs: number
  fps: number
  warnings: string[]
}

export const GRAPH_FILE = 'graph.txt'
export const FONT_FILE = 'font.ttf'
export const ASS_FILE = 'subs.ass'

const sec = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(3)
const hex = (c: string): string => `0x${c.slice(1).toLowerCase()}`

/** 29,97 → 30; 59,94 → 60; nunca más de 60. */
export function outputFps(src: number): number {
  if (src >= 45) return 60
  if (src >= 20) return 30
  return Math.max(1, Math.round(src))
}

/** Máscara circular (elipse inscrita) con geq. Las comas van entre comillas simples. */
function circleMask(): string {
  const a = "if(lte(pow((X+0.5-W/2)/(W/2),2)+pow((Y+0.5-H/2)/(H/2),2),1),255,0)"
  return `format=yuva420p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='${a}'`
}

function cropScale(pl: Placement): string {
  const { crop, out } = pl
  return `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${out.w}:${out.h}:flags=bicubic,setsar=1`
}

export function encoderArgs(e: VideoEncoder): string[] {
  if (e === 'libx264') return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20']
  if (e === 'h264_videotoolbox') return ['-c:v', 'h264_videotoolbox', '-b:v', '12M']
  return ['-c:v', 'h264_mf', '-b:v', '12M']
}

export function buildRenderPlan(p: EditorProject, inp: RenderInputs): RenderPlan {
  const comp = composition(p)
  const total = timelineDuration(p)
  const T = sec(total)
  const fps = outputFps(p.source.fps)
  const warnings: string[] = []
  const g: string[] = []
  const segs = p.tracks.video

  // 1) Segmentos del vídeo original, en orden, y concatenación.
  segs.forEach((s, i) => {
    g.push(`[0:v]trim=start=${sec(s.inMs)}:duration=${sec(s.durationMs)},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p[sv${i}]`)
    if (p.source.hasAudio) g.push(`[0:a]atrim=start=${sec(s.inMs)}:duration=${sec(s.durationMs)},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo[sa${i}]`)
  })
  if (segs.length === 1) {
    g.push('[sv0]null[vcat]')
    if (p.source.hasAudio) g.push('[sa0]anull[acat]')
  } else {
    const pads = segs.map((_, i) => (p.source.hasAudio ? `[sv${i}][sa${i}]` : `[sv${i}]`)).join('')
    g.push(`${pads}concat=n=${segs.length}:v=1:a=${p.source.hasAudio ? 1 : 0}${p.source.hasAudio ? '[vcat][acat]' : '[vcat]'}`)
  }

  // 2) Composición 9:16: fondo + capas (de abajo arriba).
  const blur = comp.background.kind === 'blur'
  const users = (blur ? 1 : 0) + comp.layers.length
  const copies = Array.from({ length: users }, (_, i) => `[c${i}]`)
  if (users === 0) g.push('[vcat]nullsink')
  else if (users === 1) g.push(`[vcat]null${copies[0]}`)
  else g.push(`[vcat]split=${users}${copies.join('')}`)
  let next = 0
  if (blur) {
    const r = comp.background.blur.boxRadius
    const sw = CANVAS.width / BLUR_DOWNSCALE
    const sh = CANVAS.height / BLUR_DOWNSCALE
    const { crop } = comp.background.placement
    g.push(`[c${next++}]crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},scale=${sw}:${sh},boxblur=${r}:2,scale=${CANVAS.width}:${CANVAS.height}:flags=bilinear,setsar=1[base]`)
  } else {
    g.push(`color=c=${hex(comp.background.color)}:s=${CANVAS.width}x${CANVAS.height}:r=${fps}:d=${T},format=yuv420p[base]`)
  }
  let cur = 'base'
  comp.layers.forEach((pl, i) => {
    g.push(`[c${next++}]${cropScale(pl)}${pl.shape === 'circle' ? `,${circleMask()}` : ''}[l${i}]`)
    g.push(`[${cur}][l${i}]overlay=x=${pl.out.x}:y=${pl.out.y}:eof_action=pass[o${i}]`)
    cur = `o${i}`
  })

  // 2b) Zoom de impacto y vibración: sólo al vídeo compuesto (los subtítulos y textos no se mueven).
  // zoompan (d=1: un fotograma de salida por cada uno de entrada); x/y en px del lienzo sin ampliar.
  const fx = effectExprs(p.tracks.effects, 'in_time')
  if (fx) {
    const org = (d: 'iw' | 'ih', off: string) => `'max(0,min(${d}*zoom-${d},(${d}*zoom-${d})/2+(${off})))/zoom'`
    g.push(`[${cur}]zoompan=z='${fx.zoom}':x=${org('iw', fx.dx)}:y=${org('ih', fx.dy)}:d=1:s=${CANVAS.width}x${CANVAS.height}:fps=${fps},setsar=1[fx]`)
    cur = 'fx'
  }

  // 3) Subtítulos con libass (debajo de los textos, que suelen ser títulos).
  const files: RenderPlan['files'] = []
  const ass = buildAss(p.tracks.subtitles, p.captions)
  if (ass && !inp.fontsDir) warnings.push('No se encontraron las fuentes de los subtítulos: no se incluirán.')
  if (ass && inp.fontsDir) {
    files.push({ name: ASS_FILE, content: ass })
    g.push(`[${cur}]subtitles=filename=${ASS_FILE}:fontsdir=${escapeFilterValue(inp.fontsDir)}[cap]`)
    cur = 'cap'
  }

  // 4) Textos (una línea): centrados en x, línea base a cy + 0,35·tamaño (igual que la vista previa).
  if (comp.texts.length && !inp.hasFont) warnings.push('No se encontró la fuente: los textos no se incluirán.')
  if (inp.hasFont) {
    comp.texts.forEach((t, i) => {
      const name = `t${i}.txt`
      files.push({ name, content: t.text })
      const border = t.outlinePx ? `:borderw=${t.outlinePx}:bordercolor=black` : ''
      g.push(
        `[${cur}]drawtext=fontfile=${FONT_FILE}:textfile=${name}:expansion=none:fontsize=${t.fontPx}:fontcolor=${hex(t.color)}${border}` +
          `:x=${t.cx}-text_w/2:y=${t.cy + Math.round(t.fontPx * 0.35)}:y_align=baseline:enable='between(t,${sec(t.startMs)},${sec(t.endMs)})'[x${i}]`
      )
      cur = `x${i}`
    })
  }
  // 4b) Flash: capa blanca con opacidad = intensidad que se desvanece linealmente (por encima de todo).
  p.tracks.effects
    .filter((e) => e.kind === 'flash')
    .forEach((e, i) => {
      const s0 = sec(e.startMs)
      g.push(`color=c=white@${e.intensity.toFixed(3)}:s=${CANVAS.width}x${CANVAS.height}:r=${fps}:d=${T},format=yuva420p,fade=t=out:st=${s0}:d=${sec(e.durationMs)}:alpha=1[fw${i}]`)
      g.push(`[${cur}][fw${i}]overlay=x=0:y=0:eof_action=pass:enable='between(t,${s0},${sec(e.startMs + e.durationMs)})'[fl${i}]`)
      cur = `fl${i}`
    })
  g.push(`[${cur}]format=yuv420p[vout]`)

  // 5) Audio: original (con volumen) + efectos de sonido + música.
  if (p.source.hasAudio) g.push(`[acat]volume=${p.sourceVolume.toFixed(3)}[asrc]`)
  else g.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${T}[asrc]`)
  const items: AudioItem[] = [...p.tracks.sfx, ...p.tracks.music]
  const inputArgs: string[] = []
  items.forEach((a, i) => {
    inputArgs.push('-i', inp.assetPath(a.asset))
    g.push(
      `[${i + 1}:a]atrim=start=${sec(a.inMs)}:duration=${sec(a.durationMs)},asetpts=PTS-STARTPTS,aformat=sample_rates=48000:channel_layouts=stereo,` +
        `volume=${a.volume.toFixed(3)},adelay=delays=${Math.round(a.startMs)}:all=1[a${i}]`
    )
  })
  // Ducking: la música (mezclada) se comprime con el audio del clip como señal de control.
  const nSfx = p.tracks.sfx.length
  const nMus = p.tracks.music.length
  const mixIn = ['[asrc]', ...p.tracks.sfx.map((_, i) => `[a${i}]`)]
  if (nMus && p.musicDucking > 0 && p.source.hasAudio) {
    const m = p.tracks.music.map((_, j) => `[a${nSfx + j}]`).join('')
    g.push(nMus > 1 ? `${m}amix=inputs=${nMus}:duration=longest:normalize=0[mus]` : `${m}anull[mus]`)
    g.push('[asrc]asplit=2[asrcm][asc]')
    mixIn[0] = '[asrcm]'
    g.push(`[mus][asc]${duckFilter(p.musicDucking)}[musd]`)
    mixIn.push('[musd]')
  } else mixIn.push(...p.tracks.music.map((_, j) => `[a${nSfx + j}]`))
  if (items.length) g.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=first:normalize=0[aout]`)
  else g.push('[asrc]anull[aout]')

  const graph = g.join(';\n') + '\n'
  files.unshift({ name: GRAPH_FILE, content: graph })
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    inp.sourcePath,
    ...inputArgs,
    '-/filter_complex',
    GRAPH_FILE,
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    ...encoderArgs(inp.encoder),
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '160k',
    '-ar',
    '48000',
    '-t',
    T,
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    inp.outPath
  ]
  return { args, graph, files, durationMs: total, fps, warnings }
}

/**
 * sidechaincompress (ffmpeg -h filter=sidechaincompress): entrada 0 = música, 1 = control (voz/juego).
 * amount 0..1 → ratio 2..20 y umbral algo más bajo cuanto más fuerte; ataque rápido y suelta suave.
 */
export function duckFilter(amount: number): string {
  const ratio = (2 + 18 * amount).toFixed(2)
  const threshold = (0.06 - 0.04 * amount).toFixed(4)
  return `sidechaincompress=threshold=${threshold}:ratio=${ratio}:attack=20:release=400:makeup=1`
}

/** Argumentos del proxy de ~540p para la vista previa (GOP corto para que el scrubbing sea fluido). */
export function proxyArgs(source: string, out: string, hasAudio: boolean, encoder: VideoEncoder = 'libx264'): string[] {
  const venc = encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '28'] : ['-c:v', encoder, '-b:v', '2M']
  return [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    source,
    '-map',
    '0:v:0',
    ...(hasAudio ? ['-map', '0:a:0'] : []),
    '-vf',
    "scale=-2:'min(540,ih)'",
    ...venc,
    '-g',
    '15',
    '-pix_fmt',
    'yuv420p',
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '96k'] : []),
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    out
  ]
}

/** Lee el progreso de `-progress pipe:1` (out_time_us / out_time_ms están en microsegundos). */
export function parseProgress(chunk: string): number | null {
  let us: number | null = null
  for (const line of chunk.split(/\r?\n/)) {
    const m = /^out_time_(?:us|ms)=(\d+)/.exec(line)
    if (m) us = Number(m[1])
  }
  return us === null ? null : us / 1000
}

/**
 * Audio de la línea de tiempo (segmentos del original, en orden) a WAV PCM 16 bits mono 16 kHz,
 * que es lo que espera Whisper. Así los tiempos de las palabras ya son tiempos de la línea de tiempo.
 */
export function transcribeAudioArgs(p: EditorProject, sourcePath: string, out: string): string[] {
  const segs = p.tracks.video
  const parts = segs.map((s, i) => `[0:a]atrim=start=${sec(s.inMs)}:duration=${sec(s.durationMs)},asetpts=PTS-STARTPTS[s${i}]`)
  const graph = segs.length === 1 ? `${parts[0]!.replace(/\[s0\]$/, '')}[a]` : `${parts.join(';')};${segs.map((_, i) => `[s${i}]`).join('')}concat=n=${segs.length}:v=0:a=1[a]`
  return ['-hide_banner', '-nostdin', '-y', '-i', sourcePath, '-filter_complex', graph, '-map', '[a]', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-progress', 'pipe:1', '-nostats', out]
}

// ------------------------------------------------------------------ momentos (grabaciones largas)

export const SCENES_FILE = 'scenes.txt'
/** Frecuencia del audio de análisis (sólo se mide el volumen). */
export const SCAN_RATE = 8000

/**
 * Una sola pasada sobre la grabación: vídeo reducido (4 fps, 160 px) por `scdet` → tiempos de
 * cambio de escena en scenes.txt (metadata=print); audio mono 8 kHz PCM s16 por stdout.
 */
export function scanArgs(vod: string, hasAudio: boolean): string[] {
  return [
    '-hide_banner',
    '-nostdin',
    '-i',
    vod,
    '-filter_complex',
    `[0:v:0]fps=4,scale=160:-2,scdet=threshold=10,metadata=print:key=lavfi.scd.time:file=${SCENES_FILE}[v]`,
    '-map',
    '[v]',
    '-f',
    'null',
    '-',
    ...(hasAudio ? ['-map', '0:a:0', '-ac', '1', '-ar', String(SCAN_RATE), '-f', 's16le', 'pipe:1'] : [])
  ]
}

/** Lee el tiempo procesado de las líneas de estado de ffmpeg ("time=00:01:02.33"). */
export function parseStatsTime(chunk: string): number | null {
  let last: number | null = null
  for (const m of chunk.matchAll(/time=(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/g)) last = (Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])) * 1000
  return last
}

/** Recorte con recodificación (preciso al fotograma: -ss antes de -i y transcodificando). */
export function cutArgs(vod: string, startMs: number, durMs: number, encoder: VideoEncoder, out: string): string[] {
  const venc = encoder === 'libx264' ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18'] : encoderArgs(encoder)
  return ['-hide_banner', '-nostdin', '-y', '-ss', sec(startMs), '-i', vod, '-t', sec(durMs), '-map', '0:v:0', '-map', '0:a:0?', ...venc, '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', out]
}

export function thumbArgs(vod: string, atMs: number, out: string): string[] {
  return ['-hide_banner', '-nostdin', '-y', '-ss', sec(atMs), '-i', vod, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', out]
}

/** Audio de un tramo para buscar palabras clave (WAV 16 kHz mono para Whisper). */
export function windowAudioArgs(vod: string, startMs: number, durMs: number, out: string): string[] {
  return ['-hide_banner', '-nostdin', '-y', '-ss', sec(startMs), '-i', vod, '-t', sec(durMs), '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', out]
}
