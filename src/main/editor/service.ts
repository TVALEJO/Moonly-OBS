/**
 * Servicio del editor (proceso principal): proyectos en disco, proxy de vista previa,
 * importación de audio, render en segundo plano y plantillas del usuario.
 * Todos los procesos externos se lanzan con spawn/execFile y lista de argumentos (sin shell).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, delimiter, dirname, extname, join, resolve } from 'node:path'
import { AppError } from '../../shared/errors'
import { createProject, ProjectError, validateProject, validateTemplate, type EditorProject, type LayoutTemplate, type ProjectSummary } from '../../shared/editor/model'
import { applyTemplate, builtInTemplates, templateFromProject } from '../../shared/editor/templates'
import { isInside, moveIntoClips } from '../features/clips'
import { batchTargets, presetById, type BatchState, type ExportPresetId } from '../../shared/editor/presets'
import { suggestFromFaces, type FaceSuggestion } from '../../shared/editor/reframe'
import type { LibraryState } from '../../shared/library'
import { LibraryService, type LibraryDeps } from '../library/library'
import type { LibraryInsert } from '../../shared/editor/templates'
import type { ScopedLogger } from '../logger'
import { buildRenderPlan, cutArgs, FONT_FILE, parseProgress, parseStatsTime, proxyArgs, scanArgs, SCAN_RATE, SCENES_FILE, thumbArgs, transcribeAudioArgs, windowAudioArgs, type VideoEncoder } from './renderPlan'
import { addKeywordScores, DEFAULT_KEYWORDS, DEFAULT_MOMENT_OPTIONS, findMoments, LoudnessMeter, parseSceneTimes, WINDOW_MS, type Moment } from '../../shared/editor/moments'
import { constants as osConstants, setPriority } from 'node:os'
import { CAPTION_FONTS, CAPTION_FONT_IDS, type CaptionFontId } from '../../shared/editor/captions'
import { timelineDuration } from '../../shared/editor/model'
import { unverifiedItems, withoutItems, type RightsItem } from '../../shared/editor/rights'
import type { SourceOverview } from '../../shared/editor/overview'
import { DEFAULT_AUTOEDIT_RULES, RulesError, validateAutoEditRules, type AutoEditRules, type Loudness } from '../../shared/editor/autoedit'
import { WHISPER_MODELS, WhisperManager, type TranscribeResult, type WhisperModel, type WhisperState } from './whisper'

export interface RenderJob {
  projectId: string
  status: 'running' | 'done' | 'error' | 'canceled'
  progress: number
  output: string | null
  /** Todas las copias (exportación por lotes a varias plataformas); output es la primera. */
  outputs: string[]
  error: string | null
  warnings: string[]
  startedAt: number
}

export interface EditorState {
  ffmpeg: { ok: boolean; version: string | null; encoder: VideoEncoder | null; code: 'FFMPEG_MISSING' | 'FFMPEG_OLD' | null }
  projects: ProjectSummary[]
  proxies: Record<string, 'working' | 'ready' | 'error'>
  jobs: Record<string, RenderJob>
  templates: LayoutTemplate[]
  font: boolean
  exportDir: string
  /** Fuentes de los subtítulos disponibles (resources/fonts). */
  captionFonts: boolean
  whisper: WhisperState
  library: LibraryState
  moments: MomentsState
  batch: BatchState
}

export interface MomentsState {
  vod: { id: string; name: string; durationMs: number } | null
  status: 'idle' | 'running' | 'done' | 'error' | 'canceled'
  phase: 'scan' | 'thumbs' | 'keywords' | null
  progress: number
  moments: Moment[]
  warnings: string[]
  error: string | null
  /** Momento que se está recortando. */
  cutting: string | null
}

export interface MomentsOptions {
  count: number
  keywords: boolean
  lowPriority: boolean
}

export interface TranscribeOptions {
  model: WhisperModel
  /** '' = detectar. */
  language: string
  lowPriority: boolean
}

export interface EditorDeps {
  rootDir: string
  clipsDir: () => string
  log: ScopedLogger
  platform?: NodeJS.Platform
  /** Sólo para pruebas: ruta fija de ffmpeg/ffprobe. */
  ffmpegPath?: string
  ffprobePath?: string
  fontFile?: string | null
  /** Carpeta resources de la app (fuentes OFL y transcribe.py). */
  resourcesDir?: string
  /** Sólo pruebas: Python con faster-whisper y carpeta de modelos ya preparados. */
  whisperPython?: string
  whisperModels?: string
  /** Sólo tests: descarga desde 127.0.0.1 y APIs falsas de la biblioteca. */
  libraryFetch?: LibraryDeps['fetchOverrides']
  libraryApiBase?: LibraryDeps['apiBase']
}

export const EDITED_FOLDER = 'Editados'
const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.m4v', '.webm', '.flv'])
const AUDIO_EXT = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.opus'])
const MAX_AUDIO_BYTES = 300 * 1024 * 1024
const MIN_FFMPEG_MAJOR = 7

