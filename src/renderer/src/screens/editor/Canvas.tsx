/**
 * Vista previa 9:16 y vista de la fuente. Dibujan con `composition()`, la MISMA función que usa
 * buildRenderPlan, así que lo que ves es lo que se exporta.
 */
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from 'react'
import { cropOrigin, effectFrame, filterFrame, vignetteFactor, type FilterFx } from '@shared/editor/effects'
import { stickerBox, stickerFrame, type StickerItem } from '@shared/editor/stickers'
import { composition, type Placement } from '@shared/editor/geometry'
import { rectGuides, resizeRect, snapRectMove } from '@shared/editor/history'
import { CANVAS, clamp, type EditorProject, type Layer, type Rect } from '@shared/editor/model'
import { CAPTION_FONT_IDS, captionFrames, captionLayout, cueLines, displayWord, wordHighlighted, type CaptionFontId } from '@shared/editor/captions'

export const FONT_FAMILY = 'OCEditorFont'
const PREVIEW_SCALE = 0.5 // lienzo interno 540×960

/** Arrastre con captura de puntero: dx/dy en píxeles de pantalla desde el inicio. */
export function startDrag(e: RPointerEvent, onMove: (dx: number, dy: number, ev: PointerEvent) => void, onEnd?: () => void): void {
  e.preventDefault()
  e.stopPropagation()
  const el = e.currentTarget as HTMLElement
  const x0 = e.clientX
  const y0 = e.clientY
  el.setPointerCapture(e.pointerId)
  const move = (ev: PointerEvent) => onMove(ev.clientX - x0, ev.clientY - y0, ev)
  const up = () => {
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
    onEnd?.()
  }
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
}

let fontPromise: Promise<boolean> | null = null
/** Carga la misma fuente que usa ffmpeg (drawtext) para que el texto mida igual. */
export function loadEditorFont(): Promise<boolean> {
  fontPromise ??= new FontFace(FONT_FAMILY, 'url(oc-media://font/default)')
    .load()
    .then((f) => {
      document.fonts.add(f)
      return true
    })
    .catch(() => false)
  return fontPromise
}

const capFamily = (id: CaptionFontId) => `OCCap-${id}`
let capFontsPromise: Promise<boolean> | null = null
/** Carga las fuentes OFL de los subtítulos (las mismas que usa libass al exportar). */
export function loadCaptionFonts(): Promise<boolean> {
  capFontsPromise ??= Promise.all(
    CAPTION_FONT_IDS.map((id) =>
      new FontFace(capFamily(id), `url(oc-media://font/${id})`).load().then((f) => {
        document.fonts.add(f)
        return true
      })
    )
  )
    .then(() => true)
    .catch(() => false)
  return capFontsPromise
}

/**
 * Subtítulos como libass: misma altura de línea (Fontsize), misma línea base, centrado por línea,
 * contorno debajo de todo el relleno y la palabra activa con el color de resaltado.
 */
export function drawCaptions(ctx: CanvasRenderingContext2D, p: EditorProject, tMs: number): void {
  const st = p.captions
  const cue = p.tracks.subtitles.find((c) => tMs >= c.startMs && tMs < c.startMs + c.durationMs && c.words.length)
  if (!cue) return
  const frame = captionFrames(cue, st.mode).find((f) => tMs >= f.startMs && tMs < f.endMs)
  const active = frame?.active ?? -1
  const words = cue.words.map((w) => displayWord(st, w.text))
  const lines = cueLines(words)
  const lay = captionLayout(st, lines.length)
  ctx.save()
  ctx.font = `${lay.emPx}px "${capFamily(st.font)}"`
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  const placed = lines.map((ln, li) => {
    const text = ln.map((i) => words[i]).join(' ')
    const x0 = lay.cx - ctx.measureText(text).width / 2
    let prefix = ''
    return ln.map((i) => {
      const x = x0 + (prefix ? ctx.measureText(prefix + ' ').width : 0)
      prefix = prefix ? `${prefix} ${words[i]}` : words[i]!
      return { i, x, y: lay.baselines[li]! }
    })
  })
  if (lay.outlinePx) {
    ctx.lineJoin = 'round'
    ctx.lineWidth = lay.outlinePx * 2
    ctx.strokeStyle = '#000'
    for (const ln of placed) for (const w of ln) ctx.strokeText(words[w.i]!, w.x, w.y)
  }
  for (const ln of placed)
    for (const w of ln) {
      ctx.fillStyle = wordHighlighted(st.mode, w.i, active) ? st.highlight : st.color
      ctx.fillText(words[w.i]!, w.x, w.y)
    }
  ctx.restore()
}

