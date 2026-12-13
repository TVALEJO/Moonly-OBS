import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { AppError } from '@shared/errors'
import type { BackupInfo } from '@shared/features'

/**
 * Copias de seguridad de la configuración de OBS (perfiles, colecciones de escenas,
 * ajustes globales y configuración de plugins). NO incluye:
 *  - plugin_config/obs-websocket (contiene la contraseña; la actual está en el llavero),
 *  - logs, informes de fallo, perfiles de rendimiento, cachés ni binarios de plugins.
 */
const INCLUDE = ['basic', 'global.ini', 'user.ini', 'plugin_config']
const EXCLUDE_DIRS = new Set(['obs-websocket', 'logs', 'crashes', 'profiler_data', 'updates', 'cache', 'Cache', 'GPUCache', 'Code Cache'])
const KEEP = 20

function dirSize(p: string): number {
  const st = statSync(p)
  if (!st.isDirectory()) return st.size
  return readdirSync(p).reduce((acc, n) => acc + dirSize(join(p, n)), 0)
}

function filter(root: string) {
  return (src: string): boolean => {
    const rel = relative(root, src)
    if (!rel) return true
    return !rel.split(sep).some((part) => EXCLUDE_DIRS.has(part))
  }
}

export function stampId(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

export function createBackup(obsConfigDir: string, backupsDir: string, label: string, now = new Date()): BackupInfo {
  if (!existsSync(obsConfigDir)) throw new AppError('BACKUP_FAILED', `No existe ${obsConfigDir}`, 'No encontré la configuración de OBS. Abre OBS al menos una vez.')
  let id = stampId(now)
  for (let n = 2; existsSync(join(backupsDir, id)); n++) id = `${stampId(now)}_${n}`
  const target = join(backupsDir, id)
  try {
    mkdirSync(target, { recursive: true })
    for (const item of INCLUDE) {
      const src = join(obsConfigDir, item)
      if (existsSync(src)) cpSync(src, join(target, item), { recursive: true, filter: filter(obsConfigDir) })
    }
    writeFileSync(join(target, 'companion-backup.json'), JSON.stringify({ label: label.slice(0, 120), createdAt: now.getTime(), source: obsConfigDir }, null, 2))
  } catch (e) {
    rmSync(target, { recursive: true, force: true })
    throw new AppError('BACKUP_FAILED', String(e))
  }
  prune(backupsDir)
  return info(backupsDir, id)!
}

function info(backupsDir: string, id: string): (BackupInfo & { label: string }) | null {
  const dir = join(backupsDir, id)
  try {
    const meta = JSON.parse(readFileSync(join(dir, 'companion-backup.json'), 'utf8')) as { label?: string; createdAt?: number }
    return { id, path: dir, createdAt: meta.createdAt ?? statSync(dir).mtimeMs, sizeBytes: dirSize(dir), label: meta.label ?? '' }
  } catch {
    return null
  }
}

export function listBackups(backupsDir: string): (BackupInfo & { label: string })[] {
  if (!existsSync(backupsDir)) return []
  return readdirSync(backupsDir)
    .filter((n) => /^\d{4}-\d{2}-\d{2}_[\d-]+(_\d+)?$/.test(n))
    .map((n) => info(backupsDir, n))
    .filter((x): x is BackupInfo & { label: string } => !!x)
    .sort((a, b) => b.createdAt - a.createdAt)
}

function prune(backupsDir: string): void {
  for (const b of listBackups(backupsDir).slice(KEEP)) rmSync(b.path, { recursive: true, force: true })
}

/**
 * Restaura una copia. Antes guarda el estado actual ("Antes de restaurar") para poder deshacer.
 * Debe hacerse con OBS cerrado (lo comprueba quien llama).
 */
export function restoreBackup(obsConfigDir: string, backupsDir: string, id: string): BackupInfo {
  if (!/^[\d_-]+$/.test(id)) throw new AppError('INVALID_INPUT', 'id de copia')
  const src = join(backupsDir, id)
  if (!existsSync(join(src, 'companion-backup.json'))) throw new AppError('INVALID_INPUT', 'copia inexistente')
  const safety = createBackup(obsConfigDir, backupsDir, 'Antes de restaurar')
  try {
    for (const item of INCLUDE) {
      const from = join(src, item)
      if (!existsSync(from)) continue
      const to = join(obsConfigDir, item)
      if (item === 'plugin_config') {
        // Sólo reemplaza las carpetas de plugins que trae la copia (y nunca obs-websocket).
        for (const sub of readdirSync(from)) {
          if (EXCLUDE_DIRS.has(sub)) continue
          rmSync(join(to, sub), { recursive: true, force: true })
          cpSync(join(from, sub), join(to, sub), { recursive: true })
        }
      } else {
        rmSync(to, { recursive: true, force: true })
        cpSync(from, to, { recursive: true })
      }
    }
  } catch (e) {
    throw new AppError('BACKUP_FAILED', `restauración: ${String(e)}`, `La restauración falló a medias. Tienes una copia "Antes de restaurar" (${safety.id}) para volver atrás.`)
  }
  return safety
}
