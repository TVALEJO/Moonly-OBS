import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SerializedError } from '@shared/errors'
import { initHistory, pushHistory, redo, undo, type History } from '@shared/editor/history'
import { clamp, newId, sourceSpan, sourceTimeAt, speedOf, timelineDuration, type EditorProject, type LayoutTemplate, type TrackKind } from '@shared/editor/model'
import { addEffect, addAudio, addText, applyTemplate, builtInTemplates, DEFAULT_CAMERA, removeItem, splitAt, updateItem } from '@shared/editor/templates'
import type { AppState } from '@shared/state'
import { Glyph } from '../../components/icons'
import { Button, Card, Empty, ErrorNote, Pill, Progress, Segmented, Switch } from '../../components/ui'
import { fmtDate, fmtDuration } from '../../format'
import { useAction } from '../../store'
import { loadCaptionFonts, loadEditorFont, Preview, SourceView } from './Canvas'
import { CaptionsPanel } from './CaptionsPanel'
import { MomentsCard } from './MomentsCard'
import { EffectsPanel } from './EffectsPanel'
import { BatchCard } from './BatchCard'
import { AutoEditBar } from './AutoEditBar'
import { useRightsCheck } from './RightsDialog'
import { ASSET_DND, LibraryPanel, useLibraryInsert } from './LibraryPanel'
import { ANIM_LABELS, STICKER_ANIMS, type StickerAnim, type StickerItem } from '@shared/editor/stickers'
import { fmtTime, Timeline, type TimelineSel } from './Timeline'
import type { SourceOverview } from '@shared/editor/overview'