function drawPlacement(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, pl: Placement, kx: number, ky: number): void {
  const { crop, out } = pl
  ctx.save()
  if (pl.shape === 'circle') {
    ctx.beginPath()
    ctx.ellipse(out.x + out.w / 2, out.y + out.h / 2, out.w / 2, out.h / 2, 0, 0, Math.PI * 2)
    ctx.clip()
  }
  ctx.drawImage(video, crop.x * kx, crop.y * ky, crop.w * kx, crop.h * ky, out.x, out.y, out.w, out.h)
  ctx.restore()
}

let offscreen: HTMLCanvasElement | null = null
/**
 * Fondo desenfocado como lo hace ffmpeg (boxblur repite el píxel del borde): se pinta en un lienzo
 * auxiliar con los bordes extendidos y luego se desenfoca, así los bordes no se oscurecen.
 */
function drawBlurredBackground(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, pl: Placement, kx: number, ky: number, sigma: number): void {
  const cw = ctx.canvas.width
  const ch = ctx.canvas.height
  const m = Math.ceil(sigma * 3) + 1
  offscreen ??= document.createElement('canvas')
  if (offscreen.width !== cw + 2 * m || offscreen.height !== ch + 2 * m) {
    offscreen.width = cw + 2 * m
    offscreen.height = ch + 2 * m
  }
  const o = offscreen.getContext('2d')!
  const { crop } = pl
  o.drawImage(video, crop.x * kx, crop.y * ky, crop.w * kx, crop.h * ky, m, m, cw, ch)
  o.drawImage(offscreen, m, m, 1, ch, 0, m, m, ch)
  o.drawImage(offscreen, m + cw - 1, m, 1, ch, m + cw, m, m, ch)
  o.drawImage(offscreen, 0, m, cw + 2 * m, 1, 0, 0, cw + 2 * m, m)
  o.drawImage(offscreen, 0, m + ch - 1, cw + 2 * m, 1, 0, m + ch, cw + 2 * m, m)
  // Respeta el zoom de los efectos (la transformación actual es PREVIEW_SCALE·zoom).
  const m0 = ctx.getTransform()
  const z = m0.a / PREVIEW_SCALE
  ctx.save()
  ctx.setTransform(z, 0, 0, z, m0.e, m0.f)
  ctx.filter = `blur(${sigma}px)`
  ctx.drawImage(offscreen, -m, -m)
  ctx.restore()
}

const scratch: HTMLCanvasElement[] = []
function scratchCanvas(i: number, w: number, h: number): HTMLCanvasElement {
  const c = (scratch[i] ??= document.createElement('canvas'))
  if (c.width !== w || c.height !== h) {
    c.width = w
    c.height = h
  }
  return c
}

/**
 * Glitch, viñeta y desenfoque sobre lo ya dibujado (el vídeo compuesto), como hace el render:
 * gblur ≈ blur(sigma) del canvas; viñeta = cos⁴(ángulo·d/dmax) (degradado radial con esos valores);
 * glitch = rojo desplazado a la izquierda y azul a la derecha (el ruido no se imita).
 */
