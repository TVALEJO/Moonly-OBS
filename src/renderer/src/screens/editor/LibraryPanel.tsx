/**
 * Panel "Memes y sonidos" del editor: buscar en la biblioteca, insertar en el cabezal con un clic,
 * arrastrar al lienzo o a la línea de tiempo, teclas 1–9 para los 9 favoritos (también reproduciendo),
 * efectos rápidos y combos de un clic. Todo se añade como capas normales y editables.
 */
import { useEffect, useRef, useState } from 'react'
import type { SerializedError } from '@shared/errors'
import { EFFECT_KINDS, EFFECT_LABELS } from '@shared/editor/effects'
import type { EditorProject } from '@shared/editor/model'
import { addEffect, addLibraryItem, applyCombo, COMBO_LABELS, freezeFrame, RAMP_PARTS, SLOWMO_PARTS, speedSections, type ComboId, type LibraryInsert } from '@shared/editor/templates'
import { withConsent, type Asset } from '@shared/library'
import type { AppState } from '@shared/state'
import { useConsent } from '../../components/ConsentDialog'
import { Button, ErrorNote } from '../../components/ui'
import { AssetTile, useLibraryList } from '../LibraryScreen'

/** Tipo MIME propio para arrastrar recursos de la biblioteca dentro de la ventana. */
export const ASSET_DND = 'application/x-oc-asset'

export type InsertFn = (assetId: string, atMs: number, pos?: { x: number; y: number }) => Promise<void>

export function useLibraryInsert(props: { state: AppState; latest: () => EditorProject; change: (p: EditorProject) => void; onInserted: (track: 'sfx' | 'music' | 'stickers', id: string) => void }) {
  const consent = useConsent(props.state.editor.library.settings)
  const [error, setError] = useState<SerializedError | null>(null)
  const latestProps = useRef(props)
  latestProps.current = props

  /** Copia el recurso al proyecto (pidiendo el aviso de riesgo si es "desconocida") y devuelve su ficha. */
  const fetchInsert = async (a: Pick<Asset, 'id' | 'licenseStatus'>): Promise<LibraryInsert | null> => {
    const r = await withConsent(a.licenseStatus, consent.ask, () => window.companion.editorAddLibraryAsset(latestProps.current.latest().id, a.id))
    if (!r) return null
    if (!r.ok) {
      setError(r.error)
      return null
    }
    return r.data
  }

  const insert = async (a: Pick<Asset, 'id' | 'licenseStatus'>, atMs: number, pos?: { x: number; y: number }) => {
    const ins = await fetchInsert(a)
    if (!ins) return
    const l = latestProps.current
    const r = addLibraryItem(l.latest(), ins, atMs, pos)
    l.change(r.project)
    l.onInserted(r.track, r.id)
  }

  /** Para soltar desde el arrastre (sólo llega el id). */
  const insertById: InsertFn = async (id, atMs, pos) => {
    const r = await window.companion.libraryList({ limit: 2000 })
    const a = r.ok ? r.data.find((x) => x.id === id) : undefined
    if (a) await insert(a, atMs, pos)
  }

  return { insert, insertById, fetchInsert, ask: consent.ask, dialog: consent.dialog, error, clearError: () => setError(null) }
}

