/** Panel de la fase 4: efecto seleccionado, cámara automática (OpenCV) y ducking de la música. */
import { useState } from 'react'
import { EFFECT_KINDS, EFFECT_LABELS, type EffectKind } from '@shared/editor/effects'
import type { EditorProject } from '@shared/editor/model'
import type { FaceSuggestion } from '@shared/editor/reframe'
import { applyFaceSuggestion, updateItem } from '@shared/editor/templates'
import type { AppState } from '@shared/state'
import { Button, ErrorNote, Segmented } from '../../components/ui'
import { useAction } from '../../store'

const RESULT: Record<FaceSuggestion['kind'], string> = {
  overlay: 'He encontrado una webcam: zona de cámara marcada y plantilla "Cámara circular". Ajusta la zona en el vídeo original si hace falta.',
  fullcam: 'La cámara ocupa el vídeo: he reencuadrado en vertical centrado en la cara.',
  none: 'No he encontrado ninguna cara clara. Marca la zona de cámara a mano.'
}

export function EffectsPanel(props: {
  state: AppState
  project: EditorProject
  latest: () => EditorProject
  selectedEffect: string | null
  change: (p: EditorProject, key?: string) => void
}) {
  const { state, project: p, change } = props
  const w = state.editor.whisper
  const detect = useAction(window.companion.editorDetectCamera)
  const install = useAction(window.companion.editorVisionInstall)
  const [result, setResult] = useState<string | null>(null)
  const sel = props.selectedEffect ? p.tracks.effects.find((e) => e.id === props.selectedEffect) : undefined

  return (
    <>
      {sel && (
        <>
          <div className="ed-panel-title">Efecto</div>
          <div className="ed-fields">
            <select className="input" aria-label="Tipo de efecto" value={sel.kind} onChange={(e) => change(updateItem(p, 'effects', sel.id, { kind: e.target.value as EffectKind }))}>
              {EFFECT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {EFFECT_LABELS[k]}
                </option>
              ))}
            </select>
            <label className="ed-field">
              <span>Intensidad {Math.round(sel.intensity * 100)}%</span>
              <input type="range" className="range" min={0.05} max={1} step={0.05} value={sel.intensity} onChange={(e) => change(updateItem(p, 'effects', sel.id, { intensity: Number(e.target.value) }), `fxi:${sel.id}`)} />
            </label>
          </div>
        </>
      )}

      <div className="ed-panel-title">Cámara automática</div>
      {w.opencv ? (
        <div className="ed-fields">
          <p className="muted small">Busca tu cara en el clip (OpenCV, en local) y coloca la cámara o reencuadra en vertical.</p>
          <Button
            variant="secondary"
            size="sm"
            icon="wand"
            pending={detect.pending}
            onClick={async () => {
              setResult(null)
              const s = await detect.run(p.id)
              if (!s) return
              setResult(RESULT[s.kind])
              if (s.kind !== 'none') change(applyFaceSuggestion(props.latest(), s))
            }}
          >
            Detectar cámara
          </Button>
          {result && <p className="muted small">{result}</p>}
        </div>
      ) : w.status === 'no-python' ? (
        <p className="muted small">Hace falta Python 3 para la detección de cámara (mira el panel Subtítulos).</p>
      ) : (
        <div className="ed-fields">
          <p className="muted small">Para detectar la cámara se instala OpenCV (unos 50 MB) en la carpeta de la app.</p>
          <Button variant="secondary" size="sm" icon="download" pending={install.pending || w.opencvInstalling} disabled={w.status === 'installing' || w.status === 'checking'} onClick={() => void install.run()}>
            Instalar detección de cámara
          </Button>
          {w.opencvInstalling && w.message && <p className="muted small">{w.message}</p>}
        </div>
      )}
      <ErrorNote error={detect.error ?? install.error} onClose={() => (detect.clearError(), install.clearError())} />

      {p.tracks.music.length > 0 && (
        <>
          <div className="ed-panel-title">Ducking de la música</div>
          <label className="ed-field">
            <span>{p.musicDucking === 0 ? 'Desactivado' : `Bajar la música cuando suena el clip: ${Math.round(p.musicDucking * 100)}%`}</span>
            <input type="range" className="range" min={0} max={1} step={0.05} value={p.musicDucking} onChange={(e) => change({ ...p, musicDucking: Number(e.target.value) }, 'duck')} />
          </label>
          <p className="muted small">Se aplica al exportar (la vista previa no lo reproduce).</p>
        </>
      )}
    </>
  )
}
