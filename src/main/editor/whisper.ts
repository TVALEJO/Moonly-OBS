/**
 * Transcripción local con faster-whisper (Python), en un entorno virtual propio de la app
 * (userData/editor/whisper/venv). Nada usa shell: spawn/execFile con lista de argumentos.
 *
 * - GPU: sólo si hay una NVIDIA (nvidia-smi) y ctranslate2 ve CUDA. Si faltan cuBLAS/cuDNN o
 *   falla, el script cae a CPU int8 y avisa (evento CUDA_FALLBACK).
 * - "Baja prioridad": os.setPriority(pid, PRIORITY_LOW) (IDLE_PRIORITY_CLASS en Windows, nice 19).
 * - Juego a pantalla completa (Windows): SHQueryUserNotificationState devuelve QUNS_BUSY (2) o
 *   QUNS_RUNNING_D3D_FULL_SCREEN (3). Se consulta con PowerShell (sin dependencias nativas).
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readdirSync } from 'node:fs'
import { constants as osConstants, setPriority } from 'node:os'
import { dirname, join } from 'node:path'
import { AppError } from '../../shared/errors'
import type { ScopedLogger } from '../logger'

export const FASTER_WHISPER_VERSION = '1.2.1'
/** OpenCV 4.x: la 5.x ya no incluye el clasificador Haar de caras (comprobado con la 5.1.0.95). */
export const OPENCV_VERSION = '4.14.0.94'
export const WHISPER_MODELS = ['tiny', 'base', 'small', 'medium'] as const
export type WhisperModel = (typeof WHISPER_MODELS)[number]
/** Tamaño aproximado de descarga (Hugging Face, Systran/faster-whisper-*). */
export const MODEL_MB: Record<WhisperModel, number> = { tiny: 78, base: 148, small: 486, medium: 1530 }

export interface TranscribeJob {
  projectId: string
  status: 'running' | 'done' | 'error' | 'canceled'
  /** 0..1 */
  progress: number
  phase: 'audio' | 'model' | 'transcribing' | null
  device: 'cpu' | 'cuda' | null
  lowPriority: boolean
  warnings: string[]
  error: string | null
}

export interface WhisperState {
  status: 'checking' | 'no-python' | 'not-installed' | 'installing' | 'ready' | 'error'
  python: string | null
  fasterWhisper: string | null
  gpu: string | null
  cuda: boolean
  models: WhisperModel[]
  message: string | null
  job: TranscribeJob | null
  /** Versión de OpenCV en el mismo entorno (detección de cámara), o null si no está. */
  opencv: string | null
  opencvInstalling: boolean
}

export interface WhisperDeps {
  rootDir: string
  scriptPath: string
  log: ScopedLogger
  platform?: NodeJS.Platform
  /** Sólo pruebas/desarrollo: Python ya preparado con faster-whisper (no se crea venv). */
  pythonPath?: string
  /** Sólo pruebas: carpeta de modelos ya descargados. */
  modelsDir?: string
}

export interface TranscribeResult {
  language: string | null
  device: 'cpu' | 'cuda'
  words: { w: string; s: number; e: number }[]
  warnings: string[]
}

function run(file: string, args: string[], timeoutMs = 30_000): Promise<string> {
  return new Promise((res, rej) =>
    execFile(file, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) =>
      err ? rej(Object.assign(err, { stderr: String(stderr) })) : res(String(stdout) + String(stderr))
    )
  )
}

/** Candidatos a Python ≥ 3.9 del sistema. En Windows primero el lanzador oficial `py -3`. */
export function pythonCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): { file: string; args: string[] }[] {
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA ? [312, 311, 310, 313, 39].map((v) => ({ file: join(env.LOCALAPPDATA!, 'Programs', 'Python', `Python${v}`, 'python.exe'), args: [] })) : []
    return [{ file: 'py', args: ['-3'] }, ...local, { file: 'python', args: [] }, { file: 'python3', args: [] }]
  }
  const mac = platform === 'darwin' ? ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/Library/Frameworks/Python.framework/Versions/Current/bin/python3'] : []
  return [...mac.map((file) => ({ file, args: [] })), { file: 'python3', args: [] }, { file: '/usr/bin/python3', args: [] }]
}

