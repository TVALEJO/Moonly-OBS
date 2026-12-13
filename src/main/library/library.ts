/**
 * Biblioteca unificada de recursos (proceso principal).
 *
 * - Índice en SQLite con `node:sqlite` (incluido en Node/Electron: sin dependencias).
 * - Archivos en userData/editor/library/{files,thumbs}; nunca se sirve nada fuera de ahí.
 * - Importación: archivos, carpetas, ZIP (packs con manifest.json) y enlaces (anti-SSRF).
 *   El tipo se decide por el contenido (bytes iniciales + ffprobe), no por la extensión.
 * - Sonidos: loudnorm de ffmpeg en dos pasadas (I=-16 LUFS, TP=-1,5 dB) y forma de onda (showwavespic).
 * - GIF/vídeo: WebM VP9 con alfa (yuva420p). OJO: para leer el alfa hay que decodificar con
 *   `-c:v libvpx-vp9` (el decodificador nativo lo descarta; comprobado con ffmpeg 9).
 * - Fuentes en línea opcionales: Freesound (sólo CC0) y GIPHY, con la API key del entorno.
 */
import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { basename, extname, join } from 'node:path'
import { EventEmitter } from 'node:events'
import { AppError } from '../../shared/errors'
import {
  categoryFor,
  checkFileType,
  sniff,
  tagsFor,
  validateAssetPatch,
  CONSENT_VERSION,
  type Asset,
  type AssetKind,
  type ImportSummary,
  type LibraryQuery,
  type LibrarySettings,
  type LibraryState,
  type LicenseStatus,
  type OnlineResult,
  type WarnMode
} from '../../shared/library'
import type { ScopedLogger as Logger } from '../logger'
import { isInside } from '../features/clips'
import { FetchBlocked, safeDownload, safeJson, type SafeFetchOptions } from './fetch'
import { readZip, writeZip, ZipError } from './zip'

export interface LibraryDeps {
  rootDir: string
  log: Logger
  tools: () => { ffmpeg: string; ffprobe: string } | null
  env?: NodeJS.ProcessEnv
  /** Sólo tests: deja descargar de 127.0.0.1. */
  fetchOverrides?: Partial<SafeFetchOptions>
  /** Sólo tests: URLs base de las APIs. */
  apiBase?: { freesound?: string; giphy?: string }
}

export const LOUDNORM = { I: -16, TP: -1.5, LRA: 11 }
const MAX_FILE = 200 * 1024 * 1024
const MAX_URL_FILE = 100 * 1024 * 1024
const MAX_AUDIO_MS = 15 * 60_000
const MAX_ANIM_MS = 60_000
const MAX_FILES_PER_IMPORT = 2000
const SOUND_MAX_MS = 30_000

interface Row {
  id: string
  hash: string
  name: string
  kind: string
  category: string
  tags: string
  duration_ms: number
  width: number
  height: number
  source: string
  license: string
  license_status: string
  attribution: string
  notes: string
  loudness: number | null
  favorite: number
  uses: number
  last_used: number
  created_at: number
  file: string
}

const toAsset = (r: Row): Asset => ({
  id: r.id,
  hash: r.hash,
  name: r.name,
  kind: r.kind as AssetKind,
  category: r.category as Asset['category'],
  tags: JSON.parse(r.tags) as string[],
  durationMs: r.duration_ms,
  width: r.width,
  height: r.height,
  source: r.source,
  license: r.license,
  licenseStatus: r.license_status as LicenseStatus,
  attribution: r.attribution,
  notes: r.notes,
  loudness: r.loudness,
  favorite: !!r.favorite,
  uses: r.uses,
  lastUsed: r.last_used,
  createdAt: r.created_at
})

function run(file: string, args: string[], timeoutMs = 120_000): Promise<{ stdout: string; stderr: string }> {
  return new Promise((res, rej) =>
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      err ? rej(Object.assign(err, { stderr: String(stderr) })) : res({ stdout: String(stdout), stderr: String(stderr) })
    )
  )
}

/** Extrae el JSON que imprime loudnorm (print_format=json) al final de stderr. */
export function parseLoudnorm(stderr: string): { input_i: number; input_tp: number; input_lra: number; input_thresh: number; target_offset: number } | null {
  const i = stderr.lastIndexOf('{')
  const j = stderr.lastIndexOf('}')
  if (i < 0 || j < i) return null
  try {
    const o = JSON.parse(stderr.slice(i, j + 1)) as Record<string, string>
    const n = (k: string) => Number(o[k])
    const r = { input_i: n('input_i'), input_tp: n('input_tp'), input_lra: n('input_lra'), input_thresh: n('input_thresh'), target_offset: n('target_offset') }
    return Object.values(r).every(Number.isFinite) ? r : null
  } catch {
    return null
  }
}

