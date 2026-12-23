import { useEffect, useState } from 'react'
import { Backdrop } from './backdrop/Backdrop'
import { Glyph } from './components/icons'
import { Sidebar, viewsFor, type View } from './components/Sidebar'
import { ClipsScreen } from './screens/ClipsScreen'
import { EditorScreen } from './screens/editor/EditorScreen'
import { HomeScreen } from './screens/HomeScreen'
import { PluginsScreen } from './screens/PluginsScreen'
import { ScenesScreen } from './screens/ScenesScreen'
import { WizardScreen } from './screens/WizardScreen'
import { BroadcastScreen } from './screens/BroadcastScreen'
import { GameScreen } from './screens/GameScreen'
import { NetTestScreen } from './screens/NetTestScreen'
import { RoleScreen } from './screens/RoleScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { useAppState } from './store'
import { LibraryScreen } from './screens/LibraryScreen'
import { UpdateBanner } from './components/UpdateUi'

const TITLES: Record<View, { title: string; lede: (game: boolean) => string }> = {
  link: {
    title: 'Conexión',
    lede: (game) =>
      game
        ? 'Esta PC captura el juego y lo envía a la PC de emisión con el mínimo impacto en FPS.'
        : 'Esta PC recibe la señal del juego dentro de OBS para mezclar, transmitir o grabar.'
  },
  nettest: { title: 'Test de red', lede: () => 'Comprueba si tu red aguanta el envío antes de jugar.' },
  settings: { title: 'Ajustes', lede: (game) => (game ? 'Apariencia, rol de este equipo y registros.' : 'Apariencia, copias de seguridad de OBS, rol de este equipo y registros.') },
  home: { title: 'Inicio', lede: () => 'Tu señal, de la partida al público.' },
  wizard: { title: 'Asistente', lede: () => 'Transmitir o grabar en tres pasos, con la mejor configuración para tu equipo.' },
  clips: { title: 'Clips', lede: (game) => (game ? 'Guarda jugadas desde esta PC con un atajo de teclado.' : 'Guarda las mejores jugadas y súbelas a la nube.') },
  editor: { title: 'Editor', lede: () => 'Convierte tus clips en vídeos verticales para TikTok, Shorts y Reels. Todo en local, sin marca de agua.' },
  library: { title: 'Memes y sonidos', lede: () => 'Tu biblioteca de sonidos, memes, GIFs y stickers: arrastra archivos, carpetas o packs ZIP y quedan catalogados con el volumen igualado.' },
  scenes: { title: 'Escenas y audio', lede: () => 'Plantillas de escenas, transiciones y un micrófono que suena bien.' },
  plugins: { title: 'Plugins', lede: () => 'Instala plugins verificados para OBS con un clic, y vuelve atrás si algo no te gusta.' }
}

export function App() {
  const state = useAppState()
  // Vista inicial opcional por hash (#view=clips): sólo lo usan las capturas de desarrollo.
  const [view, setView] = useState<View | null>(() => (/^#view=(\w+)/.exec(location.hash)?.[1] as View | undefined) ?? null)
  // Clip que el botón "Editar" de la lista de clips quiere abrir en el editor.
  const [editClip, setEditClip] = useState<string | null>(() => {
    const m = /[#&]edit=([^&]+)/.exec(location.hash)
    return m ? decodeURIComponent(m[1]!) : null
  })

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
  const allowed = viewsFor(role)
  const current: View = view && allowed.includes(view) ? view : game ? 'link' : 'home'
  // Sin fondo en el tema claro (liso) ni en el editor: allí la GPU es para el vídeo.
  const backdrop = state.settings.theme === 'dark' && !(role && current === 'editor')

  return (
    <div className={`app platform-${state.platform}`}>
      {backdrop && <Backdrop live={state.obs.streaming || state.obs.recording} still={game} />}
      {!role ? (
        <RoleScreen state={state} />
      ) : (
        <div className="shell">
          <Sidebar state={state} view={current} onView={setView} />
          <main className="content" key={current}>
            <UpdateBanner state={state} />
            <div className="page-head">
              <h1>{TITLES[current].title}</h1>
              <p className="lede">{TITLES[current].lede(game)}</p>
            </div>
            {current === 'home' && <HomeScreen state={state} go={setView} />}
            {current === 'wizard' && <WizardScreen state={state} />}
            {current === 'clips' && (
              <ClipsScreen
                state={state}
                onEdit={
                  game
                    ? undefined
                    : (clip) => {
                        setEditClip(clip)
                        setView('editor')
                      }
                }
              />
            )}
            {current === 'editor' && <EditorScreen state={state} openClip={editClip} onOpened={() => setEditClip(null)} />}
            {current === 'library' && <LibraryScreen state={state} />}
            {current === 'scenes' && <ScenesScreen state={state} />}
            {current === 'plugins' && <PluginsScreen state={state} />}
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
