/** Panel "Subtítulos": instalación de faster-whisper, transcripción, estilos y edición del bloque. */
import { useState } from 'react'
import { buildCues, CAPTION_FONTS, CAPTION_FONT_IDS, CAPTION_PRESETS, retimeCue, type CaptionFontId, type CaptionMode, type CaptionStyle } from '@shared/editor/captions'
import { newId, timelineDuration, type EditorProject } from '@shared/editor/model'
import { updateItem } from '@shared/editor/templates'
import type { AppState } from '@shared/state'
import { Button, ErrorNote, Pill, Progress, Segmented, Switch } from '../../components/ui'
import { useAction } from '../../store'

const MODELS = [
  { id: 'tiny', label: 'Muy rápido (tiny, 78 MB)' },
  { id: 'base', label: 'Rápido (base, 148 MB)' },
  { id: 'small', label: 'Equilibrado (small, 486 MB)' },
  { id: 'medium', label: 'Preciso (medium, 1,5 GB)' }
] as const
const LANGS = [
  { id: '', label: 'Detectar idioma' },
  { id: 'es', label: 'Español' },
  { id: 'en', label: 'Inglés' },
  { id: 'pt', label: 'Portugués' },
  { id: 'fr', label: 'Francés' },
  { id: 'it', label: 'Italiano' },
  { id: 'de', label: 'Alemán' }
]

