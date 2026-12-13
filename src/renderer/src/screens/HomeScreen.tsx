import type { AppState } from '@shared/state'
import { Button, Card, Empty, ErrorNote, Pill, Stat } from '../components/ui'
import { fmtBytes, fmtDate, fmtDuration, fmtHotkey, fmtPct, skipTone } from '../format'
import { useAction } from '../store'
import { ObsCard } from './ObsCard'
import type { View } from '../components/Sidebar'

const HOTKEY_SCENES = ['Companion - Juego', 'Companion - Empezamos', 'Companion - Vuelvo enseguida', 'Companion - Final']

/** Panel principal de la PC de emisión: estado en directo, escenas, clips y subidas. */
export function HomeScreen({ state, go }: { state: AppState; go: (v: View) => void }) {
  const o = state.obs
  const f = state.features
  const stop = useAction(window.companion.stopSession)
  const clip = useAction(window.companion.clip)
  const scene = useAction(window.companion.switchScene)
  const live = o.streaming || o.recording
  const dropped = o.outputTotalFrames > 0 ? (o.outputSkippedFrames / o.outputTotalFrames) * 100 : null
  const pendingUploads = f.uploads.filter((u) => u.status === 'queued' || u.status === 'uploading').length
  const mac = state.platform === 'darwin' ? 'Cmd' : 'Ctrl'

  if (!o.connected) {
    return (
      <div className="grid">
        <ObsCard state={state} />
        <Card title="Primeros pasos" icon="wand">
          <ol className="steps">
            <li>Prepara OBS con el botón de la izquierda (lo abre y activa el control remoto).</li>
            <li>Empareja la PC de juego en Conexión.</li>
            <li>Usa el Asistente para transmitir o grabar en un clic.</li>
          </ol>
          <Button variant="secondary" icon="link" onClick={() => go('link')}>
            Ir a Conexión
          </Button>
        </Card>
      </div>
    )
  }

  return (
    <div className="grid">
      <Card
        title={o.streaming ? 'En directo' : o.recording ? 'Grabando' : 'Listo para empezar'}
        icon={o.streaming ? 'broadcast' : o.recording ? 'record' : 'play'}
        wide
        aside={
          <div className="row">
            {o.streaming && <Pill tone="bad">En directo</Pill>}
            {o.recording && <Pill tone="bad">Grabando</Pill>}
            <Pill tone={o.replayBuffer ? 'ok' : 'idle'}>{o.replayBuffer ? 'Repetición activa' : 'Repetición apagada'}</Pill>
          </div>
        }
      >
        <div className="stats">
          <Stat label={o.streaming ? 'Tiempo en directo' : 'Tiempo grabando'} value={fmtDuration(o.streaming ? o.streamDurationMs : o.recordDurationMs)} />
          <Stat label="Bitrate de salida" value={o.streamKbps !== null ? `${o.streamKbps} kbps` : '—'} />
          <Stat label="Frames perdidos (red)" value={dropped !== null && o.streaming ? fmtPct(dropped) : '—'} tone={dropped !== null && o.streaming ? skipTone(dropped) : undefined} />
          <Stat label="FPS / CPU de OBS" value={`${o.fps ?? '—'} / ${o.cpuUsage !== null ? `${o.cpuUsage}%` : '—'}`} />
        </div>
        {o.streamCongestion !== null && o.streamCongestion > 0.3 && <p className="note">La conexión a internet va justa: si ves cortes, baja la calidad en el Asistente.</p>}
        <ErrorNote error={stop.error ?? clip.error} onClose={() => (stop.clearError(), clip.clearError())} />
        <div className="row">
          {live ? (
            <Button variant="danger" size="lg" icon="stop" pending={stop.pending} onClick={() => void stop.run()}>
              Detener
            </Button>
          ) : (
            <Button size="lg" icon="wand" onClick={() => go('wizard')}>
              Transmitir o grabar
            </Button>
          )}
          <Button variant="secondary" size="lg" icon="clip" pending={clip.pending} onClick={() => void clip.run()}>
            Guardar clip
          </Button>
          <span className="muted small grow">Atajo de clip: {fmtHotkey(f.hotkeys.clip, state.platform)}</span>
        </div>
      </Card>

      <Card title="Escenas" icon="scenes" aside={<Button variant="ghost" size="sm" onClick={() => go('scenes')}>Plantillas</Button>}>
        {o.scenes.length ? (
          <div className="scene-grid">
            {o.scenes.map((s) => {
              const idx = HOTKEY_SCENES.indexOf(s)
              return (
                <button key={s} className={`scene-btn ${s === o.currentScene ? 'scene-on' : ''}`} onClick={() => void scene.run(s)} title={s}>
                  <span className="scene-name">{s.replace(/^Companion - /, '')}</span>
                  {idx >= 0 && f.hotkeys.scenes && <span className="chip chip-mono">{`${mac}+${state.platform === 'darwin' ? 'Opt' : 'Alt'}+${idx + 1}`}</span>}
                </button>
              )
            })}
          </div>
        ) : (
          <Empty icon="scenes">No hay escenas todavía.</Empty>
        )}
        <ErrorNote error={scene.error} onClose={scene.clearError} />
      </Card>

      <Card title="Últimos clips" icon="clip" aside={pendingUploads ? <Pill tone="info">{pendingUploads} subiendo</Pill> : undefined}>
        {f.clips.length ? (
          <ul className="list">
            {f.clips.slice(0, 4).map((c) => (
              <li key={c.file}>
                <span className="grow ellipsis">{c.name}</span>
                <span className="muted small">{fmtBytes(c.size)}</span>
                <span className="muted small">{fmtDate(c.createdAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <Empty icon="clip">Aún no has guardado clips.</Empty>
        )}
        <Button variant="ghost" size="sm" icon="arrow" onClick={() => go('clips')}>
          Ver clips y subidas
        </Button>
      </Card>

      <Card title="PC de juego" icon="game" aside={<Pill tone={state.peer.reachable ? 'ok' : state.settings.pairedPeer ? 'bad' : 'idle'}>{state.peer.reachable ? 'En línea' : state.settings.pairedPeer ? 'Sin respuesta' : 'Sin emparejar'}</Pill>}>
        {state.peer.status ? (
          <div className="stats">
            <Stat label="FPS allí" value={state.peer.status.obs.fps ?? '—'} />
            <Stat label="CPU allí" value={state.peer.status.obs.cpuUsage !== null ? `${state.peer.status.obs.cpuUsage}%` : '—'} />
          </div>
        ) : (
          <p className="muted">Empareja la PC de juego para recibir su imagen.</p>
        )}
        <Button variant="ghost" size="sm" icon="link" onClick={() => go('link')}>
          Conexión
        </Button>
      </Card>
    </div>
  )
}
