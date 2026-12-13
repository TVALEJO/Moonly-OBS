/** Auto-actualización: aviso "Hay una versión nueva", cambios de la release y tarjeta de Ajustes. */
import { useState } from 'react'
import { UPDATE_MODE_LABELS, type UpdateMode, type UpdateState } from '@shared/update'
import type { AppState } from '@shared/state'
import { useAction } from '../store'
import { Glyph } from './icons'
import { Button, Card, ErrorNote, Modal, Progress, Segmented, Switch } from './ui'

function Changelog(props: { u: UpdateState; onClose: () => void }) {
  const c = props.u.candidate
  if (!c) return null
  return (
    <Modal
      title={`Cambios de la versión ${c.version}`}
      icon="info"
      onClose={props.onClose}
      footer={
        <Button variant="ghost" icon="external" onClick={() => void window.companion.updateOpenRelease()}>
          Ver en GitHub
        </Button>
      }
    >
      <pre className="changelog">{c.notes.trim() || 'La release no tiene notas.'}</pre>
    </Modal>
  )
}

/** Aviso en modo "Preguntar": Actualizar ahora / Más tarde / Ver cambios. */
export function UpdateBanner({ state }: { state: AppState }) {
  const u = state.update
  const [hidden, setHidden] = useState<string | null>(null)
  const [log, setLog] = useState(false)
  const apply = useAction(window.companion.updateApply)
  const download = useAction(window.companion.updateDownload)
  const c = u.candidate
  const show = u.config.mode === 'preguntar' && c && hidden !== c.version && ['available', 'downloading', 'ready', 'waiting', 'error'].includes(u.phase)
  if (!show || !c) return null
  const now = async () => {
    if (u.phase === 'available' || u.phase === 'error') {
      const ok = await download.run()
      if (ok === undefined) return
    }
    await apply.run()
  }
  return (
    <div className="update-banner" role="status">
      <Glyph name="download" size={18} />
      <div className="grow">
        <strong>Hay una versión nueva: {c.version}</strong>
        {u.phase === 'downloading' && (
          <div className="row small">
            <Progress value={u.progress} label="Descarga de la actualización" /> <span className="muted">{Math.round(u.progress * 100)}%</span>
          </div>
        )}
        {(u.phase === 'waiting' || u.phase === 'error' || !u.canApply) && <p className="muted small">{!u.canApply ? 'Esta copia no se puede actualizar sola: descarga el instalador desde GitHub.' : u.message}</p>}
      </div>
      {u.canApply && (
        <Button variant="primary" size="sm" pending={download.pending || apply.pending || u.phase === 'downloading'} disabled={u.phase === 'waiting' || u.phase === 'applying'} onClick={() => void now()}>
          Actualizar ahora
        </Button>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setHidden(c.version)
          void window.companion.updateLater()
        }}
      >
        Más tarde
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setLog(true)}>
        Ver cambios
      </Button>
      <ErrorNote error={download.error ?? apply.error} onClose={() => (download.clearError(), apply.clearError())} />
      {log && <Changelog u={u} onClose={() => setLog(false)} />}
    </div>
  )
}

