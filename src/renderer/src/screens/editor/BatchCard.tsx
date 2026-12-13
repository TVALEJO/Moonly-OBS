/** Tarjeta "Exportar varios": varios proyectos a la vez, a las carpetas de TikTok, Shorts y Reels. */
import { useState } from 'react'
import { EXPORT_PRESETS, type ExportPresetId } from '@shared/editor/presets'
import type { AppState } from '@shared/state'
import { Button, Card, Empty, ErrorNote, Pill, Progress, Switch } from '../../components/ui'
import { fmtDuration } from '../../format'
import { useAction } from '../../store'

const STATUS: Record<string, { tone: 'ok' | 'bad' | 'idle'; text: string }> = {
  pending: { tone: 'idle', text: 'En cola' },
  running: { tone: 'idle', text: 'Exportando' },
  done: { tone: 'ok', text: 'Listo' },
  error: { tone: 'bad', text: 'Falló' },
  canceled: { tone: 'idle', text: 'Cancelado' }
}

export function BatchCard({ state }: { state: AppState }) {
  const b = state.editor.batch
  const projects = state.editor.projects
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [presets, setPresets] = useState<Set<ExportPresetId>>(new Set(['tiktok', 'shorts', 'reels']))
  const start = useAction(window.companion.editorBatchExport)
  const running = b.status === 'running'
  const toggle = <T,>(set: Set<T>, v: T): Set<T> => {
    const n = new Set(set)
    if (n.has(v)) n.delete(v)
    else n.add(v)
    return n
  }

  return (
    <Card title="Exportar varios" icon="download">
      <p className="muted small">
        Exporta varios proyectos seguidos. Cada vídeo (MP4 1080×1920) se guarda en "Clips OBS/Editados/&lt;plataforma&gt;". Si un clip supera la duración de una plataforma, esa se salta y te aviso.
      </p>
      <div className="ed-cap-row">
        {EXPORT_PRESETS.map((pr) => (
          <label key={pr.id} title={pr.overLimit}>
            <Switch checked={presets.has(pr.id)} onChange={() => setPresets((s) => toggle(s, pr.id))} label={pr.name} /> {pr.name} <span className="muted small">(máx. {fmtDuration(pr.maxMs)})</span>
          </label>
        ))}
      </div>
      {projects.length ? (
        <ul className="list ed-batch-list">
          {projects.map((p) => {
            const it = b.items.find((i) => i.projectId === p.id)
            return (
              <li key={p.id}>
                <input type="checkbox" aria-label={`Incluir ${p.name}`} checked={picked.has(p.id)} disabled={running} onChange={() => setPicked((s) => toggle(s, p.id))} />
                <span className="grow ellipsis" title={p.name}>
                  {p.name}
                </span>
                <span className="muted small">{fmtDuration(p.durationMs)}</span>
                {it && <Pill tone={STATUS[it.status]!.tone}>{it.status === 'running' ? `${STATUS.running!.text} ${Math.round(it.progress * 100)}%` : STATUS[it.status]!.text}</Pill>}
                {it?.status === 'done' && it.outputs[0] && (
                  <Button variant="ghost" size="sm" icon="folder" onClick={() => void window.companion.revealClip(it.outputs[0]!)}>
                    Mostrar
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      ) : (
        <Empty icon="film">Cuando tengas proyectos podrás exportarlos aquí de una vez.</Empty>
      )}
      {running && <Progress value={b.items.filter((i) => i.status !== 'pending' && i.status !== 'running').length / Math.max(1, b.items.length)} label="Progreso del lote" />}
      {b.items.flatMap((i) => i.warnings.map((w) => `${i.name}: ${w}`)).map((w) => (
        <p key={w} className="muted small">
          {w}
        </p>
      ))}
      <div className="row">
        <Button
          variant="primary"
          size="sm"
          icon="download"
          disabled={running || !picked.size || !presets.size || !state.editor.ffmpeg.ok}
          pending={start.pending}
          onClick={() => void start.run([...picked].filter((id) => projects.some((p) => p.id === id)), [...presets])}
        >
          Exportar {picked.size || ''} {picked.size === 1 ? 'proyecto' : 'proyectos'}
        </Button>
        {running && (
          <Button variant="ghost" size="sm" icon="stop" onClick={() => void window.companion.editorBatchCancel()}>
            Cancelar
          </Button>
        )}
      </div>
      <ErrorNote error={start.error} onClose={start.clearError} />
    </Card>
  )
}
