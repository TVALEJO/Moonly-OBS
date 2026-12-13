import { useEffect, useState } from 'react'
import type { Goal, Platform, PresetSummary, Quality } from '@shared/features'
import { NEEDS_SERVER } from '@shared/features'
import type { AppState } from '@shared/state'
import { Button, Card, Choice, ErrorNote, Modal, Pill, Segmented, Stat, Switch } from '../components/ui'
import { encoderLabel } from '../format'
import { useAction } from '../store'

const PLATFORM_OPTS: { value: Platform; label: string }[] = [
  { value: 'kick', label: 'Kick' },
  { value: 'twitch', label: 'Twitch' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'custom_rtmp', label: 'RTMP propio' },
  { value: 'custom_srt', label: 'SRT propio' }
]

const QUALITY_TEXT: Record<Quality, { title: string; stream: string; record: string }> = {
  alta: { title: 'Alta', stream: '1080p a 60 fps. Necesita buena subida (8–15 Mbps).', record: '1080p a 60 fps, máxima calidad. Archivos grandes.' },
  media: { title: 'Media', stream: '720p a 60 fps. El equilibrio para la mayoría.', record: '1080p a 30 fps, buena calidad y tamaño contenido.' },
  baja: { title: 'Baja', stream: '720p a 30 fps. Para conexiones justas.', record: '720p a 30 fps, archivos ligeros.' }
}