export function EditorScreen({ state, openClip, onOpened }: { state: AppState; openClip: string | null; onOpened: () => void }) {
  const [project, setProject] = useState<EditorProject | null>(null)
  const [error, setError] = useState<SerializedError | null>(null)
  const [opening, setOpening] = useState(false)

  const open = useCallback(async (fn: () => ReturnType<typeof window.companion.editorOpen>) => {
    setOpening(true)
    setError(null)
    const r = await fn()
    setOpening(false)
    if (r.ok) setProject(r.data)
    else setError(r.error)
  }, [])

  useEffect(() => {
    if (!openClip) return
    onOpened()
    void open(() => window.companion.editorOpen(openClip))
  }, [openClip])

  const ff = state.editor.ffmpeg
  const ffmpegCard = !ff.ok && (
    <Card
      title={ff.code === 'FFMPEG_OLD' ? 'ffmpeg demasiado antiguo' : 'Falta ffmpeg'}
      icon="alert"
      aside={
        <div className="row">
          <Button variant="ghost" size="sm" icon="external" onClick={() => void window.companion.openHelp('ffmpeg')}>
            Descargar
          </Button>
          <Button variant="secondary" size="sm" icon="refresh" onClick={() => void window.companion.editorLocateFfmpeg()}>
            Buscar de nuevo
          </Button>
        </div>
      }
    >
      <p className="muted">
        El editor usa ffmpeg {ff.version ? `(tienes la ${ff.version}; hace falta la 7 o posterior)` : '7 o posterior'} para la vista previa y la exportación. En Mac:{' '}
        <code>brew install ffmpeg</code>. En Windows: <code>winget install ffmpeg</code>. Después pulsa "Buscar de nuevo".
      </p>
    </Card>
  )

  if (project) {
    return (
      <>
        {ffmpegCard}
        <Workspace key={project.id} state={state} initial={project} onClose={() => setProject(null)} />
      </>
    )
  }

  return (
    <div className="grid">
      {ffmpegCard}
      <Card title="Proyectos" icon="film">
        {state.editor.projects.length ? (
          <ul className="list">
            {state.editor.projects.map((p) => (
              <li key={p.id}>
                <Glyph name="film" size={16} />
                <span className="grow ellipsis" title={p.name}>
                  {p.name}
                </span>
                <span className="muted small">{fmtDuration(p.durationMs)}</span>
                <span className="muted small">{fmtDate(p.updatedAt)}</span>
                <Button variant="secondary" size="sm" disabled={opening} onClick={() => void open(() => window.companion.editorLoad(p.id))}>
                  Abrir
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon="film">Todavía no has editado ningún clip.</Empty>
        )}
      </Card>
      <Card title="Editar un clip" icon="clip">
        {state.features.clips.length ? (
          <ul className="list">
            {state.features.clips.map((c) => (
              <li key={c.file}>
                <Glyph name="clip" size={16} />
                <span className="grow ellipsis" title={c.name}>
                  {c.name}
                </span>
                <span className="muted small">{fmtDate(c.createdAt)}</span>
                <Button variant="ghost" size="sm" icon="scissors" disabled={opening || !ff.ok} onClick={() => void open(() => window.companion.editorOpen(c.file))}>
                  Editar
                </Button>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon="clip">Guarda un clip con el atajo y aparecerá aquí.</Empty>
        )}
        {opening && <p className="muted small">Abriendo el clip…</p>}
        <ErrorNote error={error} onClose={() => setError(null)} />
      </Card>
      <div className="ed-span-all">
        <MomentsCard state={state} onOpen={setProject} />
      </div>
      <div className="ed-span-all">
        <BatchCard state={state} />
      </div>
    </div>
  )
}

// ------------------------------------------------------------------ espacio de trabajo

type Save = 'saved' | 'pending' | 'saving' | 'error'

function Workspace({ state, initial, onClose }: { state: AppState; initial: EditorProject; onClose: () => void }) {
  const [hist, setHist] = useState<History<EditorProject>>(() => initHistory(initial))
  const p = hist.present
  const total = timelineDuration(p)
  const [timeMs, setTimeMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [video, setVideo] = useState<HTMLVideoElement | null>(null)
  const [fontOk, setFontOk] = useState(false)
  const [magnet, setMagnet] = useState(true)
  const [safeZones, setSafeZones] = useState(true)
  const [lockAspect, setLockAspect] = useState(true)
  const [pxPerSec, setPxPerSec] = useState(60)
  const [tlSel, setTlSel] = useState<TimelineSel>(null)
  const [layerSel, setLayerSel] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<Save>('saved')
  const [saveError, setSaveError] = useState<SerializedError | null>(null)
  const [tplName, setTplName] = useState('')
  const [leftTab, setLeftTab] = useState<LeftTab>('lib')
  const [rightTab, setRightTab] = useState<RightTab>('tpl')
  const [overview, setOverview] = useState<SourceOverview | null>(null)
  const tlWrap = useRef<HTMLDivElement>(null)
  const audios = useRef(new Map<string, HTMLAudioElement>())
  const timeRef = useRef(0)
  const projRef = useRef(p)
  projRef.current = p
  timeRef.current = timeMs

  const change = useCallback((next: EditorProject, key: string | null = null) => setHist((h) => pushHistory(h, next, key)), [])

  // ---- autoguardado
  const savedRef = useRef(initial)
  useEffect(() => {
    if (p === savedRef.current) return
    setSaveState('pending')
    const t = setTimeout(async () => {
      setSaveState('saving')
      const r = await window.companion.editorSave(p)
      if (r.ok) {
        savedRef.current = p
        setSaveState('saved')
        setSaveError(null)
      } else {
        setSaveState('error')
        setSaveError(r.error)
      }
    }, 600)
    return () => clearTimeout(t)
  }, [p])
  // Al cerrar, guarda lo pendiente.
  useEffect(() => () => void (projRef.current !== savedRef.current && window.companion.editorSave(projRef.current)), [])

  useEffect(() => {
    void loadEditorFont().then(setFontOk)
    void loadCaptionFonts()
  }, [])

  // ---- reproducción
  const seek = useCallback(
    (ms: number) => {
      const t = clamp(ms, 0, Math.max(0, timelineDuration(projRef.current) - 1))
      setTimeMs(t)
      const st = sourceTimeAt(projRef.current, t)
      if (video && st) video.currentTime = st.sourceMs / 1000
    },
    [video]
  )

  // Si cambia la edición con el vídeo parado, vuelve a colocar el fotograma.
  useEffect(() => {
    if (!playing) seek(timeRef.current)
  }, [p.tracks.video, video])

  const syncAudio = (t: number, on: boolean) => {
    const cur = projRef.current
    const items = [...cur.tracks.sfx, ...cur.tracks.music]
    for (const it of items) {
      let a = audios.current.get(it.id)
      if (!a) {
        a = new Audio(`oc-media://asset/${cur.id}/${encodeURIComponent(it.asset)}`)
        a.preload = 'auto'
        audios.current.set(it.id, a)
      }
      const inside = on && t >= it.startMs && t < it.startMs + it.durationMs
      const sp = speedOf(it)
      const rel = t - it.startMs
      let env = 1
      if (it.fadeInMs && rel < it.fadeInMs) env = Math.max(0, rel / it.fadeInMs)
      if (it.fadeOutMs && it.durationMs - rel < it.fadeOutMs) env = Math.min(env, Math.max(0, (it.durationMs - rel) / it.fadeOutMs))
      a.volume = Math.min(1, it.volume * env)
      if (a.playbackRate !== sp) a.playbackRate = sp
      if (inside) {
        const want = (it.inMs + rel * sp) / 1000
        if (a.paused) {
          a.currentTime = want
          void a.play().catch(() => undefined)
        } else if (Math.abs(a.currentTime - want) > 0.25) a.currentTime = want
      } else if (!a.paused) a.pause()
    }
    for (const [id, a] of audios.current) if (!items.some((i) => i.id === id)) (a.pause(), audios.current.delete(id))
  }

  useEffect(() => {
    if (!video) return
    video.volume = Math.min(1, p.sourceVolume)
    video.muted = p.sourceVolume === 0
  }, [video, p.sourceVolume])

  useEffect(() => {
    if (!playing || !video) {
      video?.pause()
      syncAudio(timeRef.current, false)
      return
    }
    let raf = 0
    let segIdx = Math.max(0, projRef.current.tracks.video.findIndex((s) => timeRef.current >= s.startMs && timeRef.current < s.startMs + s.durationMs))
    // Velocidad por segmento: playbackRate; congelado (velocidad 0): vídeo parado y reloj de pared.
    let wall0 = 0
    let t0 = 0
    const enter = (i: number, fromMs: number) => {
      const seg = projRef.current.tracks.video[i]!
      const sp = speedOf(seg)
      const off = Math.max(0, fromMs - seg.startMs)
      video.currentTime = (seg.inMs + off * sp) / 1000
      wall0 = performance.now()
      t0 = seg.startMs + off
      if (sp === 0) video.pause()
      else {
        video.playbackRate = sp
        void video.play().catch(() => setPlaying(false))
      }
    }
    enter(segIdx, timeRef.current)
    const loop = () => {
      const segs = projRef.current.tracks.video
      const seg = segs[segIdx]
      if (!seg) return setPlaying(false)
      const sp = speedOf(seg)
      const srcMs = video.currentTime * 1000
      const done = sp === 0 ? t0 + performance.now() - wall0 >= seg.startMs + seg.durationMs : srcMs >= seg.inMs + sourceSpan(seg) - 20 || video.ended
      if (done) {
        const next = segs[segIdx + 1]
        if (!next) {
          setPlaying(false)
          setTimeMs(Math.max(0, timelineDuration(projRef.current) - 1))
          return
        }
        segIdx++
        enter(segIdx, next.startMs)
        setTimeMs(next.startMs)
      } else {
        const t = sp === 0 ? t0 + performance.now() - wall0 : seg.startMs + Math.max(0, srcMs - seg.inMs) / sp
        setTimeMs(t)
        syncAudio(t, true)
      }
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [playing, video])

  useEffect(() => () => audios.current.forEach((a) => a.pause()), [])

  // ---- acciones
  const doUndo = () => setHist((h) => undo(h))
  const doRedo = () => setHist((h) => redo(h))
  const split = () => {
    const cur = projRef.current
    const t = timeRef.current
    if (tlSel) return change(splitAt(cur, tlSel.track, tlSel.id, t))
    const seg = cur.tracks.video.find((s) => t > s.startMs && t < s.startMs + s.durationMs)
    if (seg) change(splitAt(cur, 'video', seg.id, t))
  }
  const remove = () => {
    if (!tlSel) return
    change(removeItem(projRef.current, tlSel.track, tlSel.id))
    setTlSel(null)
  }
  const addTextItem = () => {
    const r = addText(projRef.current, timeRef.current)
    change(r.project)
    setTlSel({ track: 'elements', id: r.id })
  }
  const addEffectItem = () => {
    const r = addEffect(projRef.current, 'zoom', timeRef.current)
    change(r.project)
    setTlSel({ track: 'effects', id: r.id })
  }
  const importAudio = useAction(window.companion.editorImportAudio)
  const addAudioItem = async (kind: 'sfx' | 'music') => {
    const a = await importAudio.run(projRef.current.id)
    if (!a) return
    const r = addAudio(projRef.current, kind, a.asset, a.durationMs, timeRef.current)
    change(r.project)
    setTlSel({ track: kind, id: r.id })
  }

  // ---- atajos
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        return e.shiftKey ? doRedo() : doUndo()
      }
      if (mod && e.key.toLowerCase() === 'y') return (e.preventDefault(), doRedo())
      if (mod) return
      if (e.key === ' ') return (e.preventDefault(), setPlaying((v) => !v))
      if (e.key === 's' || e.key === 'S') return split()
      if (e.key === 'Delete' || e.key === 'Backspace') return remove()
      if (e.key === 't' || e.key === 'T') return addTextItem()
      if (e.key === 'ArrowLeft') return seek(timeRef.current - (e.shiftKey ? 1000 : 100))
      if (e.key === 'ArrowRight') return seek(timeRef.current + (e.shiftKey ? 1000 : 100))
      if (e.key === 'Escape') return (setTlSel(null), setLayerSel(null))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // ---- plantillas
  const templates = useMemo<LayoutTemplate[]>(() => [...builtInTemplates(p), ...state.editor.templates], [p.regions, p.source, state.editor.templates])
  const saveTpl = useAction(window.companion.editorSaveTemplate)

  const proxy = state.editor.proxies[p.id]
  const job = state.editor.jobs[p.id]

  // Espacio de trabajo a pantalla completa mientras hay un proyecto abierto.
  useEffect(() => {
    document.body.classList.add('ed-open')
    return () => document.body.classList.remove('ed-open')
  }, [])
  // Miniaturas y forma de onda de la pista de vídeo (cuando el proxy está listo).
  useEffect(() => {
    if (proxy !== 'ready') return
    let alive = true
    void window.companion.editorSourceOverview(p.id).then((r) => alive && r.ok && setOverview(r.data))
    return () => void (alive = false)
  }, [proxy, p.id])
  // El panel derecho sigue a lo que seleccionas.
  useEffect(() => {
    if (layerSel || tlSel?.track === 'elements' || tlSel?.track === 'sfx' || tlSel?.track === 'music' || tlSel?.track === 'stickers' || tlSel?.track === 'video') setRightTab('sel')
    else if (tlSel?.track === 'effects') setRightTab('fx')
    else if (tlSel?.track === 'subtitles') setRightTab('subs')
  }, [tlSel?.id, layerSel])
  useEffect(() => {
    if (job?.status === 'running') setRightTab('export')
  }, [job?.status])
  // Zoom "Ajustar": toda la edición cabe en el ancho de la línea de tiempo.
  const fitZoom = useCallback(() => {
    const w = (tlWrap.current?.clientWidth ?? 900) - 132 - 40
    setPxPerSec(clamp(Math.floor(w / Math.max(1, timelineDuration(projRef.current) / 1000)), 15, 300))
  }, [])
  useEffect(() => {
    fitZoom()
    window.addEventListener('resize', fitZoom)
    return () => window.removeEventListener('resize', fitZoom)
  }, [])
  const render = useAction(window.companion.editorRender)
  const renderWithout = useAction(window.companion.editorRenderWithout)
  const rights = useRightsCheck(state.editor.library.settings.warnMode)
  const exportNow = async () => {
    const r = await window.companion.editorSave(projRef.current)
    if (r.ok) savedRef.current = projRef.current
    const choice = await rights.check(p.id)
    if (choice === 'all') await render.run(p.id)
    else if (choice === 'without') await renderWithout.run(p.id)
  }
  const selVideo = tlSel?.track === 'video' ? p.tracks.video.find((t) => t.id === tlSel.id) : undefined
  const selText = tlSel?.track === 'elements' ? p.tracks.elements.find((t) => t.id === tlSel.id) : undefined
  const selAudio = tlSel && (tlSel.track === 'sfx' || tlSel.track === 'music') ? p.tracks[tlSel.track].find((a) => a.id === tlSel.id) : undefined
  const selSticker = tlSel?.track === 'stickers' ? p.tracks.stickers.find((x) => x.id === tlSel.id) : undefined
  const setSticker = (patch: Partial<StickerItem>, key?: string) => selSticker && change({ ...p, tracks: { ...p.tracks, stickers: p.tracks.stickers.map((x) => (x.id === selSticker.id ? { ...x, ...patch } : x)) } }, key ?? null)
  const lib = useLibraryInsert({ state, latest: () => projRef.current, change, onInserted: (track, id) => (setTlSel({ track, id }), setLayerSel(null)) })
  const pxRef = useRef(pxPerSec)
  pxRef.current = pxPerSec
  const dropAsset = (e: React.DragEvent, where: 'preview' | 'timeline') => {
    const id = e.dataTransfer.getData(ASSET_DND)
    if (!id) return
    e.preventDefault()
    if (where === 'preview') {
      const c = (e.currentTarget as HTMLElement).querySelector('canvas')!.getBoundingClientRect()
      void lib.insertById(id, timeRef.current, { x: clamp((e.clientX - c.left) / c.width, 0, 1), y: clamp((e.clientY - c.top) / c.height, 0, 1) })
    } else {
      const sc = (e.currentTarget as HTMLElement).querySelector('.ed-tl-scroll') as HTMLElement
      const r = sc.getBoundingClientRect()
      void lib.insertById(id, Math.max(0, ((e.clientX - r.left + sc.scrollLeft) / pxRef.current) * 1000))
    }
  }
  const allowDrop = (e: React.DragEvent) => e.dataTransfer.types.includes(ASSET_DND) && e.preventDefault()

  return (
    <div className="ed ed-ws">
      <div className="ed-top">
      <div className="ed-bar">
        <Button variant="ghost" size="sm" onClick={onClose}>
          Proyectos
        </Button>
        <input className="input ed-name" value={p.name} maxLength={120} aria-label="Nombre del proyecto" onChange={(e) => change({ ...p, name: e.target.value }, 'name')} />
        <span className="muted small ed-save">{saveState === 'saved' ? 'Guardado' : saveState === 'error' ? 'No se pudo guardar' : 'Guardando…'}</span>
        <span className="grow" />
        <button className="icon-btn" title="Deshacer (Cmd/Ctrl+Z)" aria-label="Deshacer" disabled={!hist.past.length} onClick={doUndo}>
          <Glyph name="undo" size={16} />
        </button>
        <button className="icon-btn" title="Rehacer (Mayús+Cmd/Ctrl+Z)" aria-label="Rehacer" disabled={!hist.future.length} onClick={doRedo}>
          <Glyph name="redo" size={16} />
        </button>
        <Button variant="primary" size="sm" icon="download" disabled={!state.editor.ffmpeg.ok || job?.status === 'running'} onClick={() => void exportNow()}>
          Exportar MP4
        </Button>
      </div>
      <AutoEditBar
        state={state}
        latest={() => projRef.current}
        templates={templates}
        change={change}
        askConsent={lib.ask}
        save={async () => {
          const cur = projRef.current
          const r = await window.companion.editorSave(cur)
          if (r.ok) savedRef.current = cur
          else setSaveError(r.error)
          return r.ok
        }}
      />
      </div>

      <div className="ed-main">
        <div className="ed-col ed-left">
          <EdTabs value={leftTab} onChange={setLeftTab} options={[{ value: 'lib', label: 'Memes y sonidos' }, { value: 'frame', label: 'Encuadre' }]} />
          {leftTab === 'frame' && (
          <>
          <div className="ed-panel-title">Vídeo original</div>
          <SourceView project={p} video={video} magnet={magnet} lockAspect={lockAspect} onChange={change} />
          <div className="row">
            {p.regions.camera ? (
              <Button variant="ghost" size="sm" icon="close" onClick={() => change({ ...p, regions: { ...p.regions, camera: null } })}>
                Quitar cámara
              </Button>
            ) : (
              <Button variant="secondary" size="sm" icon="plus" onClick={() => change({ ...p, regions: { ...p.regions, camera: DEFAULT_CAMERA } })}>
                Marcar cámara
              </Button>
            )}
          </div>
          <p className="muted small">Arrastra las zonas para indicar dónde está el juego y dónde tu cámara. Mayús cambia la proporción fija.</p>
          <div className="ed-toggles">
            <Toggle checked={magnet} onChange={setMagnet} label="Imán" />
            <Toggle checked={lockAspect} onChange={setLockAspect} label="Mantener proporción" />
            <Toggle checked={safeZones} onChange={setSafeZones} label="Zonas seguras" />
          </div>
          </>
          )}
          {leftTab === 'lib' && <LibraryPanel state={state} latest={() => projRef.current} timeMs={() => timeRef.current} change={change} lib={lib} />}
          {lib.dialog}
        </div>

        <div className="ed-center" onDragOver={allowDrop} onDrop={(e) => dropAsset(e, 'preview')}>
          {proxy !== 'ready' && (
            <div className="ed-proxy-note">
              {proxy === 'error' ? 'No se pudo preparar la vista previa.' : (
                <>
                  <span className="spinner" /> Preparando vista previa…
                </>
              )}
            </div>
          )}
          <Preview
            project={p}
            video={video}
            timeMs={timeMs}
            fontOk={fontOk}
            magnet={magnet}
            safeZones={safeZones}
            lockAspect={lockAspect}
            selected={layerSel ? { kind: 'layer', id: layerSel } : tlSel?.track === 'elements' ? { kind: 'text', id: tlSel.id } : tlSel?.track === 'stickers' ? { kind: 'sticker', id: tlSel.id } : null}
            onSelect={(s) => {
              setLayerSel(s?.kind === 'layer' ? s.id : null)
              if (s?.kind === 'text') setTlSel({ track: 'elements', id: s.id })
              else if (s?.kind === 'sticker') setTlSel({ track: 'stickers', id: s.id })
              else if (s) setTlSel(null)
            }}
            onChange={change}
          />
          {proxy === 'ready' && (
            <video
              key={p.id}
              ref={setVideo}
              className="ed-video"
              src={`oc-media://proxy/${p.id}`}
              preload="auto"
              playsInline
              onLoadedData={() => seek(timeRef.current)}
            />
          )}
        </div>

        <div className="ed-col ed-inspector">
          <EdTabs
            value={rightTab}
            onChange={setRightTab}
            options={[
              { value: 'sel', label: 'Selección' },
              { value: 'tpl', label: 'Plantilla' },
              { value: 'subs', label: 'Subtítulos' },
              { value: 'fx', label: 'Efectos' },
              { value: 'audio', label: 'Audio' },
              { value: 'export', label: 'Exportar' }
            ]}
          />
          {rightTab === 'sel' && !layerSel && !selText && !selAudio && !selSticker && !selVideo && (
            <p className="muted small">Selecciona algo en el vídeo o en la línea de tiempo para editarlo aquí: un texto, un meme, un sonido, una capa o un trozo del clip.</p>
          )}
          {rightTab === 'tpl' && (
          <>
          <div className="ed-panel-title">Plantillas</div>
          <div className="ed-templates">
            {templates.map((t) => (
              <div key={t.id} className={`ed-tpl ${p.templateId === t.id ? 'ed-tpl-on' : ''}`}>
                <button className="ed-tpl-btn" onClick={() => change(applyTemplate(p, t))}>
                  <TemplateThumb t={t} />
                  <span>{t.name}</span>
                </button>
                {!t.builtIn && (
                  <button className="icon-btn ed-tpl-del" title="Borrar plantilla" aria-label={`Borrar ${t.name}`} onClick={() => void window.companion.editorDeleteTemplate(t.id)}>
                    <Glyph name="trash" size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
          <div className="row">
            <input className="input grow" placeholder="Nombre de la plantilla" maxLength={60} value={tplName} onChange={(e) => setTplName(e.target.value)} />
            <Button
              variant="secondary"
              size="sm"
              disabled={!tplName.trim() || saveTpl.pending}
              onClick={async () => {
                const r = await window.companion.editorSave(p)
                if (r.ok) savedRef.current = p
                await saveTpl.run(p.id, tplName)
                setTplName('')
              }}
            >
              Guardar esta edición
            </Button>
          </div>
          <ErrorNote error={saveTpl.error} onClose={saveTpl.clearError} />

          <div className="ed-panel-title">Fondo</div>
          <Segmented
            value={p.background.kind}
            options={[
              { value: 'blur', label: 'Desenfoque' },
              { value: 'color', label: 'Color' }
            ]}
            label="Tipo de fondo"
            onChange={(k) => change({ ...p, background: { ...p.background, kind: k } })}
          />
          {p.background.kind === 'blur' ? (
            <label className="ed-field">
              <span>Intensidad</span>
              <input type="range" className="range" min={0} max={1} step={0.05} value={p.background.blur} onChange={(e) => change({ ...p, background: { ...p.background, blur: Number(e.target.value) } }, 'blur')} />
            </label>
          ) : (
            <label className="ed-field">
              <span>Color</span>
              <input type="color" value={p.background.color} onChange={(e) => change({ ...p, background: { ...p.background, color: e.target.value } }, 'bgcolor')} />
            </label>
          )}
          </>
          )}
          {rightTab === 'sel' && layerSel && (
            <>
              <div className="ed-panel-title">Capa</div>
              {p.layers
                .filter((l) => l.id === layerSel)
                .map((l) => (
                  <div key={l.id} className="ed-fields">
                    <Segmented
                      value={l.shape}
                      options={[
                        { value: 'rect', label: 'Rectángulo' },
                        { value: 'circle', label: 'Círculo' }
                      ]}
                      label="Forma de la capa"
                      onChange={(shape) => change({ ...p, layers: p.layers.map((x) => (x.id === l.id ? { ...x, shape, rect: shape === 'circle' ? { ...x.rect, h: (x.rect.w * 1080) / 1920 } : x.rect } : x)) })}
                    />
                    <div className="row">
                      <Button variant="ghost" size="sm" onClick={() => change({ ...p, layers: [...p.layers.filter((x) => x.id !== l.id), l] })}>
                        Traer al frente
                      </Button>
                      <Button variant="ghost" size="sm" icon="trash" onClick={() => (change({ ...p, layers: p.layers.filter((x) => x.id !== l.id) }), setLayerSel(null))}>
                        Quitar
                      </Button>
                    </div>
                  </div>
                ))}
            </>
          )}
          {rightTab === 'tpl' && !p.layers.some((l) => l.source === 'gameplay') && (
            <Button variant="ghost" size="sm" icon="plus" onClick={() => change({ ...p, layers: [...p.layers, { id: newId('L'), source: 'gameplay', rect: { x: 0, y: 0.3, w: 1, h: 0.32 }, shape: 'rect', visible: true }] })}>
              Añadir capa de juego
            </Button>
          )}
          {rightTab === 'tpl' && p.regions.camera && !p.layers.some((l) => l.source === 'camera') && (
            <Button variant="ghost" size="sm" icon="plus" onClick={() => change({ ...p, layers: [...p.layers, { id: newId('L'), source: 'camera', rect: { x: 0.05, y: 0.05, w: 0.4, h: 0.13 }, shape: 'rect', visible: true }] })}>
              Añadir capa de cámara
            </Button>
          )}

          {rightTab === 'sel' && selText && (
            <>
              <div className="ed-panel-title">Texto</div>
              <div className="ed-fields">
                <input className="input" maxLength={200} value={selText.text} onChange={(e) => change(updateItem(p, 'elements', selText.id, { text: e.target.value }), `txt:${selText.id}`)} />
                <label className="ed-field">
                  <span>Tamaño</span>
                  <input type="range" className="range" min={0.02} max={0.12} step={0.005} value={selText.size} onChange={(e) => change(updateItem(p, 'elements', selText.id, { size: Number(e.target.value) }), `size:${selText.id}`)} />
                </label>
                <div className="row">
                  <label className="ed-field">
                    <span>Color</span>
                    <input type="color" value={selText.color} onChange={(e) => change(updateItem(p, 'elements', selText.id, { color: e.target.value }), `col:${selText.id}`)} />
                  </label>
                  <Toggle checked={selText.outline} onChange={(v) => change(updateItem(p, 'elements', selText.id, { outline: v }))} label="Contorno" />
                </div>
                {!state.editor.font && <p className="muted small">No encuentro la fuente del sistema: los textos no saldrán en la exportación.</p>}
              </div>
            </>
          )}
          {rightTab === 'sel' && selAudio && tlSel && (
            <>
              <div className="ed-panel-title">{tlSel.track === 'music' ? 'Música' : 'Efecto de sonido'}</div>
              <label className="ed-field">
                <span>Volumen {Math.round(selAudio.volume * 100)}%</span>
                <input type="range" className="range" min={0} max={2} step={0.05} value={selAudio.volume} onChange={(e) => change(updateItem(p, tlSel.track as 'sfx', selAudio.id, { volume: Number(e.target.value) }), `vol:${selAudio.id}`)} />
              </label>
              <label className="ed-field">
                <span>Fundido de entrada {((selAudio.fadeInMs ?? 0) / 1000).toFixed(1)} s</span>
                <input type="range" className="range" min={0} max={Math.min(5000, selAudio.durationMs)} step={50} value={selAudio.fadeInMs ?? 0} onChange={(e) => change(updateItem(p, tlSel.track as 'sfx', selAudio.id, { fadeInMs: Number(e.target.value) }), `afi:${selAudio.id}`)} />
              </label>
              <label className="ed-field">
                <span>Fundido de salida {((selAudio.fadeOutMs ?? 0) / 1000).toFixed(1)} s</span>
                <input type="range" className="range" min={0} max={Math.min(5000, selAudio.durationMs)} step={50} value={selAudio.fadeOutMs ?? 0} onChange={(e) => change(updateItem(p, tlSel.track as 'sfx', selAudio.id, { fadeOutMs: Number(e.target.value) }), `afo:${selAudio.id}`)} />
              </label>
              {tlSel.track === 'sfx' && (
                <label className="ed-field">
                  <span>Velocidad {speedOf(selAudio).toFixed(2)}×</span>
                  <input type="range" className="range" min={0.5} max={2} step={0.05} value={speedOf(selAudio)} onChange={(e) => change(updateItem(p, 'sfx', selAudio.id, { speed: Number(e.target.value) }), `asp:${selAudio.id}`)} />
                </label>
              )}
              {selAudio.lib && <p className="muted small">{selAudio.lib.name}{selAudio.lib.attribution ? ` · ${selAudio.lib.attribution}` : ''}</p>}
            </>
          )}
          {rightTab === 'sel' && selSticker && (
            <>
              <div className="ed-panel-title">Meme o sticker</div>
              <div className="ed-fields">
                {selSticker.lib && <p className="muted small">{selSticker.lib.name}{selSticker.lib.attribution ? ` · ${selSticker.lib.attribution}` : ''}</p>}
                <label className="ed-field">
                  <span>Escala {Math.round(selSticker.scale * 100)}%</span>
                  <input type="range" className="range" min={0.05} max={1.5} step={0.01} value={selSticker.scale} onChange={(e) => setSticker({ scale: Number(e.target.value) }, `ssc:${selSticker.id}`)} />
                </label>
                <label className="ed-field">
                  <span>Rotación {Math.round(selSticker.rotation)}°</span>
                  <input type="range" className="range" min={-180} max={180} step={1} value={selSticker.rotation} onChange={(e) => setSticker({ rotation: Number(e.target.value) }, `srot:${selSticker.id}`)} />
                </label>
                <label className="ed-field">
                  <span>Opacidad {Math.round(selSticker.opacity * 100)}%</span>
                  <input type="range" className="range" min={0} max={1} step={0.05} value={selSticker.opacity} onChange={(e) => setSticker({ opacity: Number(e.target.value) }, `sop:${selSticker.id}`)} />
                </label>
                <div className="row">
                  <label className="ed-field grow">
                    <span>Entrada</span>
                    <select className="input" value={selSticker.animIn} onChange={(e) => setSticker({ animIn: e.target.value as StickerAnim })}>
                      {STICKER_ANIMS.map((a) => (
                        <option key={a} value={a}>
                          {ANIM_LABELS[a]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="ed-field grow">
                    <span>Salida</span>
                    <select className="input" value={selSticker.animOut} onChange={(e) => setSticker({ animOut: e.target.value as StickerAnim })}>
                      {STICKER_ANIMS.map((a) => (
                        <option key={a} value={a}>
                          {ANIM_LABELS[a]}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="ed-field">
                  <span>Fundido de entrada {(selSticker.fadeInMs / 1000).toFixed(1)} s</span>
                  <input type="range" className="range" min={0} max={2000} step={50} value={selSticker.fadeInMs} onChange={(e) => setSticker({ fadeInMs: Number(e.target.value) }, `sfi:${selSticker.id}`)} />
                </label>
                <label className="ed-field">
                  <span>Fundido de salida {(selSticker.fadeOutMs / 1000).toFixed(1)} s</span>
                  <input type="range" className="range" min={0} max={2000} step={50} value={selSticker.fadeOutMs} onChange={(e) => setSticker({ fadeOutMs: Number(e.target.value) }, `sfo:${selSticker.id}`)} />
                </label>
                {selSticker.media === 'animacion' && (
                  <label className="ed-field">
                    <span>Velocidad {selSticker.speed.toFixed(2)}×</span>
                    <input type="range" className="range" min={0.25} max={4} step={0.05} value={selSticker.speed} onChange={(e) => setSticker({ speed: Number(e.target.value) }, `ssp:${selSticker.id}`)} />
                  </label>
                )}
                <p className="muted small">Arrastra en el vídeo para moverlo; la esquina cambia el tamaño. La duración se ajusta en la línea de tiempo.</p>
              </div>
            </>
          )}
          {rightTab === 'sel' && selVideo && <VideoInspector item={selVideo} />}
          {rightTab === 'fx' && <EffectsPanel state={state} project={p} latest={() => projRef.current} selectedEffect={tlSel?.track === 'effects' ? tlSel.id : null} change={change} />}
          {rightTab === 'subs' && (
          <CaptionsPanel
            state={state}
            project={p}
            latest={() => projRef.current}
            selectedId={tlSel?.track === 'subtitles' ? tlSel.id : null}
            change={change}
            save={async () => {
              const cur = projRef.current
              const r = await window.companion.editorSave(cur)
              if (r.ok) savedRef.current = cur
              else setSaveError(r.error)
              return r.ok
            }}
          />
          )}
          {rightTab === 'audio' && (
          <>
          <div className="ed-panel-title">Audio del clip</div>
          <label className="ed-field">
            <span>Volumen {Math.round(p.sourceVolume * 100)}%</span>
            <input type="range" className="range" min={0} max={2} step={0.05} value={p.sourceVolume} onChange={(e) => change({ ...p, sourceVolume: Number(e.target.value) }, 'srcvol')} />
          </label>
          <label className="ed-field">
            <span>Bajar el juego con los efectos de sonido {Math.round((p.sfxDucking ?? 0) * 100)}%</span>
            <input type="range" className="range" min={0} max={1} step={0.05} value={p.sfxDucking ?? 0} onChange={(e) => change({ ...p, sfxDucking: Number(e.target.value) }, 'sfxduck')} />
          </label>
          </>
          )}
          {rightTab === 'export' && (
          <>
          <div className="ed-panel-title">Exportación</div>
          {job ? (
            <div className="ed-fields">
              {job.status === 'running' && (
                <>
                  <Progress value={job.progress} label="Progreso de la exportación" />
                  <span className="muted small">Exportando… {Math.round(job.progress * 100)}%</span>
                  <Button variant="ghost" size="sm" icon="stop" onClick={() => void window.companion.editorCancel(p.id)}>
                    Cancelar
                  </Button>
                </>
              )}
              {job.status === 'done' && job.output && (
                <div className="row">
                  <Pill tone="ok">Listo</Pill>
                  <Button variant="secondary" size="sm" icon="folder" onClick={() => void window.companion.revealClip(job.output!)}>
                    Mostrar MP4
                  </Button>
                </div>
              )}
              {job.status === 'error' && <Pill tone="bad">La exportación falló. Revisa los registros.</Pill>}
              {job.status === 'canceled' && <Pill tone="idle">Cancelada</Pill>}
              {job.warnings.map((w) => (
                <p key={w} className="muted small">
                  {w}
                </p>
              ))}
            </div>
          ) : (
            <p className="muted small">MP4 1080×1920 en "Clips OBS/Editados", válido para TikTok, Shorts y Reels. Se usa el vídeo original, no la vista previa. Para exportar varios a la vez, usa "Exportar varios" en la lista de proyectos.</p>
          )}
          </>
          )}
          <ErrorNote error={render.error} onClose={render.clearError} />
          <ErrorNote error={renderWithout.error} onClose={renderWithout.clearError} />
          {rights.dialog}
        </div>
      </div>

      <div className="ed-tools">
        <button className="icon-btn" title="Reproducir/Pausa (Espacio)" aria-label={playing ? 'Pausa' : 'Reproducir'} onClick={() => setPlaying((v) => !v)} disabled={!video}>
          <Glyph name={playing ? 'pause' : 'play'} size={16} />
        </button>
        <span className="ed-time">
          {fmtTime(timeMs)} / {fmtTime(total)}
        </span>
        <span className="ed-sep" />
        <Button variant="ghost" size="sm" icon="scissors" onClick={split}>
          Dividir
        </Button>
        <Button variant="ghost" size="sm" icon="trash" onClick={remove} disabled={!tlSel}>
          Eliminar
        </Button>
        <span className="ed-sep" />
        <Button variant="ghost" size="sm" icon="text" onClick={addTextItem}>
          Texto
        </Button>
        <Button variant="ghost" size="sm" icon="wand" onClick={addEffectItem}>
          Efecto
        </Button>
        <Button variant="ghost" size="sm" icon="plus" onClick={() => void addAudioItem('sfx')} disabled={importAudio.pending}>
          Efecto de sonido
        </Button>
        <Button variant="ghost" size="sm" icon="music" onClick={() => void addAudioItem('music')} disabled={importAudio.pending}>
          Música
        </Button>
        <span className="grow" />
        <button className={`icon-btn ${magnet ? 'icon-btn-on' : ''}`} title="Imán" aria-pressed={magnet} onClick={() => setMagnet((v) => !v)}>
          <Glyph name="magnet" size={16} />
        </button>
        <Button variant="ghost" size="sm" onClick={fitZoom}>
          Ajustar
        </Button>
        <label className="ed-zoom">
          <span className="muted small">Zoom</span>
          <input type="range" className="range" min={15} max={300} step={5} value={pxPerSec} onChange={(e) => setPxPerSec(Number(e.target.value))} />
        </label>
      </div>
      <ErrorNote error={importAudio.error} onClose={importAudio.clearError} />
      <div className="ed-tl-wrap" ref={tlWrap} onDragOver={allowDrop} onDrop={(e) => dropAsset(e, 'timeline')}>
        <Timeline project={p} timeMs={timeMs} pxPerSec={pxPerSec} magnet={magnet} selected={tlSel} overview={overview} onSelect={(s) => (setTlSel(s), setLayerSel(null))} onSeek={seek} onChange={change} />
      </div>
      <p className="muted small ed-keys">
        Atajos: Espacio reproducir · S dividir · Supr eliminar · T texto · 1–9 favoritos · ←/→ mover 0,1 s (Mayús 1 s) · Cmd/Ctrl+Z deshacer · Mayús+Cmd/Ctrl+Z rehacer
      </p>
    </div>
  )
}

type LeftTab = 'lib' | 'frame'
type RightTab = 'sel' | 'tpl' | 'subs' | 'fx' | 'audio' | 'export'

function EdTabs<T extends string>({ value, options, onChange }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="ed-tabs" role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={value === o.value} className={`ed-tab ${value === o.value ? 'ed-tab-on' : ''}`} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Datos del trozo de clip seleccionado (la velocidad y el congelado se cambian con los efectos rápidos). */
function VideoInspector({ item }: { item: { inMs: number; durationMs: number; speed?: number } }) {
  const sp = item.speed ?? 1
  return (
    <>
      <div className="ed-panel-title">Trozo del clip</div>
      <p className="muted small">
        Desde {fmtTime(item.inMs)} del original · dura {fmtTime(item.durationMs)} · {sp === 0 ? 'fotograma congelado' : `velocidad ${sp}×`}
      </p>
      <p className="muted small">Arrastra sus bordes en la línea de tiempo para recortarlo; S divide en el cabezal y Supr lo borra.</p>
    </>
  )
}

function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <div className="ed-toggle">
      <span>{props.label}</span>
      <Switch {...props} />
    </div>
  )
}

/** Miniatura 9:16 de una plantilla. */
function TemplateThumb({ t }: { t: LayoutTemplate }) {
  return (
    <svg viewBox="0 0 90 160" className="ed-thumb" aria-hidden>
      <rect width="90" height="160" rx="6" className={t.background.kind === 'blur' ? 'ed-thumb-blur' : 'ed-thumb-bg'} />
      {t.layers.map((l) =>
        l.shape === 'circle' ? (
          <ellipse key={l.id} cx={(l.rect.x + l.rect.w / 2) * 90} cy={(l.rect.y + l.rect.h / 2) * 160} rx={(l.rect.w / 2) * 90} ry={(l.rect.h / 2) * 160} className="ed-thumb-cam" />
        ) : (
          <rect key={l.id} x={l.rect.x * 90} y={l.rect.y * 160} width={l.rect.w * 90} height={l.rect.h * 160} className={l.source === 'camera' ? 'ed-thumb-cam' : 'ed-thumb-game'} />
        )
      )}
    </svg>
  )
}

export type { TrackKind }