export function LibraryPanel(props: {
  state: AppState
  latest: () => EditorProject
  timeMs: () => number
  change: (p: EditorProject) => void
  lib: ReturnType<typeof useLibraryInsert>
}) {
  const [text, setText] = useState('')
  const [onlyFree, setOnlyFree] = useState(false)
  const items = useLibraryList(props.state, { text, kind: null, category: null, filter: 'todo', onlyFree })
  const [favs, setFavs] = useState<Asset[]>([])
  const rev = props.state.editor.library.rev
  const [busy, setBusy] = useState(false)
  const lib = props.lib

  useEffect(() => {
    void window.companion.libraryFavorites().then((r) => r.ok && setFavs(r.data.slice(0, 9)))
  }, [rev])

  // Teclas 1–9: favoritos en el cabezal (también mientras se reproduce).
  const favsRef = useRef(favs)
  favsRef.current = favs
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return
      if (!/^[1-9]$/.test(e.key)) return
      const a = favsRef.current[Number(e.key) - 1]
      if (!a) return
      e.preventDefault()
      void lib.insert(a, props.timeMs())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const findSound = async (name: string): Promise<LibraryInsert | null> => {
    const r = await window.companion.libraryList({ text: name, kind: 'sonido', limit: 20 })
    if (!r.ok) return null
    const a = r.data.find((x) => x.name.toLowerCase() === name.toLowerCase()) ?? r.data[0]
    return a ? lib.fetchInsert(a) : null
  }

  const combo = async (c: ComboId) => {
    setBusy(true)
    try {
      const sound = await findSound(c === 'fail' ? 'Error' : 'Bass drop')
      props.change(applyCombo(props.latest(), c, props.timeMs(), sound))
    } finally {
      setBusy(false)
    }
  }

  const at = () => props.timeMs()
  const fx = (fn: (p: EditorProject) => EditorProject | null) => {
    const next = fn(props.latest())
    if (next) props.change(next)
  }

  const shown = items.filter((a) => a.kind !== 'musica' || text).slice(0, 60)

  return (
    <>
      <div className="ed-panel-title">Memes y sonidos</div>
      <div className="ed-fields">
        <input className="input" placeholder="Buscar (risa, error, épico…)" value={text} onChange={(e) => setText(e.target.value)} aria-label="Buscar en la biblioteca" />
        <label className="row small">
          <input type="checkbox" checked={onlyFree} onChange={(e) => setOnlyFree(e.target.checked)} /> Solo libres
        </label>
        {favs.length > 0 && (
          <>
            <span className="muted small">Favoritos (teclas 1–9)</span>
            <div className="ed-lib-grid">
              {favs.map((a, i) => (
                <AssetTile key={a.id} a={a} badge={String(i + 1)} onClick={() => void lib.insert(a, at())} draggable onDragStart={(e) => e.dataTransfer.setData(ASSET_DND, a.id)} />
              ))}
            </div>
          </>
        )}
        <span className="muted small">Clic: insertar en el cabezal · Arrastra al vídeo o a la línea de tiempo</span>
        <div className="ed-lib-grid ed-lib-scroll">
          {shown.map((a) => (
            <AssetTile key={a.id} a={a} onClick={() => void lib.insert(a, at())} draggable onDragStart={(e) => e.dataTransfer.setData(ASSET_DND, a.id)} />
          ))}
          {!shown.length && <p className="muted small">No hay resultados. Importa memes y sonidos en la sección "Memes y sonidos".</p>}
        </div>
        <ErrorNote error={lib.error} onClose={lib.clearError} />
      </div>

      <div className="ed-panel-title">Efectos rápidos</div>
      <div className="ed-chips">
        {EFFECT_KINDS.map((k) => (
          <button key={k} className="chip-btn" onClick={() => fx((p) => addEffect(p, k, at()).project)}>
            {EFFECT_LABELS[k]}
          </button>
        ))}
        <button className="chip-btn" onClick={() => fx((p) => freezeFrame(p, at(), 1000)?.project ?? null)}>
          Congelar fotograma
        </button>
        <button className="chip-btn" onClick={() => fx((p) => speedSections(p, at(), SLOWMO_PARTS))}>
          Cámara lenta
        </button>
        <button className="chip-btn" onClick={() => fx((p) => speedSections(p, at(), RAMP_PARTS))}>
          Speed ramp
        </button>
      </div>
      <div className="ed-panel-title">Combos</div>
      <div className="row">
        {(Object.keys(COMBO_LABELS) as ComboId[]).map((c) => (
          <Button key={c} variant="secondary" size="sm" icon="wand" disabled={busy} onClick={() => void combo(c)}>
            {COMBO_LABELS[c]}
          </Button>
        ))}
      </div>
      <p className="muted small">Fail: congela, sonido de error y texto. Épico: zoom, flash y bass drop. Luego puedes editar o borrar cada pieza.</p>
    </>
  )
}
