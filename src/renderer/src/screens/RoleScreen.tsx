import type { AppState } from '@shared/state'
import { ErrorNote } from '../components/ui'
import { useAction } from '../store'

export function RoleScreen({ state }: { state: AppState }) {
  const choose = useAction(window.companion.chooseRole)
  const suggested = state.platform === 'win32' ? 'game' : 'broadcast'
  return (
    <main className="role-screen">
      <div className="role-intro">
        <p className="eyebrow">Primer arranque en esta PC</p>
        <h1>¿Qué hará esta computadora?</h1>
        <p className="lede">Elige una vez por equipo. Puedes cambiarlo después con «Cambiar rol», arriba a la derecha.</p>
      </div>
      <div className="role-grid">
        <RoleCard
          title="PC de juego"
          icon="🎮"
          text="Aquí juegas. Envía la imagen y el audio a la otra PC usando lo mínimo de CPU y GPU."
          recommended={suggested === 'game'}
          pending={choose.pending}
          onClick={() => void choose.run('game')}
        />
        <RoleCard
          title="PC de emisión"
          icon="📡"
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

function RoleCard(p: { title: string; icon: string; text: string; recommended: boolean; pending: boolean; onClick: () => void }) {
  return (
    <button className="role-card" onClick={p.onClick} disabled={p.pending}>
      {p.recommended && <span className="badge">Recomendado para este equipo</span>}
      <span className="role-icon" aria-hidden>
        {p.icon}
      </span>
      <span className="role-title">{p.title}</span>
      <span className="role-text">{p.text}</span>
    </button>
  )
}
