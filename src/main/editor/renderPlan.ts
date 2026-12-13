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
import { effectExprs, filterChain } from '../../shared/editor/effects'
import { stickerBox, stickerExprs, type StickerItem } from '../../shared/editor/stickers'
import { BLUR_DOWNSCALE, composition, type Placement } from '../../shared/editor/geometry'
import { CANVAS, speedOf, timelineDuration, type AudioItem, type EditorProject, type VideoItem } from '../../shared/editor/model'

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
    g.push(`${segmentVideo(s, fps, p.source.durationMs)}[sv${i}]`)
    if (p.source.hasAudio) g.push(`${segmentAudio(s, 'sample_rates=48000:channel_layouts=stereo')}[sa${i}]`)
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
  // 2c) Glitch, viñeta y desenfoque (fase 6), también sólo al vídeo.
  const chain = filterChain(p.tracks.effects)
  if (chain) {
    g.push(`[${cur}]${chain}[ffx]`)
    cur = 'ffx'
  }

  // 2d) Memes y stickers (fase 6): entradas después de los audios.
  const audioItems: AudioItem[] = [...p.tracks.sfx, ...p.tracks.music]
  const stickerArgs: string[] = []
  p.tracks.stickers.forEach((st, k) => {
    const idx = 1 + audioItems.length + k
    stickerArgs.push(...stickerInputArgs(st, fps, inp.assetPath(st.asset)))
    const { chain: sc, size } = stickerChain(st, fps)
    g.push(`[${idx}:v]${sc}[st${k}]`)
    const e = stickerExprs(st, 't')
    const cx = Math.round(st.x * CANVAS.width)
    const cy = Math.round(st.y * CANVAS.height)
    g.push(
      `[${cur}][st${k}]overlay=x='${cx}+(${e.dx})-${size / 2}':y='${cy}+(${e.dy})-${size / 2}':eval=frame:eof_action=pass:enable='between(t,${sec(st.startMs)},${sec(st.startMs + st.durationMs)})'[so${k}]`
    )
    cur = `so${k}`
  })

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
  const items = audioItems
  const inputArgs: string[] = []
  items.forEach((a, i) => {
    inputArgs.push('-i', inp.assetPath(a.asset))
    g.push(`[${i + 1}:a]${audioItemChain(a)}[a${i}]`)
  })
  const nSfx = p.tracks.sfx.length
  const nMus = p.tracks.music.length
  const sfxPads = p.tracks.sfx.map((_, i) => `[a${i}]`)
  let src = '[asrc]'
  // Ducking del juego (fase 6): el audio del clip baja mientras suenan los efectos de sonido.
  if (nSfx && (p.sfxDucking ?? 0) > 0 && p.source.hasAudio) {
    g.push(nSfx > 1 ? `${sfxPads.join('')}amix=inputs=${nSfx}:duration=longest:normalize=0[sfxm]` : `${sfxPads[0]}anull[sfxm]`)
    g.push('[sfxm]asplit=2[sfxa][sfxc]')
    g.push(`[asrc][sfxc]${duckFilter(p.sfxDucking!)}[asrcd]`)
    src = '[asrcd]'
    sfxPads.splice(0, sfxPads.length, '[sfxa]')
  }
  // Ducking de la música: la música (mezclada) se comprime con el audio del clip como señal de control.
  const mixIn = [src, ...sfxPads]
  if (nMus && p.musicDucking > 0 && p.source.hasAudio) {
    const m = p.tracks.music.map((_, j) => `[a${nSfx + j}]`).join('')
    g.push(nMus > 1 ? `${m}amix=inputs=${nMus}:duration=longest:normalize=0[mus]` : `${m}anull[mus]`)
    g.push(`${src}asplit=2[asrcm][asc]`)
    mixIn[0] = '[asrcm]'
    g.push(`[mus][asc]${duckFilter(p.musicDucking)}[musd]`)
    mixIn.push('[musd]')
  } else mixIn.push(...p.tracks.music.map((_, j) => `[a${nSfx + j}]`))
  // Limitador al final: la suma nunca satura (-0,4 dBFS), sin cambiar el nivel general ni el retardo.
  if (items.length) g.push(`${mixIn.join('')}amix=inputs=${mixIn.length}:duration=first:normalize=0,${LIMITER}[aout]`)
  else g.push(`${src}anull[aout]`)

  const graph = g.join(';\n') + '\n'
  files.unshift({ name: GRAPH_FILE, content: graph })
  const args = [
    '-hide_banner',
    '-nostdin',
    '-y',
    '-i',
    inp.sourcePath,
    ...inputArgs,
    ...stickerArgs,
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

/** alimiter (ffmpeg -h filter=alimiter): sin auto-nivel y compensando el retardo de anticipación. */
export const LIMITER = 'alimiter=limit=0.95:level=0:latency=1'

/** atempo admite 0,5..100 por instancia: 0,25 = atempo=0.5,atempo=0.5. */
export function atempoChain(speed: number): string {
  const parts: number[] = []
  let s = speed
  while (s < 0.5 - 1e-9) {
    parts.push(0.5)
    s /= 0.5
  }
  while (s > 2 + 1e-9) {
    parts.push(2)
    s /= 2
  }
  parts.push(Number(s.toFixed(6)))
  return parts.map((x) => `atempo=${x}`).join(',')
}

/** Vídeo de un segmento: normal, a otra velocidad o fotograma congelado (speed 0). */
export function segmentVideo(s: VideoItem, fps: number, sourceMs: number): string {
  const sp = speedOf(s)
  if (sp === 0) {
    const at = Math.max(0, Math.min(s.inMs, sourceMs - 100))
    return `[0:v]trim=start=${sec(at)}:duration=0.5,setpts=PTS-STARTPTS,fps=${fps},trim=end_frame=1,tpad=stop_mode=clone:stop_duration=${sec(s.durationMs)},trim=duration=${sec(s.durationMs)},setpts=PTS-STARTPTS,format=yuv420p`
  }
  if (sp === 1) return `[0:v]trim=start=${sec(s.inMs)}:duration=${sec(s.durationMs)},setpts=PTS-STARTPTS,fps=${fps},format=yuv420p`
  return `[0:v]trim=start=${sec(s.inMs)}:duration=${sec(s.durationMs * sp)},setpts=(PTS-STARTPTS)/${sp},fps=${fps},trim=duration=${sec(s.durationMs)},format=yuv420p`
}

/** Audio de un segmento con el mismo tiempo que su vídeo (silencio si está congelado). */
export function segmentAudio(s: VideoItem, fmt: string): string {
  const sp = speedOf(s)
  if (sp === 0) return `anullsrc=r=48000:cl=stereo,atrim=duration=${sec(s.durationMs)},aformat=${fmt}`
  const base = `[0:a]atrim=start=${sec(s.inMs)}:duration=${sec(s.durationMs * sp)},asetpts=PTS-STARTPTS,aformat=${fmt}`
  return sp === 1 ? base : `${base},${atempoChain(sp)}`
}

/** Cadena de un audio (efecto de sonido o música): recorte, velocidad, volumen, fundidos y retraso. */
export function audioItemChain(a: AudioItem): string {
  const sp = speedOf(a)
  const f: string[] = [`atrim=start=${sec(a.inMs)}:duration=${sec(a.durationMs * sp)}`, 'asetpts=PTS-STARTPTS', 'aformat=sample_rates=48000:channel_layouts=stereo']
  if (sp !== 1) f.push(atempoChain(sp))
  f.push(`volume=${a.volume.toFixed(3)}`)
  const fi = Math.min(a.fadeInMs ?? 0, a.durationMs)
  const fo = Math.min(a.fadeOutMs ?? 0, a.durationMs)
  if (fi > 0) f.push(`afade=t=in:st=0:d=${sec(fi)}`)
  if (fo > 0) f.push(`afade=t=out:st=${sec(a.durationMs - fo)}:d=${sec(fo)}`)
  f.push(`adelay=delays=${Math.round(a.startMs)}:all=1`)
  return f.join(',')
}

/** Argumentos de entrada de un sticker: PNG en bucle o WebM con alfa (decodificado con libvpx-vp9). */
export function stickerInputArgs(st: StickerItem, fps: number, path: string): string[] {
  if (st.media === 'imagen') return ['-loop', '1', '-framerate', String(fps), '-t', sec(st.durationMs + 100), '-i', path]
  return ['-stream_loop', '-1', '-t', sec((st.durationMs + 100) * st.speed), '-c:v', 'libvpx-vp9', '-i', path]
}

/** Filtros de un sticker hasta la caja final (tamaño fijo `size`), con tiempos de la línea de tiempo. */
export function stickerChain(st: StickerItem, fps: number): { chain: string; size: number } {
  const b = stickerBox(st)
  const e = stickerExprs(st, 't')
  const S = sec(st.startMs)
  const f: string[] = ['format=rgba', st.speed === 1 ? `setpts=PTS-STARTPTS+${S}/TB` : `setpts=(PTS-STARTPTS)/${st.speed}+${S}/TB`, `fps=${fps}`]
  f.push(`scale=w='max(2,2*trunc(${b.w}*(${e.k})/2))':h='max(2,2*trunc(${b.h}*(${e.k})/2))':eval=frame:flags=bicubic`)
  f.push(`pad=w=${b.box}:h=${b.box}:x=(ow-iw)/2:y=(oh-ih)/2:eval=frame:color=black@0`)
  let size = b.box
  if (st.rotation !== 0) {
    f.push(`rotate=a=${((st.rotation * Math.PI) / 180).toFixed(6)}:c=none:ow=${b.rot}:oh=${b.rot}`)
    size = b.rot
  }
  if (st.opacity < 1) f.push(`colorchannelmixer=aa=${st.opacity.toFixed(4)}`)
  const fi = Math.min(st.fadeInMs, st.durationMs)
  const fo = Math.min(st.fadeOutMs, st.durationMs)
  if (fi > 0) f.push(`fade=t=in:st=${S}:d=${sec(fi)}:alpha=1`)
  if (fo > 0) f.push(`fade=t=out:st=${sec(st.startMs + st.durationMs - fo)}:d=${sec(fo)}:alpha=1`)
  return { chain: f.join(','), size }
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
  const parts = segs.map((s, i) => `${segmentAudio(s, 'sample_rates=48000:channel_layouts=stereo')}[s${i}]`)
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
