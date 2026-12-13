/**
 * Auto-actualización desde GitHub Releases (módulo aditivo).
 *
 *  - Consulta la última release al iniciar y cada N horas, con ETag/If-None-Match; sin internet o con
 *    errores, calla y reintenta en la siguiente vuelta.
 *  - Descarga el ZIP de esta plataforma sólo por HTTPS (redirecciones manuales, cada salto en HTTPS y
 *    el token sólo hacia api.github.com), con progreso, y comprueba el SHA-256 con el `.sha256` de la
 *    release. Si no coincide, lo borra y avisa.
 *  - Lo extrae a una carpeta de preparación con el lector de ZIP propio (rechaza `..`, rutas absolutas y
 *    enlaces que salgan de la carpeta).
 *  - Nunca aplica con un render, transcripción, análisis o importación en curso: espera.
 *  - Aplica con un script auxiliar aparte (bash en macOS, PowerShell en Windows) que espera a que la app
 *    se cierre, guarda una copia de la versión actual, pone la nueva, la relanza y, si no da señales de
 *    vida (archivo de salud), vuelve a la copia. Los datos de usuario (userData) no se tocan nunca.
 *  - Clon de git: ofrece `git pull --ff-only` si no hay cambios locales.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { accessSync, constants as fsConstants, copyFileSync, createReadStream, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { AppError } from '../../shared/errors'
import { assetPattern, DEFAULT_UPDATE_CONFIG, parseSha256File, pickUpdate, validateUpdateConfig, type GhAsset, type GhRelease, type UpdateCandidate, type UpdateConfig, type UpdateState } from '../../shared/update'
import { readZip, ZipError } from '../library/zip'
import type { ScopedLogger } from '../logger'

export const GITHUB_API = 'https://api.github.com'
/** Versión de la API REST indicada en docs.github.com (cabecera X-GitHub-Api-Version). */
export const GITHUB_API_VERSION = '2026-03-10'
const MAX_ZIP = 1024 ** 3
const UPDATE_ZIP_LIMITS = { maxEntries: 20_000, maxTotalBytes: 3 * 1024 ** 3, maxEntryBytes: 1024 ** 3, maxRatio: 500 }

export interface InstallInfo {
  /** Lo que se reemplaza: el .app en macOS o la carpeta de instalación en Windows. null = no se puede. */
  appRoot: string | null
  /** Orden para relanzar la app ya actualizada. */
  launch: string[]
  /** Carpeta con apply.sh / apply.ps1. */
  helperDir: string
  /** Raíz del clon de git (si la app corre desde uno). */
  gitDir: string | null
}

export interface UpdaterDeps {
  dataDir: string
  current: string
  platform: NodeJS.Platform
  arch: string
  install: InstallInfo
  log: ScopedLogger
  token: () => string | null
  busy: () => string | null
  quit: () => void
  pid?: number
  apiBase?: string
  /** Sólo tests: permite http:// (servidor local). */
  allowHttp?: boolean
  fetch?: typeof fetch
  /** Segundos que espera el auxiliar la señal de salud de la versión nueva. */
  healthTimeoutSec?: number
  /** Sólo tests: lanza el auxiliar y espera a que termine (sin cerrar la app). */
  spawnHelper?: (cmd: string, args: string[]) => void
}

interface Cache {
  [url: string]: { etag: string; body: unknown }
}

export class UpdateService extends EventEmitter {
  private cfg: UpdateConfig = DEFAULT_UPDATE_CONFIG
  private st: UpdateState
  private cand: UpdateCandidate | null = null
  private staged: { version: string; root: string } | null = null
  private timer: NodeJS.Timeout | null = null
  private waitTimer: NodeJS.Timeout | null = null
  private checking: Promise<void> | null = null
  private dismissed: string | null = null

  constructor(private readonly d: UpdaterDeps) {
    super()
    mkdirSync(d.dataDir, { recursive: true })
    this.cfg = this.readConfig()
    this.st = {
      current: d.current,
      config: this.cfg,
      phase: 'idle',
      candidate: null,
      progress: 0,
      lastCheck: null,
      message: null,
      busy: null,
      git: !!d.install.gitDir,
      canApply: this.canApply(),
      hasToken: !!d.token(),
      lastResult: null
    }
  }

