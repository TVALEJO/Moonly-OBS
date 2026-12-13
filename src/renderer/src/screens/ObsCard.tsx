import type { AppState } from '@shared/state'
import { Button, Card, ErrorNote, Pill } from '../components/ui'
import { useAction } from '../store'

export function ObsCard({ state, step }: { state: AppState; step?: number }) {
  const prepare = useAction(window.companion.prepareObs)
  const { obs, obsInstall } = state
  const installed = obsInstall?.installed ?? false

  return (
    <Card
      title="OBS Studio"
      icon="studio"
      step={step}
      aside={
        obs.connected ? (
          <Pill tone="ok">Conectado · OBS {obs.version}</Pill>
        ) : !installed ? (
          <Pill tone="bad">No instalado</Pill>
        ) : (
          <Pill tone="idle">Sin conectar</Pill>
        )
      }
    >
      {!installed ? (
        <>
          <p className="muted">
            OBS Companion controla el OBS oficial, no lo incluye. Instálalo desde obsproject.com y vuelve aquí.
          </p>
          <div className="row">
            <Button icon="download" onClick={() => void window.companion.openObsDownload()}>
              Descargar OBS
            </Button>
            <Button variant="ghost" onClick={() => void prepare.run()} pending={prepare.pending}>
              Ya lo instalé
            </Button>
          </div>
        </>
      ) : obs.connected ? (
        <p className="muted">Control remoto activo en este equipo (WebSocket local con contraseña guardada en el llavero).</p>
      ) : (
        <>
          <p className="muted">
            Activaré el control remoto de OBS con una contraseña aleatoria guardada en el llavero y lo abriré. Si OBS ya está abierto la
            primera vez, te pediré cerrarlo.
          </p>
          <Button icon="arrow" onClick={() => void prepare.run()} pending={prepare.pending}>
            {prepare.pending ? 'Preparando OBS…' : 'Preparar y abrir OBS'}
          </Button>
        </>
      )}
      <ErrorNote error={prepare.error} onClose={prepare.clearError} />
    </Card>
  )
}
