import { useState } from 'react'
import type { CloudProviderId, UploadItem } from '@shared/features'
import type { AppState } from '@shared/state'
import { Glyph } from '../components/icons'
import { Button, Card, Empty, ErrorNote, Pill, Progress, Segmented, Switch } from '../components/ui'
import { fmtBytes, fmtDate, fmtHotkey } from '../format'
import { useAction } from '../store'

const HOTKEYS = ['CommandOrControl+Alt+C', 'CommandOrControl+Shift+C', 'F9', 'F10', 'CommandOrControl+Alt+S']
const SECONDS = [15, 30, 60, 120]

export function ClipsScreen({ state, onEdit }: { state: AppState; onEdit?: (clip: string) => void }) {
  const game = state.settings.role === 'game'
  return (
    <div className={game ? 'grid' : 'grid grid-clips'}>
      <HotkeyCard state={state} />
      {!game && <ClipListCard state={state} onEdit={onEdit} />}
      {!game && <CloudCard state={state} />}
      {!game && <QueueCard state={state} />}
    </div>
  )
}

function HotkeyCard({ state }: { state: AppState }) {
  const s = state.settings
  const h = state.features.hotkeys
  const game = s.role === 'game'
  return (
    <Card title="Atajo de clip" icon="keyboard" aside={<Pill tone={h.clipOk ? 'ok' : 'bad'}>{h.clipOk ? 'Activo' : 'No disponible'}</Pill>}>
      <p className="muted">
        {game
          ? 'Pulsa el atajo mientras juegas: la PC de emisión guarda los últimos segundos.'
          : 'Guarda los últimos segundos de lo que se ve en OBS. Funciona aunque la app esté en segundo plano.'}
      </p>
      <label className="field">
        <span>Atajo</span>
        <select className="input" value={s.clipHotkey} onChange={(e) => void window.companion.updateSettings({ clipHotkey: e.target.value })}>
          {HOTKEYS.map((k) => (
            <option key={k} value={k}>
              {fmtHotkey(k, state.platform)}
            </option>
          ))}
        </select>
      </label>
      {!h.clipOk && <p className="muted small">Otra app ya usa ese atajo. Elige otro.</p>}
      {!game && (
        <div className="field">
          <span>Duración del clip</span>
          <Segmented label="Duración" value={String(s.clipSeconds)} options={SECONDS.map((n) => ({ value: String(n), label: `${n} s` }))} onChange={(v) => void window.companion.updateSettings({ clipSeconds: Number(v) })} />
          <span className="muted small">Se aplica la próxima vez que uses el Asistente (OBS reserva ese tiempo en memoria).</span>
        </div>
      )}
    </Card>
  )
}

