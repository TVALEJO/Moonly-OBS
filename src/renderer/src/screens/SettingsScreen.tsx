import type { AppState } from '@shared/state'
import type { Theme } from '@shared/types'
import { Button, Card, Empty, ErrorNote, Segmented } from '../components/ui'
import { fmtBytes, fmtDate } from '../format'
import { useAction } from '../store'
import { UpdateCard } from '../components/UpdateUi'
import { WARN_MODE_LABELS } from '@shared/editor/rights'
import type { WarnMode } from '@shared/library'

export function SettingsScreen({ state }: { state: AppState }) {
  const update = useAction(window.companion.updateSettings)
  const reset = useAction(window.companion.resetRole)
  const s = state.settings
  return (
    <div className="grid">
      <Card title="Apariencia" icon={s.theme === 'dark' ? 'moon' : 'sun'}>
        <div className="setting-row">
          <div>
            <div className="setting-name">Tema</div>
            <p className="muted small">El oscuro es el predeterminado.</p>
          </div>
          <Segmented<Theme>
            label="Tema"
            value={s.theme}
            onChange={(v) => void update.run({ theme: v })}
            options={[
              { value: 'dark', label: 'Oscuro' },
              { value: 'light', label: 'Claro' }
            ]}
          />
        </div>
      </Card>

      <Card title="Este equipo" icon="swap">
        <div className="setting-row">
          <div>
            <div className="setting-name">{s.deviceName}</div>
            <p className="muted small">
              Rol: {s.role === 'game' ? 'PC de juego' : 'PC de emisión'} · IP {state.localIps.join(', ') || 'desconocida'}
            </p>
          </div>
          <Button variant="secondary" icon="swap" onClick={() => void reset.run()} pending={reset.pending}>
            Cambiar rol
          </Button>
        </div>
      </Card>

      {s.role === 'broadcast' && <BackupsCard state={state} />}

      <UpdateCard state={state} />

      <div className="stack">
        <Card title="Derechos de autor" icon="shield">
          <div className="setting-row">
            <div>
              <div className="setting-name">Aviso de material sin licencia verificada</div>
              <p className="muted small">
                Al importar o insertar material con derechos sin verificar y al exportar un vídeo que lo usa.{' '}
                {state.editor.library.settings.consent ? `Aceptado el ${fmtDate(state.editor.library.settings.consent.acceptedAt)}.` : 'Todavía no aceptado.'}
              </p>
            </div>
            <Segmented<WarnMode>
              label="Aviso de derechos"
              value={state.editor.library.settings.warnMode}
              onChange={(v) => void window.companion.librarySetWarnMode(v)}
              options={(Object.keys(WARN_MODE_LABELS) as WarnMode[]).map((v) => ({ value: v, label: WARN_MODE_LABELS[v] }))}
            />
          </div>
        </Card>

        <Card title="Registros" icon="logs">
          <div className="setting-row">
            <p className="muted grow">Archivos rotados para depurar. Nunca guardan contraseñas ni claves.</p>
            <Button variant="secondary" icon="logs" onClick={() => void window.companion.openLogs()}>
              Abrir carpeta
            </Button>
          </div>
        </Card>
      </div>
    </div>
  )
}

function BackupsCard({ state }: { state: AppState }) {
  const now = useAction(window.companion.backupNow)
  const restore = useAction(window.companion.restoreBackup)
  const b = state.features.backups
  return (
    <Card
      title="Copias de seguridad de OBS"
      icon="history"
      wide
      aside={
        <div className="row">
          <Button variant="ghost" size="sm" icon="folder" onClick={() => void window.companion.openBackupsDir()}>
            Abrir carpeta
          </Button>
          <Button size="sm" icon="shield" pending={now.pending} onClick={() => void now.run()}>
            Crear ahora
          </Button>
        </div>
      }
    >
      <p className="muted">Guarda perfiles, escenas y ajustes de OBS (no la contraseña del control remoto). Se crea una sola antes del primer cambio de cada sesión. Para restaurar, cierra OBS.</p>
      {b.length ? (
        <ul className="list">
          {b.map((x) => (
            <li key={x.id}>
              <span className="grow">
                {fmtDate(x.createdAt)} <span className="muted small">· {x.label || 'Copia'}</span>
              </span>
              <span className="muted small">{fmtBytes(x.sizeBytes)}</span>
              <Button variant="secondary" size="sm" icon="history" pending={restore.pending} onClick={() => void restore.run(x.id)}>
                Restaurar
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <Empty icon="history">Aún no hay copias.</Empty>
      )}
      <ErrorNote error={now.error ?? restore.error} onClose={() => (now.clearError(), restore.clearError())} />
    </Card>
  )
}
