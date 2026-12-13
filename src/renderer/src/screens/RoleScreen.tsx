import type { AppState } from '@shared/state'
import { Glyph, Tile, type GlyphName } from '../components/icons'
import { ErrorNote } from '../components/ui'
import { useAction } from '../store'

export function RoleScreen({ state }: { state: AppState }) {
  const choose = useAction(window.companion.chooseRole)
  const suggested = state.platform === 'win32' ? 'game' : 'broadcast'
  return (
    <main className="role-screen">
      <div className="role-intro">
        <Tile name="broadcast" size={52} />
        <p className="eyebrow">Primer arranque en esta PC</p>
        <h1>¿Qué hará esta computadora?</h1>
        <p className="lede">Elige una vez por equipo. Puedes cambiarlo después en Ajustes.</p>
      </div>
      <div className="role-grid">
        <RoleCard
          title="PC de juego"
          icon="game"
          text="Aquí juegas. Envía imagen y audio a la otra PC con el mínimo uso de CPU y GPU."
          recommended={suggested === 'game'}
          pending={choose.pending}
          onClick={() => void choose.run('game')}
        />
        <RoleCard
          title="PC de emisión"
          icon="studio"
          text="Recibe la señal del juego, la mezcla con cámara, micro y overlays, y transmite o graba."
          recommended={suggested === 'broadcast'}
          pending={choose.pending}
          onClick={() => void choose.run('broadcast')}
        />
      </div>
      <ErrorNote error={choose.error} onClose={choose.clearError} />
    </main>
  )
}

function RoleCard(p: { title: string; icon: GlyphName; text: string; recommended: boolean; pending: boolean; onClick: () => void }) {
  return (
    <button className="role-card" onClick={p.onClick} disabled={p.pending}>
      <div className="role-card-top">
        <Tile name={p.icon} size={52} />
        {p.recommended && <span className="chip chip-accent">Recomendado aquí</span>}
      </div>
      <span className="role-title">{p.title}</span>
      <span className="role-text">{p.text}</span>
      <span className="role-cta">
        Elegir <Glyph name="arrow" size={16} />
      </span>
    </button>
  )
}
