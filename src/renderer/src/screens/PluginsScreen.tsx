import { useEffect } from 'react'
import type { PluginView } from '@shared/features'
import type { AppState } from '@shared/state'
import { Glyph } from '../components/icons'
import { Button, Card, ErrorNote, Pill, Progress } from '../components/ui'
import { useAction } from '../store'

const STATE_PILL: Record<PluginView['state'], { label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' | 'info' }> = {
  not_installed: { label: 'No instalado', tone: 'idle' },
  installed: { label: 'Instalado', tone: 'ok' },
  update_available: { label: 'Actualización', tone: 'info' },
  incompatible: { label: 'No compatible', tone: 'bad' }
}

/**
 * Por qué te sirve cada plugin del catálogo, según el papel de esta PC. La PC de juego debe hacer lo
 * mínimo (más FPS en el juego); la de emisión, que monta y emite, es donde van los extras.
 */
const RECOMMEND: Record<'broadcast' | 'game', Record<string, string>> = {
  broadcast: {
    distroav: 'Imprescindible si recibes el juego por NDI.',
    'move-transition': 'Transiciones animadas entre Iniciando, Juego, Ya volvemos y Fin (los elementos se deslizan a su sitio).',
    'advanced-scene-switcher': 'Cambia solo a “Ya volvemos” si se corta la señal de la PC de juego, o a “Iniciando” a la hora que digas.',
    'composite-blur': 'Desenfoques bonitos para el fondo de las escenas de pausa o detrás de tu cámara.',
    'vertical-canvas': 'Emite o graba a la vez en vertical (9:16) para sacar shorts y TikToks del directo.',
    'source-record': 'Graba aparte sólo el juego o sólo tu cámara, ideal para editar después.',
    'background-removal': 'Quita el fondo de tu webcam sin pantalla verde. Mejor aquí que en la PC de juego.',
    'multi-rtmp': 'Emite a Kick y a otra plataforma a la vez desde este equipo.'
  },
  game: {
    distroav: 'Imprescindible para enviar el juego por NDI a la PC de emisión. En esta PC no instales nada más: cuanto menos haga OBS aquí, más FPS en el juego.'
  }
}

export function PluginsScreen({ state }: { state: AppState }) {
  const p = state.features.plugins
  const rec = RECOMMEND[state.settings.role === 'game' ? 'game' : 'broadcast']
  const refresh = useAction(window.companion.refreshPlugins)
  // Vuelve a mirar cada pocos segundos si OBS está abierto (y qué hay instalado).
  useEffect(() => {
    void window.companion.refreshPlugins()
    const t = setInterval(() => void window.companion.refreshPlugins(), 4000)
    return () => clearInterval(t)
  }, [])
  return (
    <div className="grid">
      <Card
        title="Catálogo verificado"
        icon="shield"
        wide
        aside={
          <Button variant="ghost" size="sm" icon="refresh" pending={refresh.pending} onClick={() => void refresh.run()}>
            Comprobar
          </Button>
        }
      >
        <p className="muted">
          Catálogo {p.catalogVersion}. Cada descarga viene de la página oficial del plugin en GitHub y se comprueba su huella SHA-256 antes de instalar. Si algo falla, se deja todo como estaba y
          siempre puedes volver a la versión anterior.
        </p>
        {p.obsRunning && (
          <div className="note">
            <Glyph name="alert" size={18} />
            <span>OBS está abierto. Al pulsar Instalar o Actualizar, la app cierra OBS, instala el plugin y vuelve a abrir OBS (si estás en directo o grabando, espera a terminar). Para volver atrás o quitar un plugin, cierra OBS.</span>
          </div>
        )}
      </Card>
      {[...p.items]
        .sort((a, b) => Number(!!rec[b.id]) - Number(!!rec[a.id]))
        .map((it) => (
        <PluginCard key={it.id} it={it} why={rec[it.id] ?? null} busy={p.busyId === it.id} progress={p.busyId === it.id ? p.progress : null} obsRunning={p.obsRunning} disabled={!!p.busyId && p.busyId !== it.id} />
      ))}
    </div>
  )
}

function PluginCard({ it, why, busy, progress, disabled, obsRunning }: { it: PluginView; why: string | null; busy: boolean; progress: number | null; disabled: boolean; obsRunning: boolean }) {
  const install = useAction(window.companion.installPluginClosingObs)
  const rollback = useAction(window.companion.rollbackPlugin)
  const remove = useAction(window.companion.uninstallPlugin)
  const pill = STATE_PILL[it.state]
  const managed = it.installedVersion !== null && it.installedVersion !== 'desconocida'
  return (
    <Card title={it.name} icon="puzzle" inactive={it.state === 'incompatible'} aside={<Pill tone={pill.tone}>{pill.label}</Pill>}>
      {why && (
        <div className="note">
          <Glyph name="check" size={16} />
          <span>
            <b>Recomendado para ti.</b> {why}
          </span>
        </div>
      )}
      <p className="muted">{it.description}</p>
      <div className="row small muted">
        <span>Versión {it.version}</span>
        {it.installedVersion && <span>· Instalada {it.installedVersion}</span>}
        <span>· OBS {it.minObs}+{it.minObsVerified ? '' : ' (estimado)'}</span>
      </div>
      {it.reason && <p className="small muted">{it.reason}</p>}
      {it.notes && <p className="small muted">{it.notes}</p>}
      {busy && progress !== null && <Progress value={progress} label={`Descargando ${it.name}`} />}
      <ErrorNote error={install.error ?? rollback.error ?? remove.error} onClose={() => (install.clearError(), rollback.clearError(), remove.clearError())} />
      <div className="row">
        {(it.state === 'not_installed' || it.state === 'update_available') && (
          <Button icon="download" pending={busy || install.pending} disabled={disabled} onClick={() => void install.run(it.id)}>
            {obsRunning ? (it.state === 'update_available' ? 'Cerrar OBS y actualizar' : 'Cerrar OBS e instalar') : it.state === 'update_available' ? 'Actualizar' : 'Instalar'}
          </Button>
        )}
        {it.state === 'installed' && !managed && (
          <Button variant="secondary" icon="download" pending={busy || install.pending} disabled={disabled} onClick={() => void install.run(it.id)}>
            Reinstalar con la app
          </Button>
        )}
        {it.hasBackup && (
          <Button variant="secondary" icon="history" pending={rollback.pending} disabled={disabled || obsRunning} onClick={() => void rollback.run(it.id)}>
            Volver a la anterior
          </Button>
        )}
        {managed && (
          <Button variant="ghost" icon="trash" pending={remove.pending} disabled={disabled || obsRunning} onClick={() => void remove.run(it.id)}>
            Quitar
          </Button>
        )}
        <span className="grow" />
        <button className="icon-btn" title="Página del plugin" aria-label="Página del plugin" onClick={() => void window.companion.openPluginPage(it.id)}>
          <Glyph name="external" size={16} />
        </button>
      </div>
    </Card>
  )
}