function applyFilterFx(ctx: CanvasRenderingContext2D, f: FilterFx): void {
  const c = ctx.canvas
  const w = c.width
  const h = c.height
  const k = w / CANVAS.width
  ctx.save()
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  if (f.blurSigma > 0) {
    const tmp = scratchCanvas(0, w, h)
    tmp.getContext('2d')!.drawImage(c, 0, 0)
    ctx.filter = `blur(${f.blurSigma * k}px)`
    ctx.drawImage(tmp, 0, 0)
    ctx.filter = 'none'
  }
  if (f.glitchPx > 0) {
    const tmp = scratchCanvas(0, w, h)
    tmp.getContext('2d')!.drawImage(c, 0, 0)
    const chan = (i: number, color: string) => {
      const cc = scratchCanvas(i, w, h)
      const x = cc.getContext('2d')!
      x.globalCompositeOperation = 'copy'
      x.drawImage(tmp, 0, 0)
      x.globalCompositeOperation = 'multiply'
      x.fillStyle = color
      x.fillRect(0, 0, w, h)
      return cc
    }
    const r = chan(1, '#ff0000')
    const g = chan(2, '#00ff00')
    const b = chan(3, '#0000ff')
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)
    ctx.globalCompositeOperation = 'lighter'
    ctx.drawImage(r, -f.glitchPx * k, 0)
    ctx.drawImage(g, 0, 0)
    ctx.drawImage(b, f.glitchPx * k, 0)
    ctx.globalCompositeOperation = 'source-over'
  }
  if (f.vignetteAngle > 0) {
    const dmax = Math.hypot(w / 2, h / 2)
    const grad = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, dmax)
    for (let i = 0; i <= 20; i++) grad.addColorStop(i / 20, `rgba(0,0,0,${(1 - vignetteFactor(f.vignetteAngle, i / 20)).toFixed(4)})`)
    ctx.fillStyle = grad
    ctx.fillRect(0, 0, w, h)
  }
  ctx.restore()
}

/** Devuelve el elemento ya cargado (imagen o vídeo) de un sticker, o null. */
export type StickerMedia = (it: StickerItem) => CanvasImageSource | null

/** Memes y stickers: misma geometría que stickerChain/overlay del render (stickers.ts). */
export function drawStickers(ctx: CanvasRenderingContext2D, p: EditorProject, tMs: number, media?: StickerMedia): void {
  for (const it of p.tracks.stickers) {
    const f = stickerFrame(it, tMs)
    if (!f.visible || f.alpha <= 0 || f.k <= 0) continue
    const el = media?.(it)
    const b = stickerBox(it)
    const w = Math.max(2, 2 * Math.trunc((b.w * f.k) / 2))
    const h = Math.max(2, 2 * Math.trunc((b.h * f.k) / 2))
    ctx.save()
    ctx.globalAlpha = f.alpha
    ctx.translate(f.cx, f.cy)
    ctx.rotate((it.rotation * Math.PI) / 180)
    if (el) ctx.drawImage(el, -w / 2, -h / 2, w, h)
    else {
      ctx.fillStyle = 'rgba(124,92,255,0.35)'
      ctx.fillRect(-w / 2, -h / 2, w, h)
    }
    ctx.restore()
  }
}

