import type { AppState } from '@shared/state'
import type { NetTestResult } from '@shared/types'
import { Button, Card, ErrorNote, Pill, Stat } from '../components/ui'
import { useAction } from '../store'
import { LinkPill } from './GameScreen'
import { fmtPct, skipTone } from '../format'

export function NetTestScreen({ state }: { state: AppState }) {
  return (
    <div className="grid">
      <NetTestCard state={state} />
    </div>
  )
}

function NetTestCard({ state }: { state: AppState }) {
  const test = useAction(window.companion.runNetTest)
  const { running, step, result } = state.netTest
  return (
    <Card
      title="Test de red"
      icon="gauge"
      wide
      aside={result ? <VerdictPill r={result} /> : <LinkPill state={state} />}
    >
      {running ? (
        <div className="progress-line">
          <span className="spinner" aria-hidden /> {step}
        </div>
      ) : result ? (
        <NetResult r={result} />
      ) : (
        <p className="muted">Mide ancho de banda, latencia, pérdida de paquetes y frames perdidos entre las dos PCs (≈ 10 s).</p>
      )}
      {!state.peer.reachable && <p className="muted small">Primero empareja la PC de juego en Conexión.</p>}
      <Button size="lg" icon="gauge" variant={result ? 'secondary' : 'primary'} onClick={() => void test.run()} pending={running} disabled={!state.peer.reachable}>
        {result ? 'Repetir test' : 'Probar mi red'}
      </Button>
      <ErrorNote error={test.error} onClose={test.clearError} />
    </Card>
  )
}

function VerdictPill({ r }: { r: NetTestResult }) {
  const tone = r.verdict === 'ok' ? 'ok' : r.verdict === 'justo' ? 'warn' : 'bad'
  const text = r.verdict === 'ok' ? 'Red OK' : r.verdict === 'justo' ? 'Va justa' : 'No alcanza'
  return <Pill tone={tone}>{text}</Pill>
}

function NetResult({ r }: { r: NetTestResult }) {
  return (
    <div className="nettest">
      <p className={`headline headline-${r.verdict}`}>{r.headline}</p>
      <div className="stats">
        <Stat label="Ancho de banda" value={`${r.throughputMbps} Mbps`} tone={r.throughputMbps >= r.requiredMbps * 1.5 ? 'ok' : r.throughputMbps >= r.requiredMbps * 1.1 ? 'warn' : 'bad'} />
        <Stat label="Latencia (ida y vuelta)" value={`${r.udp.rttAvgMs} ms`} tone={r.udp.rttAvgMs < 5 ? 'ok' : r.udp.rttAvgMs < 20 ? 'warn' : 'bad'} />
        <Stat label="Jitter" value={`${r.udp.jitterMs} ms`} tone={r.udp.jitterMs < 2 ? 'ok' : r.udp.jitterMs < 5 ? 'warn' : 'bad'} />
        <Stat label="Paquetes perdidos" value={fmtPct(r.udp.lossPct)} tone={skipTone(r.udp.lossPct * 2)} />
        <Stat label="Frames saltados (juego)" value={r.peerSkippedFramesPct == null ? '—' : fmtPct(r.peerSkippedFramesPct)} tone={r.peerSkippedFramesPct == null ? undefined : skipTone(r.peerSkippedFramesPct)} />
      </div>
      <ul className="recs">
        {r.recommendations.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  )
}
