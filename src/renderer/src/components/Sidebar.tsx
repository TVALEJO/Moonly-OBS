import type { AppState } from '@shared/state'
import { Tile, type GlyphName } from './icons'
import { Pill } from './ui'

export type View = 'home' | 'wizard' | 'link' | 'clips' | 'editor' | 'library' | 'scenes' | 'plugins' | 'nettest' | 'settings'

interface Item {
  id: View
  label: string
  icon: GlyphName
}

const BROADCAST: Item[] = [
  { id: 'home', label: 'Inicio', icon: 'home' },
  { id: 'wizard', label: 'Asistente', icon: 'wand' },
  { id: 'clips', label: 'Clips', icon: 'clip' },
  { id: 'editor', label: 'Editor', icon: 'film' },
  { id: 'library', label: 'Memes y sonidos', icon: 'library' },
  { id: 'scenes', label: 'Escenas y audio', icon: 'scenes' },
  { id: 'plugins', label: 'Plugins', icon: 'puzzle' }
]
const BROADCAST_NET: Item[] = [
  { id: 'link', label: 'Conexión', icon: 'link' },
  { id: 'nettest', label: 'Test de red', icon: 'gauge' }
]
const GAME: Item[] = [
  { id: 'link', label: 'Conexión', icon: 'link' },
  { id: 'clips', label: 'Atajo de clip', icon: 'clip' }
]

export function viewsFor(role: 'game' | 'broadcast' | null): View[] {
  return role === 'game' ? [...GAME.map((i) => i.id), 'settings'] : [...BROADCAST, ...BROADCAST_NET].map((i) => i.id).concat('settings')
}

export function Sidebar({ state, view, onView }: { state: AppState; view: View; onView: (v: View) => void }) {
  const role = state.settings.role
  const peerTone = state.peer.reachable ? 'ok' : state.settings.pairedPeer ? 'bad' : 'idle'

  const renderItem = (i: Item, key: string) => (
    <button key={key} className={`nav-item ${i.id === view ? 'nav-on' : ''}`} onClick={() => onView(i.id)} aria-current={i.id === view ? 'page' : undefined}>
      <Tile name={i.icon} size={26} inactive={i.id !== view} />
      <span className="nav-label">{i.label}</span>
      {i.id === 'clips' && role === 'broadcast' && state.features.uploads.some((u) => u.status === 'uploading') && <span className="chip chip-accent">Subiendo</span>}
      {i.id === 'editor' && Object.values(state.editor.jobs).some((j) => j.status === 'running') && <span className="chip chip-accent">Exportando</span>}
      {i.id === 'library' && state.editor.library.importing && <span className="chip chip-accent">Importando</span>}
      {i.id === 'plugins' && state.features.plugins.items.some((p) => p.state === 'update_available') && <span className="chip chip-accent">Nuevo</span>}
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
        {role === 'game' ? (
          GAME.map((i) => renderItem(i, i.id))
        ) : (
          <>
            {BROADCAST.map((i) => renderItem(i, i.id))}
            <div className="nav-sep">Red entre PCs</div>
            {BROADCAST_NET.map((i) => renderItem(i, i.id))}
          </>
        )}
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
