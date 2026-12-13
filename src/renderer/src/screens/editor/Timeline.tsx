/** Línea de tiempo con 6 pistas: arrastrar, recortar bordes, zoom, imán y cabezal. */
import { EFFECT_LABELS, type EffectKind } from '@shared/editor/effects'
import { useRef, type PointerEvent as RPointerEvent } from 'react'
import { snap, snapSpan } from '@shared/editor/history'
import { TRACK_KINDS, TRACK_LABELS, timelineDuration, type EditorProject, type TrackKind } from '@shared/editor/model'
import { moveItem, trimItem } from '@shared/editor/templates'
import { startDrag } from './Canvas'
import { itemFrames, itemWave, type SourceOverview } from '@shared/editor/overview'
import type { VideoItem } from '@shared/editor/model'

export type TimelineSel = { track: TrackKind; id: string } | null

const SOON: Partial<Record<TrackKind, string>> = { subtitles: 'Genera los subtítulos en el panel Subtítulos', effects: 'Botón Efecto o Efectos rápidos', stickers: 'Arrastra aquí memes y stickers del panel' }
const LABEL_W = 132

export function fmtTime(ms: number): string {
  const s = Math.max(0, ms) / 1000
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}

export function Timeline(props: {
  project: EditorProject
  timeMs: number
  pxPerSec: number
  magnet: boolean
  selected: TimelineSel
  onSelect: (s: TimelineSel) => void
  onSeek: (ms: number) => void
  onChange: (p: EditorProject, key: string) => void
  overview?: SourceOverview | null
}) {
  const { project: p, pxPerSec } = props
  const total = timelineDuration(p)
  const scroller = useRef<HTMLDivElement>(null)
  const latest = useRef(props)
  latest.current = props
  const msToPx = (ms: number) => (ms / 1000) * pxPerSec
  const width = Math.max(msToPx(total) + 80, 400)

  /** Bordes de todos los elementos + cabezal + inicio/fin: objetivos del imán. */
  const targets = (exceptId: string): number[] => {
    const t = [0, total, latest.current.timeMs]
    for (const k of TRACK_KINDS) for (const it of p.tracks[k]) if (it.id !== exceptId) t.push(it.startMs, it.startMs + it.durationMs)
    return t
  }
  const thresholdMs = () => (props.magnet ? (8 / pxPerSec) * 1000 : 0)

  const seekFromEvent = (clientX: number) => {
    const r = scroller.current!.getBoundingClientRect()
    const x = clientX - r.left + scroller.current!.scrollLeft
    props.onSeek(Math.max(0, Math.min(total, (x / pxPerSec) * 1000)))
  }

  const onRuler = (e: RPointerEvent) => {
    seekFromEvent(e.clientX)
    startDrag(e, (_dx, _dy, ev) => seekFromEvent(ev.clientX))
  }

  const dragItem = (e: RPointerEvent, track: TrackKind, id: string, mode: 'move' | 'start' | 'end') => {
    props.onSelect({ track, id })
    const base = p
    const item = base.tracks[track].find((i) => i.id === id)!
    const tg = targets(id)
    const thr = thresholdMs()
    startDrag(e, (dx) => {
      const dms = (dx / pxPerSec) * 1000
      let next: EditorProject
      if (mode === 'move') {
        const start = track === 'video' ? item.startMs + dms : snapSpan(item.startMs + dms, item.durationMs, tg, thr).value
        next = moveItem(base, track, id, start)
      } else if (mode === 'start') {
        const edge = snap(item.startMs + dms, tg, thr).value
        next = trimItem(base, track, id, 'start', edge - item.startMs)
      } else {
        const edge = snap(item.startMs + item.durationMs + dms, tg, thr).value
        next = trimItem(base, track, id, 'end', edge - (item.startMs + item.durationMs))
      }
      latest.current.onChange(next, `${mode}:${id}`)
    })
  }

  const ticks: number[] = []
  const step = pxPerSec >= 120 ? 1 : pxPerSec >= 50 ? 2 : pxPerSec >= 20 ? 5 : 10
  for (let s = 0; s <= total / 1000 + step; s += step) ticks.push(s)

  const itemLabel = (track: TrackKind, it: any): string => {
    if (track === 'video') return it.speed === 0 ? 'Congelado' : it.speed != null && it.speed !== 1 ? `Clip ${fmtTime(it.inMs)} · ${it.speed}×` : `Clip ${fmtTime(it.inMs)}`
    if (track === 'elements') return it.text || 'Texto'
    if (track === 'sfx' || track === 'music') return it.lib?.name ?? it.asset
    if (track === 'stickers') return it.lib?.name ?? 'Sticker'
    if (track === 'subtitles') return it.words.map((w: { text: string }) => w.text).join(' ')
    if (track === 'effects') return EFFECT_LABELS[it.kind as EffectKind] ?? ''
    return ''
  }

  return (
    <div className="ed-timeline">
      <div className="ed-tl-labels" style={{ width: LABEL_W }}>
        <div className="ed-tl-ruler-spacer">{fmtTime(props.timeMs)}</div>
        {TRACK_KINDS.map((k) => (
          <div key={k} className={`ed-tl-label ed-tl-label-${k}`}>
            {TRACK_LABELS[k]}
          </div>
        ))}
      </div>
      <div className="ed-tl-scroll" ref={scroller}>
        <div className="ed-tl-inner" style={{ width }}>
          <div className="ed-tl-ruler" onPointerDown={onRuler}>
            {ticks.map((s) => (
              <span key={s} className="ed-tick" style={{ left: msToPx(s * 1000) }}>
                {fmtTime(s * 1000).replace(/\.0$/, '')}
              </span>
            ))}
          </div>
          {TRACK_KINDS.map((k) => (
            <div key={k} className={`ed-track ed-track-${k}`} onPointerDown={(e) => e.target === e.currentTarget && seekFromEvent(e.clientX)}>
              {p.tracks[k].length === 0 && SOON[k] && <span className="ed-track-soon">{SOON[k]}</span>}
              {p.tracks[k].map((it) => {
                const on = props.selected?.track === k && props.selected.id === it.id
                return (
                  <div
                    key={it.id}
                    className={`ed-item ed-item-${k} ${on ? 'ed-item-on' : ''}`}
                    style={{ left: msToPx(it.startMs), width: Math.max(6, msToPx(it.durationMs)) }}
                    onPointerDown={(e) => dragItem(e, k, it.id, 'move')}
                    title={itemLabel(k, it)}
                  >
                    {k === 'video' && props.overview && <VideoStrip item={it as VideoItem} ov={props.overview} width={Math.max(6, msToPx(it.durationMs))} />}
                    <span className="ed-trim ed-trim-l" onPointerDown={(e) => dragItem(e, k, it.id, 'start')} />
                    <span className="ed-item-label">{itemLabel(k, it)}</span>
                    <span className="ed-trim ed-trim-r" onPointerDown={(e) => dragItem(e, k, it.id, 'end')} />
                  </div>
                )
              })}
            </div>
          ))}
          <span className="ed-playhead" style={{ left: msToPx(props.timeMs) }} />
        </div>
      </div>
    </div>
  )
}

/** Miniaturas del original y forma de onda dentro de un segmento de vídeo (según recorte y velocidad). */
function VideoStrip({ item, ov, width }: { item: VideoItem; ov: SourceOverview; width: number }) {
  const frames = itemFrames(item, ov, width)
  const bars = itemWave(item, ov.wave, width)
  return (
    <span className="ed-strip" aria-hidden>
      {frames.map((f) => (
        <span
          key={f.x}
          className="ed-strip-frame"
          style={{ left: f.x, width: ov.frameW, backgroundImage: `url(${ov.image})`, backgroundSize: `${ov.frames * ov.frameW}px 100%`, backgroundPosition: `${-f.index * ov.frameW}px 0` }}
        />
      ))}
      {bars.length > 0 && (
        <svg className="ed-strip-wave" width={width} height={14} viewBox={`0 0 ${width} 14`} preserveAspectRatio="none">
          {bars.map((h, i) => (
            <rect key={i} x={i * 3} y={14 - Math.max(1, h * 14)} width={2} height={Math.max(1, h * 14)} />
          ))}
        </svg>
      )}
    </span>
  )
}
