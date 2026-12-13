import { useEffect, useState } from 'react'
import type { AppState } from '@shared/state'
import { Button, Card, ErrorNote, Pill, Stat } from '../components/ui'
import { useAction } from '../store'
import { ObsCard } from './ObsCard'
import { encoderLabel, fmtPct, skipTone } from '../format'

export function GameScreen({ state }: { state: AppState }) {
  const start = useAction(window.companion.startPairing)
  const stop = useAction(window.companion.stopPairing)
  const unpair = useAction(window.companion.unpair)
  const paired = state.settings.pairedPeer
  const { pairing, obs } = state
  const remaining = useCountdown(pairing.expiresAt)
  const skipped = obs.renderTotalFrames ? (obs.renderSkippedFrames / obs.renderTotalFrames) * 100 : 0

  return (
    <div className="grid">
      <ObsCard state={state} step={1} />

      <Card
        title="Emparejar con la PC de emisión"
        step={2}
        done={!!paired}
        aside={paired ? <Pill tone="ok">Con {paired.name}</Pill> : <Pill tone="idle">Sin emparejar</Pill>}
      >
        {pairing.open && pairing.code ? (
          <div className="pair-code">
            <p className="muted">En la PC de emisión, elige esta PC e introduce el código:</p>
            <div className="code" aria-label={`Código ${pairing.code.split('').join(' ')}`}>
              {pairing.code.slice(0, 4)}
              <span className="code-gap" />
              {pairing.code.slice(4)}
            </div>
            <p className="muted small">Caduca en {remaining}. Tu IP: {state.localIps.join(', ') || 'desconocida'}</p>
            <Button variant="ghost" onClick={() => void stop.run()}>
              Cancelar
            </Button>
          </div>
        ) : paired ? (
          <div className="row">
            <p className="muted grow">Esta PC enviará la señal a {paired.name} cuando la PC de emisión lo pida.</p>
            <Button variant="ghost" onClick={() => void start.run()}>
              Emparejar otra
            </Button>
            <Button variant="danger" onClick={() => void unpair.run()}>
              Olvidar
            </Button>
          </div>
        ) : (
          <>
            <p className="muted">Muestra un código de un solo uso para que la PC de emisión se conecte a esta de forma segura.</p>
            <Button onClick={() => void start.run()} pending={start.pending}>
              Mostrar código
            </Button>
          </>
        )}
        <ErrorNote error={start.error} onClose={start.clearError} />
      </Card>

      <Card title="Envío" step={3} done={obs.connected && !!paired} aside={<LinkPill state={state} />}>
        <div className="stats">
          <Stat label="FPS de OBS" value={obs.fps ?? '—'} />
          <Stat label="CPU de OBS" value={obs.cpuUsage != null ? `${obs.cpuUsage}%` : '—'} />
          <Stat label="Frames saltados" value={fmtPct(skipped)} tone={skipTone(skipped)} />
          <Stat label="Encoder" value={encoderLabel(state.encoder)} />
        </div>
        <p className="muted small">
          El transporte (NDI o SRT) y la calidad se eligen desde la PC de emisión. Con NDI esta PC no codifica vídeo; con SRT usa el encoder
          por hardware.
        </p>
      </Card>
    </div>
  )
}

export function LinkPill({ state }: { state: AppState }) {
  if (state.linkType === 'ethernet') return <Pill tone="ok">Cable Ethernet</Pill>
  if (state.linkType === 'wifi') return <Pill tone="warn">Wi-Fi</Pill>
  return <Pill tone="idle">Red desconocida</Pill>
}

function useCountdown(until: number | null): string {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!until) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [until])
  if (!until) return '—'
  const s = Math.max(0, Math.round((until - now) / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
