import { useState } from 'react'
import type { AppState } from '@shared/state'
import type { LinkQuality, Transport } from '@shared/types'
import { Button, Card, ErrorNote, Pill, Segmented, Stat } from '../components/ui'
import { useAction } from '../store'
import { ObsCard } from './ObsCard'
import { encoderLabel } from '../format'

export function BroadcastScreen({ state, onNetTest }: { state: AppState; onNetTest: () => void }) {
  return (
    <div className="grid">
      <ObsCard state={state} step={1} />
      <PairCard state={state} />
      <LinkCard state={state} onNetTest={onNetTest} />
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
      <Card title="PC de juego" icon="game" step={2} aside={<Pill tone={peerTone}>{peerLabel}</Pill>}>
        <div className="stats">
          <Stat text label="OBS allí" value={s?.obs.connected ? 'Conectado' : 'Sin OBS'} tone={s?.obs.connected ? 'ok' : 'warn'} />
          <Stat label="FPS" value={s?.obs.fps ?? '—'} />
          <Stat text label="Red" value={s ? (s.linkType === 'ethernet' ? 'Cable' : s.linkType === 'wifi' ? 'Wi-Fi' : '—') : '—'} tone={s?.linkType === 'wifi' ? 'warn' : undefined} />
          <Stat label="Encoder" value={encoderLabel(s?.encoder ?? null)} text />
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
    <Card title="PC de juego" icon="game" step={2} aside={<Pill tone="idle">Sin emparejar</Pill>}>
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
              <Button icon="link" onClick={() => submit(g.host, g.port)} pending={pair.pending} disabled={code.replace(/\s/g, '').length < 8}>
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

function LinkCard({ state, onNetTest }: { state: AppState; onNetTest: () => void }) {
  const connect = useAction(window.companion.connectLink)
  const update = useAction(window.companion.updateSettings)
  const s = state.settings
  const ready = state.obs.connected && state.peer.reachable
  return (
    <Card title="Señal del juego" icon="signal" step={3} wide aside={state.peer.status?.transport ? <Pill tone="ok">Enviando por {state.peer.status.transport.toUpperCase()}</Pill> : null}>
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
        <Button size="lg" icon="signal" onClick={() => void connect.run()} pending={connect.pending} disabled={!ready}>
          {connect.pending ? state.busy ?? 'Conectando…' : 'Conectar señal del juego'}
        </Button>
        <Button size="lg" variant="ghost" icon="gauge" onClick={onNetTest}>
          Probar mi red
        </Button>
        {!ready && <span className="muted small">Necesitas OBS conectado aquí y la PC de juego en línea.</span>}
      </div>
      <ErrorNote error={connect.error ?? update.error} onClose={connect.clearError} />
    </Card>
  )
}

