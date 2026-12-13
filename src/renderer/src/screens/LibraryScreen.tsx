/** Biblioteca de memes, sonidos, GIFs y stickers. */
import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  ASSET_KINDS,
  CATEGORIES,
  KIND_LABELS,
  LIBRARY_NOTICE,
  LICENSE_LABELS,
  type Asset,
  type AssetKind,
  type LicenseStatus,
  type OnlineResult
} from '@shared/library'
import type { SerializedError } from '@shared/errors'
import type { AppState } from '@shared/state'
import { Glyph } from '../components/icons'
import { Button, Card, ErrorNote, Progress, Segmented } from '../components/ui'
import { useConsent } from '../components/ConsentDialog'
import { fmtDuration } from '../format'

/** Duración corta legible: "0,8 s", "12,0 s" o "03:20". */
export const fmtShort = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1).replace('.', ',')} s` : fmtDuration(ms))

export const libUrl = (id: string, which: 'file' | 'thumb') => `oc-media://lib/${id}/${which}`

const LIC_TONE: Record<LicenseStatus, string> = { libre: 'lic-free', atribucion: 'lic-attr', desconocida: 'lic-unk' }

export function LicenseBadge({ s }: { s: LicenseStatus }) {
  return (
    <span className={`lic ${LIC_TONE[s]}`} title={LICENSE_LABELS[s]}>
      {LICENSE_LABELS[s]}
    </span>
  )
}

/** Miniatura con vista previa al pasar el ratón: los sonidos suenan, los GIF se animan. */
export function AssetTile(props: { a: Asset; selected?: boolean; onClick?: () => void; onFav?: () => void; draggable?: boolean; onDragStart?: (e: DragEvent) => void; badge?: string }) {
  const { a } = props
  const audio = useRef<HTMLAudioElement | null>(null)
  const [hover, setHover] = useState(false)
  const enter = () => {
    setHover(true)
    if (a.kind === 'sonido' || a.kind === 'musica') {
      audio.current ??= new Audio(libUrl(a.id, 'file'))
      audio.current.currentTime = 0
      audio.current.volume = 0.8
      void audio.current.play().catch(() => undefined)
    }
  }
  const leave = () => {
    setHover(false)
    audio.current?.pause()
  }
  useEffect(() => () => audio.current?.pause(), [])
  return (
    <div
      className={`asset ${props.selected ? 'asset-on' : ''}`}
      role="button"
      tabIndex={0}
      title={`${a.name} · ${a.category}${a.tags.length ? ` · ${a.tags.join(', ')}` : ''}`}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocus={enter}
      onBlur={leave}
      onClick={props.onClick}
      onKeyDown={(e) => e.key === 'Enter' && props.onClick?.()}
      draggable={props.draggable}
      onDragStart={props.onDragStart}
    >
      <div className={`asset-thumb asset-${a.kind}`}>
        {a.kind === 'animacion' && hover ? <video src={libUrl(a.id, 'file')} autoPlay loop muted playsInline /> : <img src={libUrl(a.id, 'thumb')} alt="" loading="lazy" draggable={false} />}
        {props.badge && <span className="asset-key">{props.badge}</span>}
      </div>
      <div className="asset-meta">
        <span className="asset-name">{a.name}</span>
        <span className="muted small">{a.kind === 'imagen' ? `${a.width}×${a.height}` : fmtShort(a.durationMs)}</span>
      </div>
      <div className="asset-foot">
        <LicenseBadge s={a.licenseStatus} />
        {props.onFav && (
          <button
            className={`icon-btn asset-fav ${a.favorite ? 'on' : ''}`}
            aria-label={a.favorite ? 'Quitar de favoritos' : 'Añadir a favoritos'}
            onClick={(e) => {
              e.stopPropagation()
              props.onFav!()
            }}
          >
            <Glyph name="star" size={15} />
          </button>
        )}
      </div>
    </div>
  )
}

type Filter = 'todo' | 'favoritos' | 'recientes'

/** Lista que se recarga cuando cambia la biblioteca (rev). */
export function useLibraryList(state: AppState, q: { text: string; kind: AssetKind | null; category: string | null; filter: Filter; onlyFree: boolean }) {
  const [items, setItems] = useState<Asset[]>([])
  const rev = state.editor.library.rev
  useEffect(() => {
    let alive = true
    const t = setTimeout(() => {
      void window.companion
        .libraryList({ text: q.text, kind: q.kind, category: q.category, favorites: q.filter === 'favoritos', recent: q.filter === 'recientes', onlyFree: q.onlyFree })
        .then((r) => alive && r.ok && setItems(r.data))
    }, 120)
    return () => {
      alive = false
      clearTimeout(t)
    }
  }, [rev, q.text, q.kind, q.category, q.filter, q.onlyFree])
  return items
}

