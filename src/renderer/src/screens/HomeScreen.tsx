import { useState } from 'react'
import type { MicPreset, Platform } from '@shared/features'
import type { AppState } from '@shared/state'
import { Glyph, Tile, type GlyphName } from '../components/icons'
import { Button, Card, Empty, ErrorNote, Pill, Segmented } from '../components/ui'
import { fmtBytes, fmtDate, fmtDuration, fmtHotkey, fmtPct, skipTone } from '../format'
import { useAction } from '../store'
import { ObsCard } from './ObsCard'
import type { View } from '../components/Sidebar'

const HOTKEY_SCENES = ['Companion - Juego', 'Companion - Iniciando', 'Companion - Ya volvemos', 'Companion - Fin']

/** Panel principal de la PC de emisión: estado en directo, escenas, clips y subidas. */
export function HomeScreen({ state, go }: { state: AppState; go: (v: View) => void }) {
  const o = state.obs
  const f = state.features
  const scene = useAction(window.companion.switchScene)
  const live = o.streaming || o.recording
  const pendingUploads = f.uploads.filter((u) => u.status === 'queued' || u.status === 'uploading').length
  const mac = state.platform === 'darwin' ? 'Cmd' : 'Ctrl'

  if (!o.connected) {
    return (
      <div className="grid">
        <SignalPath state={state} go={go} />
        <ObsCard state={state} />
        <Card title="Primeros pasos" icon="wand">
          <ol className="steps">
            <li>Prepara OBS: la app lo abre y activa el control remoto.</li>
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
      <SignalPath state={state} go={go} />

      <Card
        title="Escenas"
        icon="scenes"
        aside={
          <Button variant="ghost" size="sm" onClick={() => go('scenes')}>
            Plantillas
          </Button>
        }
      >
        {o.scenes.length ? (
          <div className="scene-grid">
            {o.scenes.map((s) => {
              const idx = HOTKEY_SCENES.indexOf(s)
              return (
                <button
                  key={s}
                  className={`scene-btn ${s === o.currentScene ? `scene-on ${live ? 'scene-air' : ''}` : ''}`}
                  aria-pressed={s === o.currentScene}
                  onClick={() => void scene.run(s)}
                  title={s}
                >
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
                <span className="grow">
                  <span className="clip-name ellipsis" title={c.name}>
                    {c.name}
                  </span>
                  <span className="muted small">
                    {fmtDate(c.createdAt)} · {fmtBytes(c.size)}
                  </span>
                </span>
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

      {!live && <SetupAllCard state={state} go={go} />}
    </div>
  )
}

const PLATFORM_NAME: Record<Platform, string> = { twitch: 'Twitch', youtube: 'YouTube', kick: 'Kick', custom_rtmp: 'Tu servidor', custom_srt: 'Tu servidor' }

/** El camino de la señal: PC de juego → este equipo → plataforma, y debajo qué está pasando ahora. */
function SignalPath({ state, go }: { state: AppState; go: (v: View) => void }) {
  const o = state.obs
  const stop = useAction(window.companion.stopSession)
  const clip = useAction(window.companion.clip)
  const live = o.streaming || o.recording
  const there = state.peer.status?.obs
  const paired = state.settings.pairedPeer
  const target = state.settings.streamTarget?.platform ?? 'kick'
  const dropped = o.streaming && o.outputTotalFrames > 0 ? (o.outputSkippedFrames / o.outputTotalFrames) * 100 : null
  const usage = (s: { fps: number | null; cpuUsage: number | null }) =>
    [s.fps !== null && `${Math.round(s.fps)} FPS`, s.cpuUsage !== null && `${s.cpuUsage}% CPU`].filter(Boolean).join(' · ')

  const input = state.peer.reachable ? 'wire-ok' : ''
  const output = o.streaming ? 'wire-air' : ''
  const title = o.streaming ? 'En directo' : o.recording ? 'Grabando' : o.connected ? 'Todo listo para salir' : 'OBS está sin conectar'

  return (
    <section className="path" aria-label="Camino de la señal">
      <div className="path-line">
        <PathNode
          icon="game"
          name={paired?.name ?? 'PC de juego'}
          info={state.peer.reachable ? (there && usage(there)) || 'En línea' : paired ? 'No responde' : 'Sin emparejar'}
          onClick={() => go('link')}
        />
        <span className={`wire ${input}`} aria-hidden />
        <PathNode
          icon="studio"
          name="Este equipo"
          info={o.connected ? usage(o) || 'OBS conectado' : 'OBS sin conectar'}
          onClick={() => go(o.connected ? 'scenes' : 'link')}
        />
        <span className={`wire ${output}`} aria-hidden />
        <PathNode
          icon="broadcast"
          name={PLATFORM_NAME[target]}
          info={
            o.streaming
              ? o.streamKbps !== null
                ? `${o.streamKbps} kbps`
                : 'Emitiendo'
              : state.features.streamKeys[target]
                ? 'Clave guardada'
                : 'Falta la clave'
          }
          onClick={() => go('wizard')}
        />
      </div>

      {o.connected && (
        <div className="path-now">
          <div>
            <h2>
              {live && <span className="tally" aria-hidden />}
              {title}
              {live && <time>{fmtDuration(o.streaming ? o.streamDurationMs : o.recordDurationMs)}</time>}
            </h2>
            <p className="path-facts">
              {o.streaming && o.recording && <span>También grabando</span>}
              {dropped !== null && (
                <span className={`is-${skipTone(dropped)}`}>
                  Frames perdidos <b>{fmtPct(dropped)}</b>
                </span>
              )}
              <span>
                Repetición <b>{o.replayBuffer ? 'activa' : 'apagada'}</b>
              </span>
              <span>
                Clip con <b>{fmtHotkey(state.features.hotkeys.clip, state.platform)}</b>
              </span>
            </p>
          </div>
          <div className="row">
            <Button variant="secondary" size="lg" icon="clip" pending={clip.pending} onClick={() => void clip.run()}>
              Guardar clip
            </Button>
            {live ? (
              <Button variant="danger" size="lg" icon="stop" pending={stop.pending} onClick={() => void stop.run()}>
                Detener
              </Button>
            ) : (
              <Button size="lg" icon="wand" onClick={() => go('wizard')}>
                Transmitir o grabar
              </Button>
            )}
          </div>
        </div>
      )}
      {o.streamCongestion !== null && o.streamCongestion > 0.3 && (
        <p className="note">La conexión a internet va justa: si ves cortes, baja la calidad en el Asistente.</p>
      )}
      <ErrorNote error={stop.error ?? clip.error} onClose={() => (stop.clearError(), clip.clearError())} />
    </section>
  )
}

function PathNode(p: { icon: GlyphName; name: string; info: string; onClick: () => void }) {
  return (
    <button className="node" onClick={p.onClick}>
      <Tile name={p.icon} size={40} />
      <span>
        <span className="node-name">{p.name}</span>
        <span className="node-info">{p.info}</span>
      </span>
    </button>
  )
}

/** Un clic para dejar los dos OBS listos: la PC de juego envía, este equipo monta y emite a Kick. */
function SetupAllCard({ state, go }: { state: AppState; go: (v: View) => void }) {
  const run = useAction(window.companion.setupAll)
  const [quality, setQuality] = useState<'alta' | 'media' | 'baja'>('alta')
  const [mic, setMic] = useState<MicPreset>('asmr')
  const peer = state.settings.pairedPeer?.name
  // Ya hecho una vez: se queda plegado para no tapar lo de cada día.
  const [open, setOpen] = useState(!state.obs.scenes.includes('Companion - Juego'))
  return (
    <details className="fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        <Tile name="wand" size={26} />
        Configurar mis dos OBS
        <span className="fold-go" aria-hidden>
          <Glyph name="arrow" size={16} />
        </span>
      </summary>
      <div className="card-body">
        <p className="muted">
          {peer ? `${peer} sólo captura el juego, el audio y tu micro, y los envía.` : 'La PC de juego sólo captura y envía (empareja primero en Conexión).'}{' '}
          Este equipo hace el trabajo pesado: recibe, monta las escenas (Iniciando, Juego, Ya volvemos, Fin) y codifica la emisión a Kick. No toca tus escenas
          ni perfiles propios y guarda antes una copia de seguridad.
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
        {run.data?.some((st) => st.ok) && (
          <p className="muted small">Ahora pon tus imágenes en Escenas y audio → Imágenes de las escenas, y mide tu voz en Micrófono guiado.</p>
        )}
        <ErrorNote error={run.error} onClose={run.clearError} />
      </div>
    </details>
  )
}