export function CaptionsPanel(props: {
  state: AppState
  project: EditorProject
  /** Proyecto más reciente (la transcripción tarda y puede haber cambios mientras tanto). */
  latest: () => EditorProject
  selectedId: string | null
  save: () => Promise<boolean>
  change: (p: EditorProject, key?: string | null) => void
}) {
  const { project: p, change } = props
  const w = props.state.editor.whisper
  const job = w.job?.projectId === p.id ? w.job : null
  const [model, setModel] = useState<(typeof MODELS)[number]['id']>('small')
  const [language, setLanguage] = useState('es')
  const [lowPriority, setLowPriority] = useState(false)
  const install = useAction(window.companion.editorWhisperInstall)
  const transcribe = useAction(window.companion.editorTranscribe)
  const st = p.captions
  const setStyle = (patch: Partial<CaptionStyle>, key: string | null = null) => change({ ...p, captions: { ...st, ...patch } }, key)
  const sel = props.selectedId ? p.tracks.subtitles.find((c) => c.id === props.selectedId) : undefined

  const generate = async () => {
    if (!(await props.save())) return
    const r = await transcribe.run(p.id, { model, language, lowPriority })
    if (!r) return
    const cur = props.latest()
    const cues = buildCues(r.words, cur.captions.maxWords, timelineDuration(cur), () => newId('c'))
    change({ ...cur, tracks: { ...cur.tracks, subtitles: cues } })
  }

  /** Vuelve a agrupar las palabras actuales con otro número de palabras por bloque. */
  const regroup = (maxWords: number) => {
    const words = p.tracks.subtitles.flatMap((c) => c.words.map((x) => ({ w: x.text, s: x.startMs / 1000, e: x.endMs / 1000 })))
    change({ ...p, captions: { ...st, maxWords }, tracks: { ...p.tracks, subtitles: buildCues(words, maxWords, timelineDuration(p), () => newId('c')) } }, 'cap:maxWords')
  }

  /** Aplica un estilo de serie (conserva la posición) y reagrupa si cambia el número de palabras. */
  const applyPreset = (id: string) => {
    const pr = CAPTION_PRESETS.find((x) => x.id === id)!
    const words = p.tracks.subtitles.flatMap((c) => c.words.map((x) => ({ w: x.text, s: x.startMs / 1000, e: x.endMs / 1000 })))
    const subtitles = pr.style.maxWords === st.maxWords ? p.tracks.subtitles : buildCues(words, pr.style.maxWords, timelineDuration(p), () => newId('c'))
    change({ ...p, captions: { preset: pr.id, ...pr.style, y: st.y }, tracks: { ...p.tracks, subtitles } })
  }

  return (
    <>
      <div className="ed-panel-title">Subtítulos</div>
      {w.status === 'checking' && (
        <p className="muted small">
          <span className="spinner" /> Comprobando la transcripción local…
        </p>
      )}
      {w.status === 'no-python' && (
        <div className="ed-fields">
          <p className="muted small">Los subtítulos automáticos usan faster-whisper, que necesita Python 3.9 o posterior. En Windows, al instalarlo marca "Add python.exe to PATH".</p>
          <div className="row">
            <Button variant="secondary" size="sm" icon="download" onClick={() => void window.companion.openHelp('python')}>
              Descargar Python
            </Button>
            <Button variant="ghost" size="sm" onClick={() => void window.companion.editorWhisperDetect()}>
              Buscar de nuevo
            </Button>
          </div>
        </div>
      )}
      {(w.status === 'not-installed' || w.status === 'error') && (
        <div className="ed-fields">
          <p className="muted small">
            {w.status === 'error' ? 'La instalación anterior no terminó. ' : ''}Instala la transcripción local (faster-whisper {`≈`} 250 MB). Todo se queda en este equipo; el modelo se descarga la primera vez que generes subtítulos.
          </p>
          <Button variant="primary" size="sm" icon="download" pending={install.pending} onClick={() => void install.run()}>
            Instalar subtítulos
          </Button>
        </div>
      )}
      {w.status === 'installing' && (
        <p className="muted small">
          <span className="spinner" /> {w.message ?? 'Instalando…'}
        </p>
      )}
      <ErrorNote error={install.error} onClose={install.clearError} />

      {w.status === 'ready' && (
        <div className="ed-fields">
          <label className="ed-field">
            <span>Modelo</span>
            <select className="input" value={model} onChange={(e) => setModel(e.target.value as typeof model)} disabled={!!job && job.status === 'running'}>
              {MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                  {w.models.includes(m.id) ? ' · descargado' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="ed-field">
            <span>Idioma</span>
            <select className="input" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {LANGS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ed-field ed-toggle-row">
            <span>Transcribir con baja prioridad</span>
            <Switch checked={lowPriority} onChange={setLowPriority} label="Transcribir con baja prioridad" />
          </label>
          <p className="muted small">
            {w.gpu ? (w.cuda ? `GPU: ${w.gpu} (CUDA).` : `GPU: ${w.gpu}, pero sin CUDA: se usará la CPU. `) : 'Sin GPU NVIDIA: se usará la CPU (int8); puede tardar más que el clip.'}
            {w.gpu && !w.cuda && (
              <button className="link" onClick={() => void window.companion.openHelp('whisperGpu')}>
                Cómo activar la GPU
              </button>
            )}
          </p>
          {job?.status === 'running' ? (
            <>
              <Progress value={job.progress} label="Progreso de la transcripción" />
              <span className="muted small">
                {job.phase === 'audio' ? 'Extrayendo el audio…' : job.phase === 'model' ? 'Cargando el modelo…' : `Transcribiendo… ${Math.round(job.progress * 100)}%`}
                {job.device ? ` (${job.device === 'cuda' ? 'GPU' : 'CPU'})` : ''}
              </span>
              <Button variant="ghost" size="sm" icon="stop" onClick={() => void window.companion.editorCancelTranscribe()}>
                Cancelar
              </Button>
            </>
          ) : (
            <Button variant="primary" size="sm" icon="text" disabled={!p.source.hasAudio || transcribe.pending} onClick={() => void generate()}>
              {p.tracks.subtitles.length ? 'Volver a generar' : 'Generar subtítulos'}
            </Button>
          )}
          {!p.source.hasAudio && <p className="muted small">Este clip no tiene audio.</p>}
          {job?.warnings.map((x) => (
            <p key={x} className="muted small">
              {x}
            </p>
          ))}
          {job?.status === 'canceled' && <Pill tone="idle">Cancelada</Pill>}
        </div>
      )}
      <ErrorNote error={transcribe.error?.code === 'WHISPER_CANCELED' ? null : transcribe.error} onClose={transcribe.clearError} />

      {p.tracks.subtitles.length > 0 && (
        <>
          <div className="ed-cap-presets" role="group" aria-label="Estilo de subtítulos">
            {CAPTION_PRESETS.map((pr) => (
              <button
                key={pr.id}
                className={`ed-cap-preset ${st.preset === pr.id ? 'ed-cap-preset-on' : ''}`}
                style={{ fontFamily: `"OCCap-${pr.style.font}"`, color: pr.style.color }}
                onClick={() => applyPreset(pr.id)}
              >
                <span style={{ color: pr.style.highlight }}>{pr.style.uppercase ? 'HOLA' : 'Hola'}</span> {pr.style.uppercase ? 'GG' : 'gg'}
                <small>{pr.name}</small>
              </button>
            ))}
          </div>
          <div className="ed-fields">
            <label className="ed-field">
              <span>Fuente</span>
              <select className="input" value={st.font} onChange={(e) => setStyle({ font: e.target.value as CaptionFontId })}>
                {CAPTION_FONT_IDS.map((f) => (
                  <option key={f} value={f}>
                    {CAPTION_FONTS[f].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ed-field">
              <span>Tamaño</span>
              <input type="range" className="range" min={0.025} max={0.1} step={0.0025} value={st.size} onChange={(e) => setStyle({ size: Number(e.target.value) }, 'cap:size')} />
            </label>
            <Segmented<CaptionMode>
              value={st.mode}
              options={[
                { value: 'highlight', label: 'Palabra activa' },
                { value: 'karaoke', label: 'Karaoke' },
                { value: 'static', label: 'Fijo' }
              ]}
              label="Animación de los subtítulos"
              onChange={(mode) => setStyle({ mode })}
            />
            <div className="ed-cap-row">
              <label>
                Texto <input type="color" value={st.color} onChange={(e) => setStyle({ color: e.target.value }, 'cap:color')} />
              </label>
              <label>
                Resaltado <input type="color" value={st.highlight} onChange={(e) => setStyle({ highlight: e.target.value }, 'cap:hi')} />
              </label>
            </div>
            <div className="ed-cap-row">
              <label>
                <Switch checked={st.uppercase} onChange={(v) => setStyle({ uppercase: v })} label="Mayúsculas" /> Mayúsculas
              </label>
              <label>
                <Switch checked={st.outline} onChange={(v) => setStyle({ outline: v })} label="Contorno" /> Contorno
              </label>
            </div>
            <label className="ed-field">
              <span>Palabras por bloque: {st.maxWords}</span>
              <input type="range" className="range" min={1} max={6} step={1} value={st.maxWords} onChange={(e) => regroup(Number(e.target.value))} />
            </label>
            <p className="muted small">Arrastra el recuadro de los subtítulos en la vista previa para subirlos o bajarlos.</p>
            {!props.state.editor.captionFonts && <p className="muted small">Faltan las fuentes de los subtítulos: no saldrán en la exportación.</p>}
          </div>
          {sel && (
            <div className="ed-fields">
              <span className="muted small">Bloque seleccionado</span>
              <textarea
                className="input ed-cap-text"
                maxLength={400}
                value={sel.words.map((x) => x.text).join(' ')}
                onChange={(e) => change(updateItem(p, 'subtitles', sel.id, { words: retimeCue(sel, e.target.value).words }), `cap:text:${sel.id}`)}
                aria-label="Texto del bloque de subtítulos"
              />
            </div>
          )}
          <Button variant="ghost" size="sm" icon="trash" onClick={() => change({ ...p, tracks: { ...p.tracks, subtitles: [] } })}>
            Quitar todos los subtítulos
          </Button>
        </>
      )}
    </>
  )
}