function ClipListCard({ state, onEdit }: { state: AppState; onEdit?: (clip: string) => void }) {
  const f = state.features
  const up = useAction(window.companion.uploadClip)
  const canUpload = state.settings.cloud.provider !== 'none'
  return (
    <Card
      title="Clips OBS"
      icon="clip"
      aside={
        <div className="row">
          <button className="icon-btn" title="Actualizar" aria-label="Actualizar lista" onClick={() => void window.companion.refreshClips()}>
            <Glyph name="refresh" size={16} />
          </button>
          <Button variant="secondary" size="sm" icon="folder" onClick={() => void window.companion.openClipsDir()}>
            Abrir carpeta
          </Button>
        </div>
      }
    >
      <p className="muted small">Carpeta: {f.clipsDir}</p>
      {f.clips.length ? (
        <ul className="list">
          {f.clips.map((c) => (
            <li key={c.file}>
              <span className="grow">
                <span className="clip-name ellipsis" title={c.name}>
                  {c.name}
                </span>
                <span className="muted small">
                  {fmtDate(c.createdAt)} · {fmtBytes(c.size)}
                </span>
              </span>
              {onEdit && (
                <Button variant="ghost" size="sm" icon="scissors" onClick={() => onEdit(c.file)}>
                  Editar
                </Button>
              )}
              <button className="icon-btn" title="Mostrar en la carpeta" aria-label="Mostrar en la carpeta" onClick={() => void window.companion.revealClip(c.file)}>
                <Glyph name="folder" size={16} />
              </button>
              {canUpload && (
                <button className="icon-btn" title="Subir" aria-label="Subir a la nube" onClick={() => void up.run(c.file)}>
                  <Glyph name="upload" size={16} />
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon="clip">Cuando guardes un clip aparecerá aquí.</Empty>
      )}
      <ErrorNote error={up.error} onClose={up.clearError} />
    </Card>
  )
}

function CloudCard({ state }: { state: AppState }) {
  const c = state.settings.cloud
  const fc = state.features.cloud
  const [clientId, setClientId] = useState(c.googleClientId)
  const [secret, setSecret] = useState('')
  const [remote, setRemote] = useState(c.rcloneRemote)
  const connect = useAction(window.companion.connectCloud)
  const disconnect = useAction(window.companion.disconnectCloud)
  const saveSecret = useAction(window.companion.setClientSecret)
  const save = useAction(window.companion.updateSettings)
  const google = c.provider === 'gdrive' || c.provider === 'youtube'
  const kind = c.provider === 'youtube' ? 'youtube' : 'gdrive'
  const connected = c.provider === 'gdrive' ? fc.gdrive : c.provider === 'youtube' ? fc.youtube : c.provider === 'rclone' ? !!c.rcloneRemote : false

  const setCloud = (patch: Partial<typeof c>) => void save.run({ cloud: { ...c, ...patch } })

  return (
    <Card title="Nube" icon="cloud" wide aside={c.provider !== 'none' && <Pill tone={connected ? 'ok' : 'warn'}>{connected ? 'Conectado' : 'Sin conectar'}</Pill>}>
      <Segmented<CloudProviderId>
        label="Proveedor"
        value={c.provider}
        options={[
          { value: 'none', label: 'Sin nube' },
          { value: 'gdrive', label: 'Google Drive' },
          { value: 'youtube', label: 'YouTube' },
          { value: 'rclone', label: 'Otros (rclone)' }
        ]}
        onChange={(provider) => setCloud({ provider })}
      />

      {c.provider === 'youtube' && (
        <div className="note">
          <Glyph name="info" size={18} />
          <span>
            Los clips se suben siempre como <b>privados</b>. La API de YouTube permite por defecto 100 subidas al día por proyecto, y Google indica que los proyectos sin auditar pueden
            quedar limitados a vídeos privados. Para muchos clips, Google Drive es más cómodo.{' '}
            <button className="link" onClick={() => void window.companion.openHelp('youtubeQuota')}>
              Ver cuotas
            </button>
          </span>
        </div>
      )}

      {google && (
        <>
          <details className="howto">
            <summary>Cómo conseguir tu ID de cliente de Google (una vez, gratis)</summary>
            <ol className="steps">
              <li>Abre Google Cloud Console y crea un proyecto (por ejemplo "Moonly OBS").</li>
              <li>Activa la API de {kind === 'gdrive' ? 'Google Drive' : 'YouTube Data v3'} en "APIs y servicios".</li>
              <li>En "Pantalla de consentimiento" elige "Externo" y añádete como usuario de prueba.</li>
              <li>En "Credenciales" crea un "ID de cliente de OAuth" de tipo "App de escritorio".</li>
              <li>Copia el ID de cliente (y el secreto) aquí abajo.</li>
            </ol>
            <button className="link" onClick={() => void window.companion.openHelp('googleConsole')}>
              Abrir Google Cloud Console
            </button>
          </details>
          <div className="form-grid">
            <label className="field">
              <span>ID de cliente</span>
              <input className="input" value={clientId} placeholder="123-abc.apps.googleusercontent.com" onChange={(e) => setClientId(e.target.value.trim())} onBlur={() => clientId !== c.googleClientId && setCloud({ googleClientId: clientId })} spellCheck={false} />
            </label>
            <label className="field">
              <span>Secreto de cliente {fc.hasClientSecret ? '(guardado en el llavero)' : '(si Google lo pide)'}</span>
              <input className="input" type="password" value={secret} placeholder={fc.hasClientSecret ? 'Guardado' : 'Opcional'} onChange={(e) => setSecret(e.target.value)} onBlur={() => secret && void saveSecret.run(secret).then(() => setSecret(''))} spellCheck={false} autoComplete="off" />
            </label>
          </div>
          {c.provider === 'gdrive' && (
            <label className="field">
              <span>Carpeta en Drive</span>
              <input className="input" defaultValue={c.gdriveFolderName} onBlur={(e) => e.target.value.trim() && setCloud({ gdriveFolderName: e.target.value.trim() })} />
            </label>
          )}
          <div className="row">
            {(kind === 'gdrive' ? fc.gdrive : fc.youtube) ? (
              <Button variant="danger" pending={disconnect.pending} onClick={() => void disconnect.run(kind)}>
                Desconectar
              </Button>
            ) : (
              <Button icon="link" pending={connect.pending} disabled={!c.googleClientId} onClick={() => void connect.run(kind)}>
                Conectar con Google
              </Button>
            )}
            <span className="muted small grow">Se abre el navegador. Sólo pedimos permiso para {kind === 'gdrive' ? 'los archivos que crea la app' : 'subir vídeos'}.</span>
          </div>
        </>
      )}

      {c.provider === 'rclone' && (
        <>
          <p className="muted">
            rclone sirve para OneDrive, Dropbox, S3 y muchos más. Configúralo una vez con <code>rclone config</code> y escribe aquí el destino.{' '}
            <button className="link" onClick={() => void window.companion.openHelp('rclone')}>
              Instalar rclone
            </button>
          </p>
          <label className="field">
            <span>Destino (remoto:carpeta)</span>
            <input className="input" value={remote} placeholder="onedrive:Clips OBS" onChange={(e) => setRemote(e.target.value)} onBlur={() => remote !== c.rcloneRemote && setCloud({ rcloneRemote: remote.trim() })} spellCheck={false} />
          </label>
        </>
      )}

      {c.provider !== 'none' && (
        <div className="setting-row">
          <div>
            <div className="setting-name">Subir cada clip automáticamente</div>
            <div className="muted small">Si falla la red, se reintenta solo y continúa donde se quedó.</div>
          </div>
          <Switch label="Subida automática" checked={c.autoUpload} onChange={(v) => setCloud({ autoUpload: v })} />
        </div>
      )}
      <ErrorNote error={connect.error ?? disconnect.error ?? saveSecret.error ?? save.error} onClose={() => (connect.clearError(), disconnect.clearError(), saveSecret.clearError(), save.clearError())} />
    </Card>
  )
}

const STATUS: Record<UploadItem['status'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' | 'info' }> = {
  queued: { label: 'En cola', tone: 'idle' },
  uploading: { label: 'Subiendo', tone: 'info' },
  paused: { label: 'En pausa', tone: 'idle' },
  done: { label: 'Subido', tone: 'ok' },
  error: { label: 'Error', tone: 'bad' }
}

function QueueCard({ state }: { state: AppState }) {
  const ups = state.features.uploads
  return (
    <Card
      title="Subidas"
      icon="upload"
      wide
      aside={
        ups.some((u) => u.status === 'done') && (
          <Button variant="ghost" size="sm" onClick={() => void window.companion.clearDoneUploads()}>
            Limpiar completadas
          </Button>
        )
      }
    >
      {ups.length ? (
        <ul className="list">
          {ups.map((u) => (
            <li key={u.id} className="list-col">
              <div className="row">
                <span className="grow ellipsis">{u.name}</span>
                <span className="muted small">{fmtBytes(u.size)}</span>
                <Pill tone={STATUS[u.status].tone}>{STATUS[u.status].label}</Pill>
                {(u.status === 'error' || (u.status === 'queued' && u.attempts > 0)) && (
                  <button className="icon-btn" title="Reintentar ahora" aria-label="Reintentar" onClick={() => void window.companion.retryUpload(u.id)}>
                    <Glyph name="refresh" size={16} />
                  </button>
                )}
                <button className="icon-btn" title="Quitar de la lista" aria-label="Quitar" onClick={() => void window.companion.removeUpload(u.id)}>
                  <Glyph name="close" size={16} />
                </button>
              </div>
              {(u.status === 'uploading' || (u.progress > 0 && u.status !== 'done')) && <Progress value={u.progress} label={`Progreso de ${u.name}`} />}
              {u.error && u.status !== 'done' && (
                <span className="muted small">
                  {u.error}
                  {u.nextAttemptAt ? ` Próximo intento: ${fmtDate(u.nextAttemptAt)}.` : ''}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon="upload">No hay subidas pendientes.</Empty>
      )}
    </Card>
  )
}