export interface ImportMeta {
  name?: string
  category?: string
  tags?: string[]
  source?: string
  license?: string
  licenseStatus?: LicenseStatus
  attribution?: string
  notes?: string
}

export class LibraryService extends EventEmitter {
  private db: DatabaseSync | null = null
  private st: LibraryState
  private online = new Map<string, OnlineResult & { download: string }>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly d: LibraryDeps) {
    super()
    this.st = { count: 0, rev: 0, importing: null, lastImport: null, settings: this.readSettings(), online: this.onlineAvailable() }
  }

  get dir(): string {
    return this.d.rootDir
  }
  private get filesDir(): string {
    return join(this.d.rootDir, 'files')
  }
  private get thumbsDir(): string {
    return join(this.d.rootDir, 'thumbs')
  }
  private get tmpDir(): string {
    return join(this.d.rootDir, 'tmp')
  }

  private onlineAvailable(): LibraryState['online'] {
    const env = this.d.env ?? process.env
    return { freesound: !!env.FREESOUND_API_KEY?.trim(), giphy: !!env.GIPHY_API_KEY?.trim() }
  }

  state(): LibraryState {
    return { ...this.st, settings: { ...this.st.settings }, online: { ...this.st.online }, lastImport: this.st.lastImport ? { ...this.st.lastImport, rejected: [...this.st.lastImport.rejected] } : null }
  }
  private set(p: Partial<LibraryState>): void {
    this.st = { ...this.st, ...p }
    this.emit('change')
  }
  private bump(): void {
    this.set({ rev: this.st.rev + 1, count: this.count() })
  }

  // ------------------------------------------------------------------ arranque

  start(): void {
    for (const d of [this.d.rootDir, this.filesDir, this.thumbsDir]) mkdirSync(d, { recursive: true })
    rmSync(this.tmpDir, { recursive: true, force: true })
    this.db = new DatabaseSync(join(this.d.rootDir, 'index.sqlite'))
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
        tags TEXT NOT NULL DEFAULT '[]', duration_ms INTEGER NOT NULL DEFAULT 0, width INTEGER NOT NULL DEFAULT 0, height INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT '', license TEXT NOT NULL DEFAULT '', license_status TEXT NOT NULL DEFAULT 'desconocida',
        attribution TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', loudness REAL, favorite INTEGER NOT NULL DEFAULT 0,
        uses INTEGER NOT NULL DEFAULT 0, last_used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, file TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS assets_kind ON assets(kind);
      CREATE INDEX IF NOT EXISTS assets_cat ON assets(category);
    `)
    this.set({ count: this.count() })
  }

  stop(): void {
    this.db?.close()
    this.db = null
  }

  private get sql(): DatabaseSync {
    if (!this.db) throw new AppError('LIBRARY_FAILED', 'biblioteca no iniciada')
    return this.db
  }

  private count(): number {
    return this.db ? Number((this.sql.prepare('SELECT COUNT(*) AS n FROM assets').get() as { n: number }).n) : 0
  }

  /** Contenido de arranque: sonidos y stickers sintéticos (licencia libre). Sólo si la biblioteca está vacía. */
  async seedStarter(): Promise<number> {
    if (this.count() > 0) return 0
    const t = this.d.tools()
    if (!t) return 0
    const tmp = mkdtempSync(join(this.d.rootDir, 'seed-'))
    const sounds: [string, string, string][] = [
      ['Whoosh', 'anoisesrc=d=0.8:c=pink:a=0.7,bandpass=f=1400:width_type=o:w=2,afade=t=in:d=0.35,afade=t=out:st=0.35:d=0.45', 'Transiciones'],
      ['Pop', "aevalsrc='0.9*sin(2*PI*(600-1600*t)*t)*exp(-t*35)':d=0.18", 'Reacciones'],
      ['Ding', "aevalsrc='0.6*(sin(2*PI*1318*t)+0.4*sin(2*PI*2636*t))*exp(-t*4)':d=1.2", 'Sorpresa'],
      ['Bass drop', "aevalsrc='0.9*sin(2*PI*110*exp(-t*1.2)*t)*min(1,t*20)*exp(-t*0.8)':d=2", 'Épico'],
      ['Error', "aevalsrc='0.5*(sgn(sin(2*PI*196*t))*lt(t,0.25)+sgn(sin(2*PI*147*t))*gte(t,0.3)*lt(t,0.8))':d=0.85", 'Fallo/Error'],
      ['Golpe de susto', "aevalsrc='0.8*sin(2*PI*(80+800*exp(-t*30))*t)*exp(-t*6)':d=0.8", 'Susto']
    ]
    const stickers: [string, string][] = [
      ['Círculo de resalte', "geq=r=255:g=40:b=60:a='255*between(hypot(X-256\\,Y-256)\\,200\\,236)'"],
      ['Flecha', "geq=r=255:g=214:b=10:a='255*(between(X\\,40\\,330)*lt(abs(Y-256)\\,40)+between(X\\,300\\,480)*lt(abs(Y-256)\\,(480-X)*0.8))'"]
    ]
    let n = 0
    try {
      for (const [name, src, cat] of sounds) {
        const f = join(tmp, `${name}.wav`)
        await run(t.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', src, '-ac', '2', '-ar', '48000', f])
        const r = await this.importOne(f, { name, category: cat, source: 'sintético', license: 'Propio (generado por la app)', licenseStatus: 'libre' })
        if (r === 'added') n++
      }
      for (const [name, g] of stickers) {
        const f = join(tmp, `${name}.png`)
        await run(t.ffmpeg, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black@0:s=512x512,format=rgba', '-vf', g, '-frames:v', '1', f])
        const r = await this.importOne(f, { name, category: 'Stickers', source: 'sintético', license: 'Propio (generado por la app)', licenseStatus: 'libre' })
        if (r === 'added') n++
      }
    } catch (e) {
      this.d.log.warn('No se pudo crear el contenido de arranque', { e: String(e), stderr: String((e as any).stderr ?? '').slice(-400) })
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
    this.bump()
    return n
  }

  // ------------------------------------------------------------------ consultas

  list(q: LibraryQuery = {}): Asset[] {
    const where: string[] = []
    const args: (string | number)[] = []
    if (q.kind) (where.push('kind = ?'), args.push(q.kind))
    if (q.category) (where.push('category = ?'), args.push(q.category))
    if (q.favorites) where.push('favorite = 1')
    if (q.recent) where.push('last_used > 0')
    if (q.onlyFree) where.push("license_status = 'libre'")
    const text = (q.text ?? '').trim().toLowerCase().slice(0, 80)
    for (const w of text.split(/\s+/).filter(Boolean)) {
      where.push("(lower(name) LIKE ? ESCAPE '\\' OR lower(tags) LIKE ? ESCAPE '\\' OR lower(category) LIKE ? ESCAPE '\\')")
      const like = `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
      args.push(like, like, like)
    }
    const order = q.recent ? 'last_used DESC' : 'favorite DESC, created_at DESC'
    const limit = Math.max(1, Math.min(2000, Math.floor(q.limit ?? 500)))
    const rows = this.sql.prepare(`SELECT * FROM assets ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${order} LIMIT ${limit}`).all(...args) as unknown as Row[]
    return rows.map(toAsset)
  }

  get(id: string): Asset | null {
    if (!/^[a-f0-9]{16}$/.test(id)) return null
    const r = this.sql.prepare('SELECT * FROM assets WHERE id = ?').get(id) as unknown as Row | undefined
    return r ? toAsset(r) : null
  }

  /** Favoritos en orden (para las teclas 1-9). */
  favorites(): Asset[] {
    return (this.sql.prepare('SELECT * FROM assets WHERE favorite = 1 ORDER BY created_at ASC LIMIT 9').all() as unknown as Row[]).map(toAsset)
  }

  update(id: string, raw: unknown): Asset {
    const a = this.get(id)
    if (!a) throw new AppError('LIBRARY_NOT_FOUND')
    const p = validateAssetPatch(raw)
    const next = { ...a, ...p }
    this.sql
      .prepare('UPDATE assets SET name=?, category=?, tags=?, favorite=?, license_status=?, license=?, attribution=?, notes=? WHERE id=?')
      .run(next.name, next.category, JSON.stringify(next.tags), next.favorite ? 1 : 0, next.licenseStatus, next.license, next.attribution, next.notes, id)
    this.bump()
    return this.get(id)!
  }

  remove(id: string): void {
    const r = this.sql.prepare('SELECT file FROM assets WHERE id = ?').get(id) as { file: string } | undefined
    if (!r) return
    this.sql.prepare('DELETE FROM assets WHERE id = ?').run(id)
    rmSync(join(this.filesDir, r.file), { force: true })
    rmSync(join(this.thumbsDir, `${id}.png`), { force: true })
    this.bump()
  }

  markUsed(id: string): void {
    this.sql.prepare('UPDATE assets SET uses = uses + 1, last_used = ? WHERE id = ?').run(Date.now(), id)
    this.bump()
  }

  /** Archivo servido por oc-media://lib/<id>/<file|thumb>. Siempre dentro de la biblioteca. */
  mediaFile(id: string, which: string | undefined): string | null {
    if (!/^[a-f0-9]{16}$/.test(id)) return null
    let f: string
    if (which === 'thumb') f = join(this.thumbsDir, `${id}.png`)
    else {
      const r = this.db?.prepare('SELECT file FROM assets WHERE id = ?').get(id) as { file: string } | undefined
      if (!r) return null
      f = join(this.filesDir, r.file)
    }
    return isInside(this.d.rootDir, f) && existsSync(f) ? f : null
  }

  /** Ruta del archivo de un recurso (para copiarlo a un proyecto). */
  filePath(id: string): string | null {
    return this.mediaFile(id, 'file')
  }

  // ------------------------------------------------------------------ ajustes y aviso de derechos

  private get settingsFile(): string {
    return join(this.d.rootDir, 'settings.json')
  }
  private readSettings(): LibrarySettings {
    try {
      const o = JSON.parse(readFileSync(join(this.d.rootDir, 'settings.json'), 'utf8')) as Partial<LibrarySettings>
      const consent = o.consent && typeof o.consent.version === 'number' && typeof o.consent.acceptedAt === 'number' ? { version: o.consent.version, acceptedAt: o.consent.acceptedAt } : null
      const warnMode: WarnMode = o.warnMode === 'siempre' || o.warnMode === 'nunca' || o.warnMode === 'una-vez' ? o.warnMode : 'una-vez'
      return { consent, warnMode }
    } catch {
      return { consent: null, warnMode: 'una-vez' }
    }
  }
  private writeSettings(s: LibrarySettings): void {
    mkdirSync(this.d.rootDir, { recursive: true })
    writeFileSync(this.settingsFile + '.tmp', JSON.stringify(s, null, 2))
    renameSync(this.settingsFile + '.tmp', this.settingsFile)
    this.set({ settings: s })
  }
  /** El usuario acepta el aviso (fecha y versión del texto). "No volver a preguntar" → no avisar. */
  acceptConsent(dontAsk: boolean): void {
    this.writeSettings({ consent: { version: CONSENT_VERSION, acceptedAt: Date.now() }, warnMode: dontAsk ? 'nunca' : this.st.settings.warnMode })
  }
  setWarnMode(m: WarnMode): void {
    if (m !== 'siempre' && m !== 'una-vez' && m !== 'nunca') throw new AppError('INVALID_INPUT', 'modo de aviso')
    this.writeSettings({ ...this.st.settings, warnMode: m })
  }

  // ------------------------------------------------------------------ importación

  private requireTools(): { ffmpeg: string; ffprobe: string } {
    const t = this.d.tools()
    if (!t) throw new AppError('FFMPEG_MISSING')
    return t
  }

  /** Importa archivos, carpetas y ZIP. Las importaciones van en cola, una detrás de otra. */
  importPaths(paths: string[], meta: ImportMeta = {}): Promise<ImportSummary> {
    const job = this.queue.then(() => this.doImport(paths, meta))
    this.queue = job.catch(() => undefined)
    return job
  }

  private async doImport(paths: string[], meta: ImportMeta): Promise<ImportSummary> {
    this.requireTools()
    const sum: ImportSummary = { added: 0, duplicates: 0, rejected: [] }
    const work = mkdtempSync(join(this.d.rootDir, 'imp-'))
    try {
      const items: { file: string; meta: ImportMeta }[] = []
      for (const p of paths) this.collect(p, meta, items, sum, work, 0)
      this.set({ importing: { done: 0, total: items.length, current: '' } })
      for (const [i, it] of items.entries()) {
        this.set({ importing: { done: i, total: items.length, current: basename(it.file) } })
        try {
          const r = await this.importOne(it.file, it.meta)
          if (r === 'added') sum.added++
          else sum.duplicates++
        } catch (e) {
          sum.rejected.push({ name: basename(it.file), reason: e instanceof AppError ? (e.detail ?? e.message) : 'no se pudo procesar' })
          if (!(e instanceof AppError)) this.d.log.warn('Importación falló', { file: basename(it.file), e: String(e), stderr: String((e as any).stderr ?? '').slice(-300) })
        }
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
      this.set({ importing: null, lastImport: sum })
      this.bump()
    }
    return sum
  }

  private collect(p: string, meta: ImportMeta, out: { file: string; meta: ImportMeta }[], sum: ImportSummary, work: string, depth: number): void {
    if (out.length >= MAX_FILES_PER_IMPORT) return
    let st
    try {
      st = lstatSync(p)
    } catch {
      sum.rejected.push({ name: basename(p), reason: 'no existe' })
      return
    }
    if (st.isSymbolicLink()) return void sum.rejected.push({ name: basename(p), reason: 'enlace simbólico' })
    if (st.isDirectory()) {
      if (depth > 6) return
      for (const n of readdirSync(p)) if (!n.startsWith('.')) this.collect(join(p, n), meta, out, sum, work, depth + 1)
      return
    }
    if (!st.isFile()) return
    if (st.size > MAX_FILE) return void sum.rejected.push({ name: basename(p), reason: 'archivo demasiado grande (máx. 200 MB)' })
    if (extname(p).toLowerCase() === '.zip') return this.collectZip(p, meta, out, sum, work)
    if (/^(manifest\.json|thumbs\.db|desktop\.ini)$/i.test(basename(p))) return
    out.push({ file: p, meta })
  }

  /** ZIP: se extrae (con todas las comprobaciones) a una carpeta temporal. Si trae manifest.json de pack, se usan sus datos. */
  private collectZip(p: string, meta: ImportMeta, out: { file: string; meta: ImportMeta }[], sum: ImportSummary, work: string): void {
    let entries
    try {
      entries = readZip(readFileSync(p))
    } catch (e) {
      sum.rejected.push({ name: basename(p), reason: e instanceof ZipError ? `ZIP rechazado: ${e.message}` : 'ZIP ilegible' })
      return
    }
    const dir = mkdtempSync(join(work, 'zip-'))
    const manifest = entries.find((e) => e.name === 'manifest.json')
    const byFile = new Map<string, ImportMeta>()
    if (manifest) {
      try {
        const m = JSON.parse(manifest.data.toString('utf8')) as { format?: string; assets?: any[] }
        if (m.format === 'oc-pack' && Array.isArray(m.assets)) {
          for (const a of m.assets.slice(0, MAX_FILES_PER_IMPORT)) {
            if (!a || typeof a.file !== 'string') continue
            const patch = validateAssetPatch(a)
            byFile.set(a.file, {
              ...meta,
              ...patch,
              source: typeof a.source === 'string' ? a.source.slice(0, 300) : `pack:${basename(p)}`,
              licenseStatus: patch.licenseStatus ?? 'desconocida'
            })
          }
        }
      } catch {
        sum.rejected.push({ name: 'manifest.json', reason: 'manifiesto no válido (se importa sin sus datos)' })
      }
    }
    for (const e of entries) {
      if (e.name === 'manifest.json' || e.name.split('/').some((s) => s.startsWith('.') || s === '__MACOSX')) continue
      const target = join(dir, e.name)
      if (!isInside(dir, target)) continue
      mkdirSync(join(target, '..'), { recursive: true })
      writeFileSync(target, e.data)
      out.push({ file: target, meta: byFile.get(e.name) ?? { ...meta, source: meta.source ?? `zip:${basename(p)}` } })
    }
  }

  private findByHash(hash: string): string | null {
    const r = this.sql.prepare('SELECT id FROM assets WHERE hash = ?').get(hash) as { id: string } | undefined
    return r?.id ?? null
  }

  /** Procesa un archivo: valida, normaliza/convierte, crea miniatura e indexa. */
  async importOne(file: string, meta: ImportMeta): Promise<'added' | 'duplicate'> {
    const t = this.requireTools()
    const buf = readFileSync(file)
    if (buf.length > MAX_FILE) throw new AppError('LIBRARY_REJECTED', 'archivo demasiado grande')
    const kindSniff = sniff(buf.subarray(0, 64))
    const bad = checkFileType(extname(file), kindSniff)
    if (bad) throw new AppError('LIBRARY_REJECTED', bad)
    const hash = createHash('sha256').update(buf).digest('hex')
    if (this.findByHash(hash)) return 'duplicate'

    let probe: any
    try {
      probe = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], 30_000)).stdout)
    } catch {
      throw new AppError('LIBRARY_REJECTED', 'ffmpeg no lo puede leer')
    }
    const v = probe.streams?.find((s: any) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1)
    const a = probe.streams?.find((s: any) => s.codec_type === 'audio')
    const dur = Math.round(Number(probe.format?.duration ?? v?.duration ?? a?.duration ?? 0) * 1000) || 0
    const frames = Number(v?.nb_frames ?? 0)
    const still = !!v && (kindSniff === 'png' || kindSniff === 'jpeg' || (kindSniff === 'webp' && frames <= 1) || (kindSniff === 'gif' && frames === 1))
    let kind: AssetKind
    if (v && still) kind = 'imagen'
    else if (v) kind = 'animacion'
    else if (a) kind = dur > SOUND_MAX_MS ? 'musica' : 'sonido'
    else throw new AppError('LIBRARY_REJECTED', 'sin audio ni imagen')
    if (v && (Number(v.width) > 8192 || Number(v.height) > 8192)) throw new AppError('LIBRARY_REJECTED', 'imagen demasiado grande')
    if ((kind === 'sonido' || kind === 'musica') && dur > MAX_AUDIO_MS) throw new AppError('LIBRARY_REJECTED', 'audio de más de 15 minutos')
    if (kind === 'animacion' && dur > MAX_ANIM_MS) throw new AppError('LIBRARY_REJECTED', 'animación de más de 60 segundos')

    const id = randomBytes(8).toString('hex')
    mkdirSync(this.tmpDir, { recursive: true })
    const thumb = join(this.thumbsDir, `${id}.png`)
    let out: string
    let width = 0
    let height = 0
    let loudness: number | null = null
    let durationMs = dur
    try {
      if (kind === 'sonido' || kind === 'musica') {
        out = `${id}.m4a`
        // Pasada 1: medir. Pasada 2: normalizar con lo medido (modo lineal si se puede).
        const p1 = await run(t.ffmpeg, ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', `loudnorm=I=${LOUDNORM.I}:TP=${LOUDNORM.TP}:LRA=${LOUDNORM.LRA}:print_format=json`, '-f', 'null', '-'], 300_000)
        const m = parseLoudnorm(p1.stderr)
        const af = m
          ? `loudnorm=I=${LOUDNORM.I}:TP=${LOUDNORM.TP}:LRA=${LOUDNORM.LRA}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
          : `loudnorm=I=${LOUDNORM.I}:TP=${LOUDNORM.TP}:LRA=${LOUDNORM.LRA}`
        // Silencio total: loudnorm mide -inf; se deja como está.
        const silent = m ? m.input_i < -69 : false
        await run(t.ffmpeg, ['-v', 'error', '-y', '-i', file, '-vn', ...(silent ? [] : ['-af', af]), '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k', join(this.tmpDir, out)], 300_000)
        loudness = silent ? null : LOUDNORM.I
        await run(t.ffmpeg, ['-v', 'error', '-y', '-i', join(this.tmpDir, out), '-filter_complex', 'aformat=channel_layouts=mono,showwavespic=s=320x64:colors=0xb69cff', '-frames:v', '1', thumb])
      } else if (kind === 'imagen') {
        out = `${id}.png`
        await run(t.ffmpeg, ['-v', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', "scale='min(2048,iw)':'min(2048,ih)':force_original_aspect_ratio=decrease,format=rgba", join(this.tmpDir, out)])
        await run(t.ffmpeg, ['-v', 'error', '-y', '-i', join(this.tmpDir, out), '-vf', "scale='min(256,iw)':-2", thumb])
        durationMs = 0
      } else {
        out = `${id}.webm`
        await run(
          t.ffmpeg,
          ['-v', 'error', '-y', '-i', file, '-an', '-vf', "scale='min(720,iw)':-2:force_original_aspect_ratio=decrease,fps=30,format=yuva420p", '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '32', '-auto-alt-ref', '0', '-deadline', 'good', '-cpu-used', '4', join(this.tmpDir, out)],
          300_000
        )
        await run(t.ffmpeg, ['-v', 'error', '-y', '-c:v', 'libvpx-vp9', '-i', join(this.tmpDir, out), '-frames:v', '1', '-vf', "scale='min(256,iw)':-2", thumb])
      }
      if (kind !== 'sonido' && kind !== 'musica') {
        const pr = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', join(this.tmpDir, out)])).stdout)
        const vs = pr.streams?.find((s: any) => s.codec_type === 'video')
        width = Number(vs?.width ?? 0)
        height = Number(vs?.height ?? 0)
        if (kind === 'animacion') durationMs = Math.round(Number(pr.format?.duration ?? 0) * 1000) || dur
      } else {
        const pr = JSON.parse((await run(t.ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', join(this.tmpDir, out)])).stdout)
        durationMs = Math.round(Number(pr.format?.duration ?? 0) * 1000) || dur
      }
      renameSync(join(this.tmpDir, out), join(this.filesDir, out))
    } catch (e) {
      rmSync(thumb, { force: true })
      if (e instanceof AppError) throw e
      this.d.log.warn('Conversión falló', { file: basename(file), stderr: String((e as any).stderr ?? '').slice(-400) })
      throw new AppError('LIBRARY_REJECTED', 'no se pudo convertir')
    }
    const name = (meta.name ?? basename(file, extname(file))).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) || 'Recurso'
    const category = meta.category ?? categoryFor(`${name} ${basename(file)}`, kind)
    const tags = meta.tags?.length ? meta.tags : tagsFor(basename(file))
    this.sql
      .prepare(
        `INSERT INTO assets (id, hash, name, kind, category, tags, duration_ms, width, height, source, license, license_status, attribution, notes, loudness, favorite, uses, last_used, created_at, file)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`
      )
      .run(id, hash, name, kind, category, JSON.stringify(tags), durationMs, width, height, (meta.source ?? 'importado').slice(0, 300), meta.license ?? '', meta.licenseStatus ?? 'desconocida', meta.attribution ?? '', meta.notes ?? '', loudness, Date.now(), out)
    return 'added'
  }

  /** Importa desde un enlace directo (anti-SSRF). El material queda como "desconocida" salvo que se diga otra cosa. */
  async importUrl(raw: string, meta: ImportMeta = {}): Promise<ImportSummary> {
    mkdirSync(this.tmpDir, { recursive: true })
    const dl = mkdtempSync(join(this.tmpDir, 'url-'))
    let name: string
    try {
      const u = new URL(raw)
      name = decodeURIComponent(basename(u.pathname)).replace(/[^\p{L}\p{N} _().-]+/gu, '_').slice(0, 100) || 'enlace'
    } catch {
      throw new AppError('LIBRARY_URL', 'el enlace no es válido', `No se pudo usar el enlace: ${'el enlace no es válido'}.`)
    }
    const tmp = join(dl, 'descarga')
    try {
      const r = await safeDownload(raw, tmp, { maxBytes: MAX_URL_FILE, timeoutMs: 60_000, ...this.d.fetchOverrides })
      // La extensión sale del contenido real, no de la URL.
      const kind = sniff(readFileSync(tmp).subarray(0, 64))
      const ext = { mp3: '.mp3', wav: '.wav', ogg: '.ogg', flac: '.flac', mp4: '.mp4', webm: '.webm', png: '.png', jpeg: '.jpg', gif: '.gif', webp: '.webp' }[kind as string]
      if (!ext) throw new AppError('LIBRARY_URL', 'el enlace no es un audio, imagen, GIF o vídeo', `No se pudo usar el enlace: ${'el enlace no es un audio, imagen, GIF o vídeo'}.`)
      const file = join(dl, `${name.replace(/\.[a-z0-9]{2,4}$/i, '')}${ext}`)
      renameSync(tmp, file)
      return await this.importPaths([file], { source: r.finalUrl.slice(0, 300), licenseStatus: 'desconocida', ...meta })
    } catch (e) {
      if (e instanceof AppError) throw e
      if (e instanceof FetchBlocked) throw new AppError('LIBRARY_URL', e.message, `No se pudo usar el enlace: ${e.message}.`)
      this.d.log.warn('Descarga por enlace falló', { host: (() => { try { return new URL(raw).host } catch { return '?' } })(), e: String((e as Error).message) })
      throw new AppError('LIBRARY_URL', 'no se pudo descargar', `No se pudo usar el enlace: ${'no se pudo descargar'}.`)
    } finally {
      rmSync(dl, { recursive: true, force: true })
    }
  }

  // ------------------------------------------------------------------ packs

  /** ZIP con los archivos y un manifest.json (formato "oc-pack" v1). */
  exportPack(ids: string[], dest: string): number {
    const entries: { name: string; data: Buffer }[] = []
    const assets: Record<string, unknown>[] = []
    for (const id of [...new Set(ids)].slice(0, 2000)) {
      const a = this.get(id)
      const f = a && this.filePath(id)
      if (!a || !f) continue
      const file = `${a.kind}/${a.name.replace(/[^\p{L}\p{N} _().-]+/gu, '_').slice(0, 80)}-${id.slice(0, 6)}${extname(f)}`
      entries.push({ name: file, data: readFileSync(f) })
      assets.push({ file, name: a.name, category: a.category, tags: a.tags, source: a.source, license: a.license, licenseStatus: a.licenseStatus, attribution: a.attribution, notes: a.notes })
    }
    if (!entries.length) throw new AppError('INVALID_INPUT', 'pack vacío')
    entries.unshift({ name: 'manifest.json', data: Buffer.from(JSON.stringify({ format: 'oc-pack', version: 1, createdAt: new Date().toISOString(), assets }, null, 2)) })
    writeFileSync(dest, writeZip(entries))
    return assets.length
  }

  // ------------------------------------------------------------------ fuentes en línea (opcionales)

  async searchOnline(provider: 'freesound' | 'giphy', q: string): Promise<OnlineResult[]> {
    const env = this.d.env ?? process.env
    const query = q.trim().slice(0, 100)
    if (!query) return []
    mkdirSync(this.tmpDir, { recursive: true })
    const tmp = join(this.tmpDir, `api-${randomBytes(4).toString('hex')}.json`)
    const fo = { timeoutMs: 20_000, ...this.d.fetchOverrides }
    try {
      if (provider === 'freesound') {
        const key = env.FREESOUND_API_KEY?.trim()
        if (!key) throw new AppError('LIBRARY_ONLINE', 'sin clave')
        // docs: freesound.org/docs/api/resources_apiv2.html (GET /apiv2/search/, token como parámetro)
        const u = new URL('/apiv2/search/', this.d.apiBase?.freesound ?? 'https://freesound.org')
        u.searchParams.set('query', query)
        u.searchParams.set('filter', 'license:"Creative Commons 0"')
        u.searchParams.set('fields', 'id,name,previews,license,username,duration')
        u.searchParams.set('page_size', '24')
        u.searchParams.set('token', key)
        const j = (await safeJson(u.toString(), fo, tmp)) as { results?: any[] }
        return (j.results ?? []).flatMap((r) => {
          const prev = r?.previews?.['preview-hq-mp3'] ?? r?.previews?.['preview-lq-mp3']
          if (typeof prev !== 'string' || r.license !== 'http://creativecommons.org/publicdomain/zero/1.0/' && !/zero|Creative Commons 0/i.test(String(r.license))) return []
          const o: OnlineResult & { download: string } = { provider, id: `fs${Number(r.id)}`, name: String(r.name ?? 'Sonido').slice(0, 120), preview: prev, thumb: null, license: 'CC0', author: String(r.username ?? ''), durationMs: Math.round(Number(r.duration ?? 0) * 1000), download: prev }
          this.online.set(o.id, o)
          const { download: _d, ...pub } = o
          return [pub]
        })
      }
      const key = env.GIPHY_API_KEY?.trim()
      if (!key) throw new AppError('LIBRARY_ONLINE', 'sin clave')
      // docs: developers.giphy.com/docs/api/ (GET /v1/gifs/search, api_key, q, limit, rating, lang)
      const u = new URL('/v1/gifs/search', this.d.apiBase?.giphy ?? 'https://api.giphy.com')
      u.searchParams.set('api_key', key)
      u.searchParams.set('q', query)
      u.searchParams.set('limit', '24')
      u.searchParams.set('rating', 'pg-13')
      u.searchParams.set('lang', 'es')
      const j = (await safeJson(u.toString(), fo, tmp)) as { data?: any[] }
      return (j.data ?? []).flatMap((g) => {
        const orig = g?.images?.original?.url
        const small = g?.images?.fixed_height_small?.url ?? g?.images?.fixed_width_small?.url ?? orig
        if (typeof orig !== 'string') return []
        const o: OnlineResult & { download: string } = { provider, id: `gp${String(g.id).replace(/[^A-Za-z0-9]/g, '').slice(0, 40)}`, name: String(g.title || 'GIF').slice(0, 120), preview: String(small), thumb: String(small), license: '', author: String(g.username || 'GIPHY'), durationMs: 0, download: orig }
        this.online.set(o.id, o)
        const { download: _d, ...pub } = o
        return [pub]
      })
    } catch (e) {
      if (e instanceof AppError) throw e
      // Nunca se registra la URL (lleva la clave).
      this.d.log.warn('Búsqueda en línea falló', { provider, e: String((e as Error).message).replace(/(token|api_key)=[^&\s]+/g, '$1=***') })
      throw new AppError('LIBRARY_ONLINE', 'búsqueda fallida')
    }
  }

  /** Descarga un resultado de la última búsqueda (sólo ids que devolvió la API). */
  async downloadOnline(id: string): Promise<ImportSummary> {
    const o = this.online.get(id)
    if (!o) throw new AppError('LIBRARY_NOT_FOUND')
    if (o.provider === 'freesound') {
      return this.importUrl(o.download, { name: o.name, source: `freesound:${o.id.slice(2)}`, license: 'CC0', licenseStatus: 'libre', attribution: `"${o.name}" de ${o.author} (Freesound, CC0)` })
    }
    return this.importUrl(o.download, { name: o.name, source: `giphy:${o.id.slice(2)}`, license: 'Términos de GIPHY', licenseStatus: 'desconocida', attribution: `GIF de ${o.author} vía GIPHY` })
  }

  // ------------------------------------------------------------------ uso en proyectos

  /** Copia el archivo de un recurso a la carpeta de recursos de un proyecto. Devuelve el nombre. */
  copyTo(id: string, assetsDir: string): { asset: string; meta: Asset } {
    const a = this.get(id)
    const f = this.filePath(id)
    if (!a || !f) throw new AppError('LIBRARY_NOT_FOUND')
    mkdirSync(assetsDir, { recursive: true })
    const stem = a.name.replace(/[^A-Za-z0-9 _().-]+/g, '_').replace(/^\.+/, '').slice(0, 60) || 'recurso'
    const name = `${stem} (${id.slice(0, 8)})${extname(f)}`
    const target = join(assetsDir, name)
    if (!existsSync(target) || statSync(target).size !== statSync(f).size) copyFileSync(f, target)
    this.markUsed(id)
    return { asset: name, meta: a }
  }
}