  // ---------------------------------------------------------------- estado y ajustes

  state(): UpdateState {
    return { ...this.st, config: { ...this.cfg }, hasToken: !!this.d.token(), canApply: this.canApply() }
  }

  private set(p: Partial<UpdateState>): void {
    this.st = { ...this.st, ...p }
    this.emit('change')
  }

  get configFile(): string {
    return join(this.d.dataDir, 'update.json')
  }

  private readConfig(): UpdateConfig {
    try {
      return validateUpdateConfig(JSON.parse(readFileSync(this.configFile, 'utf8')))
    } catch {
      return { ...DEFAULT_UPDATE_CONFIG }
    }
  }

  setConfig(patch: Partial<UpdateConfig>): UpdateConfig {
    const next = validateUpdateConfig({ ...this.cfg, ...patch })
    const repoChanged = next.repo !== this.cfg.repo || next.beta !== this.cfg.beta
    this.cfg = next
    writeFileSync(this.configFile, JSON.stringify(next, null, 2) + '\n')
    this.schedule()
    this.set({ config: next })
    if (repoChanged && next.mode !== 'desactivado') void this.check(false)
    return next
  }

  // ---------------------------------------------------------------- arranque

  /** Al arrancar: marca la salud de esta versión, lee el resultado de la última actualización y limpia. */
  start(): void {
    mkdirSync(join(this.d.dataDir, 'health'), { recursive: true })
    writeFileSync(join(this.d.dataDir, 'health', `${this.d.current}.ok`), String(Date.now()))
    const res = join(this.d.dataDir, 'result.json')
    if (existsSync(res)) {
      try {
        const r = JSON.parse(readFileSync(res, 'utf8')) as { ok: boolean; version: string; from: string }
        const message = r.ok ? `Actualizada a la versión ${r.version}.` : `La versión ${r.version} no arrancó bien: se ha vuelto a la ${r.from}. Revisa los registros.`
        this.st.lastResult = { ok: !!r.ok, version: String(r.version), message }
        this.st.message = message
        this.d.log.info('Resultado de la actualización', r)
      } catch (e) {
        this.d.log.warn('result.json ilegible', { e: String(e) })
      }
      rmSync(res, { force: true })
    }
    this.pruneBackups()
    rmSync(join(this.d.dataDir, 'staging'), { recursive: true, force: true })
    this.schedule()
    if (this.cfg.mode !== 'desactivado') setTimeout(() => void this.check(false), 8000).unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    if (this.waitTimer) clearInterval(this.waitTimer)
    this.timer = this.waitTimer = null
  }