/** Dibuja un fotograma de la composición en un canvas de 1080×1920 × PREVIEW_SCALE. */
export function drawComposition(ctx: CanvasRenderingContext2D, video: HTMLVideoElement | null, p: EditorProject, tMs: number, fontOk: boolean, media?: StickerMedia): void {
  const comp = composition(p)
  ctx.setTransform(PREVIEW_SCALE, 0, 0, PREVIEW_SCALE, 0, 0)
  ctx.fillStyle = comp.background.kind === 'color' ? comp.background.color : '#000'
  ctx.fillRect(0, 0, CANVAS.width, CANVAS.height)
  const ready = !!video && video.readyState >= 2 && video.videoWidth > 0
  // Zoom de impacto y vibración: igual que scale(eval=frame)+crop del render (effects.ts).
  const fx = effectFrame(p.tracks.effects, tMs)
  if (fx.zoom !== 1) {
    const o = cropOrigin(fx)
    ctx.setTransform(PREVIEW_SCALE * fx.zoom, 0, 0, PREVIEW_SCALE * fx.zoom, -o.x * PREVIEW_SCALE, -o.y * PREVIEW_SCALE)
  }
  if (ready) {
    const kx = video.videoWidth / p.source.width
    const ky = video.videoHeight / p.source.height
    if (comp.background.kind === 'blur') drawBlurredBackground(ctx, video, comp.background.placement, kx, ky, comp.background.blur.previewPx * PREVIEW_SCALE * fx.zoom)
    for (const l of comp.layers) drawPlacement(ctx, video, l, kx, ky)
  }
  const ff = filterFrame(p.tracks.effects, tMs)
  if (ff.blurSigma || ff.glitchPx || ff.vignetteAngle) applyFilterFx(ctx, ff)
  ctx.setTransform(PREVIEW_SCALE, 0, 0, PREVIEW_SCALE, 0, 0)
  drawStickers(ctx, p, tMs, media)
  drawCaptions(ctx, p, tMs)
  for (const t of comp.texts) {
    if (tMs < t.startMs || tMs >= t.endMs) continue
    ctx.font = `${t.fontPx}px ${fontOk ? FONT_FAMILY : '"Arial Black", sans-serif'}`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'alphabetic'
    const y = t.cy + Math.round(t.fontPx * 0.35)
    if (t.outlinePx) {
      ctx.lineJoin = 'round'
      ctx.lineWidth = t.outlinePx * 2
      ctx.strokeStyle = '#000'
      ctx.strokeText(t.text, t.cx, y)
    }
    ctx.fillStyle = t.color
    ctx.fillText(t.text, t.cx, y)
  }
  if (fx.flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${fx.flash})`
    ctx.fillRect(0, 0, CANVAS.width, CANVAS.height)
  }
}

type Sel = { kind: 'layer' | 'text' | 'sticker'; id: string } | null

/**
 * Imágenes y vídeos (WebM con alfa) de los stickers del proyecto. Los vídeos se sincronizan con la
 * línea de tiempo: reproducen a la velocidad del sticker mientras avanza el tiempo y buscan si se
 * desvían más de 0,15 s.
 */
class StickerMediaCache {
  private els = new Map<string, HTMLImageElement | HTMLVideoElement>()
  private lastT = -1
  private lastWall = 0
  constructor(private projectId: string) {}
  private url(asset: string) {
    return `oc-media://asset/${this.projectId}/${encodeURIComponent(asset)}`
  }
  frame(p: EditorProject, tMs: number): StickerMedia {
    const now = performance.now()
    const advancing = this.lastT >= 0 && tMs > this.lastT && tMs - this.lastT < 250 && now - this.lastWall < 250
    this.lastT = tMs
    this.lastWall = now
    const used = new Set<string>()
    for (const it of p.tracks.stickers) {
      used.add(it.asset)
      let el = this.els.get(it.asset)
      if (!el) {
        if (it.media === 'imagen') {
          el = new Image()
          el.src = this.url(it.asset)
        } else {
          const v = document.createElement('video')
          v.src = this.url(it.asset)
          v.muted = true
          v.loop = true
          v.playsInline = true
          v.preload = 'auto'
          el = v
        }
        this.els.set(it.asset, el)
      }
      if (el instanceof HTMLVideoElement) {
        const inside = tMs >= it.startMs && tMs < it.startMs + it.durationMs
        const len = (it.assetDurationMs || el.duration * 1000 || 1000) / 1000
        const want = ((((tMs - it.startMs) / 1000) * it.speed) % len + len) % len
        if (inside && advancing) {
          el.playbackRate = it.speed
          if (el.paused) void el.play().catch(() => undefined)
          if (Math.abs(el.currentTime - want) > 0.15) el.currentTime = want
        } else {
          if (!el.paused) el.pause()
          if (inside && Math.abs(el.currentTime - want) > 0.03) el.currentTime = want
        }
      }
    }
    for (const [k, el] of this.els) if (!used.has(k)) (el instanceof HTMLVideoElement && el.pause(), this.els.delete(k))
    return (it) => {
      const el = this.els.get(it.asset)
      if (!el) return null
      if (el instanceof HTMLImageElement) return el.complete && el.naturalWidth ? el : null
      return el.readyState >= 2 ? el : null
    }
  }
  dispose() {
    for (const el of this.els.values()) if (el instanceof HTMLVideoElement) el.pause()
    this.els.clear()
  }
}