export function WizardScreen({ state }: { state: AppState }) {
  const s = state.settings
  const [goal, setGoal] = useState<Goal | null>(s.rememberChoice ? s.lastGoal : null)
  const [quality, setQuality] = useState<Quality>(s.rememberChoice && s.lastQuality ? s.lastQuality : 'media')
  const [platform, setPlatform] = useState<Platform>(s.streamTarget?.platform ?? 'kick')
  const [keyOpen, setKeyOpen] = useState(false)
  const [summary, setSummary] = useState<PresetSummary | null>(null)
  const preview = useAction(window.companion.previewPreset)
  const start = useAction(window.companion.startSession)
  const apply = useAction(window.companion.applyPreset)
  const stop = useAction(window.companion.stopSession)
  const live = state.obs.streaming || state.obs.recording
  const needsKey = goal === 'stream' && !state.features.streamKeys[platform]

  useEffect(() => {
    if (!goal) return setSummary(null)
    void preview.run(goal, quality, goal === 'stream' ? platform : null).then((r) => r && setSummary(r))
  }, [goal, quality, platform])

  const target = goal === 'stream' ? platform : null
  return (
    <div className="grid">
      <Card title="¿Qué quieres hacer?" icon="wand" step={1} wide>
        <div className="choice-grid">
          <Choice icon="broadcast" title="Transmitir" text="En directo en Kick, Twitch, YouTube o tu servidor." selected={goal === 'stream'} onClick={() => setGoal('stream')} />
          <Choice icon="record" title="Grabar" text="Guardar la partida en tu equipo, sin emitir." selected={goal === 'record'} onClick={() => setGoal('record')} />
        </div>
      </Card>

      {goal && (
        <Card title="Calidad" icon="gauge" step={2} aside={<Pill tone={state.encoder === 'x264' ? 'warn' : 'ok'}>{encoderLabel(state.encoder)}</Pill>}>
          <div className="choice-list">
            {(['alta', 'media', 'baja'] as Quality[]).map((q) => (
              <Choice key={q} icon="signal" title={QUALITY_TEXT[q].title} text={QUALITY_TEXT[q][goal]} selected={quality === q} onClick={() => setQuality(q)} badge={q === 'media' ? 'Recomendado' : undefined} />
            ))}
          </div>
          <p className="muted small">El encoder por hardware se detecta solo, para que el juego no pierda rendimiento.</p>
        </Card>
      )}

      {goal === 'stream' && (
        <Card title="Plataforma" icon="broadcast" step={3} aside={<Pill tone={needsKey ? 'warn' : 'ok'}>{needsKey ? 'Falta la clave' : 'Clave guardada'}</Pill>}>
          <Segmented label="Plataforma" value={platform} options={PLATFORM_OPTS} onChange={setPlatform} />
          <p className="muted small">La clave se guarda cifrada en el llavero del sistema. Nunca se muestra ni se escribe en los registros.</p>
          <div className="row">
            <Button variant={needsKey ? 'primary' : 'secondary'} icon="key" onClick={() => setKeyOpen(true)}>
              {needsKey ? 'Añadir clave de emisión' : 'Cambiar clave'}
            </Button>
          </div>
        </Card>
      )}

      {goal && summary && (
        <Card title="Resumen" icon="check" step={goal === 'stream' ? 4 : 3} wide>
          <div className="stats">
            <Stat label="Resolución" value={`${summary.height}p${summary.fps}`} />
            <Stat label={goal === 'stream' ? 'Bitrate de vídeo' : 'Calidad'} value={summary.videoKbps ? `${summary.videoKbps} kbps` : summary.recordQuality ?? '—'} text={!summary.videoKbps} />
            <Stat label="Audio" value={`${summary.audioKbps} kbps`} />
            <Stat label="Encoder" value={summary.encoderLabel} text />
          </div>
          <ul className="recs">
            {summary.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <div className="setting-row">
            <div>
              <div className="setting-name">Recordar mi elección</div>
              <div className="muted small">La próxima vez el asistente empieza con estas opciones.</div>
            </div>
            <Switch label="Recordar mi elección" checked={s.rememberChoice} onChange={(v) => void window.companion.updateSettings({ rememberChoice: v })} />
          </div>
          <ErrorNote error={start.error ?? apply.error ?? stop.error} onClose={() => (start.clearError(), apply.clearError(), stop.clearError())} />
          {!state.obs.connected && <p className="muted">Conecta OBS desde Inicio o Conexión para continuar.</p>}
          <div className="row">
            {live ? (
              <Button variant="danger" size="lg" icon="stop" pending={stop.pending} onClick={() => void stop.run()}>
                Detener
              </Button>
            ) : (
              <Button size="lg" icon={goal === 'stream' ? 'broadcast' : 'record'} disabled={!state.obs.connected || needsKey} pending={start.pending} onClick={() => void start.run(goal, quality, target)}>
                {goal === 'stream' ? 'Empezar a transmitir' : 'Empezar a grabar'}
              </Button>
            )}
            <Button variant="ghost" disabled={!state.obs.connected || needsKey || live} pending={apply.pending} onClick={() => void apply.run(goal, quality, target)}>
              Sólo aplicar ajustes
            </Button>
          </div>
          <p className="muted small">Se usa un perfil de OBS propio ("OBS Companion"), así que tus perfiles no se tocan. Antes del primer cambio se guarda una copia de seguridad.</p>
        </Card>
      )}

      {keyOpen && <StreamKeyModal state={state} platform={platform} onClose={() => setKeyOpen(false)} />}
    </div>
  )
}

function StreamKeyModal({ state, platform, onClose }: { state: AppState; platform: Platform; onClose: () => void }) {
  const [key, setKey] = useState('')
  const [server, setServer] = useState(state.settings.streamTarget?.platform === platform ? (state.settings.streamTarget.server ?? '') : '')
  const save = useAction(window.companion.saveStreamKey)
  const del = useAction(window.companion.deleteStreamKey)
  const custom = NEEDS_SERVER.includes(platform)
  const has = state.features.streamKeys[platform]
  const label = PLATFORM_OPTS.find((p) => p.value === platform)!.label

  const submit = async () => {
    const r = await save.run(platform, key, custom ? server.trim() : null)
    if (r !== undefined) onClose()
  }
  return (
    <Modal
      title={`Clave de emisión de ${label}`}
      icon="key"
      onClose={onClose}
      footer={
        <>
          {has && (
            <Button variant="ghost" icon="trash" pending={del.pending} onClick={() => void del.run(platform).then(onClose)}>
              Borrar clave guardada
            </Button>
          )}
          <span className="grow" />
          <Button variant="secondary" onClick={onClose}>
            Cancelar
          </Button>
          <Button icon="shield" pending={save.pending} disabled={!custom && !key.trim()} onClick={() => void submit()}>
            Guardar en el llavero
          </Button>
        </>
      }
    >
      {platform === 'kick' && (
        <p className="muted">
          Panel de creador de Kick → Canal → Stream URL and Key. Copia las dos: la URL del servidor (rtmps://…) y la clave.{' '}
          <button className="link" onClick={() => void window.companion.openHelp('kickKey')}>
            Abrir el panel de Kick
          </button>
        </p>
      )}
      {platform === 'twitch' && (
        <p className="muted">
          Panel de creador de Twitch → Configuración → Transmisión → Clave principal.{' '}
          <button className="link" onClick={() => void window.companion.openHelp('twitchKey')}>
            Abrir el panel
          </button>
        </p>
      )}
      {platform === 'youtube' && (
        <p className="muted">
          YouTube Studio → Emitir en directo → Clave de emisión.{' '}
          <button className="link" onClick={() => void window.companion.openHelp('youtubeKey')}>
            Abrir YouTube Studio
          </button>
        </p>
      )}
      {custom && (
        <label className="field">
          <span>URL del servidor</span>
          <input className="input" value={server} placeholder={platform === 'custom_srt' ? 'srt://servidor:puerto?streamid=…' : platform === 'kick' ? 'rtmps://….live-video.net/app' : 'rtmp://servidor/app'} onChange={(e) => setServer(e.target.value)} spellCheck={false} autoComplete="off" />
        </label>
      )}
      <label className="field">
        <span>{platform === 'custom_srt' ? 'Clave (opcional en SRT)' : 'Clave de emisión'}</span>
        <input className="input" type="password" value={key} placeholder={has ? 'Ya hay una guardada; escribe otra para cambiarla' : 'Pega aquí tu clave'} onChange={(e) => setKey(e.target.value)} spellCheck={false} autoComplete="off" />
      </label>
      <ErrorNote error={save.error ?? del.error} onClose={save.clearError} />
    </Modal>
  )
}