  private schedule(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.cfg.mode === 'desactivado') return
    this.timer = setInterval(() => void this.check(false), this.cfg.intervalHours * 3600_000)
    this.timer.unref?.()
  }

  /** Conserva sólo las 2 copias de seguridad más recientes. */
  pruneBackups(keep = 2): void {
    const dir = join(this.d.dataDir, 'backups')
    if (!existsSync(dir)) return
    const all = readdirSync(dir)
      .map((n) => ({ n, t: lstatSync(join(dir, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t)
    for (const b of all.slice(keep)) rmSync(join(dir, b.n), { recursive: true, force: true })
  }

  private canApply(): boolean {
    const root = this.d.install.appRoot
    if (!root || !assetPattern(this.d.platform, this.d.arch)) return false
    try {
      accessSync(dirname(root), fsConstants.W_OK)
      accessSync(root, fsConstants.W_OK)
      return true
    } catch {
      return false
    }
  }

  // ---------------------------------------------------------------- red

  private checkUrl(u: string): URL {
    const url = new URL(u)
    if (url.protocol !== 'https:' && !(this.d.allowHttp && url.protocol === 'http:')) throw new AppError('UPDATE_FAILED', `no es HTTPS: ${url.protocol}`)
    if (url.username || url.password) throw new AppError('UPDATE_FAILED', 'URL con credenciales')
    return url
  }

  private apiHeaders(extra: Record<string, string> = {}): Record<string, string> {
    const h: Record<string, string> = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': GITHUB_API_VERSION, 'User-Agent': 'OBS-Companion-updater', ...extra }
    const t = this.d.token()
    if (t) h.Authorization = `Bearer ${t}`
    return h
  }

  private get fetch(): typeof fetch {
    return this.d.fetch ?? fetch
  }

  private apiBase(): string {
    return (this.d.apiBase ?? GITHUB_API).replace(/\/$/, '')
  }

  /** GET con redirecciones manuales: cada salto en HTTPS; el token sólo hacia la API. */
  private async get(u: string, accept: string, timeoutMs: number): Promise<Response> {
    let url = this.checkUrl(u)
    const api = new URL(this.apiBase())
    for (let hop = 0; hop < 5; hop++) {
      const toApi = url.origin === api.origin
      const headers: Record<string, string> = toApi ? this.apiHeaders({ Accept: accept }) : { Accept: accept, 'User-Agent': 'OBS-Companion-updater' }
      const r = await this.fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
        url = this.checkUrl(new URL(r.headers.get('location')!, url).toString())
        await r.body?.cancel().catch(() => undefined)
        continue
      }
      return r
    }
    throw new AppError('UPDATE_FAILED', 'demasiadas redirecciones')
  }

  private cache(): Cache {
    try {
      return JSON.parse(readFileSync(join(this.d.dataDir, 'cache.json'), 'utf8')) as Cache
    } catch {
      return {}
    }
  }

  /** Pide las releases con If-None-Match (un 304 reutiliza la respuesta guardada). */
  private async fetchReleases(): Promise<GhRelease[]> {
    const repo = this.cfg.repo
    const url = this.cfg.beta ? `${this.apiBase()}/repos/${repo}/releases?per_page=30` : `${this.apiBase()}/repos/${repo}/releases/latest`
    const cache = this.cache()
    const hit = cache[url]
    const r = await this.fetch(this.checkUrl(url), { headers: this.apiHeaders(hit?.etag ? { 'If-None-Match': hit.etag } : {}), signal: AbortSignal.timeout(20_000) })
    let body: unknown
    if (r.status === 304 && hit) body = hit.body
    else if (r.status === 404) return []
    else if (!r.ok) throw new AppError('UPDATE_FAILED', `GitHub respondió ${r.status}`)
    else {
      body = await r.json()
      const etag = r.headers.get('etag')
      if (etag) writeFileSync(join(this.d.dataDir, 'cache.json'), JSON.stringify({ ...cache, [url]: { etag, body } }))
    }
    return (Array.isArray(body) ? body : [body]) as GhRelease[]
  }

  // ---------------------------------------------------------------- buscar

  /** Busca actualizaciones. `manual`: lo ha pedido la persona (entonces sí se informa de los fallos). */
  check(manual: boolean): Promise<void> {
    if (this.checking) return this.checking
    if (!manual && this.cfg.mode === 'desactivado') return Promise.resolve()
    if (['downloading', 'applying', 'waiting'].includes(this.st.phase)) return Promise.resolve()
    this.checking = (async () => {
      this.set({ phase: 'checking', message: manual ? null : this.st.message })
      const pattern = assetPattern(this.d.platform, this.d.arch)
      try {
        const releases = await this.fetchReleases()
        const c = pattern ? pickUpdate(releases, this.d.current, this.cfg.beta, pattern) : null
        this.cand = c
        const { asset: _a, sha256Asset: _s, ...pub } = c ?? ({} as UpdateCandidate)
        if (!c) {
          this.set({ phase: 'idle', candidate: null, lastCheck: Date.now(), message: manual ? `Tienes la última versión (${this.d.current}).` : this.st.message })
          return
        }
        const already = this.staged?.version === c.version
        this.set({ phase: already ? 'ready' : 'available', candidate: pub, lastCheck: Date.now(), message: manual ? `Hay una versión nueva: ${c.version}.` : this.st.message })
        if (this.cfg.mode === 'auto' && !already && this.canApply()) await this.download()
        if (this.cfg.mode === 'auto' && this.staged?.version === c.version) this.applyWhenFree()
      } catch (e) {
        // Sin internet o GitHub caído: en silencio (se reintenta en la próxima vuelta).
        this.d.log.info('No se pudo buscar actualizaciones', { e: String(e), detail: (e as AppError).detail })
        this.set({ phase: this.staged ? 'ready' : this.cand ? 'available' : 'idle', lastCheck: Date.now(), message: manual ? 'No se pudo comprobar si hay actualizaciones (¿sin conexión?). Se volverá a intentar más tarde.' : this.st.message })
      }
    })().finally(() => (this.checking = null))
    return this.checking
  }

  /** "Más tarde": oculta el aviso de esta versión hasta la próxima comprobación con otra versión. */
  later(): void {
    this.dismissed = this.cand?.version ?? null
    this.set({ message: null })
  }

  get dismissedVersion(): string | null {
    return this.dismissed
  }

  // ---------------------------------------------------------------- descargar y preparar

  async download(): Promise<void> {
    const c = this.cand
    if (!c) throw new AppError('UPDATE_FAILED', 'no hay versión nueva')
    if (!this.canApply()) throw new AppError('UPDATE_FAILED', 'no se puede instalar sobre esta copia')
    if (this.staged?.version === c.version) return
    const dir = join(this.d.dataDir, 'download')
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const zipPath = join(dir, c.asset.name)
    this.set({ phase: 'downloading', progress: 0, message: null })
    try {
      const expected = parseSha256File(await this.fetchText(c.sha256Asset), c.asset.name)
      if (!expected) throw new AppError('UPDATE_FAILED', 'sha256 ilegible')
      await this.fetchFile(c.asset, zipPath)
      const got = await sha256File(zipPath)
      if (got !== expected) {
        rmSync(dir, { recursive: true, force: true })
        this.d.log.warn('SHA-256 no coincide', { expected, got })
        this.set({ phase: 'error', progress: 0, message: 'La descarga no coincide con su SHA-256: la he descartado. Vuelve a intentarlo más tarde.' })
        throw new AppError('UPDATE_FAILED', 'sha256 no coincide')
      }
      const root = this.stage(zipPath, c.version)
      rmSync(dir, { recursive: true, force: true })
      this.staged = { version: c.version, root }
      this.set({ phase: 'ready', progress: 1, message: `La versión ${c.version} está lista para instalar.` })
    } catch (e) {
      if (this.st.phase !== 'error') {
        this.d.log.warn('Descarga de la actualización falló', { e: String(e), detail: (e as AppError).detail })
        this.set({ phase: 'error', progress: 0, message: e instanceof ZipError ? `El paquete de la actualización no es seguro (${e.message}): descartado.` : 'No se pudo descargar la actualización. Se volverá a intentar más tarde.' })
      }
      rmSync(dir, { recursive: true, force: true })
      throw e instanceof AppError ? e : new AppError('UPDATE_FAILED', String(e))
    }
  }

  private assetUrl(a: GhAsset): { url: string; accept: string } {
    // Con token (repo privado) se usa la API ("Get a release asset" con Accept octet-stream: 200 o 302).
    return this.d.token() ? { url: a.url, accept: 'application/octet-stream' } : { url: a.browser_download_url, accept: 'application/octet-stream' }
  }

  private async fetchText(a: GhAsset): Promise<string> {
    const { url, accept } = this.assetUrl(a)
    const r = await this.get(url, accept, 30_000)
    if (!r.ok) throw new AppError('UPDATE_FAILED', `sha256: ${r.status}`)
    const t = await r.text()
    if (t.length > 4096) throw new AppError('UPDATE_FAILED', 'sha256 demasiado grande')
    return t
  }

  private async fetchFile(a: GhAsset, out: string): Promise<void> {
    if (a.size > MAX_ZIP) throw new AppError('UPDATE_FAILED', 'ZIP demasiado grande')
    const { url, accept } = this.assetUrl(a)
    const r = await this.get(url, accept, 30 * 60_000)
    if (!r.ok || !r.body) throw new AppError('UPDATE_FAILED', `descarga: ${r.status}`)
    const total = Number(r.headers.get('content-length')) || a.size || 0
    const { createWriteStream } = await import('node:fs')
    const ws = createWriteStream(out)
    let n = 0
    let last = 0
    try {
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        n += chunk.length
        if (n > MAX_ZIP) throw new AppError('UPDATE_FAILED', 'ZIP demasiado grande')
        if (!ws.write(chunk)) await new Promise((res) => ws.once('drain', res))
        if (total && Date.now() - last > 200) {
          last = Date.now()
          this.set({ progress: Math.min(0.99, n / total) })
        }
      }
    } finally {
      await new Promise<void>((res) => ws.end(res))
    }
  }

  /** Extrae el ZIP en staging/<versión> de forma segura. Devuelve la carpeta que sustituye a la app. */
  stage(zipPath: string, version: string): string {
    const entries = readZip(readFileSync(zipPath), UPDATE_ZIP_LIMITS, { allowSymlinks: true, includeDirs: true })
    const dir = join(this.d.dataDir, 'staging', version.replace(/[^0-9A-Za-z.+-]/g, '_'))
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    try {
      extractSafe(entries, dir)
    } catch (e) {
      rmSync(dir, { recursive: true, force: true })
      throw e
    }
    // macOS: el ZIP trae "OBS Companion.app/"; Windows: los archivos de la carpeta de instalación.
    const top = readdirSync(dir)
    const root = top.length === 1 && top[0]!.endsWith('.app') ? join(dir, top[0]!) : dir
    if (this.d.platform === 'darwin' && !root.endsWith('.app')) throw new ZipError('el ZIP no contiene la app de macOS')
    return root
  }

  // ---------------------------------------------------------------- aplicar

  /** Instala ahora si no hay trabajos en curso; si los hay, espera a que acaben. */
  applyWhenFree(): void {
    if (!this.staged) return
    const busy = this.d.busy()
    if (!busy) return void this.apply()
    this.set({ phase: 'waiting', busy, message: `La actualización se instalará cuando termine: ${busy}.` })
    if (this.waitTimer) return
    this.waitTimer = setInterval(() => {
      const b = this.d.busy()
      if (b) return this.set({ busy: b })
      clearInterval(this.waitTimer!)
      this.waitTimer = null
      this.apply()
    }, 5000)
    this.waitTimer.unref?.()
  }

  /** Lanza el auxiliar y cierra la app. Lanza UPDATE_BUSY si hay un trabajo en curso. */
  apply(): void {
    const busy = this.d.busy()
    if (busy) {
      this.set({ phase: 'waiting', busy, message: `No se puede actualizar ahora: ${busy}.` })
      throw new AppError('UPDATE_BUSY', busy)
    }
    const st = this.staged
    const root = this.d.install.appRoot
    if (!st || !root || !this.canApply()) throw new AppError('UPDATE_FAILED', 'nada preparado o sin permiso de escritura')
    const helperDir = join(this.d.dataDir, 'helper')
    mkdirSync(helperDir, { recursive: true })
    const win = this.d.platform === 'win32'
    const script = join(helperDir, win ? 'apply.ps1' : 'apply.sh')
    copyFileSync(join(this.d.install.helperDir, win ? 'apply.ps1' : 'apply.sh'), script)
    const backups = join(this.d.dataDir, 'backups')
    mkdirSync(backups, { recursive: true })
    const backup = join(backups, `${this.d.current}-${Date.now()}`)
    const health = join(this.d.dataDir, 'health', `${st.version}.ok`)
    rmSync(health, { force: true })
    const result = join(this.d.dataDir, 'result.json')
    const timeout = String(this.d.healthTimeoutSec ?? 90)
    const pid = String(this.d.pid ?? process.pid)
    const common = [pid, root, st.root, backup, health, timeout, result, st.version, this.d.current]
    const [cmd, args] = win
      ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...common, ...this.d.install.launch]]
      : ['/bin/bash', [script, ...common, ...this.d.install.launch]]
    this.d.log.info('Aplicando actualización', { version: st.version, root, backup })
    this.set({ phase: 'applying', busy: null, message: `Instalando la versión ${st.version}: la app se cerrará y volverá a abrirse.` })
    if (this.d.spawnHelper) this.d.spawnHelper(cmd, args)
    else {
      const child = spawn(cmd, args, { detached: true, stdio: 'ignore', cwd: helperDir, windowsHide: true })
      child.unref()
      this.d.quit()
    }
  }

  // ---------------------------------------------------------------- clon de git

  async gitPull(): Promise<string> {
    const dir = this.d.install.gitDir
    if (!dir) throw new AppError('UPDATE_FAILED', 'no es un clon de git')
    const busy = this.d.busy()
    if (busy) throw new AppError('UPDATE_BUSY', busy)
    const git = (args: string[]) =>
      new Promise<string>((res, rej) => execFile('git', args, { cwd: dir, timeout: 120_000, windowsHide: true }, (e, out, err) => (e ? rej(new AppError('UPDATE_FAILED', `${e.message} ${err}`)) : res(String(out)))))
    const dirty = (await git(['status', '--porcelain', '--untracked-files=no'])).trim()
    if (dirty) {
      const msg = 'Hay cambios locales en el código: no actualizo para no pisarlos. Guárdalos (commit o stash) y vuelve a probar.'
      this.set({ message: msg })
      return msg
    }
    const before = (await git(['rev-parse', 'HEAD'])).trim()
    await git(['pull', '--ff-only'])
    const after = (await git(['rev-parse', 'HEAD'])).trim()
    if (before === after) {
      const msg = 'El código ya estaba al día.'
      this.set({ message: msg })
      return msg
    }
    const changed = (await git(['diff', '--name-only', before, after])).split('\n')
    const deps = changed.some((f) => f === 'package.json' || f === 'package-lock.json')
    const msg = `Código actualizado (${before.slice(0, 7)} → ${after.slice(0, 7)}).${deps ? ' Han cambiado las dependencias: ejecuta "npm install".' : ''} Reinicia la app para usarlo.`
    this.set({ message: msg })
    return msg
  }
}

