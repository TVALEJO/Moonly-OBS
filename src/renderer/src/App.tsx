import { useEffect, useState } from 'react'
import { Glyph } from './components/icons'
import { Sidebar, type View } from './components/Sidebar'
import { BroadcastScreen } from './screens/BroadcastScreen'
import { GameScreen } from './screens/GameScreen'
import { NetTestScreen } from './screens/NetTestScreen'
import { RoleScreen } from './screens/RoleScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { useAppState } from './store'

const TITLES: Record<View, { title: string; lede: (game: boolean) => string }> = {
  link: {
    title: 'Conexión',
    lede: (game) =>
      game
        ? 'Esta PC captura el juego y lo envía a la PC de emisión con el mínimo impacto en FPS.'
        : 'Esta PC recibe la señal del juego dentro de OBS para mezclar, transmitir o grabar.'
  },
  nettest: { title: 'Test de red', lede: () => 'Comprueba si tu red aguanta el envío antes de jugar.' },
  settings: { title: 'Ajustes', lede: () => 'Apariencia, rol de este equipo y registros.' }
}

export function App() {
  const state = useAppState()
  const [view, setView] = useState<View>('link')

  useEffect(() => {
    if (state) document.documentElement.dataset.theme = state.settings.theme
  }, [state?.settings.theme])

  useEffect(() => {
    if (!state?.notice) return
    const t = setTimeout(() => void window.companion.dismissNotice(), 5000)
    return () => clearTimeout(t)
  }, [state?.notice])

  if (!state) {
    return (
      <div className="boot">
        <span className="spinner spinner-lg" aria-label="Cargando" />
      </div>
    )
  }

  const role = state.settings.role
  const game = role === 'game'
  const current: View = game && view === 'nettest' ? 'link' : view

  return (
    <div className={`app platform-${state.platform}`}>
      {!role ? (
        <RoleScreen state={state} />
      ) : (
        <div className="shell">
          <Sidebar state={state} view={current} onView={setView} />
          <main className="content" key={current}>
            <div className="page-head">
              <h1>{TITLES[current].title}</h1>
              <p className="lede">{TITLES[current].lede(game)}</p>
            </div>
            {current === 'link' && (game ? <GameScreen state={state} /> : <BroadcastScreen state={state} onNetTest={() => setView('nettest')} />)}
            {current === 'nettest' && <NetTestScreen state={state} />}
            {current === 'settings' && <SettingsScreen state={state} />}
          </main>
        </div>
      )}

      {state.notice && (
        <div className={`toast toast-${state.notice.kind}`} role="status" onClick={() => void window.companion.dismissNotice()}>
          <Glyph name={state.notice.kind === 'success' ? 'check' : state.notice.kind === 'warning' ? 'alert' : 'info'} size={18} />
          <span>{state.notice.text}</span>
        </div>
      )}
    </div>
  )
}
