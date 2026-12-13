/**
 * Botón "Auto-editar" (fase 7): plantilla, subtítulos con la palabra activa y efectos/sonidos en los
 * momentos clave, con reglas locales del JSON. El resultado es un solo paso de deshacer.
 */
import { useState } from 'react'
import { applyAutoEdit, findAutoMoments, INTENSITIES, INTENSITY_LABELS, neededSoundCategories, type Intensity } from '@shared/editor/autoedit'
import type { RawWord } from '@shared/editor/captions'
import { timelineDuration, type EditorProject, type LayoutTemplate } from '@shared/editor/model'
import type { LibraryInsert } from '@shared/editor/templates'
import type { SerializedError } from '@shared/errors'
import type { AppState } from '@shared/state'
import { Button, ErrorNote, Segmented } from '../../components/ui'
import { fmtTime } from './Timeline'

export function AutoEditBar(props: {
  state: AppState
  latest: () => EditorProject
  templates: LayoutTemplate[]
  change: (p: EditorProject) => void
  save: () => Promise<boolean>
  askConsent: () => Promise<boolean>
}) {
  const [intensity, setIntensity] = useState<Intensity>('normal')
  const [busy, setBusy] = useState<string | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [error, setError] = useState<SerializedError | null>(null)

  const run = async () => {
    setError(null)
    setNotes([])
    const out: string[] = []
    try {
      setBusy('Leyendo reglas…')
      const rr = await window.companion.editorAutoEditRules()
      if (!rr.ok) return setError(rr.error)
      const { rules, warning } = rr.data
      if (warning) out.push(warning)
      if (!(await props.save())) return
      const p0 = props.latest()

      setBusy('Escuchando el audio…')
      const lr = await window.companion.editorAutoEditLoudness(p0.id)
      const loud = lr.ok ? lr.data : null
      if (!lr.ok) out.push('No se pudo medir el volumen: sólo se usan las palabras.')

      let words: RawWord[] | null = null
      if (rules.subtitulos.activar) {
        if (p0.tracks.subtitles.length) {
          words = p0.tracks.subtitles.flatMap((c) => c.words.map((x) => ({ w: x.text, s: x.startMs / 1000, e: x.endMs / 1000 })))
        } else if (!p0.source.hasAudio) {
          out.push('El clip no tiene audio: sin subtítulos.')
        } else if (props.state.editor.whisper.status === 'ready') {
          setBusy('Transcribiendo (en local)…')
          const installed = props.state.editor.whisper.models
          const model = installed.includes(rules.subtitulos.modelo) || !installed.length ? rules.subtitulos.modelo : installed[0]!
          const tr = await window.companion.editorTranscribe(p0.id, { model, language: rules.subtitulos.idioma, lowPriority: false })
          if (tr.ok) {
            words = tr.data.words
            if (!words.length) out.push('La transcripción no ha encontrado voz: sin subtítulos.')
          }
          else out.push('La transcripción falló: sin subtítulos (mira el panel Subtítulos).')
        } else out.push('Subtítulos: instala la transcripción en el panel Subtítulos y vuelve a pulsar.')
      }

      const cur = props.latest()
      const total = timelineDuration(cur)
      const timed = (words ?? []).map((w) => ({ text: w.w, startMs: Math.round(w.s * 1000) }))
      const moments = findAutoMoments(total, loud, timed, rules, intensity)

      setBusy('Buscando sonidos…')
      const sounds: Record<string, LibraryInsert[]> = {}
      for (const cat of neededSoundCategories(moments)) {
        const r = await window.companion.libraryList({ category: cat, kind: 'sonido', onlyFree: rules.soloLibres, limit: 3 })
        sounds[cat] = []
        if (!r.ok) continue
        for (const a of r.data) {
          if (a.licenseStatus === 'desconocida' && !(await props.askConsent())) continue
          const ins = await window.companion.editorAddLibraryAsset(cur.id, a.id)
          if (ins.ok) sounds[cat]!.push(ins.data)
        }
      }

      const res = applyAutoEdit(props.latest(), { rules, intensity, templates: props.templates, moments, sounds, words })
      props.change(res.project)
      const s = res.summary
      out.unshift(
        [
          s.template ? `Plantilla "${s.template}"` : null,
          s.captions ? `${s.captions} bloques de subtítulos` : null,
          `${s.moments.length} momento${s.moments.length === 1 ? '' : 's'} clave (${s.effects} efectos, ${s.sounds} sonidos)`
        ]
          .filter(Boolean)
          .join(' · ')
      )
      if (s.moments.length) out.push(s.moments.map((m) => `${fmtTime(m.atMs)} ${m.reason}`).join(' · '))
      if (s.missingSounds.length) out.push(`Sin sonidos ${rules.soloLibres ? 'libres ' : ''}en: ${s.missingSounds.join(', ')}. Impórtalos en "Memes y sonidos".`)
      out.push('Todo son capas normales: edítalas o deshaz con Cmd/Ctrl+Z.')
    } finally {
      setBusy(null)
      setNotes(out)
    }
  }

  return (
    <div className="ed-auto">
      <div className="row">
        <Button variant="primary" size="sm" icon="wand" pending={!!busy} onClick={() => void run()}>
          Auto-editar
        </Button>
        <Segmented value={intensity} options={INTENSITIES.map((v) => ({ value: v, label: INTENSITY_LABELS[v] }))} label="Intensidad" onChange={setIntensity} />
        <Button variant="ghost" size="sm" icon="external" onClick={() => void window.companion.editorOpenAutoEditRules()}>
          Reglas (JSON)
        </Button>
        {busy && <span className="muted small">{busy}</span>}
      </div>
      {notes.map((n) => (
        <p key={n} className="muted small">
          {n}
        </p>
      ))}
      <ErrorNote error={error} onClose={() => setError(null)} />
    </div>
  )
}