export function LibraryScreen({ state }: { state: AppState }) {
  const lib = state.editor.library
  const [text, setText] = useState('')
  const [kind, setKind] = useState<AssetKind | null>(null)
  const [category, setCategory] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('todo')
  const [onlyFree, setOnlyFree] = useState(false)
  const [sel, setSel] = useState<string | null>(null)
  const [error, setError] = useState<SerializedError | null>(null)
  const [drag, setDrag] = useState(false)
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const items = useLibraryList(state, { text, kind, category, filter, onlyFree })
  const selected = useMemo(() => items.find((a) => a.id === sel) ?? null, [items, sel])
  const consent = useConsent(lib.settings)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  }, [])

  const guard = async (fn: () => Promise<{ ok: boolean; error?: SerializedError }>) => {
    // Lo importado sin licencia declarada queda como "desconocida": el aviso va antes.
    if (!(await consent.ask())) return
    setError(null)
    setBusy(true)
    try {
      const r = await fn()
      if (!r.ok) setError(r.error ?? null)
    } finally {
      setBusy(false)
    }
  }

  const onDrop = (e: DragEvent) => {
    e.preventDefault()
    setDrag(false)
    const paths = [...e.dataTransfer.files].map((f) => window.companion.pathForFile(f)).filter(Boolean)
    if (paths.length) void guard(() => window.companion.libraryImportPaths(paths))
  }

  const fav = (a: Asset) => void window.companion.libraryUpdate(a.id, { favorite: !a.favorite })
  const imp = lib.importing
  const last = lib.lastImport

  return (
    <div className="lib-stack">
      {consent.dialog}
      <div
        className={`lib-drop ${drag ? 'lib-drop-on' : ''}`}
        onDragOver={(e) => {
          e.preventDefault()
          setDrag(true)
        }}
        onDragLeave={() => setDrag(false)}
        onDrop={onDrop}
      >
        <Glyph name="download" size={22} />
        <div className="grow">
          <strong>Suelta aquí archivos, carpetas o packs ZIP</strong>
          <div className="muted small">Sonidos (MP3, WAV, OGG, FLAC, M4A), imágenes (PNG, JPG, WebP), GIFs y vídeos cortos. Se comprueba el tipo real de cada archivo.</div>
        </div>
        <Button variant="secondary" size="sm" icon="plus" pending={busy && !imp} onClick={() => void guard(() => window.companion.libraryImportDialog(false))}>
          Archivos
        </Button>
        <Button variant="secondary" size="sm" icon="folder" onClick={() => void guard(() => window.companion.libraryImportDialog(true))}>
          Carpeta
        </Button>
      </div>

      <div className="lib-url row">
        <input className="input grow" placeholder="Pega un enlace directo a un audio, imagen, GIF o vídeo (https://…)" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Enlace directo" />
        <Button
          size="sm"
          variant="secondary"
          icon="link"
          disabled={!/^https?:\/\//i.test(url.trim())}
          onClick={() =>
            void guard(async () => {
              const r = await window.companion.libraryImportUrl(url.trim())
              if (r.ok) setUrl('')
              return r
            })
          }
        >
          Importar enlace
        </Button>
      </div>

      <p className="note small">
        <Glyph name="shield" size={16} />
        <span>{LIBRARY_NOTICE}</span>
      </p>
      <ErrorNote error={error} onClose={() => setError(null)} />

      {imp && (
        <div className="lib-progress">
          <span className="small">
            Importando {imp.done + 1} de {imp.total}: <span className="muted">{imp.current}</span>
          </span>
          <Progress value={imp.total ? imp.done / imp.total : 0} />
        </div>
      )}
      {!imp && last && (last.added || last.duplicates || last.rejected.length) ? (
        <div className="note small">
          <Glyph name="info" size={16} />
          <span className="grow">
            Última importación: {last.added} nuevos{last.duplicates ? `, ${last.duplicates} repetidos (no se duplican)` : ''}
            {last.rejected.length ? `, ${last.rejected.length} rechazados` : ''}.
            {last.rejected.length > 0 && (
              <details>
                <summary>Ver rechazados</summary>
                <ul className="lib-rejected">
                  {last.rejected.slice(0, 50).map((r, i) => (
                    <li key={i}>
                      {r.name}: <span className="muted">{r.reason}</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </span>
        </div>
      ) : null}

      <div className="lib-tools">
        <label className="lib-search">
          <Glyph name="search" size={16} />
          <input ref={searchRef} className="input" placeholder="Buscar por nombre, etiqueta o categoría" value={text} onChange={(e) => setText(e.target.value)} aria-label="Buscar en la biblioteca" />
        </label>
        <Segmented<Filter>
          label="Filtro"
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'todo', label: 'Todo' },
            { value: 'favoritos', label: 'Favoritos' },
            { value: 'recientes', label: 'Recientes' }
          ]}
        />
        <select className="input" value={kind ?? ''} onChange={(e) => setKind((e.target.value || null) as AssetKind | null)} aria-label="Tipo">
          <option value="">Todos los tipos</option>
          {ASSET_KINDS.map((k) => (
            <option key={k} value={k}>
              {KIND_LABELS[k]}
            </option>
          ))}
        </select>
        <select className="input" value={category ?? ''} onChange={(e) => setCategory(e.target.value || null)} aria-label="Categoría">
          <option value="">Todas las categorías</option>
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
        <label className="row small" title="Sólo material libre (CC0, propio o sintético)">
          <input type="checkbox" checked={onlyFree} onChange={(e) => setOnlyFree(e.target.checked)} /> Solo libres
        </label>
      </div>

      <div className="lib-main">
        <div className="lib-grid" aria-label="Recursos">
          {items.length === 0 ? (
            <div className="lib-empty muted">
              {lib.count === 0
                ? 'La biblioteca está vacía. Suelta una carpeta con sonidos o memes, o espera a que se creen los sonidos de arranque (necesitan ffmpeg).'
                : 'Nada coincide con la búsqueda. Prueba con otra palabra o quita filtros.'}
            </div>
          ) : (
            items.map((a) => <AssetTile key={a.id} a={a} selected={a.id === sel} onClick={() => setSel(a.id === sel ? null : a.id)} onFav={() => fav(a)} />)
          )}
        </div>
        {selected && <AssetDetail key={selected.id} a={selected} onClose={() => setSel(null)} onError={setError} />}
      </div>

      <div className="row">
        <span className="muted small grow">
          {lib.count} recursos en la biblioteca · {items.length} mostrados
        </span>
        <Button
          size="sm"
          variant="ghost"
          icon="upload"
          disabled={!items.length}
          onClick={async () => {
            const r = await window.companion.libraryExportPack(items.map((a) => a.id))
            if (!r.ok) setError(r.error)
          }}
        >
          Exportar lo mostrado como pack
        </Button>
      </div>

      {(lib.online.freesound || lib.online.giphy) && <OnlineCard state={state} guard={guard} />}
    </div>
  )
}

function AssetDetail({ a, onClose, onError }: { a: Asset; onClose: () => void; onError: (e: SerializedError) => void }) {
  const [name, setName] = useState(a.name)
  const [tags, setTags] = useState(a.tags.join(', '))
  const [attribution, setAttribution] = useState(a.attribution)
  const [notes, setNotes] = useState(a.notes)
  const [confirmDel, setConfirmDel] = useState(false)
  const save = async (patch: Parameters<typeof window.companion.libraryUpdate>[1]) => {
    const r = await window.companion.libraryUpdate(a.id, patch)
    if (!r.ok) onError(r.error)
  }
  return (
    <aside className="lib-detail" aria-label="Detalles del recurso">
      <div className="row">
        <strong className="grow">Detalles</strong>
        <button className="icon-btn" onClick={onClose} aria-label="Cerrar detalles">
          <Glyph name="close" size={16} />
        </button>
      </div>
      <div className={`asset-thumb asset-${a.kind} lib-detail-thumb`}>
        {a.kind === 'animacion' ? <video src={libUrl(a.id, 'file')} autoPlay loop muted playsInline /> : a.kind === 'imagen' ? <img src={libUrl(a.id, 'file')} alt="" /> : <img src={libUrl(a.id, 'thumb')} alt="" />}
      </div>
      {(a.kind === 'sonido' || a.kind === 'musica') && <audio src={libUrl(a.id, 'file')} controls className="lib-audio" />}
      <label className="field">
        Nombre
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name !== a.name && void save({ name })} />
      </label>
      <label className="field">
        Categoría
        <select className="input" value={a.category} onChange={(e) => void save({ category: e.target.value })}>
          {CATEGORIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label className="field">
        Etiquetas (separadas por comas)
        <input className="input" value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => void save({ tags: tags.split(',').map((t) => t.trim()).filter(Boolean) })} />
      </label>
      <label className="field">
        Licencia
        <select className="input" value={a.licenseStatus} onChange={(e) => void save({ licenseStatus: e.target.value as LicenseStatus })}>
          <option value="libre">Libre (CC0, propio o sintético)</option>
          <option value="atribucion">Atribución (CC-BY: hay que citar)</option>
          <option value="desconocida">Desconocida / con derechos</option>
        </select>
      </label>
      {a.licenseStatus !== 'libre' && (
        <label className="field">
          Texto de atribución
          <input className="input" value={attribution} placeholder="Autor, título, licencia y enlace" onChange={(e) => setAttribution(e.target.value)} onBlur={() => void save({ attribution })} />
        </label>
      )}
      <label className="field">
        Notas
        <input className="input" value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={() => void save({ notes })} />
      </label>
      <div className="muted small">
        Origen: {a.source || 'importado'}
        {a.license ? ` · ${a.license}` : ''}
        {a.loudness !== null ? ` · volumen igualado a ${a.loudness} LUFS` : ''} · usado {a.uses} {a.uses === 1 ? 'vez' : 'veces'}
      </div>
      {confirmDel ? (
        <div className="row">
          <span className="small grow">¿Quitar de la biblioteca? Los proyectos que ya lo usan conservan su copia.</span>
          <Button size="sm" variant="secondary" onClick={() => setConfirmDel(false)}>
            No
          </Button>
          <Button size="sm" variant="danger" onClick={() => void window.companion.libraryRemove(a.id).then(onClose)}>
            Quitar
          </Button>
        </div>
      ) : (
        <Button size="sm" variant="ghost" icon="trash" onClick={() => setConfirmDel(true)}>
          Quitar de la biblioteca
        </Button>
      )}
    </aside>
  )
}

function OnlineCard({ state, guard }: { state: AppState; guard: (fn: () => Promise<{ ok: boolean; error?: SerializedError }>) => Promise<void> }) {
  const online = state.editor.library.online
  const [provider, setProvider] = useState<'freesound' | 'giphy'>(online.freesound ? 'freesound' : 'giphy')
  const [q, setQ] = useState('')
  const [res, setRes] = useState<OnlineResult[]>([])
  const [err, setErr] = useState<SerializedError | null>(null)
  const [pending, setPending] = useState(false)
  const audio = useRef<HTMLAudioElement | null>(null)
  const search = async () => {
    setPending(true)
    setErr(null)
    const r = await window.companion.librarySearchOnline(provider, q)
    setPending(false)
    if (r.ok) setRes(r.data)
    else setErr(r.error)
  }
  const options = [
    ...(online.freesound ? [{ value: 'freesound' as const, label: 'Freesound (solo CC0)' }] : []),
    ...(online.giphy ? [{ value: 'giphy' as const, label: 'GIPHY' }] : [])
  ]
  return (
    <Card title="Buscar en internet" icon="cloud" aside={provider === 'giphy' ? <span className="chip chip-muted">Powered By GIPHY</span> : undefined}>
      <p className="muted small">
        {provider === 'freesound'
          ? 'Sólo sonidos con licencia CC0 (dominio público). Se guarda el autor y la licencia de cada uno.'
          : 'Los GIFs de GIPHY pueden tener derechos de terceros: se importan como "Derechos sin verificar".'}
      </p>
      <div className="row">
        {options.length > 1 && <Segmented label="Fuente" value={provider} onChange={(v) => (setProvider(v), setRes([]))} options={options} />}
        <input className="input grow" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && q.trim() && void search()} placeholder="Buscar…" aria-label="Buscar en internet" />
        <Button size="sm" icon="search" pending={pending} disabled={!q.trim()} onClick={() => void search()}>
          Buscar
        </Button>
      </div>
      <ErrorNote error={err} onClose={() => setErr(null)} />
      <div className="lib-grid lib-grid-online">
        {res.map((r) => (
          <div
            key={r.id}
            className="asset"
            onMouseEnter={() => {
              if (r.provider !== 'freesound') return
              audio.current?.pause()
              audio.current = new Audio(r.preview)
              void audio.current.play().catch(() => undefined)
            }}
            onMouseLeave={() => audio.current?.pause()}
          >
            <div className="asset-thumb">{r.thumb ? <img src={r.thumb} alt="" loading="lazy" /> : <Glyph name="music" size={28} />}</div>
            <div className="asset-meta">
              <span className="asset-name">{r.name}</span>
              <span className="muted small">{r.author}</span>
            </div>
            <Button size="sm" variant="secondary" icon="download" onClick={() => void guard(() => window.companion.libraryDownloadOnline(r.id))}>
              Añadir
            </Button>
          </div>
        ))}
      </div>
    </Card>
  )
}