/** Escribe las entradas dentro de `dir`. Un enlace sólo se crea si es relativo y apunta dentro. */
export function extractSafe(entries: ReturnType<typeof readZip>, dir: string): void {
  const base = resolve(dir)
  const inside = (p: string) => p === base || p.startsWith(base + sep)
  for (const e of entries) {
    const out = resolve(base, e.name)
    if (!inside(out) || out === base) throw new ZipError(`ruta peligrosa: ${e.name}`)
    // Ningún directorio intermedio puede ser un enlace (evita escribir fuera a través de él).
    let p = dirname(out)
    while (p !== base && inside(p)) {
      if (existsSync(p) && lstatSync(p).isSymbolicLink()) throw new ZipError(`ruta a través de un enlace: ${e.name}`)
      p = dirname(p)
    }
    if (e.dir) {
      if (existsSync(out) && lstatSync(out).isSymbolicLink()) throw new ZipError(`ruta a través de un enlace: ${e.name}`)
      mkdirSync(out, { recursive: true })
      continue
    }
    mkdirSync(dirname(out), { recursive: true })
    if (e.link !== undefined) {
      const t = e.link
      if (!t || t.startsWith('/') || /^[a-zA-Z]:/.test(t) || t.includes('\\') || t.includes('\0') || !inside(resolve(dirname(out), t))) throw new ZipError(`enlace peligroso: ${e.name} → ${t}`)
      symlinkSync(t, out)
    } else {
      writeFileSync(out, e.data, { mode: e.mode ?? 0o644 })
    }
  }
}