export function parsePythonVersion(out: string): string | null {
  const m = /^(\d+)\.(\d+)(?:\.\d+)?/m.exec(out.trim())
  if (!m) return null
  const [maj, min] = [Number(m[1]), Number(m[2])]
  return maj === 3 && min >= 9 ? `${maj}.${min}` : null
}

/** Una línea JSON por evento del script. Ignora lo que no lo sea (avisos de librerías). */
export function parseEvent(line: string): Record<string, any> | null {
  const t = line.trim()
  if (!t.startsWith('{')) return null
  try {
    const o = JSON.parse(t)
    return o && typeof o === 'object' && typeof o.type === 'string' ? o : null
  } catch {
    return null
  }
}

/** Script de PowerShell que imprime el estado de SHQueryUserNotificationState (shell32). */
export const FULLSCREEN_PS = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -Namespace OC -Name Shell -MemberDefinition \'[DllImport("shell32.dll")] public static extern int SHQueryUserNotificationState(out int state);\'',
  '$s = 0',
  '[void][OC.Shell]::SHQueryUserNotificationState([ref]$s)',
  'Write-Output $s'
].join('; ')

/** QUNS_BUSY (2) o QUNS_RUNNING_D3D_FULL_SCREEN (3): hay una aplicación a pantalla completa. */
export function isFullscreenState(out: string): boolean {
  const n = Number(out.trim().split(/\s+/).pop())
  return n === 2 || n === 3
}

export class WhisperManager extends EventEmitter {
  private readonly platform: NodeJS.Platform
  private st: WhisperState = { status: 'checking', python: null, fasterWhisper: null, gpu: null, cuda: false, models: [], message: null, job: null, opencv: null, opencvInstalling: false }
  private systemPython: { file: string; args: string[] } | null = null
  private proc: ChildProcess | null = null
  private detecting: Promise<void> | null = null

  constructor(private readonly d: WhisperDeps) {
    super()
    this.platform = d.platform ?? process.platform
  }

  get venvDir(): string {
    return join(this.d.rootDir, 'venv')
  }
  get modelsDir(): string {
    return this.d.modelsDir ?? join(this.d.rootDir, 'models')
  }
  private get venvPython(): string {
    return this.d.pythonPath ?? (this.platform === 'win32' ? join(this.venvDir, 'Scripts', 'python.exe') : join(this.venvDir, 'bin', 'python3'))
  }

  state(): WhisperState {
    return { ...this.st, models: [...this.st.models], job: this.st.job ? { ...this.st.job, warnings: [...this.st.job.warnings] } : null }
  }
  private set(p: Partial<WhisperState>): void {
    this.st = { ...this.st, ...p }
    this.emit('change')
  }
  private setJob(p: Partial<TranscribeJob>): void {
    if (this.st.job) this.set({ job: { ...this.st.job, ...p } })
  }

  ensureDetected(): Promise<void> {
    this.detecting ??= this.detect().finally(() => (this.detecting = null))
    return this.detecting
  }

  async detect(): Promise<void> {
    if (this.st.status === 'installing') return
    this.set({ status: 'checking', message: null })
    const gpu = await this.nvidiaGpu()
    const models = this.downloadedModels()
    // OpenCV se comprueba aparte: se puede tener la detección de cámara sin los subtítulos.
    const opencv = existsSync(this.venvPython) ? await this.checkOpencv() : null
    if (existsSync(this.venvPython)) {
      try {
        const ev = (await run(this.venvPython, ['-I', this.d.scriptPath, '--check'], 60_000)).split(/\r?\n/).map(parseEvent).find((e) => e?.type === 'check')
        if (ev) {
          this.set({ status: 'ready', python: String(ev.python), fasterWhisper: String(ev.faster_whisper), gpu, cuda: Number(ev.cuda_devices) > 0, models, opencv })
          return
        }
      } catch (e) {
        this.d.log.warn('whisper check', { err: String((e as Error).message) })
      }
    }
    this.systemPython = await this.findPython()
    this.set({ status: this.systemPython ? 'not-installed' : 'no-python', python: null, fasterWhisper: null, gpu, cuda: false, models, opencv })
  }