export function Preview(props: {
  project: EditorProject
  video: HTMLVideoElement | null
  timeMs: number
  fontOk: boolean
  magnet: boolean
  safeZones: boolean
  lockAspect: boolean
  selected: Sel
  onSelect: (s: Sel) => void
  onChange: (p: EditorProject, key: string) => void
}) {
  const { project: p } = props
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const [guides, setGuides] = useState<{ gx: number | null; gy: number | null }>({ gx: null, gy: null })
  const latest = useRef(props)
  latest.current = props

  // Bucle de dibujo: siempre el último proyecto y el fotograma actual del vídeo.
  useEffect(() => {
    let raf = 0
    const cache = new StickerMediaCache(latest.current.project.id)
    const loop = () => {
      const ctx = canvas.current?.getContext('2d')
      const l = latest.current
      if (ctx) drawComposition(ctx, l.video, l.project, l.timeMs, l.fontOk, cache.frame(l.project, l.timeMs))
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => (cancelAnimationFrame(raf), cache.dispose())
  }, [])

  const dragSticker = (e: RPointerEvent, it: StickerItem, mode: 'move' | 'resize') => {
    props.onSelect({ kind: 'sticker', id: it.id })
    startDrag(
      e,
      (dx, dy) => {
        const { width, height } = size()
        const cur = latest.current.project
        let patch: Partial<StickerItem>
        if (mode === 'move') {
          let x = clamp(it.x + dx / width, -0.2, 1.2)
          let y = clamp(it.y + dy / height, -0.2, 1.2)
          if (props.magnet && Math.abs(x - 0.5) < 0.015) x = 0.5
          if (props.magnet && Math.abs(y - 0.5) < 0.01) y = 0.5
          setGuides({ gx: x === 0.5 ? 0.5 : null, gy: y === 0.5 ? 0.5 : null })
          patch = { x, y }
        } else patch = { scale: clamp(it.scale + (2 * dx) / width, 0.05, 1.5) }
        latest.current.onChange({ ...cur, tracks: { ...cur.tracks, stickers: cur.tracks.stickers.map((s) => (s.id === it.id ? { ...s, ...patch } : s)) } }, `sticker:${mode}:${it.id}`)
      },
      () => setGuides({ gx: null, gy: null })
    )
  }

  const size = () => box.current?.getBoundingClientRect() ?? { width: 1, height: 1 }

  const dragLayer = (e: RPointerEvent, layer: Layer, mode: 'move' | 'resize') => {
    props.onSelect({ kind: 'layer', id: layer.id })
    const start = layer.rect
    const others = p.layers.filter((l) => l.id !== layer.id && l.visible).map((l) => l.rect)
    const g = rectGuides(others)
    const thr = props.magnet ? 0.015 : 0
    startDrag(
      e,
      (dx, dy, ev) => {
        const { width, height } = size()
        const nx = dx / width
        const ny = dy / height
        let rect: Rect
        if (mode === 'move') {
          const r = snapRectMove({ ...start, x: start.x + nx, y: start.y + ny }, g, thr)
          rect = r.rect
          setGuides({ gx: r.gx, gy: r.gy })
        } else {
          const aspect = props.lockAspect !== ev.shiftKey ? start.w / start.h : layer.shape === 'circle' ? start.w / start.h : null
          rect = resizeRect(start, nx, ny, { aspect, guides: g, threshold: thr })
        }
        const cur = latest.current.project
        latest.current.onChange({ ...cur, layers: cur.layers.map((l) => (l.id === layer.id ? { ...l, rect } : l)) }, `${mode}:${layer.id}`)
      },
      () => setGuides({ gx: null, gy: null })
    )
  }

  const dragText = (e: RPointerEvent, id: string) => {
    props.onSelect({ kind: 'text', id })
    const t0 = p.tracks.elements.find((t) => t.id === id)!
    startDrag(
      e,
      (dx, dy) => {
        const { width, height } = size()
        let x = clamp(t0.x + dx / width, 0, 1)
        let y = clamp(t0.y + dy / height, 0, 1)
        if (props.magnet && Math.abs(x - 0.5) < 0.015) x = 0.5
        if (props.magnet && Math.abs(y - 0.5) < 0.01) y = 0.5
        setGuides({ gx: x === 0.5 ? 0.5 : null, gy: y === 0.5 ? 0.5 : null })
        const cur = latest.current.project
        latest.current.onChange({ ...cur, tracks: { ...cur.tracks, elements: cur.tracks.elements.map((t) => (t.id === id ? { ...t, x, y } : t)) } }, `text:${id}`)
      },
      () => setGuides({ gx: null, gy: null })
    )
  }

  /** Arrastre vertical del bloque de subtítulos (cambia la posición de todos). */
  const dragCaptions = (e: RPointerEvent) => {
    const y0 = p.captions.y
    startDrag(e, (_dx, dy) => {
      const { height } = size()
      const cur = latest.current.project
      latest.current.onChange({ ...cur, captions: { ...cur.captions, y: clamp(y0 + dy / height, 0.15, 0.98) } }, 'captions:y')
    })
  }
  const cueNow = p.tracks.subtitles.find((c) => props.timeMs >= c.startMs && props.timeMs < c.startMs + c.durationMs && c.words.length)
  const capLay = cueNow ? captionLayout(p.captions, cueLines(cueNow.words.map((w) => w.text)).length) : null

  const pct = (v: number) => `${v * 100}%`
  const visibleTexts = p.tracks.elements.filter((t) => props.timeMs >= t.startMs && props.timeMs < t.startMs + t.durationMs)

  return (
    <div className="ed-preview" ref={box} onPointerDown={() => props.onSelect(null)}>
      <canvas ref={canvas} width={CANVAS.width * PREVIEW_SCALE} height={CANVAS.height * PREVIEW_SCALE} aria-label="Vista previa vertical" />
      {props.safeZones && (
        <div className="ed-safe" aria-hidden>
          <span className="ed-safe-top" />
          <span className="ed-safe-bottom" />
          <span className="ed-safe-right" />
        </div>
      )}
      {p.layers
        .filter((l) => l.visible && p.regions[l.source])
        .map((l) => {
          const on = props.selected?.kind === 'layer' && props.selected.id === l.id
          return (
            <div
              key={l.id}
              className={`ed-box ${on ? 'ed-box-on' : ''} ${l.shape === 'circle' ? 'ed-box-circle' : ''}`}
              style={{ left: pct(l.rect.x), top: pct(l.rect.y), width: pct(l.rect.w), height: pct(l.rect.h) }}
              onPointerDown={(e) => dragLayer(e, l, 'move')}
              title={l.source === 'camera' ? 'Cámara' : 'Juego'}
            >
              <span className="ed-box-label">{l.source === 'camera' ? 'Cámara' : 'Juego'}</span>
              <span className="ed-handle" onPointerDown={(e) => dragLayer(e, l, 'resize')} />
            </div>
          )
        })}
      {capLay && (
        <div
          className="ed-caption-box"
          style={{ top: pct((capLay.bottom - capLay.sizePx * capLay.baselines.length) / CANVAS.height), height: pct((capLay.sizePx * capLay.baselines.length) / CANVAS.height) }}
          onPointerDown={dragCaptions}
          title="Arrastra para mover los subtítulos"
        />
      )}
      {visibleTexts.map((t) => (
        <div
          key={t.id}
          className={`ed-text ${props.selected?.kind === 'text' && props.selected.id === t.id ? 'ed-box-on' : ''}`}
          style={{ left: pct(t.x), top: pct(t.y), fontSize: `${t.size * 100}cqh` }}
          onPointerDown={(e) => dragText(e, t.id)}
        >
          <span>{t.text || ' '}</span>
        </div>
      ))}
      {p.tracks.stickers
        .filter((it) => props.timeMs >= it.startMs && props.timeMs < it.startMs + it.durationMs)
        .map((it) => {
          const b = stickerBox(it)
          const on = props.selected?.kind === 'sticker' && props.selected.id === it.id
          return (
            <div
              key={it.id}
              className={`ed-sticker ${on ? 'ed-box-on' : ''}`}
              style={{ left: pct(it.x), top: pct(it.y), width: pct(b.w / CANVAS.width), height: pct(b.h / CANVAS.height), transform: `translate(-50%, -50%) rotate(${it.rotation}deg)` }}
              onPointerDown={(e) => dragSticker(e, it, 'move')}
              title={it.lib?.name ?? 'Sticker'}
            >
              <span className="ed-handle" onPointerDown={(e) => dragSticker(e, it, 'resize')} />
            </div>
          )
        })}
      {guides.gx !== null && <span className="ed-guide ed-guide-v" style={{ left: pct(guides.gx) }} />}
      {guides.gy !== null && <span className="ed-guide ed-guide-h" style={{ top: pct(guides.gy) }} />}
    </div>
  )
}

/** Fotograma completo del original con las zonas "Juego" y "Cámara". */
export function SourceView(props: {
  project: EditorProject
  video: HTMLVideoElement | null
  magnet: boolean
  lockAspect: boolean
  onChange: (p: EditorProject, key: string) => void
}) {
  const { project: p } = props
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const W = 480
  const H = Math.round((W * p.source.height) / p.source.width)

  useEffect(() => {
    let raf = 0
    const loop = () => {
      const ctx = canvas.current?.getContext('2d')
      const v = latest.current.video
      if (ctx) {
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
        if (v && v.readyState >= 2) ctx.drawImage(v, 0, 0, ctx.canvas.width, ctx.canvas.height)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [])

  const drag = (e: RPointerEvent, which: 'gameplay' | 'camera', mode: 'move' | 'resize') => {
    const start = p.regions[which]!
    const other = p.regions[which === 'gameplay' ? 'camera' : 'gameplay']
    const g = rectGuides(other ? [other] : [])
    const thr = props.magnet ? 0.015 : 0
    startDrag(e, (dx, dy, ev) => {
      const r = box.current!.getBoundingClientRect()
      let rect: Rect
      if (mode === 'move') {
        rect = snapRectMove({ ...start, x: start.x + dx / r.width, y: start.y + dy / r.height }, g, thr).rect
        rect.x = clamp(rect.x, 0, 1 - rect.w)
        rect.y = clamp(rect.y, 0, 1 - rect.h)
      } else {
        // La relación de aspecto se mide en píxeles del original.
        const pxAspect = (start.w * p.source.width) / (start.h * p.source.height)
        const lock = props.lockAspect !== ev.shiftKey
        rect = resizeRect(start, dx / r.width, dy / r.height, { aspect: lock ? (pxAspect * p.source.height) / p.source.width : null, guides: g, threshold: thr, maxW: 1 - start.x, maxH: 1 - start.y })
      }
      const cur = latest.current.project
      latest.current.onChange({ ...cur, regions: { ...cur.regions, [which]: rect } }, `region:${which}:${mode}`)
    })
  }

  const pct = (v: number) => `${v * 100}%`
  return (
    <div className="ed-source" ref={box} style={{ aspectRatio: `${p.source.width} / ${p.source.height}` }}>
      <canvas ref={canvas} width={W} height={H} aria-label="Vídeo original" />
      {(['gameplay', 'camera'] as const).map((k) => {
        const r = p.regions[k]
        if (!r) return null
        return (
          <div key={k} className={`ed-region ed-region-${k}`} style={{ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) }} onPointerDown={(e) => drag(e, k, 'move')}>
            <span className="ed-box-label">{k === 'camera' ? 'Cámara' : 'Gameplay'}</span>
            <span className="ed-handle" onPointerDown={(e) => drag(e, k, 'resize')} />
          </div>
        )
      })}
    </div>
  )
}
