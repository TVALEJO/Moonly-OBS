import React, { useEffect, useState } from 'react'
import type { SerializedError } from '@shared/errors'
import type { RemoteMicInfo } from '@shared/types'
import type { MicPreset, SceneTemplateResult, TransitionChoice } from '@shared/features'
import type { AppState } from '@shared/state'
import { Glyph } from '../components/icons'
import { Button, Card, Choice, ErrorNote, Meter, Pill, Segmented, Switch } from '../components/ui'
import { useAction } from '../store'

export function ScenesScreen({ state }: { state: AppState }) {
  if (!state.obs.connected)
    return (
      <div className="grid">
        <Card title="OBS no está conectado" icon="studio" inactive>
          <p className="muted">Prepara OBS desde Inicio para crear escenas, ajustar el micro y las transiciones.</p>
        </Card>
      </div>
    )
  return (
    <div className="grid">
      <div className="stack">
        <TemplatesCard state={state} />
        <TransitionCard state={state} />
      </div>
      <SceneImagesCard state={state} />
      <MicSection state={state} />
    </div>
  )
}

function TemplatesCard({ state }: { state: AppState }) {
  const create = useAction(window.companion.createTemplates)
  const [res, setRes] = useState<SceneTemplateResult | null>(null)
  const mod = state.platform === 'darwin' ? 'Cmd + Opción' : 'Ctrl + Alt'
  return (
    <Card title="Plantillas de escenas" icon="scenes">
      <p className="muted">Crea “Iniciando”, “Ya volvemos” y “Fin” con fondo, un hueco para tu imagen y título. “Juego” aparece al conectar la PC de juego. Nunca sobrescribe escenas que ya existan.</p>
      <Button icon="wand" pending={create.pending} onClick={() => void create.run().then((r) => r && setRes(r))}>
        Crear escenas
      </Button>
      {res && (
        <ul className="recs">
          {res.created.map((s) => (
            <li key={s}>Creada: {s.replace('Companion - ', '')}</li>
          ))}
          {res.skipped.map((s) => (
            <li key={s}>Ya existía: {s.replace('Companion - ', '')}</li>
          ))}
          {res.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div className="setting-row">
        <div>
          <div className="setting-name">Atajos de escena</div>
          <div className="muted small">
            {mod} + 1 Juego, 2 Iniciando, 3 Ya volvemos, 4 Fin.
            {state.features.hotkeys.scenes && !state.features.hotkeys.scenesOk ? ' Alguno está ocupado por otra app.' : ''}
          </div>
        </div>
        <Switch label="Atajos de escena" checked={state.settings.sceneHotkeys} onChange={(v) => void window.companion.updateSettings({ sceneHotkeys: v })} />
      </div>
      <ErrorNote error={create.error} onClose={create.clearError} />
    </Card>
  )
}

const SCENES: { key: 'starting' | 'game' | 'brb' | 'ending'; name: string; scene: string; hint: string }[] = [
  { key: 'starting', name: 'Iniciando', scene: 'Companion - Iniciando', hint: 'Fondo a pantalla completa (1920×1080).' },
  { key: 'game', name: 'Juego', scene: 'Companion - Juego', hint: 'Marco encima del juego: usa un PNG con el centro transparente.' },
  { key: 'brb', name: 'Ya volvemos', scene: 'Companion - Ya volvemos', hint: 'Fondo a pantalla completa (1920×1080).' },
  { key: 'ending', name: 'Fin', scene: 'Companion - Fin', hint: 'Fondo a pantalla completa (1920×1080).' }
]

function SceneImagesCard({ state }: { state: AppState }) {
  const choose = useAction(window.companion.chooseSceneImage)
  const clear = useAction(window.companion.clearSceneImage)
  const go = useAction(window.companion.switchScene)
  const imgs = state.settings.sceneImages ?? {}
  return (
    <Card title="Imágenes de las escenas" icon="image">
      <p className="muted small">Pon tu diseño en cada escena. La imagen se copia a la app, así que puedes mover o borrar el original. Con imagen, el título de texto se oculta.</p>
      <ul className="list">
        {SCENES.map((s) => {
          const file = imgs[s.key]
          return (
            <li key={s.key}>
              <div className="grow">
                <div className="setting-name">{s.name}</div>
                <div className="muted small ellipsis" title={file ?? ''}>{file ? `Imagen: ${file.split(/[\\/]/).pop()}` : s.hint}</div>
              </div>
              <button className="icon-btn" title={`Ver ${s.name} en OBS`} aria-label={`Ver ${s.name} en OBS`} onClick={() => void go.run(s.scene)}>
                <Glyph name="play" size={16} />
              </button>
              {file && (
                <button className="icon-btn" title="Quitar imagen" aria-label={`Quitar imagen de ${s.name}`} disabled={clear.pending} onClick={() => void clear.run(s.key)}>
                  <Glyph name="trash" size={16} />
                </button>
              )}
              <Button variant="secondary" size="sm" icon="folder" pending={choose.pending} onClick={() => void choose.run(s.key)}>
                {file ? 'Cambiar' : 'Elegir'}
              </Button>
            </li>
          )
        })}
      </ul>
      <ErrorNote error={choose.error ?? clear.error ?? go.error} onClose={() => (choose.clearError(), clear.clearError(), go.clearError())} />
    </Card>
  )
}

function TransitionCard({ state }: { state: AppState }) {
  const t = state.features.transitions
  const [choice, setChoice] = useState<TransitionChoice>('fade')
  const [ms, setMs] = useState(300)
  const apply = useAction(window.companion.setTransition)
  const stinger = useAction(window.companion.chooseStinger)
  return (
    <Card title="Transiciones" icon="swap" aside={t.current && <Pill tone="info">Ahora: {t.current}</Pill>}>
      <Segmented<TransitionChoice>
        label="Transición"
        value={choice}
        options={[
          { value: 'cut', label: 'Corte' },
          { value: 'fade', label: 'Fundido' },
          { value: 'stinger', label: 'Stinger (vídeo)' }
        ]}
        onChange={(v) => {
          setChoice(v)
          if (v === 'stinger') setMs(1000)
          if (v === 'fade') setMs(300)
        }}
      />
      {choice !== 'cut' && (
        <label className="field">
          <span>
            Duración: <b>{ms} ms</b>
          </span>
          <input type="range" className="range" min={100} max={choice === 'stinger' ? 4000 : 2000} step={50} value={ms} onChange={(e) => setMs(Number(e.target.value))} />
        </label>
      )}
      {choice === 'stinger' && (
        <p className="muted small">
          {t.hasStinger
            ? `Vídeo actual: ${state.settings.stingerPath ?? 'ninguno'}. El cambio de escena ocurre a mitad del vídeo.`
            : 'OBS no deja crear transiciones Stinger desde fuera: créala una vez en OBS (Transiciones de escena → + → Stinger) y luego elige el vídeo aquí.'}
        </p>
      )}
      <div className="row">
        {choice === 'stinger' ? (
          <Button icon="folder" pending={stinger.pending} disabled={!t.hasStinger} onClick={() => void stinger.run(ms)}>
            Elegir vídeo y aplicar
          </Button>
        ) : (
          <Button icon="check" pending={apply.pending} onClick={() => void apply.run(choice, ms)}>
            Aplicar
          </Button>
        )}
      </div>
      <ErrorNote error={apply.error ?? stinger.error} onClose={() => (apply.clearError(), stinger.clearError())} />
    </Card>
  )
}

const PRESETS: { value: MicPreset; title: string; text: string }[] = [
  { value: 'suave', title: 'Habitación tranquila', text: 'Limpieza ligera, casi no toca tu voz.' },
  { value: 'normal', title: 'Normal', text: 'Quita ventilador y teclado suave e iguala el volumen.' },
  { value: 'fuerte', title: 'Mucho ruido', text: 'Teclado mecánico o casa ruidosa. Algo más procesado.' },
  { value: 'asmr', title: 'Voz suave (ASMR)', text: 'Voz baja y tranquila: más cálida, cercana y con aire, sin cortar susurros.' }
]

/** Con las PCs emparejadas, el micro puede estar en la de juego (por defecto) o en este equipo. */
function MicSection({ state }: { state: AppState }) {
  const paired = state.settings.role === 'broadcast' && !!state.settings.pairedPeer
  const source = paired ? state.settings.micSource : 'local'
  const picker = paired && (
    <Segmented<'game' | 'local'>
      label="De qué PC sale el micrófono"
      value={source}
      options={[
        { value: 'game', label: `PC de juego (${state.settings.pairedPeer!.name})` },
        { value: 'local', label: 'Este equipo' }
      ]}
      onChange={(v) => void window.companion.updateSettings({ micSource: v })}
    />
  )
  return source === 'game' ? <RemoteMicCard state={state} picker={picker} /> : <MicCard state={state} picker={picker} />
}

function RemoteMicCard({ state, picker }: { state: AppState; picker: React.ReactNode }) {
  const [info, setInfo] = useState<RemoteMicInfo | null>(null)
  const [err, setErr] = useState<SerializedError | null>(null)
  const device = useAction(window.companion.remoteMicDevice)
  const measure = useAction(window.companion.remoteMicMeasure)
  const apply = useAction(window.companion.remoteMicApply)
  const [preset, setPreset] = useState<MicPreset>(state.settings.micPreset ?? 'normal')
  const [gain, setGain] = useState(0)
  const name = state.settings.pairedPeer?.name ?? 'la PC de juego'

  // Nivel del micro de la PC de juego: se pregunta 4 veces por segundo mientras la tarjeta está abierta.
  useEffect(() => {
    let alive = true
    let t: ReturnType<typeof setTimeout>
    const tick = async () => {
      const r = await window.companion.remoteMicInfo()
      if (!alive) return
      if (r.ok) (setInfo(r.data), setErr(null))
      else setErr(r.error)
      t = setTimeout(tick, r.ok ? 250 : 3000)
    }
    void tick()
    return () => ((alive = false), clearTimeout(t))
  }, [])

  return (
    <Card title="Micrófono guiado" icon="mic" wide aside={<Pill tone={info ? 'ok' : err ? 'bad' : 'idle'}>{info ? `Micro en ${name}` : err ? 'Sin conexión' : 'Conectando…'}</Pill>}>
      {picker}
      <p className="muted small">
        El micro se captura en el OBS de {name}, dentro de la escena que se envía ({info?.scene ?? 'Companion - Envío'}), así llega a este equipo junto con el juego, sin desfase. Los filtros se ponen allí.
      </p>
      <div className="form-grid">
        <label className="field">
          <span>1. Elige tu micrófono (de {name})</span>
          <select className="input" value={info?.deviceId ?? ''} onChange={(e) => void device.run(e.target.value)} disabled={!info?.devices.length}>
            {(info?.devices ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.id === 'default' ? `Predeterminado de ${name}` : d.name}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>2. Habla con tu voz normal</span>
          <Meter peakDb={info?.level?.peakDb ?? null} magDb={info?.level?.magDb ?? null} />
          <span className="muted small">Lo ideal: picos en la zona ámbar (−12 a −3 dB), nunca en rojo.</span>
        </div>
      </div>
      <div className="row">
        <Button variant="secondary" icon="mic" pending={measure.pending} disabled={!info} onClick={() => void measure.run().then((g) => typeof g === 'number' && setGain(g))}>
          {measure.pending ? 'Escuchando… habla durante 6 s' : 'Medir mi voz y ajustar volumen'}
        </Button>
        {measure.ran && measure.data === null && !measure.pending && <span className="muted small">No te oí lo suficiente; acércate al micro y repite.</span>}
      </div>
      <label className="field">
        <span>
          Ganancia: <b>{gain > 0 ? '+' : ''}{gain} dB</b>
        </span>
        <input type="range" className="range" min={-10} max={20} step={0.5} value={gain} onChange={(e) => setGain(Number(e.target.value))} />
      </label>
      <div className="field">
        <span>3. ¿Cómo es tu entorno?</span>
        <div className="choice-list choice-row">
          {PRESETS.map((p) => (
            <Choice key={p.value} icon="mic" title={p.title} text={p.text} selected={preset === p.value} onClick={() => setPreset(p.value)} />
          ))}
        </div>
      </div>
      <div className="row">
        <Button icon="check" pending={apply.pending} disabled={!info} onClick={() => void apply.run(preset, gain)}>
          Aplicar filtros al micro de {name}
        </Button>
      </div>
      {err && <p className="muted small">No llego a {name}: comprueba que la app y OBS están abiertos allí (sección Conexión).</p>}
      <ErrorNote error={device.error ?? measure.error ?? apply.error} onClose={() => (device.clearError(), measure.clearError(), apply.clearError())} />
    </Card>
  )
}

function MicCard({ state, picker }: { state: AppState; picker?: React.ReactNode }) {
  const m = state.features.mic
  const ensure = useAction(window.companion.ensureMic)
  const device = useAction(window.companion.setMicDevice)
  const measure = useAction(window.companion.measureMic)
  const apply = useAction(window.companion.applyMic)
  const [preset, setPreset] = useState<MicPreset>(state.settings.micPreset ?? 'normal')
  const [gain, setGain] = useState(0)

  useEffect(() => {
    void ensure.run().then(() => window.companion.setMetering(true))
    return () => void window.companion.setMetering(false)
  }, [])
  useEffect(() => {
    if (m.suggestedGainDb !== null) setGain(m.suggestedGainDb)
  }, [m.suggestedGainDb])

  return (
    <Card title="Micrófono guiado" icon="mic" wide aside={<Pill tone={m.ready ? 'ok' : 'idle'}>{m.ready ? 'Micro listo' : 'Preparando…'}</Pill>}>
      {picker}
      <div className="form-grid">
        <label className="field">
          <span>1. Elige tu micrófono</span>
          <select className="input" value={m.deviceId ?? ''} onChange={(e) => void device.run(e.target.value)} disabled={!m.devices.length}>
            {m.devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.id === 'default' ? `Predeterminado del sistema` : d.name}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>2. Habla con tu voz normal</span>
          <Meter peakDb={m.level?.peakDb ?? null} magDb={m.level?.magDb ?? null} />
          <span className="muted small">Lo ideal: picos en la zona ámbar (−12 a −3 dB), nunca en rojo.</span>
        </div>
      </div>
      <div className="row">
        <Button variant="secondary" icon="mic" pending={measure.pending || m.measuring} onClick={() => void measure.run()}>
          {m.measuring ? 'Escuchando… habla durante 6 s' : 'Medir mi voz y ajustar volumen'}
        </Button>
        {m.suggestedGainDb !== null && <span className="muted small">Ganancia sugerida: {m.suggestedGainDb > 0 ? '+' : ''}{m.suggestedGainDb} dB</span>}
        {measure.data === null && !m.measuring && measure.ran && <span className="muted small">No te oí lo suficiente; acércate al micro y repite.</span>}
      </div>
      <label className="field">
        <span>
          Ganancia: <b>{gain > 0 ? '+' : ''}{gain} dB</b>
        </span>
        <input type="range" className="range" min={-10} max={20} step={0.5} value={gain} onChange={(e) => setGain(Number(e.target.value))} />
      </label>
      <div className="field">
        <span>3. ¿Cómo es tu entorno?</span>
        <div className="choice-list choice-row">
          {PRESETS.map((p) => (
            <Choice key={p.value} icon="mic" title={p.title} text={p.text} selected={preset === p.value} onClick={() => setPreset(p.value)} />
          ))}
        </div>
      </div>
      <div className="row">
        <Button icon="check" pending={apply.pending} onClick={() => void apply.run(preset, gain)}>
          Aplicar filtros al micro
        </Button>
        <span className="muted small grow">Supresión de ruido, puerta, compresor y limitador. Sólo se tocan los filtros “Companion - …”.</span>
      </div>
      <ErrorNote error={ensure.error ?? device.error ?? measure.error ?? apply.error} onClose={() => (ensure.clearError(), device.clearError(), measure.clearError(), apply.clearError())} />
    </Card>
  )
}
