import { useEffect } from 'react'
import { Pill } from './components/ui'
import { BroadcastScreen } from './screens/BroadcastScreen'
import { GameScreen } from './screens/GameScreen'
import { RoleScreen } from './screens/RoleScreen'
import { useAction, useAppState } from './store'

export function App() {
  const state = useAppState()
  const reset = useAction(window.companion.resetRole)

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
  return (
    <div className={`app platform-${state.platform}`}>
      <header className="topbar">
        <div className="brand">
          <span className="logo" aria-hidden />
          <span>OBS Companion</span>
          {role && <span className="role-tag">{role === 'game' ? 'PC de juego' : 'PC de emisión'}</span>}
        </div>
        <div className="topbar-right">
          {role && (
            <>
              <Pill tone={state.obs.connected ? 'ok' : 'idle'}>OBS</Pill>
              {role === 'broadcast' && (
                <Pill tone={state.peer.reachable ? 'ok' : state.settings.pairedPeer ? 'bad' : 'idle'}>PC de juego</Pill>
              )}
              <button className="link" onClick={() => void window.companion.openLogs()}>
                Registros
              </button>
              <button className="link" onClick={() => void reset.run()}>
                Cambiar rol
              </button>
            </>
          )}
        </div>
      </header>

      {!role ? (
        <RoleScreen state={state} />
      ) : (
        <main className="content">
          <div className="page-head">
            <h1>{role === 'game' ? 'Enviar el juego' : 'Recibir el juego'}</h1>
            <p className="lede">
              {role === 'game'
                ? 'Esta PC captura el juego y lo envía a la PC de emisión con el mínimo impacto en FPS.'
                : 'Esta PC recibe la señal del juego dentro de OBS para mezclar, transmitir o grabar.'}
            </p>
          </div>
          {role === 'game' ? <GameScreen state={state} /> : <BroadcastScreen state={state} />}
        </main>
      )}

      {state.notice && (
        <div className={`toast toast-${state.notice.kind}`} role="status" onClick={() => void window.companion.dismissNotice()}>
          {state.notice.text}
        </div>
      )}
    </div>
  )
}
