import type { AppState } from '@shared/state'
import { Tile, type GlyphName } from './icons'
import { Pill } from './ui'

export type View = 'link' | 'nettest' | 'settings'

interface Item {
  id: View | 'soon'
  label: string
  icon: GlyphName
  soon?: boolean
}

const MAIN: Item[] = [
  { id: 'link', label: 'Conexión', icon: 'link' },
  { id: 'nettest', label: 'Test de red', icon: 'gauge' }
]

/** Funciones de fases siguientes: visibles pero inactivas. */
const SOON: Item[] = [
  { id: 'soon', label: 'Asistente', icon: 'wand', soon: true },
  { id: 'soon', label: 'Clips', icon: 'clip', soon: true },
  { id: 'soon', label: 'Escenas', icon: 'scenes', soon: true },
  { id: 'soon', label: 'Plugins', icon: 'puzzle', soon: true }
]

export function Sidebar({ state, view, onView }: { state: AppState; view: View; onView: (v: View) => void }) {
  const role = state.settings.role
  const items = role === 'game' ? MAIN.filter((i) => i.id !== 'nettest') : MAIN
  const peerTone = state.peer.reachable ? 'ok' : state.settings.pairedPeer ? 'bad' : 'idle'

  const renderItem = (i: Item, key: string) => (
    <button
      key={key}
      className={`nav-item ${i.id === view ? 'nav-on' : ''}`}
      onClick={() => !i.soon && onView(i.id as View)}
      disabled={i.soon}
      aria-current={i.id === view ? 'page' : undefined}
    >
      <Tile name={i.icon} size={26} inactive={i.soon || i.id !== view} />
      <span className="nav-label">{i.label}</span>
      {i.soon && <span className="chip chip-muted">Pronto</span>}
    </button>
  )

  return (
    <aside className="sidebar">
      <div className="brand">
        <Tile name="broadcast" size={40} />
        <div className="brand-text">
          <span className="brand-name">OBS Companion</span>
          <span className="chip chip-mono">v{state.appVersion}</span>
        </div>
      </div>

      <div className="role-switch">{role === 'game' ? 'PC de juego' : 'PC de emisión'}</div>

      <nav className="nav" aria-label="Secciones">
        {items.map((i) => renderItem(i, i.id))}
        <div className="nav-sep">Próximas fases</div>
        {SOON.map((i) => renderItem(i, i.label))}
      </nav>

      <div className="sidebar-foot">
        <div className="status-list">
          <Pill tone={state.obs.connected ? 'ok' : 'idle'}>{state.obs.connected ? 'OBS conectado' : 'OBS sin conectar'}</Pill>
          {role === 'broadcast' && (
            <Pill tone={peerTone}>{state.peer.reachable ? 'PC de juego en línea' : state.settings.pairedPeer ? 'PC de juego sin respuesta' : 'Sin PC de juego'}</Pill>
          )}
        </div>
        {renderItem({ id: 'settings', label: 'Ajustes', icon: 'settings' }, 'settings')}
      </div>
    </aside>
  )
}