  private downloadedModels(): WhisperModel[] {
    try {
      const names = readdirSync(this.modelsDir)
      return WHISPER_MODELS.filter((m) => names.includes(`models--Systran--faster-whisper-${m}`))
    } catch {
      return []
    }
  }

  private async findPython(): Promise<{ file: string; args: string[] } | null> {
    for (const c of pythonCandidates(this.platform, process.env)) {
      if (c.file.includes('/') || c.file.includes('\\')) {
        if (!existsSync(c.file)) continue
      }
      try {
        const out = await run(c.file, [...c.args, '-c', "import sys; print('%d.%d.%d' % sys.version_info[:3])"], 15_000)
        if (parsePythonVersion(out)) return c
      } catch {
        /* siguiente */
      }
    }
    return null
  }

  private async nvidiaGpu(): Promise<string | null> {
    if (this.platform === 'darwin') return null
    try {
      const out = await run('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], 10_000)
      return out.split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? null
    } catch {
      return null
    }
  }

  /** ¿Hay un juego (u otra app) a pantalla completa? Sólo se sabe en Windows. */
  async fullscreenBusy(): Promise<boolean> {
    if (this.platform !== 'win32') return false
    try {
      return isFullscreenState(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', FULLSCREEN_PS], 15_000))
    } catch {
      return false
    }
  }

  get detectScript(): string {
    return join(dirname(this.d.scriptPath), 'detect.py')
  }

  private async checkOpencv(): Promise<string | null> {
    const out = await run(this.venvPython, ['-I', this.detectScript, '--check'], 60_000).catch(() => '')
    const cv = out.split(/\r?\n/).map(parseEvent).find((e) => e?.type === 'check')
    return cv?.cascade ? String(cv.opencv) : null
  }

  /** Instala OpenCV (versión fijada) en el entorno de la app; si aún no existe, sólo crea el venv (sin faster-whisper). */
  async installOpencv(): Promise<void> {
    if (this.st.opencvInstalling || this.st.status === 'installing') throw new AppError('EDITOR_BUSY', 'instalando opencv')
    this.set({ opencvInstalling: true, message: `Instalando OpenCV ${OPENCV_VERSION}…` })
    try {
      if (!this.d.pythonPath) {
        if (!existsSync(this.venvPython)) {
          this.systemPython ??= await this.findPython()
          const py = this.systemPython
          if (!py) {
            this.set({ status: 'no-python' })
            throw new AppError('WHISPER_NO_PYTHON', 'sin python')
          }
          mkdirSync(this.d.rootDir, { recursive: true })
          await this.stream(py.file, [...py.args, '-m', 'venv', this.venvDir])
        }
        await this.stream(this.venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', `opencv-python-headless==${OPENCV_VERSION}`])
      }
      // Se comprueba antes de quitar "instalando" para que la interfaz no muestre otra vez el botón.
      await this.detect()
    } catch (e) {
      if (e instanceof AppError && e.code === 'WHISPER_NO_PYTHON') throw e
      this.d.log.error('opencv install', { err: String((e as Error).message) })
      throw new AppError('VISION_INSTALL_FAILED', String((e as Error).message))
    } finally {
      this.set({ opencvInstalling: false, message: null })
    }
    if (!this.st.opencv) throw new AppError('VISION_INSTALL_FAILED', 'check tras instalar')
  }

  /** Caras en `samples` fotogramas repartidos por el vídeo (detect.py). */
  async detectFaces(video: string, samples = 24): Promise<{ width: number; height: number; frames: { t: number; faces: [number, number, number, number][] }[] }> {
    if (!this.st.opencv) throw new AppError('VISION_NOT_READY', 'opencv')
    const out = await run(this.venvPython, ['-I', this.detectScript, '--video', video, '--samples', String(samples)], 180_000).catch((e) => {
      this.d.log.error('detect', { err: String((e as Error).message), stderr: String((e as any).stderr ?? '').slice(-1000) })
      throw new AppError('VISION_FAILED', String((e as Error).message))
    })
    const ev = out.split(/\r?\n/).map(parseEvent).find((e) => e?.type === 'faces' || e?.type === 'error')
    if (!ev || ev.type !== 'faces' || !Array.isArray(ev.frames)) throw new AppError('VISION_FAILED', String(ev?.code ?? 'sin respuesta'))
    const ok = (f: unknown): f is [number, number, number, number] => Array.isArray(f) && f.length === 4 && f.every((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1)
    return {
      width: Number(ev.width) || 0,
      height: Number(ev.height) || 0,
      frames: ev.frames.map((fr: any) => ({ t: Number(fr.t) || 0, faces: Array.isArray(fr.faces) ? fr.faces.filter(ok) : [] }))
    }
  }

  /** Crea el venv e instala faster-whisper (versión fijada). Tarda unos minutos. */
  async install(): Promise<void> {
    if (this.st.status === 'installing') throw new AppError('EDITOR_BUSY', 'instalando')
    if (this.d.pythonPath) return this.detect()
    this.systemPython ??= await this.findPython()
    const py = this.systemPython
    if (!py) {
      this.set({ status: 'no-python' })
      throw new AppError('WHISPER_NO_PYTHON', 'sin python')
    }
    mkdirSync(this.d.rootDir, { recursive: true })
    this.set({ status: 'installing', message: 'Creando el entorno de Python…' })
    try {
      await this.stream(py.file, [...py.args, '-m', 'venv', this.venvDir])
      this.set({ message: `Instalando faster-whisper ${FASTER_WHISPER_VERSION}…` })
      await this.stream(this.venvPython, ['-m', 'pip', 'install', '--disable-pip-version-check', '--no-input', `faster-whisper==${FASTER_WHISPER_VERSION}`], (line) => {
        const m = /^(Collecting|Downloading|Installing|Successfully)\s+(.{0,80})/.exec(line.trim())
        if (m) this.set({ message: `${m[1]} ${m[2]}` })
      })
    } catch (e) {
      this.d.log.error('whisper install', { err: String((e as Error).message) })
      this.set({ status: 'error', message: null })
      throw new AppError('WHISPER_INSTALL_FAILED', String((e as Error).message))
    }
    this.set({ status: 'checking', message: null })
    await this.detect()
    if (this.st.status !== 'ready') throw new AppError('WHISPER_INSTALL_FAILED', 'check tras instalar')
  }

  private stream(file: string, args: string[], onLine?: (l: string) => void): Promise<void> {
    return new Promise((res, rej) => {
      const p = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PIP_NO_INPUT: '1' } })
      let tail = ''
      const feed = (b: Buffer) => {
        const s = b.toString()
        tail = (tail + s).slice(-4000)
        s.split(/\r?\n/).forEach((l) => l && onLine?.(l))
      }
      p.stdout.on('data', feed)
      p.stderr.on('data', feed)
      p.on('error', rej)
      p.on('close', (code) => (code === 0 ? res() : rej(new Error(`${file} salió con ${code}: ${tail.slice(-800)}`))))
    })
  }

  beginJob(projectId: string, lowPriority: boolean): void {
    if (this.st.job?.status === 'running') throw new AppError('EDITOR_BUSY', 'transcribiendo')
    this.set({ job: { projectId, status: 'running', progress: 0, phase: 'audio', device: null, lowPriority, warnings: [], error: null } })
  }
  failJob(err: unknown, canceled = false): void {
    this.setJob({ status: canceled ? 'canceled' : 'error', error: canceled ? null : err instanceof AppError ? err.message : 'No se pudo transcribir.', phase: null })
  }
  setDone(): void {
    this.setJob({ status: 'done', progress: 1, phase: null })
  }
  addWarning(w: string): void {
    if (this.st.job) this.setJob({ warnings: [...this.st.job.warnings, w] })
  }

  /** Lanza el script sobre un WAV 16 kHz mono. Devuelve las palabras en segundos. */
  transcribe(audio: string, o: { model: WhisperModel; language: string; durationSec: number; lowPriority: boolean }): Promise<TranscribeResult> {
    if (this.st.status !== 'ready') return Promise.reject(new AppError('WHISPER_NOT_READY', this.st.status))
    mkdirSync(this.modelsDir, { recursive: true })
    const args = ['-I', this.d.scriptPath, '--audio', audio, '--models-dir', this.modelsDir, '--model', o.model, '--device', this.st.gpu ? 'auto' : 'cpu', '--duration', o.durationSec.toFixed(2)]
    if (o.language) args.push('--language', o.language)
    const warnings: string[] = []
    if (!this.st.gpu) warnings.push('Sin GPU NVIDIA: se transcribe con la CPU (int8). Puede tardar más que la duración del clip.')
    warnings.forEach((w) => this.addWarning(w))
    if (!this.st.models.includes(o.model)) this.addWarning(`Descargando el modelo "${o.model}" (unos ${MODEL_MB[o.model]} MB) la primera vez.`)
    this.setJob({ phase: 'model', progress: 0.05 })
    return new Promise((res, rej) => {
      const p = spawn(this.venvPython, args, {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, HF_HUB_DISABLE_TELEMETRY: '1', HF_HUB_DISABLE_PROGRESS_BARS: '1', PYTHONIOENCODING: 'utf-8' }
      })
      this.proc = p
      if (o.lowPriority && p.pid) {
        try {
          setPriority(p.pid, osConstants.priority.PRIORITY_LOW)
        } catch (e) {
          this.d.log.warn('setPriority', { err: String((e as Error).message) })
        }
      }
      let buf = ''
      let result: TranscribeResult | null = null
      let failure: string | null = null
      let errTail = ''
      p.stdout.on('data', (b: Buffer) => {
        buf += b.toString('utf8')
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) {
          const ev = parseEvent(buf.slice(0, i))
          buf = buf.slice(i + 1)
          if (!ev) continue
          if (ev.type === 'info') this.setJob({ device: ev.device === 'cuda' ? 'cuda' : 'cpu' })
          else if (ev.type === 'warning' && ev.code === 'CUDA_FALLBACK') {
            const w = 'La GPU NVIDIA no se pudo usar (faltan cuBLAS/cuDNN o no son compatibles): se sigue con la CPU.'
            warnings.push(w)
            this.addWarning(w)
            this.d.log.warn('cuda fallback', { detail: String(ev.detail).slice(0, 500) })
          } else if (ev.type === 'progress') {
            const total = Number(ev.total) || o.durationSec || 1
            this.setJob({ phase: 'transcribing', progress: Math.min(0.99, 0.1 + 0.89 * (Number(ev.seconds) / total)) })
          } else if (ev.type === 'result') {
            result = {
              language: typeof ev.language === 'string' ? ev.language : null,
              device: ev.device === 'cuda' ? 'cuda' : 'cpu',
              words: Array.isArray(ev.words) ? ev.words.filter((w: any) => typeof w?.w === 'string' && Number.isFinite(w.s) && Number.isFinite(w.e)) : [],
              warnings
            }
          } else if (ev.type === 'error') failure = String(ev.code)
        }
      })
      p.stderr.on('data', (b: Buffer) => (errTail = (errTail + b.toString()).slice(-3000)))
      p.on('error', (e) => rej(new AppError('WHISPER_FAILED', e.message)))
      p.on('close', (code, signal) => {
        this.proc = null
        if (result) return res(result)
        if (signal) return rej(new AppError('WHISPER_CANCELED', String(signal)))
        this.d.log.error('whisper', { code, failure, stderr: errTail.slice(-1500) })
        rej(new AppError('WHISPER_FAILED', failure ?? `código ${code}`))
      })
    })
  }

  cancel(): void {
    this.proc?.kill()
  }
  stop(): void {
    this.proc?.kill('SIGKILL')
  }
}
