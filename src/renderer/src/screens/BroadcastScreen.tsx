import { useState } from 'react'
import type { AppState } from '@shared/state'
import type { LinkQuality, NetTestResult, Transport } from '@shared/types'
import { Button, Card, ErrorNote, Pill, Segmented, Stat } from '../components/ui'
import { useAction } from '../store'
import { ObsCard } from './ObsCard'
import { LinkPill } from './GameScreen'
import { encoderLabel, fmtPct, skipTone } from '../format'

export function BroadcastScreen({ state }: { state: AppState }) {
  return (
    <div className="grid">
      <ObsCard state={state} step={1} />
      <PairCard state={state} />
      <LinkCard state={state} />
      <NetTestCard state={state} />
    </div>
  )
}

function PairCard({ state }: { state: AppState }) {
  const pair = useAction(window.companion.pairWith)
  const unpair = useAction(window.companion.unpair)
  const paired = state.settings.pairedPeer
  const games = state.discovered.filter((d) => d.role === 'game')
  const [host, setHost] = useState(state.settings.manualPeerHost ?? '')
  const [port, setPort] = useState(String(state.settings.peerPort))
  const [code, setCode] = useState('')
  const [manual, setManual] = useState(false)

  const peerTone = paired ? (state.peer.reachable ? 'ok' : 'bad') : 'idle'
  const peerLabel = paired ? (state.peer.reachable ? `${paired.name} en línea` : `${paired.name} sin respuesta`) : 'Sin emparejar'

  if (paired) {
    const s = state.peer.status
    return (
      <Card title="PC de juego" step={2} done={state.peer.reachable} aside={<Pill tone={peerTone}>{peerLabel}</Pill>}>
        <div className="stats">
          <Stat label="OBS allí" value={s?.obs.connected ? 'Conectado' : 'Sin OBS'} tone={s?.obs.connected ? 'ok' : 'warn'} />
          <Stat label="FPS" value={s?.obs.fps ?? '—'} />
          <Stat label="Red" value={s ? (s.linkType === 'ethernet' ? 'Cable' : s.linkType === 'wifi' ? 'Wi-Fi' : '—') : '—'} tone={s?.linkType === 'wifi' ? 'warn' : undefined} />
          <Stat label="Encoder" value={encoderLabel(s?.encoder ?? null)} />
        </div>
        <ErrorNote error={state.peer.reachable ? null : state.peer.lastError} />
        <div className="row">
          <span className="muted small grow">
            {paired.host}:{paired.port}
          </span>
          <Button variant="danger" onClick={() => void unpair.run()}>
            Olvidar
          </Button>
        </div>
      </Card>
    )
  }

  const submit = (h: string, p: number) => void pair.run(h, p, code.trim())
  return (
    <Card title="PC de juego" step={2} aside={<Pill tone="idle">Sin emparejar</Pill>}>
      <p className="muted">En la PC de juego pulsa “Mostrar código” y escríbelo aquí.</p>
      <label className="field">
        <span>Código de emparejamiento</span>
        <input
          className="input input-code"
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          placeholder="XXXX XXXX"
          maxLength={9}
          autoComplete="off"
          spellCheck={false}
        />
      </label>
      {games.length > 0 && !manual ? (
        <ul className="peer-list">
          {games.map((g) => (
            <li key={g.id}>
              <div>
                <strong>{g.name}</strong>
                <span className="muted small"> · {g.host}</span>
              </div>
              <Button onClick={() => submit(g.host, g.port)} pending={pair.pending} disabled={code.replace(/\s/g, '').length < 8}>
                Emparejar
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="row">
          <label className="field grow">
            <span>IP de la PC de juego</span>
            <input className="input" value={host} onChange={(e) => setHost(e.target.value.trim())} placeholder="192.168.1.50" />
          </label>
          <label className="field" style={{ width: 110 }}>
            <span>Puerto</span>
            <input className="input" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))} />
          </label>
          <Button onClick={() => submit(host, Number(port))} pending={pair.pending} disabled={!host || code.replace(/\s/g, '').length < 8}>
            Emparejar
          </Button>
        </div>
      )}
      <div className="row">
        {games.length === 0 && <span className="muted small grow">Buscando PCs de juego en la red… Si no aparece, escribe su IP.</span>}
        {(games.length > 0 || manual) && (
          <button className="link" onClick={() => setManual(!manual)}>
            {manual ? 'Ver PCs encontradas' : 'Introducir IP manualmente'}
          </button>
        )}
      </div>
      <ErrorNote error={pair.error} onClose={pair.clearError} />
    </Card>
  )
}

function LinkCard({ state }: { state: AppState }) {
  const connect = useAction(window.companion.connectLink)
  const update = useAction(window.companion.updateSettings)
  const s = state.settings
  const ready = state.obs.connected && state.peer.reachable
  return (
    <Card title="Señal del juego" step={3} aside={state.peer.status?.transport ? <Pill tone="ok">Enviando por {state.peer.status.transport.toUpperCase()}</Pill> : null}>
      <div className="form-grid">
        <div className="field">
          <span>Transporte</span>
          <Segmented<Transport>
            label="Transporte"
            value={s.transport}
            onChange={(v) => void update.run({ transport: v })}
            options={[
              { value: 'ndi', label: 'NDI (recomendado con cable)', hint: 'Calidad máxima, latencia mínima; necesita ~100+ Mbps' },
              { value: 'srt', label: 'SRT (Wi-Fi / red justa)', hint: 'Codifica en la PC de juego; 10–40 Mbps' }
            ]}
          />
        </div>
        <div className="field">
          <span>Calidad del envío</span>
          <Segmented<LinkQuality>
            label="Calidad del envío"
            value={s.linkQuality}
            onChange={(v) => void update.run({ linkQuality: v })}
            options={[
              { value: '1080p60', label: '1080p60' },
              { value: '1080p30', label: '1080p30' },
              { value: '720p60', label: '720p60' },
              { value: '720p30', label: '720p30' }
            ]}
          />
        </div>
        {s.transport === 'srt' && (
          <div className="row">
            <label className="field grow">
              <span>Bitrate SRT: {Math.round(s.srtBitrateKbps / 1000)} Mbps</span>
              <input
                type="range"
                min={4000}
                max={40000}
                step={1000}
                value={s.srtBitrateKbps}
                onChange={(e) => void update.run({ srtBitrateKbps: Number(e.target.value) })}
              />
            </label>
            <label className="field grow">
              <span>Latencia SRT: {s.srtLatencyMs} ms</span>
              <input
                type="range"
                min={40}
                max={500}
                step={10}
                value={s.srtLatencyMs}
                onChange={(e) => void update.run({ srtLatencyMs: Number(e.target.value) })}
              />
            </label>
          </div>
        )}
      </div>
      <div className="row">
        <Button size="lg" onClick={() => void connect.run()} pending={connect.pending} disabled={!ready}>
          {connect.pending ? state.busy ?? 'Conectando…' : 'Conectar señal del juego'}
        </Button>
        {!ready && <span className="muted small">Necesitas OBS conectado aquí y la PC de juego en línea.</span>}
      </div>
      <ErrorNote error={connect.error ?? update.error} onClose={connect.clearError} />
    </Card>
  )
}

function NetTestCard({ state }: { state: AppState }) {
  const test = useAction(window.companion.runNetTest)
  const { running, step, result } = state.netTest
  return (
    <Card
      title="Test de red"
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
      <Button variant={result ? 'secondary' : 'primary'} onClick={() => void test.run()} pending={running} disabled={!state.peer.reachable}>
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
