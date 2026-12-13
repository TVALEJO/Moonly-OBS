import { join, posix, win32 } from 'node:path'

/**
 * Rutas de OBS verificadas contra la documentación/código oficial (OBS 33.x):
 * - Config de usuario: macOS ~/Library/Application Support/obs-studio, Windows %APPDATA%\obs-studio
 * - obs-websocket (integrado desde OBS 28): <config>/plugin_config/obs-websocket/config.json
 * - Plugins: macOS ~/Library/Application Support/obs-studio/plugins/*.plugin;
 *   Windows (OBS 33+) C:\ProgramData\obs-studio\plugins\<nombre>\<nombre>.dll (+ data\)
 */
export interface PlatformEnv {
  platform: NodeJS.Platform
  home: string
  appData?: string
  programData?: string
  programFiles?: string
  localAppData?: string
}

export function obsConfigDir(env: PlatformEnv): string {
  if (env.platform === 'darwin') return posix.join(env.home, 'Library', 'Application Support', 'obs-studio')
  if (env.platform === 'win32')
    return win32.join(env.appData ?? win32.join(env.home, 'AppData', 'Roaming'), 'obs-studio')
  return posix.join(env.home, '.config', 'obs-studio')
}

export function wsConfigPath(env: PlatformEnv): string {
  const p = env.platform === 'win32' ? win32 : posix
  return p.join(obsConfigDir(env), 'plugin_config', 'obs-websocket', 'config.json')
}

export function pluginDirs(env: PlatformEnv): { primary: string; legacy: string[] } {
  if (env.platform === 'darwin')
    return { primary: posix.join(obsConfigDir(env), 'plugins'), legacy: [] }
  if (env.platform === 'win32') {
    const pd = env.programData ?? 'C:\\ProgramData'
    const pf = env.programFiles ?? 'C:\\Program Files'
    return {
      primary: win32.join(pd, 'obs-studio', 'plugins'),
      legacy: [win32.join(pf, 'obs-studio', 'obs-plugins', '64bit')]
    }
  }
  return { primary: posix.join(obsConfigDir(env), 'plugins'), legacy: [] }
}

/** Candidatos de ejecutable de OBS, en orden de preferencia. */
export function obsExecutableCandidates(env: PlatformEnv): string[] {
  if (env.platform === 'darwin')
    return [
      '/Applications/OBS.app/Contents/MacOS/OBS',
      posix.join(env.home, 'Applications', 'OBS.app', 'Contents', 'MacOS', 'OBS')
    ]
  if (env.platform === 'win32') {
    const pf = env.programFiles ?? 'C:\\Program Files'
    return [win32.join(pf, 'obs-studio', 'bin', '64bit', 'obs64.exe')]
  }
  return ['/usr/bin/obs']
}

/** En macOS el bundle es el directorio *.app que contiene el ejecutable. */
export function macAppBundle(executable: string): string {
  const idx = executable.indexOf('.app/')
  return idx >= 0 ? executable.slice(0, idx + 4) : executable
}

export function currentEnv(): PlatformEnv {
  return {
    platform: process.platform,
    home: process.env.HOME ?? process.env.USERPROFILE ?? '',
    appData: process.env.APPDATA,
    programData: process.env.ProgramData ?? process.env.PROGRAMDATA,
    programFiles: process.env.ProgramFiles ?? process.env.PROGRAMFILES,
    localAppData: process.env.LOCALAPPDATA
  }
}

export const joinNative = join