export function UpdateCard({ state }: { state: AppState }) {
  const u = state.update
  const check = useAction(window.companion.updateCheck)
  const setCfg = useAction(window.companion.updateSetConfig)
  const pull = useAction(window.companion.updateGitPull)
  const download = useAction(window.companion.updateDownload)
  const apply = useAction(window.companion.updateApply)
  const [repo, setRepo] = useState(u.config.repo)
  const [token, setToken] = useState('')
  const [log, setLog] = useState(false)
  const c = u.candidate
  return (
    <Card title="Actualizaciones" icon="download">
      <div className="setting-row">
        <div>
          <div className="setting-name">Versión {u.current}</div>
          <p className="muted small">
            {u.lastCheck ? `Última comprobación: ${new Date(u.lastCheck).toLocaleString('es-ES')}.` : 'Se comprueba al iniciar y cada 6 horas.'} {u.message}
          </p>
        </div>
        <Button variant="secondary" icon="refresh" pending={check.pending || u.phase === 'checking'} onClick={() => void check.run()}>
          Buscar actualizaciones
        </Button>
      </div>
      {c && (
        <div className="setting-row">
          <div className="grow">
            <div className="setting-name">Nueva: {c.version}{c.prerelease ? ' (beta)' : ''}</div>
            {u.phase === 'downloading' && <Progress value={u.progress} label="Descarga de la actualización" />}
          </div>
          <Button variant="ghost" size="sm" onClick={() => setLog(true)}>
            Ver cambios
          </Button>
          {u.canApply && u.phase !== 'ready' && u.phase !== 'waiting' && (
            <Button variant="secondary" size="sm" pending={download.pending || u.phase === 'downloading'} onClick={() => void download.run()}>
              Descargar
            </Button>
          )}
          {u.canApply && (u.phase === 'ready' || u.phase === 'waiting') && (
            <Button variant="primary" size="sm" pending={apply.pending} disabled={u.phase === 'waiting'} onClick={() => void apply.run()}>
              Instalar y reiniciar
            </Button>
          )}
        </div>
      )}
      <div className="setting-row">
        <div>
          <div className="setting-name">Modo</div>
          <p className="muted small">Automático descarga sola e instala cuando no haya exportaciones, transcripciones ni análisis en curso.</p>
        </div>
        <Segmented<UpdateMode>
          label="Modo de actualización"
          value={u.config.mode}
          onChange={(mode) => void setCfg.run({ mode })}
          options={(Object.keys(UPDATE_MODE_LABELS) as UpdateMode[]).map((v) => ({ value: v, label: UPDATE_MODE_LABELS[v] }))}
        />
      </div>
      <div className="setting-row">
        <div>
          <div className="setting-name">Canal beta</div>
          <p className="muted small">Incluye las versiones de prueba (prereleases).</p>
        </div>
        <Switch checked={u.config.beta} onChange={(beta) => void setCfg.run({ beta })} label="Canal beta" />
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="setting-name">Repositorio</div>
          <div className="row">
            <input className="input grow" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="usuario/repositorio" aria-label="Repositorio de GitHub" />
            <Button variant="ghost" size="sm" disabled={repo === u.config.repo} onClick={() => void setCfg.run({ repo: repo.trim() })}>
              Guardar
            </Button>
          </div>
        </div>
      </div>
      <div className="setting-row">
        <div className="grow">
          <div className="setting-name">Token (sólo repos privados)</div>
          <p className="muted small">
            {u.hasToken ? 'Hay un token guardado en el llavero del sistema (o en OC_GITHUB_TOKEN).' : 'Sin token. También vale la variable de entorno OC_GITHUB_TOKEN.'} Nunca se guarda en texto plano.
          </p>
          <div className="row">
            <input className="input grow" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="github_pat_…" aria-label="Token de GitHub" autoComplete="off" />
            <Button variant="ghost" size="sm" disabled={!token} onClick={() => void window.companion.updateSetToken(token).then(() => setToken(''))}>
              Guardar
            </Button>
            {u.hasToken && (
              <Button variant="ghost" size="sm" onClick={() => void window.companion.updateSetToken(null)}>
                Quitar
              </Button>
            )}
          </div>
        </div>
      </div>
      {u.git && (
        <div className="setting-row">
          <p className="muted grow">La app corre desde un clon de git: puedes traer los cambios con "git pull --ff-only" (no se hace si tienes cambios locales).</p>
          <Button variant="secondary" pending={pull.pending} onClick={() => void pull.run()}>
            Actualizar el código
          </Button>
        </div>
      )}
      <ErrorNote error={check.error ?? setCfg.error ?? pull.error ?? download.error ?? apply.error} onClose={() => (check.clearError(), setCfg.clearError(), pull.clearError(), download.clearError(), apply.clearError())} />
      {log && <Changelog u={u} onClose={() => setLog(false)} />}
    </Card>
  )
}
