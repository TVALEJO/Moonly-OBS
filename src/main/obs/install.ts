import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from '@shared/errors'
import type { ObsInstallInfo } from '@shared/types'
import type { ScopedLogger } from '../logger'
import { macAppBundle, obsConfigDir, obsExecutableCandidates, wsConfigPath, type PlatformEnv } from './paths'
import { generateWsPassword, mergeWsConfig, readWsConfig, wsConfigMatches, writeWsConfig } from './wsconfig'

const run = promisify(execFile)

export const OBS_DOWNLOAD_URL = 'https://obsproject.com/download'

/** Parsea la salida de `reg query "HKLM\SOFTWARE\OBS Studio" /ve`. */
export function parseRegDefault(stdout: string): string | null {
  const m = stdout.match(/\(Default\)\s+REG_SZ\s+(.+)\s*$/im) ?? stdout.match(/REG_SZ\s+(.+)\s*$/im)
  return m?.[1]?.trim() || null
}

export class ObsInstall {
  constructor(
    private readonly env: PlatformEnv,
    private readonly log: ScopedLogger
  ) {}

  get wsConfigFile(): string {
    return wsConfigPath(this.env)
  }

  async detect(): Promise<ObsInstallInfo> {
    const candidates = obsExecutableCandidates(this.env)
    if (this.env.platform === 'win32') {
      try {
        const { stdout } = await run('reg', ['query', 'HKLM\\SOFTWARE\\OBS Studio', '/ve'], { windowsHide: true })
        const dir = parseRegDefault(stdout)
        if (dir) candidates.unshift(`${dir}\\bin\\64bit\\obs64.exe`)
      } catch {
        /* sin clave de registro: seguimos con rutas por defecto */
      }
    }
    const executable = candidates.find((c) => existsSync(c)) ?? null
    let version: string | null = null
    if (executable && this.env.platform === 'darwin') {
      try {
        const plist = `${macAppBundle(executable)}/Contents/Info.plist`
        const { stdout } = await run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', plist])
        version = stdout.trim() || null
      } catch {
        version = null
      }
    }
    return { installed: !!executable, executable, version, configDir: obsConfigDir(this.env) }
  }

  async isRunning(): Promise<boolean> {
    try {
      if (this.env.platform === 'win32') {
        const { stdout } = await run('tasklist', ['/FI', 'IMAGENAME eq obs64.exe', '/NH'], { windowsHide: true })
        return /obs64\.exe/i.test(stdout)
      }
      await run('pgrep', ['-x', this.env.platform === 'darwin' ? 'OBS' : 'obs'])
      return true
    } catch {
      return false
    }
  }

  /**
   * Cierra OBS como si pulsaras Salir (sin forzar): en Mac con el evento "quit" de AppleScript y en
   * Windows con taskkill SIN /F (manda el cierre normal a la ventana). Espera hasta `timeoutMs`.
   */
  async quit(timeoutMs = 20_000): Promise<void> {
    if (!(await this.isRunning())) return
    this.log.info('Cerrando OBS')
    if (this.env.platform === 'darwin') await run('osascript', ['-e', 'tell application "OBS" to quit']).catch(() => undefined)
    else if (this.env.platform === 'win32') await run('taskkill', ['/IM', 'obs64.exe'], { windowsHide: true }).catch(() => undefined)
    else await run('pkill', ['-TERM', '-x', 'obs']).catch(() => undefined)
    const until = Date.now() + timeoutMs
    while (Date.now() < until) {
      if (!(await this.isRunning())) return
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new AppError('OBS_MUST_BE_CLOSED', 'OBS no se cerró', 'OBS no se cerró solo. Ciérralo tú (puede que esté preguntando algo) y vuelve a pulsar Instalar.')
  }

  /**
   * Activa el servidor WebSocket con contraseña aleatoria. Sólo con OBS cerrado
   * (OBS sobrescribe config.json al salir). Devuelve la contraseña vigente.
   */
  async ensureWebsocket(port: number, currentPassword: string | null): Promise<{ password: string; changed: boolean }> {
    const existing = readWsConfig(this.wsConfigFile)
    if (currentPassword && wsConfigMatches(existing, port, currentPassword)) return { password: currentPassword, changed: false }
    if (await this.isRunning()) throw new AppError('OBS_RUNNING_CONFIG_LOCKED')
    const password = currentPassword ?? generateWsPassword()
    writeWsConfig(this.wsConfigFile, mergeWsConfig(existing, port, password))
    this.log.info('Config de obs-websocket escrita', { file: this.wsConfigFile, port })
    return { password, changed: true }
  }

  /** Lanza OBS. No pasamos la contraseña por argumentos (sería visible en la lista de procesos). */
  async launch(extraArgs: string[] = []): Promise<void> {
    const info = await this.detect()
    if (!info.executable) throw new AppError('OBS_NOT_INSTALLED')
    if (await this.isRunning()) return
    const args = ['--disable-shutdown-check', ...extraArgs]
    this.log.info('Lanzando OBS', { executable: info.executable, args })
    if (this.env.platform === 'darwin') {
      const child = spawn('open', ['-a', macAppBundle(info.executable), '--args', ...args], {
        detached: true,
        stdio: 'ignore'
      })
      child.unref()
    } else {
      // En Windows OBS debe arrancar con cwd = bin\64bit para encontrar sus datos.
      const child = spawn(info.executable, args, { cwd: dirname(info.executable), detached: true, stdio: 'ignore' })
      child.unref()
    }
  }
}