export function sha256File(f: string): Promise<string> {
  return new Promise((res, rej) => {
    const h = createHash('sha256')
    createReadStream(f)
      .on('data', (c) => h.update(c))
      .on('error', rej)
      .on('end', () => res(h.digest('hex')))
  })
}

/** Qué hay que reemplazar y cómo relanzar, a partir del ejecutable en marcha. */
export function installInfo(o: { platform: NodeJS.Platform; exePath: string; isPackaged: boolean; appPath: string; resourcesDir: string }): InstallInfo {
  const helperDir = join(o.resourcesDir, 'updater')
  const gitDir = !o.isPackaged && existsSync(join(o.appPath, '.git')) ? o.appPath : null
  if (!o.isPackaged) return { appRoot: null, launch: [], helperDir, gitDir }
  if (o.platform === 'darwin') {
    const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(o.exePath)
    return m ? { appRoot: m[1]!, launch: ['/usr/bin/open', '-n', m[1]!], helperDir, gitDir } : { appRoot: null, launch: [], helperDir, gitDir }
  }
  if (o.platform === 'win32') {
    const root = dirname(o.exePath)
    return { appRoot: root, launch: [o.exePath], helperDir, gitDir }
  }
  return { appRoot: null, launch: [], helperDir, gitDir }
}
