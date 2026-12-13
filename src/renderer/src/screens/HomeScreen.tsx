import { useState } from 'react'
import type { MicPreset } from '@shared/features'
import type { AppState } from '@shared/state'
import { Segmented } from '../components/ui'
import { Button, Card, Empty, ErrorNote, Pill, Stat } from '../components/ui'
import { fmtBytes, fmtDate, fmtDuration, fmtHotkey, fmtPct, skipTone } from '../format'
import { useAction } from '../store'
import { ObsCard } from './ObsCard'
import type { View } from '../components/Sidebar'

const HOTKEY_SCENES = ['Companion - Juego', 'Companion - Iniciando', 'Companion - Ya volvemos', 'Companion - Fin']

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
      {!live && <SetupAllCard state={state} go={go} />}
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

/** Un clic para dejar los dos OBS listos: la PC de juego envía, la Mac monta y emite a Kick. */
function SetupAllCard({ state, go }: { state: AppState; go: (v: View) => void }) {
  const run = useAction(window.companion.setupAll)
  const [quality, setQuality] = useState<'alta' | 'media' | 'baja'>('alta')
  const [mic, setMic] = useState<MicPreset>('asmr')
  const peer = state.settings.pairedPeer?.name
  return (
    <Card title="Configurar mis dos OBS" icon="wand" wide>
      <p className="muted">
        {peer ? `${peer} sólo captura el juego, el audio y tu micro, y los envía.` : 'La PC de juego sólo captura y envía (empareja primero en Conexión).'} Esta Mac hace el trabajo pesado: recibe, monta
        las escenas (Iniciando, Juego, Ya volvemos, Fin) y codifica la emisión a Kick. No toca tus escenas ni perfiles propios y guarda antes una copia de seguridad.
      </p>
      <div className="row">
        <Segmented<'alta' | 'media' | 'baja'>
          label="Calidad en Kick"
          value={quality}
          options={[
            { value: 'alta', label: '1080p60 · 8000 kbps' },
            { value: 'media', label: '720p60 · 6000' },
            { value: 'baja', label: '720p30 · 3500' }
          ]}
          onChange={setQuality}
        />
        <label className="field">
          <span>Voz</span>
          <select className="input" value={mic} onChange={(e) => setMic(e.target.value as MicPreset)}>
            <option value="asmr">Voz suave (ASMR)</option>
            <option value="suave">Habitación tranquila</option>
            <option value="normal">Normal</option>
            <option value="fuerte">Mucho ruido</option>
          </select>
        </label>
      </div>
      <div className="row">
        <Button icon="wand" pending={run.pending} onClick={() => void run.run({ micPreset: mic, quality })}>
          Configurar todo
        </Button>
        {!peer && (
          <Button variant="ghost" icon="link" onClick={() => go('link')}>
            Emparejar la PC de juego
          </Button>
        )}
      </div>
      {run.data && (
        <ul className="recs">
          {run.data.map((st) => (
            <li key={st.title}>
              <b>{st.ok ? 'Listo' : 'Pendiente'}:</b> {st.title}. {st.detail}
            </li>
          ))}
        </ul>
      )}
      {run.data?.some((st) => st.ok) && <p className="muted small">Ahora pon tus imágenes en Escenas y audio → Imágenes de las escenas, y mide tu voz en Micrófono guiado.</p>}
      <ErrorNote error={run.error} onClose={run.clearError} />
    </Card>
  )
}
