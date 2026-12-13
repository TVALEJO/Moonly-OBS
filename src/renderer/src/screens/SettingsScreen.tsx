import type { AppState } from '@shared/state'
import type { Theme } from '@shared/types'
import { Button, Card, Segmented } from '../components/ui'
import { useAction } from '../store'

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

      <Card title="Registros" icon="logs">
        <div className="setting-row">
          <p className="muted grow">Archivos rotados para depurar. Nunca guardan contraseñas ni claves.</p>
          <Button variant="secondary" icon="logs" onClick={() => void window.companion.openLogs()}>
            Abrir carpeta
          </Button>
        </div>
      </Card>
    </div>
  )
}