/** Rutas donde suele estar ffmpeg si la app no hereda el PATH del terminal (macOS). */
export function ffmpegCandidates(platform: NodeJS.Platform, pathEnv: string | undefined, home: string | undefined): string[] {
  const exe = platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  const dirs = (pathEnv ?? '').split(delimiter).filter(Boolean)
  if (platform === 'darwin') dirs.push('/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin')
  if (platform === 'win32') {
    if (process.env.LOCALAPPDATA) dirs.push(join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'))
    dirs.push('C:\\ffmpeg\\bin', join(process.env.ProgramFiles ?? 'C:\\Program Files', 'ffmpeg', 'bin'))
    if (home) dirs.push(join(home, 'scoop', 'shims'))
  }
  if (platform === 'linux') dirs.push('/usr/bin', '/usr/local/bin')
  return [...new Set(dirs)].map((d) => join(d, exe))
}

export function defaultFontFile(platform: NodeJS.Platform): string | null {
  const c =
    platform === 'darwin'
      ? ['/System/Library/Fonts/Supplemental/Arial Black.ttf', '/Library/Fonts/Arial Black.ttf']
      : platform === 'win32'
        ? [join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', 'ariblk.ttf')]
        : ['/usr/share/fonts/truetype/msttcorefonts/Arial_Black.ttf']
  return c.find((f) => existsSync(f)) ?? null
}

export function parseFfmpegVersion(out: string): { version: string; major: number } | null {
  const m = /ffmpeg version n?(\d+)\.(\d+)(?:\.(\d+))?/i.exec(out)
  if (m) return { version: `${m[1]}.${m[2]}${m[3] ? `.${m[3]}` : ''}`, major: Number(m[1]) }
  // Compilaciones "git master" (N-12345-g…): se consideran recientes.
  if (/ffmpeg version N-\d+/i.test(out)) return { version: 'git', major: 99 }
  return null
}

export function pickEncoder(encodersOutput: string, platform: NodeJS.Platform): VideoEncoder | null {
  const has = (n: string) => new RegExp(`^\\s*V\\S*\\s+${n}\\s`, 'm').test(encodersOutput)
  if (has('libx264')) return 'libx264'
  if (platform === 'darwin' && has('h264_videotoolbox')) return 'h264_videotoolbox'
  if (platform === 'win32' && has('h264_mf')) return 'h264_mf'
  return null
}

function run(file: string, args: string[], timeoutMs = 60_000): Promise<string> {
  return new Promise((res, rej) =>
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => (err ? rej(Object.assign(err, { stderr })) : res(String(stdout))))
  )
}

const fpsOf = (s: string | undefined): number => {
  const [n, d] = String(s ?? '0/1').split('/').map(Number)
  return n && d ? n / d : 0
}

export type { SourceOverview } from '../../shared/editor/overview'

export function parseProbe(json: string): { width: number; height: number; fps: number; durationMs: number; hasAudio: boolean; hasVideo: boolean } {
  const j = JSON.parse(json) as { streams?: any[]; format?: { duration?: string } }
  const v = j.streams?.find((s) => s.codec_type === 'video')
  const a = j.streams?.find((s) => s.codec_type === 'audio')
  const dur = Number(j.format?.duration ?? v?.duration ?? a?.duration ?? 0)
  return {
    width: Number(v?.width ?? 0),
    height: Number(v?.height ?? 0),
    fps: fpsOf(v?.avg_frame_rate) || fpsOf(v?.r_frame_rate) || 30,
    durationMs: Math.round(dur * 1000),
    hasAudio: !!a,
    hasVideo: !!v
  }
}

export class EditorService extends EventEmitter {
  private readonly platform: NodeJS.Platform
  private ffmpeg: string | null = null
  private ffprobe: string | null = null
  private ffmpegInfo: EditorState['ffmpeg'] = { ok: false, version: null, encoder: null, code: 'FFMPEG_MISSING' }
  private fontFile: string | null
  private summaries = new Map<string, ProjectSummary>()
  private proxies: EditorState['proxies'] = {}
  private jobs: EditorState['jobs'] = {}
  private procs = new Map<string, ChildProcess>()
  /** Promesas de los renders en curso (fuera del estado: no se pueden enviar por IPC). */
  private running = new Map<string, Promise<void>>()
  private templates: LayoutTemplate[] = []
  private batch: BatchState = { status: 'idle', presets: [], items: [] }
  private locating: Promise<EditorState['ffmpeg']> | null = null
  readonly whisper: WhisperManager
  readonly library: LibraryService
  private readonly fontsDir: string | null
  private asrCanceled = false
  private moments: MomentsState = { vod: null, status: 'idle', phase: null, progress: 0, moments: [], warnings: [], error: null, cutting: null }
  /** Ruta de la grabación elegida en el diálogo del proceso principal (nunca llega de la interfaz). */
  private vodPath: string | null = null
  private momentsCanceled = false

  constructor(private readonly d: EditorDeps) {
    super()
    this.platform = d.platform ?? process.platform
    this.fontFile = d.fontFile === undefined ? defaultFontFile(this.platform) : d.fontFile
    mkdirSync(this.projectsDir, { recursive: true })
    const res = d.resourcesDir ?? resolve(__dirname, '../../resources')
    const fonts = join(res, 'fonts')
    this.fontsDir = CAPTION_FONT_IDS.every((f) => existsSync(join(fonts, CAPTION_FONTS[f].file))) ? fonts : null
    this.whisper = new WhisperManager({
      rootDir: join(d.rootDir, 'whisper'),
      scriptPath: join(res, 'editor', 'transcribe.py'),
      log: d.log,
      platform: this.platform,
      pythonPath: d.whisperPython,
      modelsDir: d.whisperModels
    })
    this.whisper.on('change', () => this.changed())
    this.library = new LibraryService({
      rootDir: join(d.rootDir, 'library'),
      log: d.log,
      tools: () => (this.ffmpeg && this.ffprobe ? { ffmpeg: this.ffmpeg, ffprobe: this.ffprobe } : null),
      fetchOverrides: d.libraryFetch,
      apiBase: d.libraryApiBase
    })
    this.library.on('change', () => this.changed())
  }

  get projectsDir(): string {
    return join(this.d.rootDir, 'projects')
  }
  get exportDir(): string {
    return join(this.d.clipsDir(), EDITED_FOLDER)
  }
  private dir(id: string): string {
    if (!/^[a-f0-9]{16}$/.test(id)) throw new AppError('EDITOR_NOT_FOUND', `id ${id}`)
    return join(this.projectsDir, id)
  }
  assetsDir(id: string): string {
    return join(this.dir(id), 'assets')
  }

  state(): EditorState {
    return {
      ffmpeg: this.ffmpegInfo,
      projects: [...this.summaries.values()].sort((a, b) => b.updatedAt - a.updatedAt),
      proxies: { ...this.proxies },
      jobs: Object.fromEntries(Object.entries(this.jobs).map(([k, j]) => [k, { ...j, warnings: [...j.warnings] }])),
      templates: this.templates,
      font: !!this.fontFile,
      exportDir: this.exportDir,
      captionFonts: !!this.fontsDir,
      whisper: this.whisper.state(),
      library: this.library.state(),
      batch: {
        ...this.batch,
        presets: [...this.batch.presets],
        items: this.batch.items.map((i) => ({ ...i, outputs: [...i.outputs], warnings: [...i.warnings], progress: i.status === 'running' ? (this.jobs[i.projectId]?.progress ?? 0) : i.progress }))
      },
      moments: { ...this.moments, vod: this.moments.vod ? { ...this.moments.vod } : null, moments: this.moments.moments.map((m) => ({ ...m, reasons: [...m.reasons], keywords: [...m.keywords] })), warnings: [...this.moments.warnings] }
    }
  }
  private changed(): void {
    this.emit('change')
  }

  async start(): Promise<void> {
    this.loadSummaries()
    this.loadTemplates()
    void this.whisper.ensureDetected().catch(() => undefined)
    try {
      this.library.start()
    } catch (e) {
      this.d.log.error('No se pudo abrir la biblioteca', { e: String(e) })
    }
    await this.ensureLocated()
    // Sonidos y stickers sintéticos la primera vez (biblioteca vacía).
    if (this.ffmpegInfo.ok) void this.library.seedStarter().catch(() => undefined)
  }

  /** La interfaz puede pedir abrir un clip antes de que termine el arranque: espera a la búsqueda. */
  private ensureLocated(): Promise<EditorState['ffmpeg']> {
    this.locating ??= this.locateFfmpeg()
    return this.locating
  }

  stop(): void {
    for (const p of this.procs.values()) p.kill('SIGKILL')
    this.procs.clear()
    this.whisper.stop()
    this.library.stop()
  }

  // ------------------------------------------------------------------ ffmpeg

  async locateFfmpeg(): Promise<EditorState['ffmpeg']> {
    const candidates = this.d.ffmpegPath ? [this.d.ffmpegPath] : ffmpegCandidates(this.platform, process.env.PATH, process.env.HOME ?? process.env.USERPROFILE)
    this.ffmpeg = null
    this.ffmpegInfo = { ok: false, version: null, encoder: null, code: 'FFMPEG_MISSING' }
    for (const c of candidates) {
      if (!existsSync(c)) continue
      try {
        const v = parseFfmpegVersion(await run(c, ['-hide_banner', '-version'], 15_000))
        if (!v) continue
        const probe = this.d.ffprobePath ?? join(dirname(c), this.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
        if (!existsSync(probe)) continue
        if (v.major < MIN_FFMPEG_MAJOR) {
          this.ffmpegInfo = { ok: false, version: v.version, encoder: null, code: 'FFMPEG_OLD' }
          continue
        }
        const encoder = pickEncoder(await run(c, ['-hide_banner', '-encoders'], 15_000), this.platform)
        this.ffmpeg = c
        this.ffprobe = probe
        this.ffmpegInfo = { ok: !!encoder, version: v.version, encoder, code: encoder ? null : 'FFMPEG_MISSING' }
        this.d.log.info('ffmpeg encontrado', { path: c, version: v.version, encoder })
        if (encoder) break
      } catch (e) {
        this.d.log.warn('ffmpeg no responde', { path: c, e: String(e) })
      }
    }
    this.changed()
    return this.ffmpegInfo
  }

  private requireFfmpeg(): { ffmpeg: string; ffprobe: string; encoder: VideoEncoder } {
    if (!this.ffmpeg || !this.ffprobe || !this.ffmpegInfo.encoder) throw new AppError(this.ffmpegInfo.code ?? 'FFMPEG_MISSING')
    return { ffmpeg: this.ffmpeg, ffprobe: this.ffprobe, encoder: this.ffmpegInfo.encoder }
  }

  async probe(file: string): Promise<ReturnType<typeof parseProbe>> {
    await this.ensureLocated()
    const { ffprobe } = this.requireFfmpeg()
    try {
      return parseProbe(await run(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file], 30_000))
    } catch (e) {
      this.d.log.warn('ffprobe falló', { file, e: String(e), stderr: String((e as any).stderr ?? '').slice(-500) })
      throw new AppError('EDITOR_MEDIA', 'ffprobe')
    }
  }

  // ------------------------------------------------------------------ proyectos

  private loadSummaries(): void {
    this.summaries.clear()
    for (const id of readdirSync(this.projectsDir)) {
      try {
        const p = this.readProject(id)
        this.summaries.set(id, summary(p))
        if (existsSync(join(this.dir(id), 'proxy.mp4'))) this.proxies[id] = 'ready'
      } catch {
        /* carpeta ajena o proyecto dañado: se ignora */
      }
    }
  }

  private readProject(id: string): EditorProject {
    const f = join(this.dir(id), 'project.json')
    if (!existsSync(f)) throw new AppError('EDITOR_NOT_FOUND', id)
    try {
      return validateProject(JSON.parse(readFileSync(f, 'utf8')))
    } catch (e) {
      throw new AppError('EDITOR_INVALID', String(e))
    }
  }

  private writeProject(p: EditorProject): void {
    const dir = this.dir(p.id)
    mkdirSync(dir, { recursive: true })
    const tmp = join(dir, 'project.json.tmp')
    writeFileSync(tmp, JSON.stringify(p, null, 1), { mode: 0o600 })
    renameSync(tmp, join(dir, 'project.json'))
    this.summaries.set(p.id, summary(p))
  }

  /** Comprueba que el clip está en "Clips OBS" y devuelve su ruta real. */
  private checkClip(file: string): string {
    const clips = resolve(this.d.clipsDir())
    let real: string
    try {
      real = realpathSync(resolve(file))
    } catch {
      throw new AppError('EDITOR_NOT_FOUND', file)
    }
    const realClips = existsSync(clips) ? realpathSync(clips) : clips
    if (!isInside(realClips, real) || !VIDEO_EXT.has(extname(real).toLowerCase()) || !statSync(real).isFile()) throw new AppError('INVALID_INPUT', 'clip fuera de Clips OBS')
    return real
  }

  static idFor(clip: string): string {
    return createHash('sha256').update(clip).digest('hex').slice(0, 16)
  }

  /** Abre (o crea) el proyecto de un clip. */
  async open(clipFile: string): Promise<EditorProject> {
    const clip = this.checkClip(clipFile)
    const id = EditorService.idFor(clip)
    if (existsSync(join(this.dir(id), 'project.json'))) {
      const p = this.readProject(id)
      void this.ensureProxy(p)
      return p
    }
    const info = await this.probe(clip)
    if (!info.hasVideo || info.durationMs < 200 || info.width < 16) throw new AppError('EDITOR_MEDIA', 'sin vídeo')
    const fresh = createProject(id, basename(clip, extname(clip)), { clip, width: info.width, height: info.height, durationMs: info.durationMs, fps: info.fps, hasAudio: info.hasAudio })
    // Empieza con "Desenfoque" para que la vista previa no salga vacía.
    const p = applyTemplate(fresh, builtInTemplates(fresh)[0]!)
    this.writeProject(p)
    this.changed()
    void this.ensureProxy(p)
    return p
  }

  load(id: string): EditorProject {
    const p = this.readProject(id)
    // Si la app se cerró mientras se preparaba la vista previa (queda proxy.tmp.mp4), se rehace.
    void this.ensureProxy(p)
    return p
  }

  /** Guarda lo que manda la interfaz. La fuente siempre se toma de disco, nunca de la interfaz. */
  save(raw: unknown): number {
    let p: EditorProject
    try {
      p = validateProject(raw)
    } catch (e) {
      throw new AppError('EDITOR_INVALID', e instanceof ProjectError ? e.message : String(e))
    }
    const stored = this.readProject(p.id)
    p.source = stored.source
    p.createdAt = stored.createdAt
    for (const a of [...p.tracks.sfx, ...p.tracks.music, ...p.tracks.stickers]) {
      if (!existsSync(join(this.assetsDir(p.id), a.asset))) throw new AppError('EDITOR_INVALID', `recurso ${a.asset}`)
    }
    p.updatedAt = Date.now()
    this.writeProject(p)
    this.changed()
    return p.updatedAt
  }

  // ------------------------------------------------------------------ proxy

  async ensureProxy(p: EditorProject): Promise<void> {
    const out = join(this.dir(p.id), 'proxy.mp4')
    if (existsSync(out) || this.proxies[p.id] === 'working') return
    if (p.source.height <= 600) {
      this.proxies[p.id] = 'ready' // ya es ligero: se usa el original
      this.changed()
      return
    }
    let tools
    try {
      tools = this.requireFfmpeg()
    } catch {
      return
    }
    this.proxies[p.id] = 'working'
    this.changed()
    const tmp = join(this.dir(p.id), 'proxy.tmp.mp4')
    const args = proxyArgs(p.source.clip, tmp, p.source.hasAudio, tools.encoder)
    try {
      await this.spawnFfmpeg(`proxy:${p.id}`, args, this.dir(p.id), p.source.durationMs, () => {})
      renameSync(tmp, out)
      this.proxies[p.id] = 'ready'
    } catch (e) {
      rmSync(tmp, { force: true })
      this.proxies[p.id] = 'error'
      this.d.log.warn('No se pudo crear el proxy', { id: p.id, e: String(e) })
    }
    this.changed()
  }

  /** Archivo que sirve el protocolo oc-media://. Siempre confinado a userData/editor o Clips OBS. */
  mediaFile(kind: string, id: string, name?: string): string | null {
    try {
      if (kind === 'lib') return this.library.mediaFile(id, name)
      if (kind === 'font') return id === 'default' ? this.fontFile : this.fontsDir && CAPTION_FONT_IDS.includes(id as CaptionFontId) ? join(this.fontsDir, CAPTION_FONTS[id as CaptionFontId].file) : null
      const dir = this.dir(id)
      if (kind === 'proxy') {
        const proxy = join(dir, 'proxy.mp4')
        if (existsSync(proxy)) return proxy
        const p = this.readProject(id)
        return p.source.height <= 600 ? this.checkClip(p.source.clip) : null
      }
      if (kind === 'moment' && name && this.moments.vod?.id === id && /^m\d{1,3}\.jpg$/.test(name)) {
        const f = join(this.momentsDir(id), name)
        return existsSync(f) ? f : null
      }
      if (kind === 'asset' && name) {
        const f = join(this.assetsDir(id), name)
        return isInside(this.assetsDir(id), f) && existsSync(f) ? f : null
      }
    } catch {
      return null
    }
    return null
  }

  // ------------------------------------------------------------------ audio

  async importAudio(id: string, file: string): Promise<{ asset: string; durationMs: number }> {
    this.readProject(id)
    const ext = extname(file).toLowerCase()
    if (!AUDIO_EXT.has(ext) || !existsSync(file) || statSync(file).size > MAX_AUDIO_BYTES) throw new AppError('EDITOR_MEDIA', file)
    const info = await this.probe(file)
    if (!info.hasAudio || info.durationMs < 50) throw new AppError('EDITOR_MEDIA', 'sin audio')
    const dir = this.assetsDir(id)
    mkdirSync(dir, { recursive: true })
    const stem = basename(file, extname(file)).replace(/[^A-Za-z0-9 _().-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'audio'
    let name = `${stem}${ext}`
    for (let n = 2; existsSync(join(dir, name)); n++) name = `${stem} (${n})${ext}`
    copyFileSync(file, join(dir, name))
    return { asset: name, durationMs: info.durationMs }
  }

  /** Copia un recurso de la biblioteca a la carpeta del proyecto (fase 6). */
  addLibraryAsset(id: string, libraryId: string): LibraryInsert {
    this.readProject(id)
    const { asset, meta } = this.library.copyTo(libraryId, this.assetsDir(id))
    return {
      asset,
      kind: meta.kind,
      durationMs: meta.durationMs,
      width: meta.width,
      height: meta.height,
      lib: { id: meta.id, name: meta.name, licenseStatus: meta.licenseStatus, ...(meta.attribution ? { attribution: meta.attribution } : {}) }
    }
  }

  // ------------------------------------------------------------------ subtítulos

  /**
   * Transcribe el audio de la línea de tiempo del proyecto (tal como está guardado en disco).
   * Devuelve las palabras con tiempos de la línea de tiempo; la interfaz crea los bloques.
   */
  async transcribe(id: string, o: TranscribeOptions): Promise<TranscribeResult> {
    if (!WHISPER_MODELS.includes(o.model) || !/^([a-z]{2,3})?$/.test(o.language)) throw new AppError('INVALID_INPUT', 'opciones de transcripción')
    await this.ensureLocated()
    await this.whisper.ensureDetected()
    const p = this.readProject(id)
    if (!p.source.hasAudio) throw new AppError('EDITOR_NO_AUDIO')
    const source = this.checkClip(p.source.clip)
    // Si hay un juego a pantalla completa (Windows) se fuerza la baja prioridad.
    const busy = !o.lowPriority && (await this.whisper.fullscreenBusy())
    this.whisper.beginJob(id, o.lowPriority || busy)
    this.asrCanceled = false
    if (busy) this.whisper.addWarning('Hay un juego a pantalla completa: se transcribe con baja prioridad.')
    const work = join(this.d.rootDir, 'jobs', `${id}-asr-${Date.now()}`)
    mkdirSync(work, { recursive: true })
    try {
      const total = timelineDuration(p)
      await this.spawnFfmpeg(`asr:${id}`, transcribeAudioArgs(p, source, 'audio.wav'), work, total, () => undefined)
      const r = await this.whisper.transcribe(join(work, 'audio.wav'), { model: o.model, language: o.language, durationSec: total / 1000, lowPriority: o.lowPriority || busy })
      this.whisper.setDone()
      void this.whisper.detect().catch(() => undefined)
      return r
    } catch (e) {
      const canceled = this.asrCanceled || (e instanceof AppError && e.code === 'WHISPER_CANCELED')
      this.whisper.failJob(e, canceled)
      if (canceled) throw new AppError('WHISPER_CANCELED')
      this.d.log.error('Transcripción falló', { id, e: String(e), detail: (e as AppError).detail })
      throw e instanceof AppError && e.code.startsWith('WHISPER') ? e : new AppError('WHISPER_FAILED', String(e))
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }

  /** Trabajo en curso que impide actualizar la app (null si está libre). */
  busyReason(): string | null {
    if (Object.values(this.jobs).some((j) => j.status === 'running')) return 'una exportación en curso'
    if (this.batch.status === 'running') return 'una exportación por lotes en curso'
    if (this.whisper.state().job?.status === 'running') return 'una transcripción en curso'
    if (this.moments.status === 'running') return 'un análisis de momentos en curso'
    if (this.library.state().importing) return 'una importación a la biblioteca en curso'
    if (this.procs.size) return 'un proceso de ffmpeg en curso'
    return null
  }

  // ---------------------------------------------------------------- auto-editar

  /** Archivo de reglas de "Auto-editar" (se crea con las de serie la primera vez). */
  autoEditRulesFile(): string {
    const f = join(this.d.rootDir, 'autoedit-rules.json')
    if (!existsSync(f)) writeFileSync(f, JSON.stringify(DEFAULT_AUTOEDIT_RULES, null, 2) + '\n')
    return f
  }

  /** Lee y valida las reglas; si el JSON tiene un error, usa las de serie y explica cuál. */
  autoEditRules(): { rules: AutoEditRules; warning: string | null } {
    const f = this.autoEditRulesFile()
    try {
      return { rules: validateAutoEditRules(JSON.parse(readFileSync(f, 'utf8'))), warning: null }
    } catch (e) {
      const why = e instanceof RulesError ? e.message : e instanceof SyntaxError ? `JSON no válido (${e.message})` : 'no se pudo leer'
      this.d.log.warn('Reglas de auto-edición no válidas', { e: String(e) })
      return { rules: DEFAULT_AUTOEDIT_RULES, warning: `Las reglas de autoedit-rules.json tienen un error: ${why}. Uso las de serie.` }
    }
  }

  /** Vuelve a dejar las reglas de serie. */
  resetAutoEditRules(): void {
    writeFileSync(join(this.d.rootDir, 'autoedit-rules.json'), JSON.stringify(DEFAULT_AUTOEDIT_RULES, null, 2) + '\n')
  }

  /** Volumen (dBFS por ventana de 250 ms) del audio ya montado en la línea de tiempo. */
  async timelineLoudness(id: string): Promise<Loudness> {
    await this.ensureLocated()
    const p = this.readProject(id)
    const windowMs = 250
    const total = timelineDuration(p)
    if (!p.source.hasAudio) return { windowMs, db: [] }
    const source = this.checkClip(p.source.clip)
    const work = join(this.d.rootDir, 'jobs', `${id}-loud-${Date.now()}`)
    mkdirSync(work, { recursive: true })
    try {
      await this.spawnFfmpeg(`loud:${id}`, transcribeAudioArgs(p, source, 'audio.wav'), work, total, () => undefined)
      const pcm = wavData(readFileSync(join(work, 'audio.wav')))
      const meter = new LoudnessMeter((16000 * windowMs) / 1000)
      meter.push(pcm)
      meter.flush()
      return { windowMs, db: meter.db.map((v) => Math.round(v * 10) / 10) }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }

  /**
   * Miniaturas (una tira JPG) y volumen del vídeo original para la línea de tiempo. Se calculan una vez
   * desde el proxy de la vista previa y se guardan en la carpeta del proyecto. Tiempos en ms del ORIGINAL,
   * así la interfaz las coloca según el recorte y la velocidad de cada segmento.
   */
  async sourceOverview(id: string): Promise<SourceOverview> {
    await this.ensureLocated()
    const p = this.readProject(id)
    const dir = this.dir(id)
    const proxy = join(dir, 'proxy.mp4')
    if (!existsSync(proxy) || !this.ffmpeg) throw new AppError('EDITOR_RENDER_FAILED', 'sin proxy', 'La vista previa todavía no está lista.')
    const cache = join(dir, 'overview.json')
    const strip = join(dir, 'overview.jpg')
    if (existsSync(cache) && existsSync(strip)) {
      const c = JSON.parse(readFileSync(cache, 'utf8')) as Omit<SourceOverview, 'image'>
      return { ...c, image: `data:image/jpeg;base64,${readFileSync(strip).toString('base64')}` }
    }
    const dur = Math.max(1, p.source.durationMs)
    const stepMs = Math.max(500, Math.ceil(dur / 120 / 100) * 100)
    const frames = Math.max(1, Math.ceil(dur / stepMs))
    const frameH = 54
    const frameW = Math.max(16, Math.round((frameH * (p.source.width || 16)) / (p.source.height || 9) / 2) * 2)
    // fps=1/paso toma un fotograma cada paso; tile los junta en una sola imagen (ffmpeg -h filter=tile).
    await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-i', proxy, '-an', '-vf', `fps=${1000 / stepMs},scale=${frameW}:${frameH},tile=${frames}x1`, '-frames:v', '1', '-q:v', '6', strip], 120_000)
    let wave: Loudness = { windowMs: 100, db: [] }
    if (p.source.hasAudio) {
      const wav = join(dir, 'overview.wav')
      try {
        await run(this.ffmpeg, ['-hide_banner', '-nostdin', '-y', '-i', proxy, '-vn', '-ac', '1', '-ar', '8000', '-c:a', 'pcm_s16le', wav], 120_000)
        const meter = new LoudnessMeter(800)
        meter.push(wavData(readFileSync(wav)))
        meter.flush()
        wave = { windowMs: 100, db: meter.db.map((v) => Math.round(v)) }
      } finally {
        rmSync(wav, { force: true })
      }
    }
    const meta = { stepMs, frames, frameW, frameH, wave }
    writeFileSync(cache, JSON.stringify(meta))
    return { ...meta, image: `data:image/jpeg;base64,${readFileSync(strip).toString('base64')}` }
  }

  cancelTranscribe(): void {
    this.asrCanceled = true
    for (const [k, p] of this.procs) if (k.startsWith('asr:')) p.kill('SIGKILL')
    this.whisper.cancel()
  }

  // ------------------------------------------------------------------ momentos

  private momentsDir(vodId: string): string {
    if (!/^[a-f0-9]{16}$/.test(vodId)) throw new AppError('EDITOR_NOT_FOUND', vodId)
    return join(this.d.rootDir, 'moments', vodId)
  }
  private setMoments(p: Partial<MomentsState>): void {
    this.moments = { ...this.moments, ...p }
    this.changed()
  }

  /**
   * Analiza una grabación larga (elegida por el usuario en el diálogo) y propone momentos.
   * Corre en segundo plano; el estado va en `moments`. Devuelve al terminar (para pruebas).
   */
  async analyzeVod(file: string, o: MomentsOptions): Promise<void> {
    if (this.moments.status === 'running') throw new AppError('EDITOR_BUSY', 'momentos')
    await this.ensureLocated()
    const tools = this.requireFfmpeg()
    const ext = extname(file).toLowerCase()
    if (!VIDEO_EXT.has(ext) || !existsSync(file)) throw new AppError('EDITOR_MEDIA', file)
    const real = realpathSync(file)
    const info = await this.probe(real)
    if (!info.hasVideo || info.durationMs < 10_000) throw new AppError('EDITOR_MEDIA', 'grabación demasiado corta o sin vídeo')
    const vodId = createHash('sha256').update(real).digest('hex').slice(0, 16)
    const dir = this.momentsDir(vodId)
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    this.vodPath = real
    this.momentsCanceled = false
    const warnings: string[] = ['Velocidad del chat: no disponible (Kick no ofrece el historial del chat en su API pública).']
    if (!info.hasAudio) warnings.push('La grabación no tiene audio: sólo se usan los cambios de escena.')
    // Si hay un juego a pantalla completa, el análisis va con baja prioridad.
    const low = o.lowPriority || (await this.whisper.fullscreenBusy())
    if (low && !o.lowPriority) warnings.push('Hay un juego a pantalla completa: el análisis va con baja prioridad.')
    this.setMoments({ vod: { id: vodId, name: basename(real), durationMs: info.durationMs }, status: 'running', phase: 'scan', progress: 0, moments: [], warnings, error: null, cutting: null })
    try {
      // 1) Una pasada: volumen + escenas.
      const meter = new LoudnessMeter((SCAN_RATE * WINDOW_MS) / 1000)
      await new Promise<void>((res, rej) => {
        const child = spawn(tools.ffmpeg, scanArgs(real, info.hasAudio), { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
        this.procs.set('moments', child)
        if (low && child.pid) {
          try {
            setPriority(child.pid, osConstants.priority.PRIORITY_LOW)
          } catch {
            /* sin permiso: sigue normal */
          }
        }
        let errTail = ''
        child.stdout.on('data', (b: Buffer) => meter.push(b))
        child.stderr.setEncoding('utf8').on('data', (c: string) => {
          errTail = (errTail + c).slice(-3000)
          const t = parseStatsTime(c)
          if (t !== null) {
            this.moments.progress = Math.min(0.9, (0.9 * t) / info.durationMs)
            this.changed()
          }
        })
        child.on('error', rej)
        child.on('close', (code) => {
          this.procs.delete('moments')
          if (code === 0) res()
          else rej(new AppError('EDITOR_RENDER_FAILED', `scan ${code}: ${errTail.slice(-800)}`))
        })
      })
      meter.flush()
      const scenes = existsSync(join(dir, SCENES_FILE)) ? parseSceneTimes(readFileSync(join(dir, SCENES_FILE), 'utf8')) : []
      let moments = findMoments(meter.db, scenes, info.durationMs, { ...DEFAULT_MOMENT_OPTIONS, count: Math.max(1, Math.min(30, Math.round(o.count))) })
      // 2) Miniaturas del pico.
      this.setMoments({ phase: 'thumbs', progress: 0.9, moments })
      for (const m of moments) {
        if (this.momentsCanceled) break
        await run(tools.ffmpeg, thumbArgs(real, m.peakMs, join(dir, `${m.id}.jpg`)), 30_000).catch(() => undefined)
      }
      // 3) Palabras clave (opcional): transcribe sólo los tramos candidatos.
      if (o.keywords && moments.length && !this.momentsCanceled) {
        await this.whisper.ensureDetected()
        if (this.whisper.state().status !== 'ready') warnings.push('Palabras clave: instala primero los subtítulos automáticos (panel Subtítulos del editor).')
        else if (this.whisper.state().job?.status === 'running') warnings.push('Palabras clave: hay una transcripción en curso; se omiten.')
        else {
          this.setMoments({ phase: 'keywords', warnings: [...warnings] })
          const texts: Record<string, string> = {}
          for (const [i, m] of moments.entries()) {
            if (this.momentsCanceled) break
            const wav = join(dir, `${m.id}.wav`)
            // Sólo ±8 s alrededor del pico: más rápido, y Whisper pierde frases tras mucho rato sin voz.
            const ks = Math.max(m.startMs, m.peakMs - 8000)
            const ke = Math.min(m.endMs, m.peakMs + 8000)
            try {
              await run(tools.ffmpeg, windowAudioArgs(real, ks, ke - ks, wav), 60_000)
              const r = await this.whisper.transcribe(wav, { model: 'small', language: '', durationSec: (ke - ks) / 1000, lowPriority: low })
              texts[m.id] = r.words.map((w) => w.w).join(' ')
            } catch (e) {
              this.d.log.warn('momentos: transcripción', { e: String(e) })
            } finally {
              rmSync(wav, { force: true })
            }
            this.setMoments({ progress: 0.9 + (0.1 * (i + 1)) / moments.length })
          }
          moments = addKeywordScores(moments, texts, DEFAULT_KEYWORDS)
        }
      }
      if (this.momentsCanceled) throw new AppError('WHISPER_CANCELED')
      this.setMoments({ status: 'done', phase: null, progress: 1, moments, warnings })
    } catch (e) {
      const canceled = this.momentsCanceled
      if (!canceled) this.d.log.error('Momentos: análisis falló', { e: String(e), detail: (e as AppError).detail })
      this.setMoments({ status: canceled ? 'canceled' : 'error', phase: null, error: canceled ? null : 'No se pudo analizar la grabación. Revisa los registros.' })
    }
  }

  /** Valida y arranca el análisis; resuelve en cuanto está en marcha (el resto sigue en segundo plano). */
  async startMoments(file: string, o: MomentsOptions): Promise<void> {
    const done = this.analyzeVod(file, o)
    let onChange: (() => void) | null = null
    try {
      await Promise.race([
        done,
        new Promise<void>((r) => {
          onChange = () => this.moments.status === 'running' && r()
          this.on('change', onChange)
        })
      ])
    } finally {
      if (onChange) this.off('change', onChange)
    }
  }

  cancelMoments(): void {
    if (this.moments.status !== 'running') return
    this.momentsCanceled = true
    this.procs.get('moments')?.kill('SIGKILL')
    this.whisper.cancel()
  }

  /** Recorta un momento a "Clips OBS/Momentos" y devuelve la ruta del clip (para abrirlo en el editor). */
  async cutMoment(momentId: string, startMs?: number, endMs?: number): Promise<string> {
    const m = this.moments.moments.find((x) => x.id === momentId)
    const vod = this.vodPath
    if (!m || !vod || !this.moments.vod) throw new AppError('EDITOR_NOT_FOUND', momentId)
    if (this.moments.cutting) throw new AppError('EDITOR_BUSY', 'recortando')
    const tools = this.requireFfmpeg()
    const s = Math.max(0, Math.round(startMs ?? m.startMs))
    const e = Math.min(this.moments.vod.durationMs, Math.round(endMs ?? m.endMs))
    if (e - s < 1000 || e - s > 10 * 60_000) throw new AppError('INVALID_INPUT', 'duración del momento')
    const outDir = join(this.d.clipsDir(), 'Momentos')
    mkdirSync(outDir, { recursive: true })
    const stem = basename(vod, extname(vod)).replace(/[^A-Za-z0-9 _().-]+/g, '_').slice(0, 60) || 'Grabación'
    const hms = new Date(m.peakMs).toISOString().slice(11, 19).replace(/:/g, '-')
    let out = join(outDir, `${stem} ${hms}.mp4`)
    for (let n = 2; existsSync(out); n++) out = join(outDir, `${stem} ${hms} (${n}).mp4`)
    if (!isInside(this.d.clipsDir(), out)) throw new AppError('EDITOR_MEDIA', out)
    this.setMoments({ cutting: momentId })
    try {
      await this.spawnFfmpeg(`cut:${momentId}`, cutArgs(vod, s, e - s, tools.encoder, out), outDir, e - s, () => undefined)
      return out
    } catch (err) {
      rmSync(out, { force: true })
      this.d.log.error('Momentos: recorte falló', { e: String(err) })
      throw new AppError('EDITOR_RENDER_FAILED', String(err))
    } finally {
      this.setMoments({ cutting: null })
    }
  }

  // ------------------------------------------------------------------ render

  /**
   * Exporta el proyecto. `dests`: carpetas de destino (por defecto "Clips OBS/Editados"); con varias,
   * la primera recibe el archivo y el resto una copia. Todas deben estar dentro de exportDir.
   */
  /** Capas de la biblioteca con derechos sin verificar (según el estado actual en la biblioteca). */
  rightsSummary(id: string): RightsItem[] {
    return unverifiedItems(this.readProject(id), (lid) => this.library.get(lid)?.licenseStatus)
  }

  /** Exporta una versión sin las capas con derechos sin verificar. El proyecto no cambia. */
  renderWithoutUnverified(id: string): Promise<RenderJob> {
    return this.render(id, undefined, { withoutUnverified: true })
  }

  async render(id: string, dests?: string[], o: { withoutUnverified?: boolean } = {}): Promise<RenderJob> {
    const targets = dests?.length ? dests : [this.exportDir]
    if (!targets.every((d) => d === this.exportDir || isInside(this.exportDir, d))) throw new AppError('INVALID_INPUT', 'destino fuera de Editados')
    if (this.jobs[id]?.status === 'running') throw new AppError('EDITOR_BUSY')
    await this.ensureLocated()
    const tools = this.requireFfmpeg()
    const saved = this.readProject(id)
    const p = o.withoutUnverified ? withoutItems(saved, this.rightsSummary(id)) : saved
    const source = this.checkClip(p.source.clip)
    const work = join(this.d.rootDir, 'jobs', `${id}-${Date.now()}`)
    mkdirSync(work, { recursive: true })
    const plan = buildRenderPlan(p, { sourcePath: source, assetPath: (a) => join(this.assetsDir(id), a), hasFont: !!this.fontFile, fontsDir: this.fontsDir, encoder: tools.encoder, outPath: 'out.mp4' })
    for (const f of plan.files) writeFileSync(join(work, f.name), f.content, 'utf8')
    if (this.fontFile && p.tracks.elements.length) copyFileSync(this.fontFile, join(work, FONT_FILE))
    const job: RenderJob = { projectId: id, status: 'running', progress: 0, output: null, outputs: [], error: null, warnings: plan.warnings, startedAt: Date.now() }
    this.jobs[id] = job
    this.changed()
    const done = this.spawnFfmpeg(`render:${id}`, plan.args, work, plan.durationMs, (f) => {
      job.progress = f
      this.changed()
    })
      .then(() => {
        const safe = p.name.replace(/[^A-Za-z0-9 _().-]+/g, '_').slice(0, 80) || 'Clip'
        const named = join(work, `${safe} (vertical${o.withoutUnverified ? ', sin elementos sin verificar' : ''}).mp4`)
        renameSync(join(work, 'out.mp4'), named)
        // Copias primero (mientras el archivo sigue en la carpeta de trabajo), luego se mueve el original.
        const copies = targets.slice(1).map((d, k) => {
          const tmp = join(work, `c${k}`)
          mkdirSync(tmp, { recursive: true })
          copyFileSync(named, join(tmp, basename(named)))
          return moveIntoClips(join(tmp, basename(named)), d)
        })
        job.output = moveIntoClips(named, targets[0]!)
        job.outputs = [job.output, ...copies]
        job.status = 'done'
        job.progress = 1
        this.d.log.info('Exportado', { id, output: job.output })
      })
      .catch((e) => {
        if (job.status !== 'canceled') {
          job.status = 'error'
          job.error = e instanceof AppError ? e.code : 'EDITOR_RENDER_FAILED'
          this.d.log.error('Render falló', { id, e: String(e), detail: (e as AppError).detail })
        }
      })
      .finally(() => {
        rmSync(work, { recursive: true, force: true })
        this.changed()
      })
    this.running.set(id, done)
    void done.finally(() => this.running.delete(id))
    return { ...job }
  }

  // ------------------------------------------------------------------ exportación por lotes

  /** Exporta varios proyectos, uno detrás de otro, a las carpetas de las plataformas elegidas. */
  startBatch(ids: string[], presets: ExportPresetId[]): void {
    if (this.batch.status === 'running') throw new AppError('EDITOR_BUSY')
    const list = [...new Set(ids)].filter((id) => this.summaries.has(id))
    const ps = [...new Set(presets)].filter((p) => !!presetById(p))
    if (!list.length || !ps.length) throw new AppError('INVALID_INPUT', 'lote vacío')
    this.batch = {
      status: 'running',
      presets: ps,
      items: list.map((id) => ({ projectId: id, name: this.summaries.get(id)!.name, status: 'pending', progress: 0, outputs: [], warnings: [], error: null }))
    }
    this.changed()
    this.batchDone = this.runBatch()
  }
  private batchDone: Promise<void> = Promise.resolve()
  waitBatch(): Promise<void> {
    return this.batchDone
  }

  private async runBatch(): Promise<void> {
    for (const it of this.batch.items) {
      if (this.batch.status !== 'running') break
      it.status = 'running'
      this.changed()
      try {
        const p = this.readProject(it.projectId)
        const dur = timelineDuration(p)
        const t = batchTargets(dur, this.batch.presets)
        it.warnings.push(...t.warnings)
        const dests = t.ok.map((pr) => join(this.exportDir, pr.folder))
        if (!dests.length) throw new AppError('EDITOR_TOO_LONG')
        await this.render(it.projectId, dests)
        const job = await this.waitRender(it.projectId)
        it.warnings.push(...job.warnings)
        it.outputs = [...job.outputs]
        it.status = job.status === 'done' ? 'done' : job.status === 'canceled' ? 'canceled' : 'error'
        it.error = job.error
        it.progress = 1
      } catch (e) {
        it.status = 'error'
        it.error = e instanceof AppError ? e.code : 'EDITOR_RENDER_FAILED'
        this.d.log.error('Lote: falló un proyecto', { id: it.projectId, e: String(e) })
      }
      this.changed()
    }
    for (const it of this.batch.items) if (it.status === 'pending') it.status = 'canceled'
    if (this.batch.status === 'running') this.batch.status = 'done'
    this.changed()
  }

  cancelBatch(): void {
    if (this.batch.status !== 'running') return
    this.batch.status = 'canceled'
    const cur = this.batch.items.find((i) => i.status === 'running')
    if (cur) this.cancel(cur.projectId)
    this.changed()
  }

  // ------------------------------------------------------------------ cámara (OpenCV)

  /** Busca caras en el clip original y propone zona de cámara o reencuadre vertical. */
  async detectCamera(id: string): Promise<FaceSuggestion> {
    await this.whisper.ensureDetected()
    const p = this.readProject(id)
    const source = this.checkClip(p.source.clip)
    const r = await this.whisper.detectFaces(source, 24)
    return suggestFromFaces(r.frames, r.width || p.source.width, r.height || p.source.height)
  }

  /** Para pruebas y para la interfaz: espera a que termine el render en curso. */
  async waitRender(id: string): Promise<RenderJob> {
    await this.running.get(id)
    return this.jobs[id]!
  }

  cancel(id: string): void {
    const job = this.jobs[id]
    if (job?.status !== 'running') return
    job.status = 'canceled'
    this.procs.get(`render:${id}`)?.kill('SIGKILL')
    this.changed()
  }

  private spawnFfmpeg(key: string, args: string[], cwd: string, durationMs: number, onProgress: (f: number) => void): Promise<void> {
    const { ffmpeg } = this.requireFfmpeg()
    return new Promise((res, rej) => {
      const child = spawn(ffmpeg, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      this.procs.set(key, child)
      let errTail = ''
      child.stdout.setEncoding('utf8').on('data', (c: string) => {
        const ms = parseProgress(c)
        if (ms !== null && durationMs > 0) onProgress(Math.min(0.99, ms / durationMs))
      })
      child.stderr.setEncoding('utf8').on('data', (c: string) => {
        errTail = (errTail + c).slice(-4000)
      })
      child.on('error', (e) => {
        this.procs.delete(key)
        rej(new AppError('EDITOR_RENDER_FAILED', String(e)))
      })
      child.on('close', (code) => {
        this.procs.delete(key)
        if (code === 0) res()
        else rej(new AppError('EDITOR_RENDER_FAILED', `ffmpeg ${code}: ${errTail}`))
      })
    })
  }

  // ------------------------------------------------------------------ plantillas

  private get templatesFile(): string {
    return join(this.d.rootDir, 'templates.json')
  }
  private loadTemplates(): void {
    try {
      const raw = JSON.parse(readFileSync(this.templatesFile, 'utf8'))
      this.templates = Array.isArray(raw) ? raw.slice(0, 50).flatMap((t) => {
        try {
          return [validateTemplate(t)]
        } catch {
          return []
        }
      }) : []
    } catch {
      this.templates = []
    }
  }
  private writeTemplates(): void {
    mkdirSync(this.d.rootDir, { recursive: true })
    writeFileSync(this.templatesFile, JSON.stringify(this.templates, null, 1), { mode: 0o600 })
    this.changed()
  }
  saveTemplate(projectId: string, name: string): LayoutTemplate {
    const t = validateTemplate(templateFromProject(this.readProject(projectId), name))
    this.templates = [...this.templates.filter((x) => x.name !== t.name), t].slice(-50)
    this.writeTemplates()
    return t
  }
  deleteTemplate(id: string): void {
    this.templates = this.templates.filter((t) => t.id !== id)
    this.writeTemplates()
  }
}

function summary(p: EditorProject): ProjectSummary {
  return { id: p.id, name: p.name, clip: p.source.clip, updatedAt: p.updatedAt, durationMs: p.tracks.video.reduce((a, s) => a + s.durationMs, 0) }
}

/** Datos PCM del bloque "data" de un WAV (ffmpeg puede añadir un bloque LIST antes). */
export function wavData(b: Buffer): Buffer {
  if (b.length < 12 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new AppError('EDITOR_MEDIA', 'wav')
  let o = 12
  while (o + 8 <= b.length) {
    const id = b.toString('ascii', o, o + 4)
    const size = b.readUInt32LE(o + 4)
    if (id === 'data') return b.subarray(o + 8, Math.min(b.length, o + 8 + size))
    o += 8 + size + (size & 1)
  }
  throw new AppError('EDITOR_MEDIA', 'wav sin datos')
}
