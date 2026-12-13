/** Tarjeta "Momentos": analiza una grabación larga y recorta los mejores momentos para editarlos. */
import { useState } from 'react'
import type { EditorProject } from '@shared/editor/model'
import type { AppState } from '@shared/state'
import { Button, Card, Empty, ErrorNote, Pill, Progress, Switch } from '../../components/ui'
import { fmtDuration } from '../../format'
import { useAction } from '../../store'
import { fmtTime } from './Timeline'

const PHASE: Record<string, string> = { scan: 'Escuchando el audio y buscando cambios de escena…', thumbs: 'Preparando miniaturas…', keywords: 'Buscando palabras clave…' }

export function MomentsCard({ state, onOpen }: { state: AppState; onOpen: (p: EditorProject) => void }) {
  const m = state.editor.moments
  const [count, setCount] = useState(10)
  const [keywords, setKeywords] = useState(false)
  const [lowPriority, setLowPriority] = useState(true)
  const analyze = useAction(window.companion.editorMomentsAnalyze)
  const cut = useAction(window.companion.editorMomentsCut)
  const running = m.status === 'running'
  const whisperReady = state.editor.whisper.status === 'ready'

  return (
    <Card title="Momentos en una grabación larga" icon="film">
      <p className="muted small">
        Elige un directo o una grabación y la app propone los mejores momentos: picos de audio (gritos, risas, explosiones), ráfagas de cambios de escena y, si quieres, palabras clave. Todo en
        local.
      </p>
      <div className="ed-cap-row">
        <label>
          Momentos: <input type="range" className="range" min={3} max={30} step={1} value={count} onChange={(e) => setCount(Number(e.target.value))} /> {count}
        </label>
        <label title={whisperReady ? '' : 'Instala antes los subtítulos automáticos (panel Subtítulos del editor)'}>
          <Switch checked={keywords && whisperReady} onChange={setKeywords} label="Palabras clave" /> Palabras clave{whisperReady ? ' (más lento)' : ' (requiere subtítulos)'}
        </label>
        <label>
          <Switch checked={lowPriority} onChange={setLowPriority} label="Baja prioridad" /> Baja prioridad
        </label>
      </div>
      <div className="row">
        <Button variant="primary" size="sm" icon="film" disabled={running || !state.editor.ffmpeg.ok} pending={analyze.pending} onClick={() => void analyze.run({ count, keywords: keywords && whisperReady, lowPriority })}>
          Elegir grabación…
        </Button>
        {running && (
          <Button variant="ghost" size="sm" icon="stop" onClick={() => void window.companion.editorMomentsCancel()}>
            Cancelar
          </Button>
        )}
      </div>
      <ErrorNote error={analyze.error} onClose={analyze.clearError} />

      {m.vod && (
        <p className="small">
          <strong>{m.vod.name}</strong> <span className="muted">· {fmtDuration(m.vod.durationMs)}</span>
        </p>
      )}
      {running && (
        <>
          <Progress value={m.progress} label="Progreso del análisis" />
          <span className="muted small">
            {m.phase ? PHASE[m.phase] : ''} {Math.round(m.progress * 100)}%
          </span>
        </>
      )}
      {m.status === 'error' && <Pill tone="bad">{m.error ?? 'El análisis falló.'}</Pill>}
      {m.status === 'canceled' && <Pill tone="idle">Análisis cancelado</Pill>}
      {m.warnings.map((w) => (
        <p key={w} className="muted small">
          {w}
        </p>
      ))}
      {m.status === 'done' && !m.moments.length && <Empty icon="film">No he encontrado momentos que destaquen. Prueba con otra grabación.</Empty>}
      {m.moments.length > 0 && m.vod && (
        <ul className="ed-moments">
          {m.moments.map((x) => (
            <li key={x.id}>
              {/* Las miniaturas se crean tras el análisis: no se piden hasta que existen. */}
              {m.phase === 'thumbs' ? <span className="ed-moment-ph" /> : <img key={m.status} src={`oc-media://moment/${m.vod!.id}/${x.id}.jpg`} alt="" loading="lazy" />}
              <div className="grow">
                <div>
                  <strong>{fmtTime(x.peakMs)}</strong> <span className="muted small">({fmtTime(x.startMs)} – {fmtTime(x.endMs)})</span>
                </div>
                <div className="muted small">{x.reasons.join(' · ')}</div>
              </div>
              <Pill tone="ok">{x.score}</Pill>
              <Button
                variant="secondary"
                size="sm"
                icon="scissors"
                disabled={!!m.cutting || running}
                pending={m.cutting === x.id}
                onClick={async () => {
                  const p = await cut.run(x.id)
                  if (p) onOpen(p)
                }}
              >
                Crear clip
              </Button>
            </li>
          ))}
        </ul>
      )}
      <ErrorNote error={cut.error} onClose={cut.clearError} />
    </Card>
  )
}
